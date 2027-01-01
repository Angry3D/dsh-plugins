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

function call({ turn = 1, start = 0, first = 800, span = 1000, spread = span, tokens = 80,
  provider = 'p', model = 'm', interrupted = false, stream } = {}) {
  return [event('step/start', start, { turn }), event('assistant/message', start + first + span, {
    turn, message: { source: { provider, model } }, interrupted, usage: { outputTokens: tokens },
    stream: stream ?? [{ type: 'text-chunks', time0: base + start + first, texts: ['a', 'b'], dt: [spread] }],
  })]
}

test('quality uses raw milliseconds and the spread of non-empty output, never the number of chunks as tokens', t => {
  const m = meter(t)
  for (const [params, kind, reason] of [
    [{ span: 49, tokens: 1 }, 'unavailable', 'short'],
    [{ span: 50, tokens: 2 }, 'uncertain', 'short'],
    [{ span: 249, tokens: 10 }, 'uncertain', 'short'],
    [{ span: 250, tokens: 10 }, 'valid', null],
    [{ span: 100, tokens: 999 }, 'unavailable', 'unusual'],
    [{ span: 250, tokens: 1250 }, 'uncertain', 'unusual'],
    [{ span: 250, tokens: 1251 }, 'unavailable', 'unusual'],
    [{ first: -1 }, 'unavailable', 'invalid'],
    [{ tokens: 1.5 }, 'unavailable', 'noUsage'],
    [{ spread: 0 }, 'unavailable', 'burst'],
    [{ spread: 50 }, 'unavailable', 'burst'],
    [{ spread: 200 }, 'uncertain', 'burst'],
    [{ spread: 1100 }, 'unavailable', 'invalid'],
    [{ span: 0 }, 'unavailable', 'invalid'],
    [{ tokens: 0 }, 'unavailable', 'noUsage'],
    [{ stream: [] }, 'unavailable', 'noFirst'],
    [{ stream: [{ type: 'text-chunks', time0: base + 800, texts: ['a', ''], dt: [900] }] }, 'unavailable', 'burst'],
    [{ span: 300, first: 700, tokens: 1200 }, 'uncertain', 'unusual'],
  ]) {
    const [row] = m.replace(call(params)).history
    assert.equal(row.speed.kind, kind, JSON.stringify(params))
    assert.equal(row.speed.reason, reason)
    if (kind === 'unavailable') assert.equal(row.speed.rate, null)
    else assert.equal(row.speed.rate, row.tokens / ((row.totalMs - row.firstMs) / 1000))
  }
})

test('success append before transient retirement counts only durable deltas and final usage', t => {
  const m = meter(t)
  const [start, message] = call({ spread: 0 })
  const live = event('assistant/live-chunk', 1600, { attemptId: 'a', chunk: { type: 'text-delta', text: 'late' } })
  live.type = 'transient'
  m.append(start, live)
  const [row] = m.append(message, end).history
  assert.equal(row.firstMs, 800)
  assert.equal(row.speed.reason, 'burst')
  assert.deepEqual(m.replace([start, message, end]).history[0], row)
  assert.equal(m.replace(call()).history[0].speed.kind, 'valid', 'same timing, changed evidence')
})

function history(rates) {
  return rates.flatMap((tokens, i) => call({ tokens, start: (i - rates.length) * 10000, turn: i + 10 }))
}

test('a long first wait needs three earlier independent route samples; never substitute their median', t => {
  const m = meter(t)
  const candidate = call({ first: 6465, span: 326, tokens: 25 })
  const prior = history([40, 50, 60])
  const measure = (rows, tail = candidate) => m.replace([...rows, ...tail]).history[0].speed
  assert.equal(measure(prior).kind, 'valid')
  assert.equal(measure(prior).rate, 25 / 0.326)
  assert.equal(measure(prior, call({ first: 6000, span: 250, tokens: 25 })).kind, 'valid')
  assert.equal(measure(prior, call({ first: 6000, span: 250, tokens: 26 })).kind, 'unavailable')
  assert.equal(measure(prior, call({ first: 4750, span: 250, tokens: 26 })).kind, 'valid', 'exactly 5%')
  assert.equal(measure(prior, call({ first: 2700, span: 300, tokens: 90 })).kind, 'unavailable')
  assert.equal(measure(prior, call({ first: 1200, span: 300, tokens: 90 })).kind, 'valid', 'exactly 20%')
  const two = prior.slice(0, 4)
  for (const variant of [
    { model: 'other' }, { provider: 'other' }, { model: '' }, { provider: '' }, { interrupted: true },
    { spread: 0 }, { first: 6000, span: 300 }, { span: 150 }, { turn: 10 }, { start: 20000 },
  ]) {
    assert.equal(measure([...two, ...call({ turn: 12, start: -10000, tokens: 50, ...variant })]).kind, 'uncertain', JSON.stringify(variant))
  }
  assert.equal(measure([...prior, event('session/end-seed', -1, { inherited: true })]).kind, 'uncertain')
  assert.equal(measure([]).kind, 'uncertain', 'replace drops old samples')
  assert.equal(m.prepend(prior).history[0].speed.kind, 'valid', 'older page can supply evidence')
  assert.equal(meter(t, candidate).view().history[0].speed.kind, 'uncertain', 'no cross-binding samples')
})

test('route baseline uses at most nine, averages the two middle rates, and never self-validates exceptions', t => {
  const m = meter(t)
  const candidate = call({ first: 6000, span: 250, tokens: 27 })
  for (const rates of [[40, 40, 60, 300], [300, 300, 40, 40, 40, 40, 50, 60, 60, 60, 60]]) {
    assert.equal(m.replace([...history(rates), ...candidate]).history[0].speed.kind, 'unavailable')
  }
  const prior = history([40, 50, 60])
  const exception = call({ turn: 99, start: -8000, first: 6000, span: 250, tokens: 25 })
  m.replace(prior)
  assert.equal(m.append(...exception).history[0].speed.kind, 'valid')
  const view = m.append(...candidate)
  assert.equal(view.history[0].speed.kind, 'unavailable')
  assert.deepEqual(m.replace([...prior, ...exception, ...candidate]).history, view.history)
  const unrelated = Array.from({ length: 8 }, (_, i) => call({ turn: i + 100, start: -8000 + i * 500, span: 300, first: 100, model: `m${i}` })).flat()
  assert.equal(m.replace([...prior, ...unrelated, ...candidate]).history[0].speed.kind, 'uncertain')
})

const turn = event('turn/start', -500)
const tool = (id, ms, step = 1) => event('tool/call', ms, { callId: id, step })
const result = (id, ms, step = 1) => event('tool/result', ms, { step, message: { source: { callId: id } } })
const compact = (type, ms, turn = 1, compactionId = 'c') => event(`compaction/${type}`, ms, { turn, compactionId })

test('tool clocks span overlapping calls only; a turn gap never extends an earlier measurement', t => {
  const m = meter(t)
  assert.equal(m.append(turn).phase, 'processing')
  assert.equal(m.append(begin).phase, 'waiting')
  const message = call()[1]
  const gap = m.append(message)
  assert.equal(gap.phase, 'processing')
  assert.equal(gap.totalMs, 2300)
  assert.equal(m.append(tool('A', 2000)).phase, 'tools')
  assert.equal(m.append(tool('B', 2400)).totalMs, 400)
  assert.equal(m.append(result('A', 2600)).totalMs, 600)
  const before = m.view()
  assert.equal(m.append(result('B', 3000, 2)), before)
  assert.equal(m.append(result('B', 3100)).phase, 'processing')
  assert.equal(m.append(tool('C', 4000)).totalMs, 0)
  assert.equal(m.append(end).phase, 'processing')
  assert.equal(m.append(tool('old', 5050)).phase, 'processing')
  m.append(finish('completed'))
  const settled = m.view()
  assert.equal(settled.history, gap.history)
  assert.equal(settled.history.length, 1)
  assert.equal(settled.history[0].totalMs, 1800)
  assert.equal(settled.history[0].speed.rate, 80)
  assert.equal(m.append(tool('C', 5200)), settled)
  const replay = meter(t, [turn, begin, message, tool('A', 2000), tool('B', 2400), result('A', 2600), end, finish('completed')])
  assert.equal(replay.view().phase, 'summary')
})

test('compaction takes priority over an attempt, resumes the request and adds no history row', t => {
  const m = meter(t)
  m.append(turn, begin, event('assistant/attempt', 50, { stream: [] }))
  assert.equal(m.append(compact('start', 60)).phase, 'compaction')
  assert.equal(m.append(compact('end', 70, 1, 'other')).phase, 'compaction')
  const summary = event('compaction/summary', 80, { usage: { outputTokens: 900 } })
  assert.equal(m.append(summary).history.length, 0)
  assert.equal(m.append(compact('end', 90)).phase, 'waiting')
  const final = m.append(call()[1], end, finish('completed'))
  assert.equal(final.history.length, 1)
  assert.equal(final.history[0].tokens, 80)
  assert.equal(final.history[0].speed.reason, 'retry')
  assert.equal(m.append(compact('start', 6000, null)).phase, 'compaction')
  assert.equal(m.append(event('compaction/end', 7000, { turn: null, compactionId: 'c', error: 'private' })).phase, 'summary')
  const orphan = [compact('start', 0, null), event('session/end-seed', 1)]
  assert.equal(m.replace(orphan).phase, 'idle')
  assert.equal(m.replace([turn, ...call(), tool('A', 2000), event('session/end-seed', 2300, { inherited: true })]).phase, 'summary')
  assert.equal(m.replace([turn, begin, event('session/end-seed', 400)]).phase, 'idle')
})

test('lifecycle changes stop stale activity but allow manual compaction between turns', t => {
  let status = { running: false, openState: 'open' }, signal
  const session = { getSnapshot: () => status, subscribe(fn) { signal = fn; return () => { signal = null } } }
  const m = meter(t, [turn, ...call(), tool('x', 2000)], {}, { session })
  const change = next => { status = { ...status, ...next }; signal(); return m.view().phase }
  assert.equal(m.view().phase, 'summary')
  assert.equal(change({ running: true }), 'tools')
  assert.equal(change({ openState: 'error' }), 'summary')
  assert.equal(change({ openState: 'open', running: false }), 'summary')
  m.replace([])
  assert.equal(m.append(compact('start', 100, null)).phase, 'compaction')
  assert.equal(change({ removed: true }), 'idle')
  m.stop()
  assert.equal(signal, null)
})

test('orphaned standalone compaction is not a live clock; only a witnessed ID survives replay', t => {
  const start = compact('start', -3600000, null)
  const m = meter(t, [start])
  assert.equal(m.view().phase, 'idle')
  const live = compact('start', 100, null, 'new')
  assert.equal(m.append(live).phase, 'compaction')
  assert.equal(m.replace([live]).phase, 'compaction')
  assert.equal(m.replace([start]).phase, 'idle')
  const failed = m.replace([turn, begin, event('assistant/attempt', 100), compact('start', 110),
    compact('end', 300), event('assistant/attempt', 400), end, finish('error', { code: 'TIMEOUT' })])
  assert.equal(failed.history[0].retries, 1)
  assert.equal(failed.history[0].outcome, 'failed')
})

test('unmeasured history stays reachable and retry count ignores cancelled backoffs', t => {
  const retry = event('llm/retry', 200, { retry: 1, retryId: 'r' })
  const m = meter(t, [turn, begin, retry, end, finish('aborted')])
  assert.equal(m.view().phase, 'unmeasured')
  assert.equal(m.view().visible, true)
  assert.equal(m.view().history[0].retries, 0)
  const active = m.replace([turn, begin, retry, event('llm/retry-started', 230, { retry: 1, retryId: 'r' }),
    event('llm/retry', 260, { retry: 2, retryId: 'r' }), event('llm/retry-started', 270, { retry: 2, retryId: 'r' })])
  assert.equal(active.phase, 'retry')
  assert.equal(active.waitMs, 60000)
  assert.equal(active.totalMs, 59800)
  const [success] = m.append(call()[1]).history
  assert.equal(success.retries, 2)
  assert.equal(success.outcome, 'success')
  assert.equal(success.speed.reason, 'retry')
})

test('one timer tracks rounding and latency boundaries, pauses when hidden and disappears at idle', t => {
  let now = base, timer = null, visibility
  const clock = {
    Date: class extends Date { static now() { return now } },
    setTimeout(fn, delay) {
      assert.equal(timer, null)
      timer = { fn, at: now + delay }
      return timer
    },
    clearTimeout(handle) { assert.equal(handle, timer); timer = null },
    document: {
      hidden: false,
      addEventListener(type, fn) { assert.equal(type, 'visibilitychange'); visibility = fn },
      removeEventListener(type, fn) { assert.equal(visibility, fn); visibility = null },
    },
  }
  function advance(ms) {
    const to = base + ms
    while (timer && timer.at <= to) {
      const ready = timer
      assert.ok(ready.at > now)
      now = ready.at
      timer = null
      ready.fn()
    }
    now = to
  }
  const m = meter(t, [begin], clock)
  advance(10000)
  assert.equal(m.view().totalMs, 10000)
  advance(10500)
  assert.equal(m.view().totalMs, 10500)
  advance(20000)
  assert.equal(m.view().totalMs, 20000)
  advance(60000)
  assert.ok(m.notices() <= 102, `too many refreshes: ${m.notices()}`)
  clock.document.hidden = true
  visibility()
  assert.equal(timer, null)
  advance(90000)
  clock.document.hidden = false
  visibility()
  assert.equal(m.view().totalMs, 90000)
  m.append(event('step/end', 90000))
  assert.equal(m.view().phase, 'done')
  advance(93001)
  assert.equal(m.view().phase, 'unmeasured')
  assert.equal(timer, null)
  m.append(event('step/start', 94000, { step: 2 }))
  assert.ok(timer)
  m.stop()
  assert.equal(timer, null)
  assert.equal(visibility, null)
})
