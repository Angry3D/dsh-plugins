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

async function hostContract() {
  const require = createRequire(join(install, 'package.json'))
  // The package registers its projection through apply; no private file imports.
  let projection
  await require('@deepseek-ai/dsh-session-stats').apply({
    sessionProjections: { register(unit) { if (unit.key === 'sessionStats') projection = unit } },
  })
  assert.ok(projection, 'DSH registered sessionStats')
  return { projection, llm: require('@deepseek-ai/dsh-llm') }
}

function feed() {
  let snapshot = { entries: [], revision: 0, hasMore: false }, notify
  const meter = readingFor({
    getSnapshot: () => snapshot,
    subscribe(fn) { notify = fn; return () => { notify = undefined } },
  })
  function publish(entries, change) {
    snapshot = { entries, revision: snapshot.revision + 1, hasMore: false, change }
    notify()
  }
  return { meter, publish, stop: meter.subscribe(() => {}) }
}

test('request meter uses the same millisecond boundaries and output counts as DSH', { skip }, async () => {
  const { projection, llm: { AssistantStreamAccumulator } } = await hostContract()
  const { meter, publish, stop } = feed()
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

// Host totals include the step's earliest output, even from a failed attempt.
// The speed policy must not mistake those totals for one uninterrupted decode.
for (const scenario of ['mixed stream', 'retry', 'retry after empty attempt', 'interruption']) {
  test(`DSH ${scenario}: preserve raw measurements and speed policy across settlement and replay`, { skip }, async t => {
    const { projection, llm } = await hostContract()
    const { meter, publish, stop } = feed()
    t.after(stop)
    const missedFirst = scenario === 'retry after empty attempt'
    const retried = scenario === 'retry' || missedFirst
    const interrupted = scenario === 'interruption'
    const source = { provider: 'fixture-provider', model: 'fixture-model' }
    const start = Date.now() - 60000
    const entries = []
    let visible = []
    function commit(type, offset, data = {}, attemptId) {
      const event = { type, seq: entries.length + 1, time: start + offset, data: { turn: 1, step: 1, ...data } }
      const entry = { type: 'event', event }
      entries.push(entry)
      visible = attemptId ? [...entries] : [...visible, entry]
      publish(visible, attemptId
        ? { kind: 'settle-assistant', attemptId, entry }
        : { kind: 'append', entries: [entry] })
    }
    function stream(attemptId, chunks) {
      const acc = new llm.AssistantStreamAccumulator()
      const live = chunks.map(([offset, chunk]) => {
        const timed = acc.push({ time: start + offset, chunk })
        return { type: 'transient', event: { type: 'assistant/live-chunk', time: timed.time,
          data: { turn: 1, step: 1, attemptId, chunk: timed.chunk } } }
      })
      // Simulate a client that joins after the first non-empty output.
      for (const entry of missedFirst && attemptId === 'final' ? live.slice(2) : live) {
        visible = [...visible, entry]
        publish(visible, { kind: 'append', entries: [entry] })
      }
      return acc.snapshot()
    }
    commit('step/start', 0)
    if (retried) {
      const failure = { code: 'TIMEOUT', status: 504, message: 'private-test-detail' }
      const partial = stream('failed', [
        [800, { type: 'text-delta', index: 0, text: missedFirst ? '' : 'partial' }],
        [1499, { type: 'finish', reason: { kind: 'error', failure } }],
      ])
      commit('assistant/attempt', 1500, { stream: partial }, 'failed')
      assert.equal(meter.getSnapshot().history.length, 0)
      const retry = { retryId: 'retry-1', retry: 1 }
      commit('llm/retry', 1501, { ...retry, provider: source.provider, mode: 'normal', policyKey: 'fixture',
        maxRetries: 2, delayMs: 500, failure })
      commit('llm/retry-started', 2001, retry)
    }
    const first = retried ? 3000 : 800
    const end = first + 2000
    const records = stream('final', [
      [first - 7, { type: 'reasoning-delta', index: 0, text: '' }],
      [first, { type: 'reasoning-delta', index: 0, text: 'think' }],
      [first + 500, { type: 'text-delta', index: 1, text: 'answer' }],
      [first + 1000, { type: 'text-delta', index: 1, text: '.' }],
      [first + 1500, { type: 'tool-call-delta', index: 2, id: 'call', name: 'lookup', argumentsDelta: '{' }],
      [end - 20, { type: 'tool-call-delta', index: 2, id: 'call', argumentsDelta: '}' }],
      [end - 10, { type: 'usage', usage: { inputTokens: 5, outputTokens: 200 } }],
    ])
    assert.equal(meter.getSnapshot().firstMs, missedFirst ? first + 500 : 800)
    const assembled = llm.assembleAssistantStream(records)
    const content = interrupted ? assembled.interruptedBlocks() : assembled.blocks()
    const message = llm.createAssistantMessage({ source, content })
    // Successful messages are appended while the transient frames still exist.
    // Interrupted attempts instead supply a durable entry during settlement.
    commit('assistant/message', end, { stream: records, usage: assembled.usage, message,
      ...(interrupted ? { interrupted: true } : {}) }, interrupted ? 'final' : undefined)
    const host = entries.reduce((state, entry) => projection.apply(state, entry.event), projection.init())
    assert.equal(host.ttftMs, missedFirst ? first : 800)
    assert.equal(host.llmMs, end)
    assert.equal(host.decodeTokens, 200)
    const check = reading => {
      const { history, stats } = reading.getSnapshot()
      assert.equal(history.length, 1)
      const [row] = history
      assert.equal(stats.medianMs, host.ttftMs)
      assert.equal(row.firstMs, host.ttftMs)
      assert.equal(row.totalMs, host.llmMs)
      assert.equal(row.totalMs - row.firstMs, host.decodeMs)
      assert.equal(row.tokens, host.decodeTokens)
      assert.equal(row.outcome, interrupted ? 'interrupted' : 'success')
      assert.equal(row.retries, retried ? 1 : 0)
      assert.equal(row.speed.kind, interrupted || retried ? 'unavailable' : 'valid')
      assert.equal(row.speed.reason, interrupted ? 'incomplete' : retried ? 'retry' : null)
      assert.equal(row.speed.rate, interrupted || retried ? null : 100)
      assert.ok(!JSON.stringify(row).includes('private-test-detail'))
    }
    check(meter)
    commit('step/end', end + 1)
    if (!interrupted) {
      const before = meter.getSnapshot().history
      publish(entries, { kind: 'settle-assistant', attemptId: 'final' })
      assert.equal(meter.getSnapshot().history, before, 'retiring transient frames cannot change a closed measurement')
      check(meter)
    }
    publish(entries, { kind: 'replace', entries })
    check(meter)
    // Cold replay must not inherit live-only evidence from the previous binding.
    const cold = readingFor({ getSnapshot: () => ({ entries, revision: 1 }), subscribe: () => () => {} })
    t.after(cold.subscribe(() => {}))
    check(cold)
  })
}
