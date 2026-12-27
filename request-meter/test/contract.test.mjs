/** Compare the registered reading source to the installed Host's sessionStats fold. */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

const install = process.env.DSH_INSTALL_DIR
const skip = !install || !existsSync(join(install, 'package.json'))
  ? 'Requires an accessible DSH installation (use the bundled Electron runtime on Desktop)'
  : false

// Capture the public slot injection. No component, page, profile or live session is opened.
function readingFor(eventSource) {
  let definition, slot
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
    setTimeout, clearTimeout, setInterval, clearInterval,
  })
  const client = definition.factory(id => id === 'react' ? { memo: component => component } : {})
  const binding = { eventSource }
  client.apply({
    sessions: { binding: () => binding },
    inject() {}, // Optional settings are not part of this contract.
    effect(start, label) { if (label === 'request-meter: selected position') start() },
    slots: {
      inject(_name, register) { return register() },
      register(options) { slot = options; return () => {} },
    },
  })
  return slot.inject('test-session').hooks.reading
}

test('request meter uses the same millisecond boundaries and output counts as DSH', { skip }, async () => {
  const require = createRequire(join(install, 'package.json'))
  const { AssistantStreamAccumulator } = require('@deepseek-ai/dsh-llm')
  // The package registers its projection through apply; no private file imports.
  let projection
  await require('@deepseek-ai/dsh-session-stats').apply({
    sessionProjections: { register(unit) { if (unit.key === 'sessionStats') projection = unit } },
  })
  assert.ok(projection, 'DSH registered sessionStats')

  let snapshot = { entries: [], revision: 0, hasMore: false }, notify
  const meter = readingFor({
    getSnapshot: () => snapshot,
    subscribe(fn) { notify = fn; return () => { notify = undefined } },
  })
  function publish(entries, change) {
    snapshot = { entries, revision: snapshot.revision + 1, hasMore: false, change }
    notify()
  }
  const stop = meter.subscribe(() => {})
  try {
    for (const [type, first, total, tokens] of [
      ['text-delta', 849, 951, 10],
      ['reasoning-delta', 851, 949, 10],
      ['tool-call-delta', 849, 851, 30],
      ['text-delta', 9990, 11000, 100],
    ]) {
      const start = Date.now() - 60000
      const event = (seq, type, time, data = {}) => ({
        type: 'event', event: { seq, type, time, data: { turn: 1, step: 1, ...data } },
      })
      const begin = event(1, 'step/start', start)
      const stream = new AssistantStreamAccumulator()
      const delta = text => type === 'tool-call-delta'
        ? { type, index: 0, id: 'call', argumentsDelta: text }
        : { type, index: 0, text }
      // The leading empty fragment exercises the actual compact run's dt encoding.
      stream.push({ time: start + first - 7, chunk: delta('') })
      const chunk = stream.push({ time: start + first, chunk: delta('x') })
      const message = event(2, 'assistant/message', start + total, {
        attemptId: 'a', stream: stream.snapshot(), usage: { outputTokens: tokens },
      })
      const entries = [begin, message, event(3, 'step/end', start + total)]
      const host = entries.reduce((state, item) => projection.apply(state, item.event), projection.init())
      assert.equal(host.ttftMs, first)
      assert.equal(host.decodeMs, total - first)
      assert.equal(host.decodeTokens, tokens)

      publish([begin], { kind: 'replace', entries: [begin] })
      const live = { ...event(1.5, 'assistant/live-chunk', chunk.time, { attemptId: 'a', chunk: chunk.chunk }), type: 'transient' }
      publish([begin, live], { kind: 'append', entries: [live] })
      assert.equal(meter.getSnapshot().firstMs, host.ttftMs)
      publish([begin, message], { kind: 'settle-assistant', attemptId: 'a', entry: message })
      const check = () => {
        const { history, stats } = meter.getSnapshot()
        assert.equal(history.length, 1)
        const row = history[0]
        assert.equal(stats.medianMs, host.ttftMs)
        assert.equal(row.firstMs, host.ttftMs)
        assert.equal(row.totalMs, host.llmMs)
        assert.equal(row.totalMs - row.firstMs, host.decodeMs)
        assert.equal(row.tokens, host.decodeTokens)
      }
      check()
      publish(entries, { kind: 'replace', entries })
      check()
    }
  } finally { stop() }
})
