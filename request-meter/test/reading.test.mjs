/**
 * Offline check of the request-meter logic: drives the registered Client module
 * with synthetic Session events, no browser and no React.
 *
 * Run with: node test/reading.test.mjs
 */
import { readdirSync, readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const code = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
// The dialog portals onto document.body; a bare object is enough for the stub.
globalThis.document = { body: {}, addEventListener() {}, removeEventListener() {} }

let registered
const fakeWindow = { __ModuleLoader__: { load(definition) { registered = definition } } }
new Function('window', code)(fakeWindow)

function createElement(type, props, ...kids) { return { type, props, kids } }

function fakeRequire(name) {
  if (name === 'react-dom') return { createPortal: (node) => node }
  if (name === 'react') {
    return {
      createElement,
      Fragment: function Fragment() { return null },
      memo(component) { return component },
      // The dialog's open flag and its placement are the component's only state;
      // forcing them lets the panel be asserted without a renderer.
      useState(initial) {
        stateDepth += 1
        if (stateDepth === 1) return [true, () => {}]
        if (stateDepth === 2) return [{ right: 12, top: null, bottom: 300 }, () => {}]
        return [initial, () => {}]
      },
      useEffect() { return undefined },
      // The position switch subscribes to the Host's form; there is no store here,
      // so the stub reads the current snapshot and never re-renders.
      useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
      useRef() { return { current: null } },
      useId() { return ':r0:' },
    }
  }
  throw new Error(`unexpected require ${name}`)
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

/** Render-count of the stubbed state hooks, reset before each render. */
let stateDepth = 0

/** Collect every element below `node`. */
function collect(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node === 'string') return out
  if (Array.isArray(node)) { node.forEach(child => collect(child, predicate, out)); return out }
  if (predicate(node)) out.push(node)
  node.kids.forEach(child => collect(child, predicate, out))
  return out
}

/** Every string below `node`, in tree order. */
function texts(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === 'string') { out.push(node); return out }
  if (Array.isArray(node)) { node.forEach(child => texts(child, out)); return out }
  node.kids.forEach(child => texts(child, out))
  return out
}

const textOf = (node) => texts(node).join('')
const isPill = (node) => node.props?.className === 'request-meter__pill'
const isPanel = (node) => node.props?.className === 'request-meter__panel'

/**
 * One panel row's cells in column order: time, first chunk, total, speed. The
 * empty gap cell is not a value and is left out.
 */
function rowCells(element) {
  return collect(panelOf(element), node => node.props?.className === 'request-meter__row')
    .map(row => collect(row, node => typeof node.props?.className === 'string'
      && node.props.className.split(' ').includes('request-meter__cell'))
      .map(cell => texts(cell).join('')))
}
/** The cell classes every line feeds into the table grid, in order. */
function cellClasses(element) {
  return collect(panelOf(element), node => node.props?.className === 'request-meter__row'
    || node.props?.className === 'request-meter__head')
    .map(row => collect(row, node => typeof node.props?.className === 'string'
      && /request-meter__(cell|gap|time)/.test(node.props.className))
      .map(cell => cell.props.className.replace(/request-meter__/g, '')))
}
function pillOf(element) { return collect(element, isPill)[0] }
function panelOf(element) { return collect(element, isPanel)[0] }
function dotOf(element) { return pillOf(element).kids[0].props.style.background }
function labelParts(element) {
  const label = pillOf(element).kids[1]
  return label.kids[0].map((segment) => ({
    text: segment.kids.join(''),
    color: segment.props?.style?.color,
  }))
}

/**
 * The Host's `MutableSessionEventSource`, faithfully enough to test against:
 * `settleAssistant` drops that attempt's transient rows and inserts the durable
 * settlement by seq, and `replace`/`prepend` rebuild the window itself. A fake
 * that only announced changes (and left `entries` alone) is exactly why the old
 * implementation passed here while losing rows on the real thing.
 */
function makeSource(initial = []) {
  let reads = 0
  const listeners = new Set()
  let snapshot = {
    entries: initial,
    hasMore: false,
    revision: 0,
    change: { kind: 'replace', entries: initial },
  }
  const publish = (entries, change, hasMore = snapshot.hasMore) => {
    snapshot = { entries, hasMore, revision: snapshot.revision + 1, change }
    for (const listener of [...listeners]) listener()
  }
  return {
    getSnapshot() { reads += 1; return snapshot },
    reads: () => reads,
    listenerCount: () => listeners.size,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    append(entry) { publish([...snapshot.entries, entry], { kind: 'append', entries: [entry] }) },
    appendBatch(entries) { publish([...snapshot.entries, ...entries], { kind: 'append', entries }) },
    settle(entry, attemptId = 'a1') {
      const kept = snapshot.entries.filter(candidate => (
        candidate.type !== 'transient' || candidate.event.data.attemptId !== attemptId
      ))
      if (entry !== undefined) {
        const index = kept.findIndex(candidate => candidate.event.seq > entry.event.seq)
        if (index < 0) kept.push(entry)
        else kept.splice(index, 0, entry)
      }
      publish(kept, {
        kind: 'settle-assistant',
        attemptId,
        ...(entry === undefined ? {} : { entry }),
      })
    },
    replace(entries, hasMore = false) { publish(entries, { kind: 'replace', entries }, hasMore) },
    prepend(entries, hasMore = snapshot.hasMore) {
      publish([...entries, ...snapshot.entries], { kind: 'prepend', entries }, hasMore)
    },
  }
}

/**
 * The durable settlement of one attempt, as the Host commits it: the message
 * carries the compact stream (that is where the first chunk is read from once
 * the live frames are superseded) and the token count.
 */
function settlement(turn, step, startAt, firstAt, totalMs, usage) {
  return entry('assistant/message', startAt + totalMs, {
    turn,
    step,
    message: { content: [] },
    stream: [
      { type: 'chunk', time: startAt + firstAt, chunk: { type: 'block-start', index: 0, blockType: 'text' } },
      { type: 'text-chunks', time0: startAt + firstAt, index: 0, dt: [totalMs - firstAt], texts: ['x', 'y'] },
    ],
    ...(usage === undefined ? {} : { usage }),
  })
}

/**
 * One synthetic event-window entry. `kind` is the transport discriminator the
 * Host puts on the entry itself — `'event'` for the journal, `'transient'` for a
 * live chunk — and it is what tells a token flood apart from a durable change.
 */
function entry(type, time, data, kind = 'event') {
  return { type: kind, event: { type, seq: time, time, data }, id: `${type}-${time}` }
}

const source = makeSource()
const binding = { eventSource: source }

let registration
let runtimeDictionary
const ctx = {
  effect(callback, label) {
    if (label === 'request-meter: dictionaries' || label === 'request-meter: selected position') callback()
    return () => {}
  },
  // Settings is optional; these existing metric regressions exercise its absence.
  inject() {},
  locale: {
    register(namespace, dictionary) {
      assert.equal(namespace, 'request-meter')
      runtimeDictionary = dictionary
      return () => {}
    },
  },
  slots: {
    inject(_name, callback) { return callback() },
    register(options, component) {
      registration = { options, component }
      return () => {}
    },
  },
  sessions: { binding: () => binding },
}

const module = registered.factory(fakeRequire)
module.apply(ctx)

assert.equal(registration.options.name, 'conversation.composer.dock')
assert.equal(registration.options.id, 'request-meter')

// An incompatible session API should hide the reading, not break the composer.
const sessions = ctx.sessions
for (const candidate of [{}, { binding: () => ({}) }, { binding: () => ({ eventSource: {} }) }]) {
  ctx.sessions = candidate
  const reading = registration.options.inject('unsupported').hooks.reading
  const unsubscribe = reading.subscribe(() => assert.fail('unexpected reading'))
  assert.equal(reading.getSnapshot().visible, false)
  unsubscribe()
}
let notify
const partial = { getSnapshot: () => ({}), subscribe(fn) { notify = fn; return () => {} } }
ctx.sessions = { binding: () => ({ eventSource: partial }) }
const incomplete = registration.options.inject('partial-window').hooks.reading
const stopIncomplete = incomplete.subscribe(() => {})
notify()
assert.equal(incomplete.getSnapshot().visible, false)
stopIncomplete()
ctx.sessions = sessions

assert.equal(registered.id, '@relaxcoder/dsh-request-meter')
assert.equal(registration.options.locale, 'request-meter')
// A Harness Client package changes without notice, and a throwing import blanks
// the whole slot entry. The dock primitives are reimplemented in this file, so no
// Harness package may be required at runtime.
assert.ok(!code.includes('@deepseek-ai/'), 'the Client half requires no Harness package')
assert.ok(!code.includes('dsh-client-ui-primitives'), 'the dock primitives are local, not imported')
assert.deepEqual(Object.keys(runtimeDictionary).sort(), ['en', 'zh'])
const dictionaryKeys = Object.keys(runtimeDictionary.zh).sort()
assert.deepEqual(Object.keys(runtimeDictionary.en).sort(), dictionaryKeys, 'both locales cover every runtime key')
const usedKeys = [...new Set([...code.matchAll(/\bt\('([^']+)'\)/g)].map(match => match[1]))].sort()
assert.deepEqual(dictionaryKeys, usedKeys, 'every runtime message is translated')
for (const key of dictionaryKeys) {
  const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
  for (const language of ['zh', 'en']) {
    assert.ok(typeof runtimeDictionary[language][key] === 'string' && runtimeDictionary[language][key].length > 0)
  }
  assert.deepEqual(placeholders(runtimeDictionary.zh[key]), placeholders(runtimeDictionary.en[key]), key)
  assert.ok(!/[\u3400-\u9fff]/u.test(runtimeDictionary.en[key]), `English message ${key} contains no Chinese fallback`)
}
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
assert.equal(manifest.name, '@relaxcoder/dsh-request-meter')
assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
for (const [language, title] of [['zh', '请求读数'], ['en', 'Request readings']]) {
  const meta = JSON.parse(readFileSync(new URL(`../locale/${language}.json`, import.meta.url), 'utf8')).meta
  assert.deepEqual(Object.keys(meta).sort(), ['description', 'detail', 'title'])
  assert.equal(meta.title, title)
  assert.ok(meta.description.length > 0)
  assert.ok(manifest.files.includes('locale') && manifest.files.includes('docs'))
  // The market renders this document as Markdown under the description, so it
  // opens with the feature image and then explains usage and limits itself.
  const detail = readFileSync(new URL(`../${meta.detail}`, import.meta.url), 'utf8').trim()
  const firstLine = detail.split('\n', 1)[0]
  const image = /^!\[([^\]]+)\]\((preview\.png)\)$/.exec(firstLine)
  assert.ok(image !== null, `${meta.detail} opens with the feature image`)
  assert.ok(image[1].length >= 20, `${meta.detail} has meaningful alternative text`)
  assert.ok(detail.split('\n').length > 20, `${meta.detail} carries its own usage text, not only an image`)
  assert.ok(/^## /m.test(detail), `${meta.detail} is structured with headings`)
  const preview = readFileSync(new URL('../docs/preview.png', import.meta.url))
  assert.equal(preview.subarray(1, 4).toString(), 'PNG', 'the preview is a PNG')
  assert.ok(preview.length < 5 * 1024 * 1024, 'the preview stays inside the detail-image limit')
  // Nothing else may sit in docs/: a working screenshot would be published too.
  // Which images are meant to be published is declared in screenshots.json, so
  // the check compares the directory against that declaration rather than a
  // list that has to be edited every time a shot is added.
  const docFiles = readdirSync(new URL('../docs', import.meta.url)).sort()
  const declared = JSON.parse(
    readFileSync(new URL('../screenshots.json', import.meta.url), 'utf8'),
  )
  assert.ok(Array.isArray(declared) && declared.length >= 1 && declared.length <= 8,
    'screenshots.json declares between one and eight images')
  for (const path of declared) {
    assert.ok(!path.startsWith('/') && !path.includes('..'),
      `${path} stays inside the plugin directory`)
  }
  assert.deepEqual(
    docFiles,
    ['DETAIL.en.md', 'DETAIL.zh.md', ...declared.map((path) => path.replace(/^docs\//, ''))].sort(),
    'docs/ holds the two documents and exactly the screenshots declared in screenshots.json',
  )
}
const DICTIONARY_ZH = runtimeDictionary.zh
const t = (key) => DICTIONARY_ZH[key]
const render = (value, dictionary = DICTIONARY_ZH) => {
  stateDepth = 0
  return registration.component({ useReading: (select) => select(value), t: (key) => dictionary[key] })
}

const GREEN = 'var(--dsw-alias-state-success-primary)'
const AMBER = 'var(--dsw-alias-state-warn-label)'
const RED = 'var(--dsw-alias-state-error-primary)'
const QUIET = 'var(--dsw-alias-label-secondary)'
const LABEL = 'var(--dsw-alias-label-tertiary)'
const IDLE = 'var(--dsw-alias-state-idle-primary)'

// ---- the live reading -----------------------------------------------------

const reading = registration.options.inject('session-1').hooks.reading
let latest = reading.getSnapshot()
const unsubscribe = reading.subscribe(() => { latest = reading.getSnapshot() })
latest = reading.getSnapshot()

assert.deepEqual(latest, { visible: false, phase: 'idle', firstMs: null, totalMs: null, history: [], stats: null })

let element = render(latest)
assert.equal(element.kids[1].props.style.opacity, 0)
assert.equal(element.kids[1].props.style.order, 99)
assert.equal(element.kids[1].props['aria-hidden'], true)
assert.equal(pillOf(element).props.tabIndex, -1)
assert.equal(pillOf(element).props['aria-label'], '')
// The balancing spacer keeps the host pills on their original centre while the
// pill is empty. Both halves must share one width AND one em basis: `em`
// resolves per element, so a spacer on a different font size silently drifts.
const spacer = element.kids[0]
const anchorStyle = element.kids[1].props.style
assert.equal(spacer.props.style.order, -1)
assert.equal(spacer.props.style.width, anchorStyle.width)
assert.equal(spacer.props.style.fontSize, anchorStyle.fontSize, 'the two halves share one em basis')
assert.equal(anchorStyle.justifyContent, 'flex-start', 'the reading grows rightward from a fixed left edge')

const t0 = Date.now()
source.append(entry('step/start', t0, { turn: 1, step: 1 }))
assert.equal(latest.phase, 'waiting')
assert.equal(latest.visible, true)

// First token 800ms later. The elapsed clock cannot yet prove 800ms passed,
// so the clamp keeps 总 at least as large as 首字.
source.append(entry('assistant/live-chunk', t0 + 800, {
  attemptId: 'a1', turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: '你' },
}, 'transient'))
assert.equal(latest.phase, 'streaming')
assert.equal(latest.firstMs, 800)
assert.ok(latest.totalMs >= latest.firstMs, 'total must never be shorter than the first chunk')

source.settle(settlement(1, 1, t0, 800, 5000))
assert.equal(latest.phase, 'done')
assert.equal(latest.firstMs, 800)
assert.equal(latest.totalMs, 5000)

// The session summary arrives once the hold expires.
await sleep(1000)
assert.equal(latest.phase, 'done')
await sleep(2400)
assert.equal(latest.phase, 'summary')
assert.equal(latest.stats.count, 1)
assert.equal(latest.stats.medianMs, 800)
assert.equal(latest.history.length, 1)

// ---- rendered copy --------------------------------------------------------

const copy = (value) => pillOf(render(value)).props['aria-label']

assert.equal(copy({ visible: true, phase: 'waiting', firstMs: null, totalMs: 1400, history: [], stats: null }), '请求中 1.4秒')
assert.equal(copy({ visible: true, phase: 'retry', firstMs: null, totalMs: 5200, history: [], stats: null }), '重试中 5.2秒')
assert.equal(copy({ visible: true, phase: 'streaming', firstMs: 800, totalMs: 3400, history: [], stats: null }), '首字 0.8秒 · 总 3.4秒')
assert.equal(copy({ visible: true, phase: 'done', firstMs: 800, totalMs: 5000, history: [], stats: null }), '首字 0.8秒 · 总 5.0秒')
// Rounding happens before the form is chosen: a figure that rounds up to a whole
// minute must read as one, not as "60秒"; one that rounds up to ten seconds must
// drop the tenth, not say "10.0秒" beside rows that say "10秒".
assert.equal(copy({ visible: true, phase: 'waiting', firstMs: null, totalMs: 59960, history: [], stats: null }), '请求中 1分00秒')
assert.equal(copy({ visible: true, phase: 'waiting', firstMs: null, totalMs: 60000, history: [], stats: null }), '请求中 1分00秒')
assert.equal(copy({ visible: true, phase: 'waiting', firstMs: null, totalMs: 9960, history: [], stats: null }), '请求中 10秒')
// A request that produced no first chunk reports the total alone.
assert.equal(copy({ visible: true, phase: 'done', firstMs: null, totalMs: 2000, history: [], stats: null }), '总 2.0秒')
// The session summary speaks plainly: the median first chunk of this session.
const summaryReading = {
  visible: true, phase: 'summary', firstMs: null, totalMs: null, history: [],
  stats: { count: 4, medianMs: 1100 },
}
assert.equal(copy(summaryReading), '中位首字 1.1秒')

// The reading is split into label/value segments the CSS separates with a dot.
const parts = labelParts(render({ visible: true, phase: 'streaming', firstMs: 800, totalMs: 3400, history: [], stats: null }))
assert.deepEqual(parts.map(part => part.text), ['首字 ', '0.8秒', '·', ' 总 ', '3.4秒'])
assert.equal(parts[0].color, LABEL)
assert.equal(parts[4].color, QUIET)

// ---- colour bands ---------------------------------------------------------

const waitingAt = (ms) => render({ visible: true, phase: 'waiting', firstMs: null, totalMs: ms, history: [], stats: null })
assert.equal(dotOf(waitingAt(9999)), GREEN)
assert.equal(dotOf(waitingAt(10000)), AMBER)
assert.equal(dotOf(waitingAt(20000)), RED)
// The waiting line is not painted a phase hue: labels stay quiet, only the
// elapsed figure escalates.
assert.equal(labelParts(waitingAt(1400))[0].color, LABEL)
assert.equal(labelParts(waitingAt(1400))[1].color, QUIET)
assert.equal(labelParts(waitingAt(12000))[1].color, AMBER)
assert.equal(labelParts(waitingAt(25000))[1].color, RED)

// The retry label stays amber, but the dot still means first-chunk latency.
const retryReading = render({ visible: true, phase: 'retry', firstMs: null, totalMs: 5200, history: [], stats: null })
assert.equal(dotOf(retryReading), GREEN)
assert.equal(labelParts(retryReading)[1].color, AMBER)

/** Colour of the first-chunk figure, part 1 of a two-figure reading. */
const firstValueColor = (firstMs) => labelParts(render({
  visible: true, phase: 'streaming', firstMs, totalMs: firstMs + 2000, history: [], stats: null,
}))[1].color
assert.equal(firstValueColor(8000), QUIET)
assert.equal(firstValueColor(12000), AMBER)
assert.equal(firstValueColor(25000), RED)

// A request that never produced a first chunk keeps the dot neutral.
assert.equal(dotOf(render({ visible: true, phase: 'done', firstMs: null, totalMs: 2000, history: [], stats: null })), IDLE)

// The session summary colours its dot by the median band.
assert.equal(dotOf(render(summaryReading)), GREEN)
assert.equal(dotOf(render({ ...summaryReading, stats: { ...summaryReading.stats, medianMs: 14000 } })), AMBER)

// ---- tooltip --------------------------------------------------------------

// Only the idle summary carries a hover tooltip.
const tooltipOf = (value) => {
  const anchor = render(value).kids[1]
  return anchor.kids[0].props?.label
}
assert.equal(tooltipOf(summaryReading), '最近 4 次请求，中位首字 1.1秒')
assert.equal(tooltipOf({ visible: true, phase: 'waiting', firstMs: null, totalMs: 1400, history: [], stats: null }), undefined)
assert.equal(render(summaryReading).kids[1].kids[0].type, waitingAt(1400).kids[1].kids[0].type,
  'the pill wrapper stays mounted when a request starts')

// ---- the dialog -----------------------------------------------------------

const dialog = render(summaryReading)
const panel = panelOf(dialog)
assert.ok(panel !== undefined, 'the dialog renders while open')
const panelText = texts(panel)
assert.ok(panelText.includes('最近请求'))
assert.ok(panelText.includes('还没有完成的请求'))
assert.ok(!panelText.includes('会话合计'), 'the totals section is gone')
assert.ok(!panelText.includes('中位首字'), 'the heading carries no bare figure')
assert.ok(!panelText.includes('请求次数'))
assert.ok(!panelText.includes('累计模型用时'), 'the summed model time row is gone')
assert.equal(panel.props.role, 'dialog')
assert.equal(panel.props.style.right, '12px', 'the dialog hangs from the pill edge')

// The heading carries one standing question mark: hovering it explains the dash
// a request gets when its speed could not be measured.
const hintMark = collect(panel, node => node.props?.className === 'request-meter__hint')[0]
assert.ok(hintMark !== undefined, 'the heading keeps a standing help mark')
assert.equal(hintMark.props['aria-label'], DICTIONARY_ZH.tpsHint)
assert.ok(collect(panel, node => node.props?.label === DICTIONARY_ZH.tpsHint)[0] !== undefined,
  'the help mark explains the dash on hover')

// A slow first chunk takes the band colour inside the list; a normal one stays
// in the quiet reading colour, exactly like the pill.
const slowHistory = {
  visible: true,
  phase: 'summary',
  firstMs: null,
  totalMs: null,
  history: [
    { firstMs: 12000, totalMs: 15000, at: Date.now() },
    { firstMs: 800, totalMs: 3400, at: Date.now() },
  ],
  stats: { count: 2, medianMs: 6400 },
}
const cellColours = collect(panelOf(render(slowHistory)), node => node.props?.className === 'request-meter__row')
  .slice(0, 2)
  .map(row => collect(row, node => typeof node.props?.style?.color === 'string').map(node => node.props.style.color))
assert.deepEqual(cellColours[0], [AMBER], 'the slow first-chunk figure takes its band colour')
assert.deepEqual(cellColours[1], [GREEN], 'and a quick one the good band')

// ---- the three bands on the first-chunk column ----------------------------
// The column speaks the same three states as the pill's dot, so a glance down it
// reads as a verdict per request rather than a wall of identical figures.
const firstCellColour = (firstMs) => {
  const row = collect(panelOf(render({
    visible: true, phase: 'summary', firstMs: null, totalMs: null, stats: null,
    history: [{ firstMs, totalMs: firstMs === null ? 2000 : firstMs + 1000, tokens: null, at: Date.now() }],
  })), node => node.props?.className === 'request-meter__row')[0]
  return collect(row, node => typeof node.props?.style?.color === 'string')[0].props.style.color
}
assert.equal(firstCellColour(3000), GREEN)
assert.equal(firstCellColour(9999), GREEN)
assert.equal(firstCellColour(10000), AMBER)
assert.equal(firstCellColour(19999), AMBER)
assert.equal(firstCellColour(20000), RED)
assert.equal(firstCellColour(null), QUIET, 'a dash is a missing measurement, not a state')

// ---- history and the session summary --------------------------------------

const flow = makeSource()
const flowBinding = { eventSource: flow }
const flowCtx = { ...ctx, sessions: { binding: () => flowBinding } }
const flowModule = registered.factory(fakeRequire)
flowModule.apply(flowCtx)
const flowReading = registration.options.inject('session-3').hooks.reading
let flowView = flowReading.getSnapshot()
const stopFlow = flowReading.subscribe(() => { flowView = flowReading.getSnapshot() })
flowView = flowReading.getSnapshot()

const base = Date.now()
const firstTokens = [1000, 1500, 1200, 900]
firstTokens.forEach((firstMs, index) => {
  const start = base + index * 10000
  flow.append(entry('step/start', start, { turn: index + 1, step: 1 }))
  flow.append(entry('assistant/live-chunk', start + firstMs, {
    attemptId: `a${index}`, turn: index + 1, step: 1, chunk: { type: 'text-delta', index: 0, text: 'x' },
  }, 'transient'))
  flow.settle(settlement(index + 1, 1, start, firstMs, 5000), `a${index}`)
})

assert.equal(flowView.stats.count, 4)
assert.equal(flowView.stats.medianMs, 1100)
assert.equal(flowView.history.length, 4)
assert.equal(flowView.history[0].firstMs, 900, 'newest request first')

// Only the last ten are remembered.
for (let index = 0; index < 8; index += 1) {
  const start = base + 100000 + index * 10000
  flow.append(entry('step/start', start, { turn: 10 + index, step: 1 }))
  flow.append(entry('assistant/live-chunk', start + 1000, {
    attemptId: `b${index}`, turn: 10 + index, step: 1, chunk: { type: 'text-delta', index: 0, text: 'y' },
  }, 'transient'))
  flow.settle(settlement(10 + index, 1, start, 1000, 5000), `b${index}`)
}
assert.equal(flowView.history.length, 10)
// The summary is folded from the same ten rows: the two oldest requests (1.5s and
// 1.0s from the first four) are outside the window, so they no longer weigh on the
// median. The 1.2s and 0.9s rows still count while they stay on screen.
assert.equal(flowView.stats.count, 10)
assert.equal(flowView.stats.medianMs, 1000)

// The dialog lays the history out as a four-column table under the host's skin:
const flowDialog = panelOf(render(flowView))
const flowText = texts(flowDialog).join('')
assert.ok(flowText.includes('最近 10 次请求'))
const flowRows = rowCells(render(flowView))
assert.deepEqual(flowRows[0].slice(1, 3), ['1.0s', '5.0s'], 'newest row first')
// Ten coarse age labels would all read the same; the clock keeps every row its own.
assert.match(flowRows[0][0], /^\d{2}:\d{2}:\d{2}$/, 'a fresh request reads as its wall clock')
assert.equal(flowRows.length, 10)
// The oldest remembered request still closes the table with its own dash.
assert.deepEqual(flowRows.at(-1).slice(1), ['1.2s', '5.0s', '—'])

// ---- the dialog keeps ten rows, never eleven ------------------------------
// The row still in flight is one of the ten, not an extra one stacked on top.
// Otherwise the card grows a line when a request starts and loses it when the
// request ends, and the whole panel jumps under the reader's eye.
const withLive = (phase, extra = {}) => render({
  visible: true, phase, firstMs: null, totalMs: null, stats: flowView.stats, history: flowView.history, ...extra,
})
const liveRows = rowCells(withLive('waiting', { totalMs: 100 }))
assert.equal(liveRows.length, 10, 'ten rows while a request is running, not eleven')
assert.equal(liveRows[0][0], '请求中', 'the live row is on top')
assert.deepEqual(liveRows[9], flowRows[8], 'the oldest completed row steps aside while a request runs')
assert.ok(texts(panelOf(withLive('waiting', { totalMs: 100 }))).join('').includes('最近 10 次请求'),
  'the title counts the rows it shows, not the history behind them')
assert.equal(rowCells(withLive('streaming', { firstMs: 800, totalMs: 3400 })).length, 10,
  'streaming holds the same ten rows')
assert.equal(rowCells(withLive('retry', { totalMs: 5200 })).length, 10,
  'retrying holds the same ten rows')
// Once the request settles, its row is a completed one and the oldest comes back:
// still ten rows, so the height never changes across the whole cycle.
assert.equal(rowCells(withLive('done', { firstMs: 800, totalMs: 3400 })).length, 10)
assert.equal(rowCells(withLive('summary')).length, 10)
// A short history is not padded: the live row simply joins it, and the title
// counts what is on screen.
const shortHistory = flowView.history.slice(0, 3)
const shortLive = render({ visible: true, phase: 'waiting', firstMs: null, totalMs: 100, stats: flowView.stats, history: shortHistory })
assert.equal(rowCells(shortLive).length, 4)
assert.ok(texts(panelOf(shortLive)).join('').includes('最近 4 次请求'))

// ---- time labels ----------------------------------------------------------
// Inside the window a request reads as its clock (ten coarse ages would all say
// the same thing); older, or on an earlier day, it reads as an age instead.

const realNow = Date.now
const at = (year, month, day, hour, minute, second) => new Date(year, month - 1, day, hour, minute, second).getTime()
const labelFor = (now, requestAt, dictionary) => {
  Date.now = () => now
  const rows = rowCells(render({ visible: true, phase: 'summary', firstMs: null, totalMs: null, stats: null,
    history: [{ firstMs: 800, totalMs: 3400, tokens: null, at: requestAt }] }, dictionary))
  return rows[0][0]
}
try {
  const noon = at(2026, 12, 9, 12, 0, 0)
  assert.equal(labelFor(noon, noon - 5 * 60000), '11:55:00')
  assert.equal(labelFor(noon, noon - 29 * 60000), '11:31:00')
  assert.equal(labelFor(noon, noon - 31 * 60000), '31 分钟前')
  assert.equal(labelFor(noon, noon - 90 * 60000), '1 小时前')
  assert.equal(labelFor(noon, noon - 2 * 3600000), '2 小时前')
  const day = 24 * 3600000
  assert.equal(labelFor(noon, noon - day + 1), '23 小时前')
  assert.equal(labelFor(noon, noon - day), '1 天前')
  assert.equal(labelFor(noon, noon - 26 * 3600000), '1 天前')
  for (const [hours, days] of [[147, 6], [171, 7], [234, 9], [252, 10]]) {
    assert.equal(labelFor(noon, noon - hours * 3600000), `${days} 天前`)
    assert.equal(labelFor(noon, noon - hours * 3600000, runtimeDictionary.en), `${days}d ago`)
  }
  assert.equal(labelFor(noon, noon - 30 * day + 1), '29 天前')
  const local = at(2025, 12, 31, 0, 3, 4)
  assert.equal(labelFor(local + 30 * day, local), '2025-12-31')
  assert.equal(labelFor(noon, local, runtimeDictionary.en), '2025-12-31')
  const retry = render({ visible: true, phase: 'retry', totalMs: 20000, stats: null,
    history: [234, 237].map(hours => ({ firstMs: null, totalMs: 2200, tokens: null, at: noon - hours * 3600000 })) })
  assert.deepEqual(rowCells(retry).map(row => row[0]), ['重试中', '9 天前', '9 天前'])
  const times = collect(panelOf(retry), node => node.type === 'time')
  assert.deepEqual(times.map(node => node.props.title), ['2026-11-29 18:00:00', '2026-11-29 15:00:00'])
  assert.equal(Date.parse(times[0].props.dateTime), noon - 234 * 3600000)
  assert.ok(times[0].props['aria-label'].includes(times[0].props.title))
  // Just after midnight a request from last night is an age, not "23:55" sitting
  // under "00:05" as if the column were unsorted.
  assert.equal(labelFor(at(2026, 12, 10, 0, 10, 0), at(2026, 12, 9, 23, 55, 0)), '15 分钟前')
  assert.equal(labelFor(at(2026, 12, 10, 0, 10, 0), at(2026, 12, 10, 0, 5, 0)), '00:05:00')
} finally {
  Date.now = realNow
}

// The column names appear once, in the heading row of the table, instead of
// riding inside every reading.
const headView = {
  visible: true, phase: 'summary', firstMs: null, totalMs: null, stats: null,
  history: [speedRow(800, 3400, 200)],
}
assert.deepEqual(collect(panelOf(render(headView)), node => node.props?.className === 'request-meter__head')
  .map(head => texts(head)), [['', '', '首字', '总', 'TPS']])

// The heading labels are measured against the values' columns, so heading and
// rows must feed the same tracks: same count, same order, every row.
assert.deepEqual(cellClasses(render(headView)), [
  ['time', 'gap', 'cell', 'cell', 'cell'],
  ['cell time', 'gap', 'cell', 'cell', 'cell'],
])

// ---- output speed ---------------------------------------------------------
// The rate uses the unrounded durations: 208 tokens over (3.4s - 0.8s) = 80 tps.
// Drive the same confidence classification as real rows, including short
// distributed streams. The panel never recalculates TPS from rounded cells.
function speedRow(firstMs, totalMs, tokens) {
  const start = Date.now() - totalMs
  const message = settlement(1, 1, start, firstMs, totalMs, { outputTokens: tokens })
  if (firstMs === null) message.event.data.stream = []
  const session = openSession(makeSource([entry('step/start', start, { turn: 1, step: 1 }), message]), 'speed')
  try { return session.view().history[0] } finally { session.stop() }
}
const speedView = {
  visible: true,
  phase: 'summary',
  firstMs: null,
  totalMs: null,
  history: [
    speedRow(800, 3400, 208),
    speedRow(1000, 3000, 8),
    speedRow(1200, 1300, 45),
    speedRow(900, 901, 400),
    speedRow(900, 1000, 1000),
    speedRow(900, 1000, 999),
    speedRow(800, 3400, null),
    speedRow(3400, 3400, 120),
    speedRow(null, 2000, 120),
  ],
  stats: { count: 9, medianMs: 800 },
}
const speedRows = collect(panelOf(render(speedView)), node => node.props?.className === 'request-meter__row')
assert.deepEqual(rowCells(render(speedView)).map(cells => cells.slice(1)), [
  ['0.8s', '3.4s', '80'],
  ['1.0s', '3.0s', '4.0'],
  ['1.2s', '1.3s', '≈450'],
  ['0.9s', '0.9s', '—'],
  ['0.9s', '1.0s', '—'],
  ['0.9s', '1.0s', '—'],
  ['0.8s', '3.4s', '—'],
  ['3.4s', '3.4s', '—'],
  // No first chunk at all: the column keeps its shape and shows a dash.
  ['—', '2.0s', '—'],
])
// Minute-scale durations stay in the same register: `m` minutes, zero-padded
// seconds (as `1分00秒` was), no CJK — and the rate keeps dividing by the same
// two figures.
assert.deepEqual(rowCells(render({
  visible: true, phase: 'summary', firstMs: null, totalMs: null, stats: null,
  history: [speedRow(60000, 120000, 4800), speedRow(90000, 754000, 453)],
})).map(cells => cells.slice(1)), [
  ['1m00s', '2m00s', '80'],
  ['1m30s', '12m34s', '0.7'],
])
// The unit is named once, in the heading. No cell repeats it: a column of bare
// numbers under `TPS` reads as a column, not as ten copies of the same suffix.
assert.ok(rowCells(render(speedView)).every(cells => cells.every(cell => !/tps/i.test(cell))),
  'cells carry bare numbers; the heading carries the unit')
// The dash is quiet, not alarming: it is a missing measurement, not a failure.
assert.equal(speedRows.filter(row => collect(row, node => node.props?.className?.split(' ').includes('request-meter__unmeasured')).length === 1).length, 6)
assert.equal(collect(speedRows[0], node => node.props?.className?.split(' ').includes('request-meter__unmeasured')).length, 0)

// The row still in flight has no count yet, so it carries no speed segment at
// all rather than a dash that would read as "cannot be measured".
assert.deepEqual(rowCells(render({
  visible: true, phase: 'streaming', firstMs: 800, totalMs: 3400, history: [], stats: null,
})), [['进行中', '0.8s', '3.4s', '']])
// Waiting and retrying name the phase, and keep the elapsed figure in its column.
assert.deepEqual(rowCells(render({
  visible: true, phase: 'waiting', firstMs: null, totalMs: 1400, history: [], stats: null,
})), [['请求中', '—', '1.4s', '']])
assert.deepEqual(rowCells(render({
  visible: true, phase: 'retry', firstMs: null, totalMs: 5200, history: [], stats: null,
})), [['重试中', '—', '5.2s', '']])

// ---- the token count the rate needs ---------------------------------------

const counted = makeSource()
const countedCtx = { ...ctx, sessions: { binding: () => ({ eventSource: counted }) } }
registered.factory(fakeRequire).apply(countedCtx)
const countedReading = registration.options.inject('session-6').hooks.reading
let countedView = countedReading.getSnapshot()
const stopCounted = countedReading.subscribe(() => { countedView = countedReading.getSnapshot() })
countedView = countedReading.getSnapshot()

const countedBase = Date.now()
counted.append(entry('step/start', countedBase, { turn: 1, step: 1 }))
counted.append(entry('assistant/live-chunk', countedBase + 800, {
  attemptId: 'a1', turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: 'x' },
}, 'transient'))
// The usage report trails the last token, so it is the earliest carrier.
counted.append(entry('assistant/live-chunk', countedBase + 3400, {
  attemptId: 'a1', turn: 1, step: 1, chunk: { type: 'usage', usage: { outputTokens: 208 } },
}, 'transient'))
// A step can close without a settlement message; the live usage frame is then
// the only carrier of the count, so it must survive the fold.
counted.append(entry('step/end', countedBase + 3400, { turn: 1, step: 1 }))
assert.equal(countedView.history[0].tokens, 208, 'the live usage chunk carries the count')

// The message event repeats it for a request whose live frames were missed.
counted.append(entry('step/start', countedBase + 10000, { turn: 1, step: 2 }))
counted.append(entry('assistant/live-chunk', countedBase + 10800, {
  attemptId: 'a2', turn: 1, step: 2, chunk: { type: 'text-delta', index: 0, text: 'y' },
}, 'transient'))
counted.settle(settlement(1, 2, countedBase + 10000, 800, 3400, { outputTokens: 104 }), 'a2')
assert.equal(countedView.history[0].tokens, 104, 'the message event repeats the count')
assert.deepEqual(rowCells(render(countedView)).map(row => row[3]), ['40', '—'],
  'closing without a message retains live counts but cannot certify a speed')

// ---- taking over a request already in flight ------------------------------
// A window replayed mid-request carries old timestamps; the reading must not
// restart its elapsed clock from the moment it was taken over.

const takenOver = makeSource([
  entry('step/start', Date.now() - 5000, { turn: 7, step: 1 }),
  entry('assistant/live-chunk', Date.now() - 1000, {
    attemptId: 'a7', turn: 7, step: 1, chunk: { type: 'text-delta', index: 0, text: 'z' },
  }, 'transient'),
])
const takeBinding = { eventSource: takenOver }
const takeCtx = { ...ctx, sessions: { binding: () => takeBinding } }
const takeModule = registered.factory(fakeRequire)
takeModule.apply(takeCtx)
const takeReading = registration.options.inject('session-4').hooks.reading
let takeView = takeReading.getSnapshot()
const stopTake = takeReading.subscribe(() => { takeView = takeReading.getSnapshot() })
takeView = takeReading.getSnapshot()

assert.equal(takeView.phase, 'streaming')
assert.equal(takeView.firstMs, 4000)
assert.ok(takeView.totalMs >= 4800, `elapsed must survive a takeover, saw ${takeView.totalMs}`)
assert.ok(takeView.totalMs >= takeView.firstMs, 'total must not undercut the first chunk')

// A reconnect baseline still reports a first token from the durable compact
// stream when no live frame was ever observed.
const replayNow = Date.now()
const replayed = makeSource([
  entry('step/start', replayNow - 3000, { turn: 9, step: 1 }),
  entry('assistant/message', replayNow - 1000, {
    turn: 9,
    step: 1,
    message: { content: [] },
    stream: [
      { type: 'chunk', time: replayNow - 2800, chunk: { type: 'block-start', index: 0, blockType: 'text' } },
      { type: 'text-chunks', time0: replayNow - 2300, index: 0, dt: [0], texts: ['你', '好'] },
    ],
  }),
])
const replayBinding = { eventSource: replayed }
const replayCtx = { ...ctx, sessions: { binding: () => replayBinding } }
const replayModule = registered.factory(fakeRequire)
replayModule.apply(replayCtx)
const replayReading = registration.options.inject('session-5').hooks.reading
let replayView = replayReading.getSnapshot()
const stopReplay = replayReading.subscribe(() => { replayView = replayReading.getSnapshot() })
replayView = replayReading.getSnapshot()
assert.equal(replayView.firstMs, 700)
assert.equal(replayView.totalMs, 2000)

// ---- the window is the source of truth ------------------------------------
// Everything above records a reading from events as they arrive. These run the
// three ways the Host replays a window at a client that was not watching every
// step — and each one used to erase the list.

/** A completed request's events, reliably shaped like the Host's. */
function requestEvents(turn, step, startAt, totalMs, firstAt, tokens) {
  return [
    entry('step/start', startAt, { turn, step }),
    entry('assistant/message', startAt + totalMs, {
      turn,
      step,
      message: { content: [] },
      stream: [
        { type: 'chunk', time: startAt + firstAt, chunk: { type: 'block-start', index: 0, blockType: 'text' } },
        { type: 'text-chunks', time0: startAt + firstAt, index: 0, dt: [0], texts: ['x'] },
      ],
      usage: { outputTokens: tokens },
    }),
  ]
}

function openSession(source, id) {
  const module = registered.factory(fakeRequire)
  module.apply({ ...ctx, sessions: { binding: () => ({ eventSource: source }) } })
  const reading = registration.options.inject(id).hooks.reading
  let view = reading.getSnapshot()
  const stop = reading.subscribe(() => { view = reading.getSnapshot() })
  // `subscribe` primes synchronously; take the reading it just produced.
  view = reading.getSnapshot()
  return { reading, view: () => view, stop }
}

// Exercise the full signal path, not just the division helper. Premature rounding
// halved the first rate, erased the second and bypassed the TPS cap on the third.
{
  const cases = [
    [849, 951, 10, '≈98'],
    [851, 949, 10, '≈102'],
    [849, 851, 30, '—'],
  ]
  for (const [first, total, tokens, expected] of cases) {
    const start = Date.now() - 60000
    const source = makeSource()
    const session = openSession(source, `precision-${first}-${total}`)
    try {
      const [begin, message] = requestEvents(1, 1, start, total, first, tokens)
      message.event.data.stream[1].texts.push('y')
      message.event.data.stream[1].dt = [total - first]
      source.append(begin)
      source.append(entry('assistant/live-chunk', start + first, {
        turn: 1, step: 1, attemptId: 'a1', chunk: { type: 'text-delta', text: 'x', index: 0 },
      }, 'transient'))
      assert.equal(session.view().firstMs, first)
      source.settle(message)
      assert.equal(session.view().totalMs, total)
      assert.equal(rowCells(render(session.view()))[0][3], expected)
      source.replace([begin, message])
      assert.equal(rowCells(render(session.view()))[0][3], expected)
    } finally { session.stop() }
  }
}

// The label can round up to the next threshold; the colour must not.
for (const [first, colour] of [[9999, GREEN], [10000, AMBER], [19999, AMBER], [20000, RED]]) {
  const entries = requestEvents(1, 1, Date.now() - 60000, first + 1000, first, 100)
  const source = makeSource(entries)
  const session = openSession(source, `band-${first}`)
  try {
    assert.equal(session.view().stats.medianMs, first)
    assert.equal(dotOf(render(session.view())), colour)
    const row = collect(panelOf(render(session.view())), node => node.props?.className === 'request-meter__row')[0]
    assert.equal(collect(row, node => node.props?.style?.color)[0].props.style.color, colour)
    source.replace([])
    source.appendBatch(entries)
    assert.equal(session.view().phase, 'done')
    assert.equal(dotOf(render(session.view())), colour)
  } finally { session.stop() }
}

// A source can coalesce notifications. The last append may only be the end of
// a request whose start arrived in a skipped revision.
{
  const entries = requestEvents(1, 1, Date.now() - 60000, 1234, 432, 20)
  let notify, snapshot = { revision: 0, entries: [] }
  const session = openSession({
    getSnapshot: () => snapshot,
    subscribe(fn) { notify = fn; return () => {} },
  }, 'revision-gap')
  try {
    snapshot = { entries, revision: 2, change: { kind: 'append', entries: entries.slice(1) } }
    notify()
    assert.equal(session.view().history[0].firstMs, 432)
    assert.equal(session.view().history[0].totalMs, 1234)
    notify()
    assert.equal(session.view().history.length, 1)
  } finally { session.stop() }
}

// Source ownership follows the binding, not a fixed number of recently used IDs.
{
  const bindings = new Map()
  registered.factory(fakeRequire).apply({ ...ctx, sessions: { binding: id => bindings.get(id) } })
  const get = id => registration.options.inject(id).hooks.reading
  const original = makeSource()
  bindings.set('open', { eventSource: original })
  const reader = get('open')
  const stop = reader.subscribe(() => {})
  for (let index = 0; index < 40; index++) {
    bindings.set(index, { eventSource: makeSource() })
    get(index)
  }
  assert.equal(get('open'), reader, 'other sessions cannot evict a still-live binding')
  const stopOther = get('open').subscribe(() => {})
  assert.equal(original.listenerCount(), 1)
  stopOther()
  assert.equal(original.listenerCount(), 1)
  stop()
  assert.equal(original.listenerCount(), 0, 'last reader releases the event feed')
  original.appendBatch(requestEvents(1, 1, Date.now() - 60000, 2000, 345, 100))
  const resume = reader.subscribe(() => {})
  assert.equal(reader.getSnapshot().history[0].firstMs, 345, 'resume re-reads the Host window')
  resume()
  bindings.set('open', { eventSource: makeSource() })
  const next = get('open')
  assert.notEqual(next, reader, 'reopening the same id binds a new generation')
  const release = next.subscribe(() => {})
  assert.equal(next.getSnapshot().history.length, 0)
  release()
}

// Host snapshots materialize the whole window on first access to `entries`.
// Appending a delta must leave that getter alone, not just call getSnapshot once.
{
  const base = Date.now() - 6000000
  const entries = Array.from({ length: 2000 }, (_, i) => requestEvents(i, 1, base + i * 2000, 1500, 800, 50)).flat()
  const source = makeSource(entries)
  let windows = 0, notices = 0
  const observed = {
    subscribe: source.subscribe,
    getSnapshot() {
      const current = source.getSnapshot()
      return { change: current.change, get entries() { windows++; return current.entries } }
    },
  }
  const session = openSession(observed, 'long-window')
  const release = session.reading.subscribe(() => { notices++ })
  try {
    const before = session.view()
    for (let i = 0; i < 100; i++) source.append(entry('tool/result', Date.now(), { callId: `c${i}` }))
    assert.equal(windows, 1, 'only initial subscription reads the window')
    assert.equal(notices, 0)
    source.replace(structuredClone(entries))
    assert.equal(windows, 2, 'a replacement replays the full event window')
    assert.equal(session.view(), before, 'equivalent replays preserve referential equality')
    assert.equal(notices, 0)
    const t = Date.now()
    source.appendBatch([...requestEvents(2000, 1, t, 1500, 801, 40), ...requestEvents(2001, 1, t + 2000, 1400, 812, 60)])
    assert.equal(windows, 2, 'mixed request boundaries append incrementally')
    assert.equal(notices, 1)
    assert.equal(session.view().history.length, 10)
    assert.deepEqual(session.view().history.slice(0, 2).map(row => row.firstMs), [812, 801])
    const appended = session.view()
    source.replace(source.getSnapshot().entries)
    assert.equal(session.view(), appended, 'incremental and full folds agree')
    assert.equal(notices, 1)
  } finally { release(); session.stop() }
}

// 1. A rebaseline replaces the window mid-request. The request then finishes and
//    arrives *inside* that replacement, so the append-only path never sees its
//    end. The reading must still know it happened.
{
  const source = makeSource()
  const session = openSession(source, 'session-win-1')
  const t = Date.now() - 10000
  source.append(entry('step/start', t, { turn: 1, step: 1 }))
  assert.equal(session.view().phase, 'waiting')

  // The Host rewrites the whole window — including the step that just finished.
  source.replace(requestEvents(1, 1, t, 5000, 800, 200))
  assert.equal(session.view().history.length, 1, 'a completed request survives a rebaseline')
  assert.equal(session.view().history[0].firstMs, 800)
  assert.equal(session.view().history[0].totalMs, 5000)
  assert.deepEqual(session.view().stats, { count: 1, medianMs: 800 })
  session.stop()
}

// 2. A resumed scope hands back a *new* binding object for the same session. A
//    reading keyed on that identity starts from nothing; one derived from the
//    window reports what actually happened.
{
  const source = makeSource()
  const t = Date.now() - 20000
  source.append(entry('step/start', t, { turn: 2, step: 1 }))
  source.append(entry('assistant/message', t + 4000, {
    turn: 2, step: 1, message: { content: [] }, stream: [], usage: { outputTokens: 50 },
  }))
  const first = openSession(source, 'session-win-2')
  assert.equal(first.view().history.length, 1)
  first.stop()

  // Same window, a fresh binding: a different object, no shared memory.
  const second = openSession(source, 'session-win-3')
  assert.equal(second.view().history.length, 1, 'a resumed scope still sees the request')
  assert.equal(second.view().stats.count, 1)
  second.stop()
}

// 3. Loading an older page prepends entries; the newest ten rows must not change,
//    and the summary follows those rows rather than the journal. While the window
//    is still short the older page joins the sample, which is why the median moves
//    here — once ten rows are on screen it cannot.
{
  const source = makeSource()
  const t = Date.now() - 60000
  source.append(entry('step/start', t + 20000, { turn: 2, step: 1 }))
  source.append(entry('assistant/message', t + 24000, {
    turn: 2, step: 1, message: { content: [] }, stream: [], usage: { outputTokens: 50 },
  }))
  const session = openSession(source, 'session-win-4')
  const newest = session.view().history.map(row => row.totalMs)
  assert.deepEqual(newest, [4000])

  source.prepend(requestEvents(1, 1, t, 3000, 500, 60))
  assert.deepEqual(session.view().history.map(row => row.totalMs), [4000, 3000], 'older rows appear behind')
  assert.equal(session.view().stats.count, 2, 'the summary follows the rows on screen')
  assert.equal(session.view().stats.medianMs, 500, 'a short window takes the older page into the sample')
  session.stop()
}

// 4. Live chunks arrive per token. They must patch the open row without refolding
//    the window, or a fast stream would re-scan every entry thousands of times a
//    second — the window measured out to ~1200 entries in this very session.
{
  const source = makeSource()
  const t = Date.now() - 3000
  source.append(entry('step/start', t, { turn: 3, step: 1 }))
  const session = openSession(source, 'session-win-5')

  const delta = (at) => entry('assistant/live-chunk', at, {
    attemptId: 'a3', turn: 3, step: 1, chunk: { type: 'text-delta', index: 0, text: 'x' },
  }, 'transient')
  const before = source.reads()
  for (let index = 0; index < 20; index += 1) source.append(delta(t + 100 + index))
  // One read per notification and nothing else: no refold for a token flood.
  assert.equal(source.reads() - before, 20, 'a token flood must not refold the window')
  assert.equal(session.view().firstMs, 100, 'the first chunk is the first, not the last')

  // The same append fast path ignores durable events unrelated to the reading.
  const beforeDurable = source.reads()
  const beforeTool = session.view()
  source.append(entry('tool/call', t + 900, { turn: 3, step: 1, callId: 'c1', name: 'x', input: {} }))
  assert.equal(source.reads() - beforeDurable, 1)
  assert.equal(session.view(), beforeTool)
  assert.equal(session.view().firstMs, 100, 'a tool call does not lose the first chunk')
  assert.equal(session.view().phase, 'streaming')
  session.stop()
}

// 5. A retry is one wait, not the backoff before it. The state has to survive the
//    moment the retry starts — that is the moment it used to be cleared, which is
//    why "重试中" only ever showed for the median 0.5s backoff.
{
  const t = Date.now() - 5000
  // Built before subscribing, so no replayed timestamp teaches the clock skew.
  const source = makeSource([entry('step/start', t, { turn: 4, step: 1 })])
  const session = openSession(source, 'session-win-6')
  assert.equal(session.view().phase, 'waiting')

  source.append(entry('llm/retry', Date.now(), {
    retryId: 'r1', turn: 4, step: 1, retry: 1, maxRetries: 5, delayMs: 500,
    failure: { code: 'SERVER' },
  }))
  assert.equal(session.view().phase, 'retry')

  source.append(entry('llm/retry-started', Date.now(), { retryId: 'r1', turn: 4, step: 1, retry: 1 }))
  assert.equal(session.view().phase, 'retry', 'starting the retry is not finishing it')

  await sleep(260)
  // The whole request is ~5s old; the retry is not. The figure counts the wait.
  assert.ok(session.view().totalMs >= 200, `the retry clock must run, saw ${session.view().totalMs}`)
  assert.ok(session.view().totalMs < 1000, `the retry clock must not count the whole request, saw ${session.view().totalMs}`)

  // A second failure joins the same wait instead of restarting its clock.
  const beforeSecond = session.view().totalMs
  source.append(entry('llm/retry', Date.now(), {
    retryId: 'r2', turn: 4, step: 1, retry: 2, maxRetries: 5, delayMs: 500,
  }))
  assert.equal(session.view().phase, 'retry')
  assert.ok(session.view().totalMs >= beforeSecond, 'a chained retry keeps the wait running')

  // A token from the retried attempt ends it, and the first chunk is measured
  // from the request's own start — retries included.
  source.append(entry('assistant/live-chunk', Date.now(), {
    attemptId: 'a4', turn: 4, step: 1, chunk: { type: 'text-delta', index: 0, text: 'x' },
  }, 'transient'))
  assert.equal(session.view().phase, 'streaming')
  assert.ok(session.view().firstMs >= 4000, `the first chunk spans the retries, saw ${session.view().firstMs}`)
  session.stop()
}

// 6. Failed attempts persist their first chunk in `assistant/attempt`. A history
// replay must keep that step's earliest output, not substitute the successful
// retry's later first chunk, and an attempt must never close the request row.
{
  const t = Date.now() - 20000
  const attempt = (turn, step, firstAt, endedAt) => entry('assistant/attempt', t + endedAt, {
    turn, step, attemptId: `failed-${turn}-${step}-${endedAt}`,
    stream: settlement(turn, step, t, firstAt, endedAt).event.data.stream,
  })
  const entries = [
    entry('step/start', t, { turn: 5, step: 1 }),
    attempt(6, 1, 100, 200),
    attempt(5, 2, 200, 300),
    entry('assistant/attempt', t + 400, { turn: 5, step: 1, stream: [] }),
    attempt(5, 1, 800, 1500),
    entry('llm/retry', t + 1501, { turn: 5, step: 1 }),
    attempt(5, 1, 2000, 2500),
    settlement(5, 1, t, 3000, 5000, { outputTokens: 200 }),
    // Late evidence for an already closed row must not change its first chunk.
    attempt(5, 1, 100, 5100),
    entry('step/end', t + 5200, { turn: 5, step: 1 }),
  ]
  const source = makeSource(entries)
  const session = openSession(source, 'session-attempt-history')
  try {
    const expected = [{ firstMs: 800, totalMs: 5000, tokens: 200, at: t + 5000,
      retries: 3, outcome: 'success', errorKind: null, speed: { kind: 'unavailable', reason: 'retry', rate: null } }]
    assert.deepEqual(session.view().history, expected, 'failed-attempt output survives a history replay')
    assert.deepEqual(session.view().stats, { count: 1, medianMs: 800 }, 'attempts are not extra requests')
    assert.deepEqual(rowCells(render(session.view()))[0].slice(1), ['0.8s', '5.0s', '—'])
    source.replace(entries)
    assert.deepEqual(session.view().history, expected, 'rebaseline keeps the original first chunk')
    assert.deepEqual(session.view().stats, { count: 1, medianMs: 800 })
  } finally {
    session.stop()
  }
}

// 7. Settling a failed live attempt removes its transient frames. Its durable
// stream must restore the first chunk without ending a retry that is still
// waiting; only a genuinely new live token ends that wait.
{
  const t = Date.now() - 10000
  const source = makeSource([entry('step/start', t, { turn: 6, step: 1 })])
  const session = openSession(source, 'session-attempt-live')
  try {
    source.append(entry('assistant/live-chunk', t + 800, {
      attemptId: 'a6-failed', turn: 6, step: 1,
      chunk: { type: 'text-delta', index: 0, text: 'x' },
    }, 'transient'))
    assert.equal(session.view().firstMs, 800)

    const failed = entry('assistant/attempt', t + 1500, {
      turn: 6, step: 1, attemptId: 'a6-failed',
      stream: settlement(6, 1, t, 800, 1500).event.data.stream,
    })
    source.settle(failed, 'a6-failed')
    assert.equal(source.getSnapshot().entries.some(item => item.type === 'transient'), false)
    assert.equal(session.view().firstMs, 800, 'settlement does not erase the first chunk')
    assert.equal(session.view().phase, 'streaming', 'an attempt does not finish the request')
    assert.equal(session.view().history.length, 0)

    const retryAt = Date.now()
    source.append(entry('llm/retry', retryAt, { turn: 6, step: 1 }))
    source.append(entry('llm/retry-started', retryAt + 1, { turn: 6, step: 1 }))
    assert.equal(session.view().phase, 'retry')
    source.replace(source.getSnapshot().entries)
    assert.equal(session.view().phase, 'retry', 'restoring an old first chunk does not end retry')
    assert.equal(session.view().firstMs, 800)

    // A later failed attempt can carry its own output, but it cannot overwrite
    // the first or clear the ongoing retry just by replaying durable evidence.
    source.settle(entry('assistant/attempt', retryAt + 100, {
      turn: 6, step: 1, attemptId: 'a6-failed-again',
      stream: settlement(6, 1, t, retryAt + 50 - t, retryAt + 100 - t).event.data.stream,
    }), 'a6-failed-again')
    assert.equal(session.view().phase, 'retry')
    assert.equal(session.view().firstMs, 800)

    source.append(entry('assistant/live-chunk', retryAt + 200, {
      attemptId: 'a6-success', turn: 6, step: 1,
      chunk: { type: 'text-delta', index: 0, text: 'y' },
    }, 'transient'))
    assert.equal(session.view().phase, 'streaming')
    assert.equal(session.view().firstMs, 800, 'a new attempt does not overwrite the step first chunk')
    source.settle(settlement(6, 1, t, retryAt + 200 - t, retryAt + 1000 - t, { outputTokens: 200 }), 'a6-success')
    assert.equal(session.view().phase, 'done')
    assert.equal(session.view().history.length, 1)
    assert.equal(session.view().history[0].firstMs, 800)
  } finally {
    session.stop()
  }
}

// 8. A failed attempt with no non-empty output must leave the first chunk
// unmeasured, including when that step subsequently ends without a message.
{
  const t = Date.now() - 20000
  const source = makeSource([
    entry('step/start', t, { turn: 7, step: 1 }),
    entry('assistant/attempt', t + 1000, {
      turn: 7, step: 1,
      stream: [{ type: 'text-chunks', time0: t + 500, index: 0, dt: [], texts: [''] }],
    }),
    entry('step/end', t + 2000, { turn: 7, step: 1 }),
  ])
  const session = openSession(source, 'session-attempt-empty')
  try {
    assert.equal(session.view().history[0].firstMs, null)
    assert.deepEqual(session.view().stats, { count: 1, medianMs: null })
  } finally {
    session.stop()
  }
}

// 9. The summary is the ten rows on screen, not the session behind them. A run of
//    fast requests older than the window used to drag the pill down to 3.8s while
//    the dialog listed readings between 12s and 38s, and nobody could reconcile
//    the two figures by eye.
{
  // Built before subscribing: a replayed window must not be read as "now", or the
  // hold would keep the reading in `done` and hide the summary under test.
  const base = Date.now() - 5000000
  const entries = []
  const request = (turn, firstMs, totalMs) => {
    entries.push(...requestEvents(turn, 1, base + turn * 30000, totalMs, firstMs, 100))
  }
  // Twenty-one fast requests behind the window, then the ten the screenshot
  // listed: 12s to 38s, with 22s and 23s in the middle of the sample.
  for (let index = 0; index < 21; index += 1) request(100 + index, 3800, 9000)
  const slow = [12000, 15000, 16000, 21000, 22000, 23000, 25000, 26000, 30000, 38000]
  slow.forEach((firstMs, index) => request(121 + index, firstMs, firstMs + 6000))

  const source = makeSource(entries)
  const session = openSession(source, 'session-window-median')
  try {
    const view = session.view()
    assert.equal(view.history.length, 10)
    assert.deepEqual(view.history.map(row => row.firstMs), [...slow].reverse(), 'newest row first')
    assert.equal(view.stats.count, 10, 'the summary covers exactly the rows on screen')
    assert.equal(view.stats.medianMs, 22500, 'the older fast requests are outside the sample')
    assert.equal(copy(view), '中位首字 23秒')
    assert.equal(tooltipOf(view), '最近 10 次请求，中位首字 23秒 · 已结束：首字 10/10 · 可靠测速 0/10')

    // Loading earlier history cannot move it: a full window already is the sample.
    for (let index = 0; index < 5; index += 1) {
      source.prepend(requestEvents(1 + index, 1, base - (index + 1) * 30000, 9000, 3800, 100))
    }
    assert.equal(session.view().phase, 'summary', 'an older page does not reopen the reading')
    assert.equal(session.view().stats.medianMs, 22500, 'an older page leaves the window alone')
    assert.equal(session.view().stats.count, 10)
  } finally {
    session.stop()
  }
}

// 10. A row whose first chunk was never measured is a missing sample, not a fast
//     one: dropped from the median rather than counted as zero.
{
  const t = Date.now() - 180000
  const completed = (turn, firstMs) => {
    const start = t + turn * 10000
    if (firstMs !== null) return requestEvents(turn, 1, start, 7000, firstMs, 100)
    return [
      entry('step/start', start, { turn, step: 1 }),
      entry('assistant/message', start + 5000, {
        turn, step: 1, message: { content: [] }, stream: [], usage: { outputTokens: 10 },
      }),
    ]
  }
  const source = makeSource([...completed(1, 800), ...completed(2, null), ...completed(3, 1200)])
  const session = openSession(source, 'session-window-dash')
  try {
    const view = session.view()
    assert.deepEqual(view.history.map(row => row.firstMs), [1200, null, 800], 'the dash keeps its slot')
    assert.equal(view.stats.count, 3)
    assert.equal(view.stats.medianMs, 1000, 'a dash is skipped, so 800 and 1200 still split the median')
  } finally {
    session.stop()
  }
}

// ---- both locales, including accessible names and the recent panel --------
{
  const base = { visible: true, firstMs: null, totalMs: null, stats: null, history: [] }
  const summary = { ...base, phase: 'summary', stats: { count: 10, medianMs: 1100 } }
  const now = Date.now()
  for (const language of ['zh', 'en']) {
    const dictionary = runtimeDictionary[language]
    const name = (value) => pillOf(render(value, dictionary)).props['aria-label']
    const second = dictionary.unitSecond
    assert.equal(name({ ...base, phase: 'waiting', totalMs: 1200 }), `${dictionary.waiting} 1.2${second}`)
    assert.equal(name({ ...base, phase: 'retry', totalMs: 5200 }), `${dictionary.retry} 5.2${second}`)
    assert.equal(name({ ...base, phase: 'streaming', firstMs: 800, totalMs: 3400 }),
      `${dictionary.first} 0.8${second} · ${dictionary.total} 3.4${second}`)
    assert.equal(name({ ...base, phase: 'done', totalMs: 5000 }), `${dictionary.total} 5.0${second}`)
    assert.equal(name(summary), `${dictionary.median} 1.1${second}`)
    const empty = render(summary, dictionary)
    assert.equal(textOf(collect(empty, node => node.props?.className === 'request-meter__empty')[0]), dictionary.panelEmpty)
    assert.ok(collect(empty, node => node.props?.label === dictionary.hintSummary.replace('{count}', '10').replace('{value}', `1.1${second}`)).length > 0)
    const populated = render({ ...summary, history: [
      { ...speedRow(800, 5000, 200), at: now - 45 * 60000 },
      { firstMs: null, totalMs: 2000, tokens: null, at: now - 2 * 3600000 },
    ] }, dictionary)
    assert.equal(panelOf(populated).props['aria-label'], dictionary.panelTitle.replace('{count}', '2'))
    assert.deepEqual(rowCells(populated)[0], [dictionary.minutesAgo.replace('{count}', '45'), '0.8s', '5.0s', '48'])
    assert.deepEqual(rowCells(populated)[1], [dictionary.hoursAgo.replace('{count}', '2'), '—', '2.0s', '—'])
    assert.equal(collect(populated, node => node.props?.className === 'request-meter__hint')[0].props['aria-label'], dictionary.tpsHint)
    assert.deepEqual(collect(populated, node => node.props?.className === 'request-meter__head').map(head => texts(head)),
      [['', '', dictionary.first, dictionary.total, dictionary.tpsHead]])
    for (const [phase, label] of [['waiting', dictionary.waiting], ['retry', dictionary.retry], ['streaming', dictionary.live]]) {
      const live = render({ ...base, phase, firstMs: phase === 'streaming' ? 800 : null, totalMs: 3400 }, dictionary)
      assert.equal(rowCells(live)[0][0], label, `${language} translates the ${phase} panel row`)
    }
    assert.ok(!/\{\w+\}/.test(textOf(populated)), `${language} leaves no unfilled placeholders`)
  }
}

// ---- stage visibility, outcome details, speed confidence and sample counts ----
{
  const completed = { at: Date.now(), firstMs: 500, totalMs: 1500, tokens: 80, outcome: 'success',
    retries: 0, errorKind: null, speed: { kind: 'valid', rate: 80, reason: null } }
  const missing = reason => ({ kind: 'unavailable', rate: null, reason })
  const base = { visible: true, firstMs: null, totalMs: null, stats: { count: 10, medianMs: 500 },
    history: Array(10).fill(completed) }
  assert.equal(dotOf(render({ ...base, phase: 'retry', totalMs: 1000, waitMs: 22000 })), RED)
  assert.equal(dotOf(render({ ...base, phase: 'retry', totalMs: 22000, firstMs: 500 })), GREEN)
  const samplesOf = ui => textOf(collect(panelOf(ui), node => node.props?.className === 'request-meter__samples')[0])
  const details = ui => collect(panelOf(ui), node => node.props?.key === 'speed')
  for (const language of ['zh', 'en']) {
    const dict = runtimeDictionary[language]
    const counts = (count, first, valid) => dict.samples.replaceAll('{count}', count).replace('{first}', first).replace('{valid}', valid)
    for (const phase of ['tools', 'compaction', 'processing']) {
      const noStart = render({ ...base, phase }, dict)
      assert.equal(pillOf(noStart).props['aria-label'], dict[phase])
      const active = render({ ...base, phase, totalMs: 22200 }, dict)
      assert.ok(pillOf(active).props['aria-label'].includes(`22${dict.unitSecond}`))
      assert.ok(textOf(panelOf(active)).includes(pillOf(active).props['aria-label']), 'full stage duration survives a narrow pill')
      const noRows = render({ ...base, phase, history: [], stats: null }, dict)
      assert.equal(panelOf(noRows).props['aria-label'], dict.panelNoRows)
      assert.ok(textOf(panelOf(noRows)).includes(dict[phase]))
      assert.equal(dotOf(active), IDLE, 'tools and compaction are not latency samples')
      assert.equal(rowCells(active).length, 10)
      assert.equal(samplesOf(active), counts(10, 10, 10), 'non-model stages never displace historical rows')
    }
    const live = render({ ...base, phase: 'streaming', firstMs: 200, totalMs: 900 }, dict)
    assert.equal(samplesOf(live), counts(9, 9, 9), 'an active request is not a tenth completed sample')
    const history = [completed,
      { ...completed, speed: { kind: 'uncertain', rate: 82.3, reason: 'short' } },
      { ...completed, retries: 2, errorKind: 'network', speed: missing('retry') },
      { ...completed, firstMs: null, outcome: 'failed', errorKind: 'timeout', speed: missing('incomplete') },
      { ...completed, firstMs: null, outcome: 'cancelled', speed: missing('incomplete') },
      { ...completed, outcome: 'interrupted', speed: missing('incomplete') },
    ]
    const view = render({ ...base, phase: 'summary', history, stats: { count: 6, medianMs: 500 } }, dict)
    assert.equal(samplesOf(view), counts(6, 4, 1))
    assert.ok(view.kids[1].kids[0].props.label.includes(counts(6, 4, 1)))
    assert.deepEqual(rowCells(view).map(cells => cells[3]), ['80', '≈82', '—', '—', '—', '—'])
    const titles = collect(panelOf(view), node => node.type === 'time').map(node => node.props.title)
    assert.ok(titles[2].includes(dict.retries.replace('{count}', '2')) && !titles[2].includes(dict.failed))
    assert.ok(titles[3].includes(dict.timeout) && titles[3].includes(dict.failed))
    assert.ok(titles[4].includes(dict.cancelled) && titles[5].includes(dict.interrupted))
    assert.equal(details(view)[1].props.title, dict.short)
    assert.equal(details(view)[2].props.title, dict.speedRetry)
    for (const { props } of details(view).slice(1)) {
      assert.ok(props['aria-label'].includes(props.title))
      assert.equal(props.tabIndex, undefined)
    }
    const sensitive = 'https://example.invalid/private'
    const unavailable = render({ ...base, phase: 'unmeasured', stats: { count: 1, medianMs: null },
      history: [{ ...history[3], errorKind: sensitive, speed: missing(sensitive) }] }, dict)
    assert.equal(pillOf(unavailable).props['aria-label'], dict.unmeasured)
    assert.equal(pillOf(unavailable).props.tabIndex, 0)
    assert.equal(samplesOf(unavailable), counts(1, 0, 0))
    assert.equal(rowCells(unavailable).length, 1)
    assert.ok(!JSON.stringify(unavailable).includes(sensitive), 'unknown reasons stay out of labels and titles')
  }
}

// ---- the dialog's width contract -----------------------------------------
// The list is one shared grid, so a single long row widens the columns for every
// row and can push the speed column past the card edge. Measured: a minute-scale
// duration needs ~55px more than the everyday shape leaves, overflowing by 19px.
// The width must therefore yield to its content instead of being pinned — this
// guards the one line that decides it (a layout claim a rendered test cannot make
// here).
const panelCss = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  .slice(String(readFileSync(new URL('../client.js', import.meta.url), 'utf8')).indexOf('.request-meter__panel {'))
const panelBlock = panelCss.slice(0, panelCss.indexOf('}'))
assert.match(panelBlock, /width: max-content/, 'the dialog grows to fit a long row')
assert.match(panelBlock, /min-width: min\(24em,/, 'the everyday shape stays 24em')
assert.match(panelBlock, /max-width: min\(32em,/, 'and growth stops before it becomes a banner')
assert.ok(!/^\s*width: min\(/m.test(panelBlock), 'a pinned width is what clipped the column')

stopReplay()
stopTake()
stopCounted()
stopFlow()
unsubscribe()
console.log('request-meter reading: all checks passed')
