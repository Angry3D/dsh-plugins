import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

// Use only the registered reading hook and synthetic Session snapshots.
const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const base = 1800000000000
const event = (type, ms, data = {}) => ({
  type: 'event', event: { type, time: base + ms, data: { turn: 1, step: 1, ...data } },
})
const begin = event('step/start', 0)
const end = event('step/end', 5000)
const finish = (kind, error) => event('turn/end', 5100, { reason: { kind, error } })

function meter(t, initial = [], globals = {}, binding = {}) {
  let module, slot, notify, notices = 0
  const sandbox = {
    window: { __ModuleLoader__: { load(def) { module = def } } },
    Date: class extends Date { static now() { return base + 60000 } },
    setInterval, clearInterval, setTimeout, clearTimeout, ...globals,
  }
  vm.runInNewContext(client, sandbox)
  let snapshot = { entries: initial, revision: 0 }
  const source = {
    getSnapshot: () => snapshot,
    subscribe(fn) { notify = fn; return () => { notify = null } },
  }
  module.factory(() => ({ memo: f => f })).apply({
    sessions: { binding: () => ({ eventSource: source, ...binding }) },
    inject() {},
    effect(start, name) { if (name === 'request-meter: selected position') start() },
    slots: { inject(_name, register) { return register() }, register(options) { slot = options; return () => {} } },
  })
  const reading = slot.inject('local').hooks.reading
  const stop = reading.subscribe(() => { notices++ })
  t.after(stop)
  function publish(kind, entries) {
    const all = kind === 'replace' ? entries : kind === 'prepend' ? [...entries, ...snapshot.entries] : [...snapshot.entries, ...entries]
    snapshot = { revision: snapshot.revision + 1, entries: all, change: { kind, entries } }
    notify()
    return reading.getSnapshot()
  }
  return {
    view: reading.getSnapshot, notices: () => notices, stop,
    append: (...entries) => publish('append', entries),
    replace: entries => publish('replace', entries),
    prepend: entries => publish('prepend', entries),
  }
}

test('late terminal outcomes refine a closed step without duplicating it or leaking raw errors', t => {
  const m = meter(t)
  for (const [code, status, kind] of [
    ['TIMEOUT', 504, 'timeout'], ['HTTP_429', undefined, 'rateLimit'], ['AUTH', 403, 'auth'],
    ['TRANSPORT', undefined, 'network'], ['UNKNOWN', 503, 'unavailable'], ['private-code', 400, 'unknown'],
  ]) {
    const terminal = finish('error', { code, status, message: 'private-error', traceId: 'private-trace' })
    m.replace([begin, end])
    const view = m.append(terminal)
    assert.equal(view.history.length, 1)
    const [row] = view.history
    assert.equal(row.outcome, 'failed')
    assert.equal(row.errorKind, kind)
    assert.equal(row.totalMs, 5000)
    assert.doesNotMatch(JSON.stringify(view), /private-/)
    assert.deepEqual(m.replace([begin, end, terminal]).history, view.history)
  }
  assert.equal(m.replace([begin, end, finish('aborted')]).history[0].outcome, 'cancelled')
  assert.equal(m.replace([begin, finish('aborted')]).history[0].outcome, 'cancelled')
})

test('attempts do not carry partial usage into a resent message or count retries twice', t => {
  const m = meter(t)
  const message = event('assistant/message', 3500, { stream: [], message: { source: { provider: 'private-p', model: 'private-m' } } })
  const events = [begin, event('assistant/live-chunk', 100, { chunk: { type: 'usage', usage: { outputTokens: 50 } } }),
    event('assistant/attempt', 200, { stream: [] }), event('llm/retry', 250, { retry: 1 }),
    event('llm/retry-started', 750, { retry: 1 }), message, end, finish('error', { code: 'SERVER' })]
  const [row] = m.replace(events).history
  assert.equal(row.retries, 1)
  assert.equal(row.tokens, null)
  assert.equal(row.outcome, 'success', 'a later failure is not evidence of a failed message')
  assert.doesNotMatch(JSON.stringify(row), /private-/)
  const interrupted = event('assistant/message', 3500, { ...message.event.data, interrupted: true })
  assert.equal(m.replace([begin, interrupted, end, finish('aborted')]).history[0].outcome, 'interrupted')
})
