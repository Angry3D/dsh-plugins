/** Offline lifecycle and settings checks, not a browser or visual-layout test. */
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const code = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const DOCK = 'conversation.composer.dock'
const HEADER = 'conversation.session.header.utilities'
const PAGE = 'plugins.bundle.config'
globalThis.document = { body: {}, addEventListener() {}, removeEventListener() {} }

function reference(initial) {
  let value = initial
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    publish(next) { value = next; for (const listener of [...listeners]) listener() },
    count: () => listeners.size,
  }
}

function runtime({ initial, settings = true, declared = [DOCK, HEADER, PAGE] } = {}) {
  const position = reference(initial)
  const declarations = new Set(declared)
  const active = new Map()
  const waits = new Set()
  const cleanups = []
  const calls = []
  let dictionary
  let definition
  let hooks
  let stateIndex = 0
  let refIndex = 0
  let maximum = 0
  let snapshot = { status: 'ready', writable: true, revision: 1, value: { position: initial ?? 'composer' } }
  const formListeners = new Set()
  const form = {
    getSnapshot: () => snapshot,
    subscribe(listener) { formListeners.add(listener); return () => { formListeners.delete(listener) } },
    publish(patch) { snapshot = { ...snapshot, ...patch }; for (const listener of [...formListeners]) listener() },
    async mutate(ops, revision) {
      calls.push({ ops, revision })
      if (revision !== snapshot.revision) return false
      const value = ops[0].value
      form.publish({ revision: snapshot.revision + 1, value: { position: value } })
      position.publish(value)
      return true
    },
  }
  const eventSource = {
    getSnapshot: () => ({ entries: [], hasMore: false, revision: 0, change: { kind: 'replace', entries: [] } }),
    subscribe: () => () => {},
  }
  const binding = { eventSource }
  const react = {
    createElement: (type, props, ...kids) => ({ type, props, kids }),
    Fragment: 'fragment', memo: component => component,
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    useEffect() {}, useId: () => 'position-control',
    useState(initial) {
      const index = stateIndex++
      if (!(index in hooks.states)) hooks.states[index] = initial
      return [hooks.states[index], value => {
        hooks.states[index] = typeof value === 'function' ? value(hooks.states[index]) : value
      }]
    },
    useRef(initial) {
      const index = refIndex++
      return hooks.refs[index] ??= { current: initial }
    },
  }
  const window = {
    innerWidth: 1000, innerHeight: 800,
    __ModuleLoader__: { load(value) { definition = value } },
  }
  new Function('window', code)(window)
  const ctx = {
    effect(callback, label) {
      if (label === 'request-meter: styles') return () => {}
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return cleanup
    },
    inject(_services, callback) { if (settings) callback(ctx) },
    configForms: { get(id) { assert.equal(id, 'request-meter'); return form } },
    locale: { register(namespace, value) { assert.equal(namespace, 'request-meter'); dictionary = value.zh; return () => {} } },
    sessions: { binding: () => binding },
    slots: {
      register(options, component) {
        assert.ok(!active.has(options.name), 'only one request-meter registration per slot')
        active.set(options.name, { options, component })
        const meters = [DOCK, HEADER].filter(name => active.has(name)).length
        maximum = Math.max(maximum, meters)
        assert.ok(meters <= 1, 'never register both meter locations')
        return () => { active.delete(options.name) }
      },
      inject(name, callback) {
        const wait = { name, callback, dispose: undefined }
        if (declarations.has(name)) wait.dispose = callback()
        waits.add(wait)
        const cancel = () => { wait.dispose?.(); waits.delete(wait) }
        cleanups.push(cancel)
        return cancel
      },
    },
  }
  const module = definition.factory(name => {
    if (name === 'react') return react
    if (name === 'react-dom') return { createPortal: node => node }
    throw new Error(`Unexpected import: ${name}`)
  })
  module.apply(ctx, { position })
  return {
    position, active, waits, calls, form, maximum: () => maximum,
    declare(name) {
      declarations.add(name)
      for (const wait of waits) if (wait.name === name && wait.dispose === undefined) wait.dispose = wait.callback()
    },
    render(component, props = {}, state = { states: [], refs: [] }) {
      hooks = state; stateIndex = refIndex = 0
      return component({ ...props, t: key => dictionary[key] })
    },
    dispose() { for (const cleanup of cleanups.reverse()) cleanup() },
  }
}

function nodes(node, predicate, result = []) {
  if (node === null || node === undefined || typeof node !== 'object') return result
  if (Array.isArray(node)) { for (const child of node) nodes(child, predicate, result); return result }
  if (predicate(node)) result.push(node)
  for (const child of node.kids) nodes(child, predicate, result)
  return result
}
const settle = () => new Promise(resolve => setImmediate(resolve))
const idle = { visible: false, phase: 'idle', firstMs: null, totalMs: null, stats: null, history: [] }

// Defaults preserve the old layout. A config change only moves the registration, not its data source.
const basic = runtime()
assert.ok(basic.active.has(DOCK))
assert.equal(basic.active.get(PAGE).options.key, '@relaxcoder/dsh-request-meter')
const originalSource = basic.active.get(DOCK).options.inject('session-1').hooks.reading
for (let index = 0; index < 20; index++) {
  const value = index % 2 === 0 ? 'header' : 'composer'
  basic.position.publish(value)
  const name = value === 'header' ? HEADER : DOCK
  assert.equal(basic.active.get(name).options.inject('session-1').hooks.reading, originalSource)
  assert.equal(basic.active.has(value === 'header' ? DOCK : HEADER), false)
}
assert.equal(basic.maximum(), 1)
const before = basic.active.get(DOCK)
basic.position.publish('composer')
assert.equal(basic.active.get(DOCK), before, 'identical config does not remount')
basic.dispose()
assert.equal(basic.active.size, 0)
assert.equal(basic.waits.size, 0)
assert.equal(basic.position.count(), 0)

// A missing selected slot does not secretly fall back, and the old wait cannot revive later.
const delayed = runtime({ initial: 'header', declared: [DOCK, PAGE] })
assert.equal(delayed.active.has(DOCK), false)
assert.equal(delayed.active.has(HEADER), false)
delayed.position.publish('composer')
delayed.declare(HEADER)
assert.equal(delayed.active.has(HEADER), false)
assert.equal(delayed.active.has(DOCK), true)
delayed.dispose()

const header = runtime({ initial: 'header' })
const meter = header.active.get(HEADER)
const props = meter.options.inject('session-1')
assert.equal(meter.options.order, -20)
assert.equal(header.render(meter.component, { ...props, useReading: () => idle }), null)
for (const phase of ['waiting', 'retry', 'streaming', 'summary']) {
  const reading = { ...idle, visible: true, phase, firstMs: 800, totalMs: 1800, stats: { count: 1, medianMs: 800 } }
  const element = header.render(meter.component, { ...props, useReading: () => reading })
  assert.equal(element.kids[0], null, 'header has no balancing spacer')
  assert.equal(element.kids[1].props.style.order, undefined)
  assert.equal(element.kids[1].props['data-request-meter-position'], 'header')
  assert.equal(nodes(element, node => node.type === 'button').length, 1)
}

// Geometry uses the owned anchor only. Header opens down, dock up; constrain height and horizontal overflow.
const geometryState = { states: [], refs: [{ current: { getBoundingClientRect: () => ({ top: 20, bottom: 44, right: 400 }) } }] }
let geometry = header.render(meter.component, { ...props, useReading: () => ({ ...idle, visible: true, phase: 'waiting', totalMs: 100 }) }, geometryState)
nodes(geometry, node => node.type === 'button')[0].props.onClick()
assert.equal(geometryState.states[1].top, 52)
assert.equal(geometryState.states[1].bottom, null)
assert.ok(geometryState.states[1].maxHeight > 0)
assert.equal(geometryState.states[1].right, 600)
header.position.publish('composer')
const dockMeter = header.active.get(DOCK)
const dockState = { states: [], refs: [{ current: { getBoundingClientRect: () => ({ top: 720, bottom: 744, right: 950 }) } }] }
geometry = header.render(dockMeter.component, { ...dockMeter.options.inject('session-1'), useReading: () => ({ ...idle, visible: true, phase: 'waiting', totalMs: 100 }) }, dockState)
nodes(geometry, node => node.type === 'button')[0].props.onClick()
assert.equal(dockState.states[1].top, null)
assert.equal(dockState.states[1].bottom, 88)
header.dispose()

// Staged page and the panel's one-press switch share the form and revision fence.
const editor = runtime()
const page = editor.active.get(PAGE)
const editorProps = page.options.inject()
const pageState = { states: [], refs: [] }
let pageTree = editor.render(page.component, editorProps, pageState)
nodes(pageTree, node => node.type === 'input' && node.props.value === 'header')[0].props.onChange()
assert.equal(editor.calls.length, 0, 'selection is a draft until Save')
pageTree = editor.render(page.component, editorProps, pageState)
pageTree.props.onSubmit({ preventDefault() {} })
await settle()
assert.deepEqual(editor.calls[0], { ops: [{ op: 'set', path: ['position'], value: 'header' }], revision: 1 })
assert.ok(editor.active.has(HEADER))

// The switch is one press in the dialog header: no select, no Save, and it offers
// the position the pill is NOT in. The list keeps the height a labelled row cost.
const anchorRect = { current: { getBoundingClientRect: () => ({ top: 720, bottom: 744, right: 950 }) } }
const waiting = { ...idle, visible: true, phase: 'waiting', totalMs: 100 }
const openPanel = (name, state) => {
  const entry = editor.active.get(name)
  const props = { ...entry.options.inject('session-1'), useReading: () => waiting }
  const draw = () => editor.render(entry.component, props, state)
  nodes(draw(), node => node.type === 'button')[0].props.onClick()
  return draw
}
const switchOf = tree => nodes(tree, node => node.props?.['data-request-meter-toggle'])[0]

const switchState = { states: [], refs: [anchorRect] }
let draw = openPanel(HEADER, switchState)
let tree = draw()
assert.equal(nodes(tree, node => node.type === 'select').length, 0, 'no select in the dialog')
assert.equal(switchOf(tree).props['data-request-meter-toggle'], 'composer', 'the header switch offers the composer')
assert.equal(switchOf(tree).props['aria-label'], '移到输入框下方')
assert.equal(switchOf(tree).kids[0].props.up, false, 'at the header the arrow points down, out of it')
switchOf(tree).props.onClick()
switchOf(tree).props.onClick()
await settle()
assert.equal(editor.calls.length, 2, 'busy guard suppresses a duplicate press')
assert.deepEqual(editor.calls[1], { ops: [{ op: 'set', path: ['position'], value: 'composer' }], revision: 2 })
assert.ok(editor.active.has(DOCK))

// The same glyph tells the other truth from the composer: the arrow points up.
draw = openPanel(DOCK, { states: [], refs: [anchorRect] })
tree = draw()
assert.equal(switchOf(tree).props['data-request-meter-toggle'], 'header')
assert.equal(switchOf(tree).kids[0].props.up, true, 'below the composer the arrow points up, into the header')

// A stale draft is not silently overwritten and refusal retains the accepted location.
const staleState = { states: [], refs: [] }
pageTree = editor.render(page.component, editorProps, staleState)
nodes(pageTree, node => node.type === 'input' && node.props.value === 'header')[0].props.onChange()
const oldRevision = editor.form.getSnapshot().revision
editor.form.publish({ revision: oldRevision + 1 })
pageTree = editor.render(page.component, editorProps, staleState)
pageTree.props.onSubmit({ preventDefault() {} })
await settle()
assert.equal(editor.calls.at(-1).revision, oldRevision)
assert.ok(editor.active.has(DOCK))
pageTree = editor.render(page.component, editorProps, staleState)
assert.equal(nodes(pageTree, node => node.props?.role === 'alert').length, 1)

// A refused switch explains itself under the rule and leaves the pill where it is.
editor.form.mutate = async () => { throw new Error('Connection lost') }
const failedState = { states: [], refs: [anchorRect] }
draw = openPanel(DOCK, failedState)
switchOf(draw()).props.onClick()
await settle()
tree = draw()
assert.match(nodes(tree, node => node.props?.role === 'alert')[0].kids[0], /Connection lost/)
assert.ok(editor.active.has(DOCK))

// Loading, read-only and unavailable configurations disable the switch instead of
// guessing; it still says which position it would move to.
for (const patch of [{ writable: false }, { status: 'loading' }, { status: 'unavailable' }]) {
  editor.form.publish(patch)
  draw = openPanel(DOCK, { states: [], refs: [anchorRect] })
  assert.equal(switchOf(draw()).props.disabled, true)
}
editor.dispose()
const withoutSettings = runtime({ settings: false })
assert.ok(withoutSettings.active.has(DOCK), 'metrics do not depend on the settings provider')
assert.equal(withoutSettings.active.has(PAGE), false)
withoutSettings.dispose()
console.log('request-meter position: all checks passed')
