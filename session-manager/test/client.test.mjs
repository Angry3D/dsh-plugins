import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFile } from 'node:fs/promises'

const original = await readFile(new URL('../client.js', import.meta.url), 'utf8')
// Expose private callbacks in memory only. Production source/exports stay intact.
const dictionaryMarker = '    const COPY_KEYS = Object.keys(DICTIONARY.en)'
const pageMarker = '      /** Re-read the Host catalog and Workspace rows after a mutation. */'
const confirmMarker = '    function openConfirm(options) {'
for (const marker of [dictionaryMarker, pageMarker, confirmMarker]) assert.equal(original.split(marker).length, 2)
const source = original
  .replace(dictionaryMarker, `    globalThis.__test = { DICTIONARY, decodeDeletion, deletionNotice, deletionFailure, PurgeMenuItem, SessionManagerSection };\n${dictionaryMarker}`)
  .replace(pageMarker, `      globalThis.__page = { deleteOne, batchDelete }; return null;\n${pageMarker}`)
  .replace(confirmMarker, `${confirmMarker}\n      globalThis.__confirmation = options;`)

const complete = id => ({ status: 200, body: { ok: true, deleted: [id], failed: [] } })
function harness({ language = 'en', responses = [], selected = ['root'], ids = ['root'] } = {}) {
  let definition, cursor = 0, responseIndex = 0, refreshed = 0
  const states = []
  const React = {
    Component: class {}, memo: value => value,
    createElement: (type, props, ...children) => ({ type, props, children }),
    useMemo: fn => fn(), useRef: value => ({ current: value }),
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    useState(initial) {
      const index = cursor++
      states[index] = index === 3 ? new Set(selected) : typeof initial === 'function' ? initial() : initial
      return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value }]
    },
    useEffect() {}, useLayoutEffect() {},
  }
  const context = {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
    setTimeout(fn) { queueMicrotask(fn); return 0 }, clearTimeout() {},
    async fetch() {
      const outcome = responses[responseIndex++]
      if (outcome instanceof Error) throw outcome
      if (outcome === undefined) throw new Error('fixture response missing')
      return new Response(outcome.raw ?? JSON.stringify(outcome.body), { status: outcome.status, headers: { 'content-type': 'application/json' } })
    },
  }
  vm.runInNewContext(source, context, { filename: 'session-manager/client.js' })
  definition.factory(id => {
    if (id === 'react') return React
    if (id === 'react-dom') return { createPortal() {} }
    throw new Error('optional UI module absent')
  })
  const api = context.__test
  const copy = api.DICTIONARY[language]
  const t = key => copy[key]
  const sessions = {
    list: { subscribe() {}, getSnapshot: () => ({ ids, byId: Object.fromEntries(ids.map(id => [id, { title: id, displayTitle: id }])) }) },
    async refresh() { refreshed += 1 },
  }
  const workspaces = { list: { subscribe() {}, getSnapshot: () => ({ items: [], archivedSessionIds: ids }) } }
  return {
    api, copy, context, states, get refreshed() { return refreshed },
    menu() {
      const element = api.PurgeMenuItem({ sessionId: 'root', displayTitle: 'Root', t, useWorkspaces: () => true, useMenuOpenState: () => [true, () => {}], refresh: () => sessions.refresh() })
      element.props.onClick()
      return context.__confirmation.onConfirm
    },
    page() { cursor = 0; api.SessionManagerSection({ sessions, workspaces, t }); return context.__page },
  }
}

test('runtime dictionaries have matching keys and interpolation placeholders', () => {
  const { api } = harness()
  const { zh, en } = api.DICTIONARY
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  const slots = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
  for (const key of Object.keys(en)) assert.deepEqual(slots(zh[key]), slots(en[key]), key)
})

test('decoder refuses HTTP errors, invalid JSON, malformed arrays, and incomplete success claims', () => {
  const { api, copy } = harness()
  for (const outcome of [
    { status: 500, body: { ok: false, code: 'list-failed', message: 'listing unavailable' } },
    { status: 200 },
    { status: 200, body: { ok: true, deleted: ['root'], failed: {} } },
    { status: 200, body: { ok: true, deleted: ['child'], failed: [] } },
    { status: 200, body: { ok: false, deleted: ['root'], failed: [] } },
  ]) {
    const result = api.decodeDeletion(outcome, ['root'])
    assert.notEqual(api.deletionFailure(result, copy), null)
    assert.ok(result.failed.length > 0)
  }
})

test('partial failures are reported even with legacy ok:true and HTTP 200', () => {
  for (const language of ['zh', 'en']) {
    const { api, copy } = harness({ language })
    const result = api.decodeDeletion({ status: 200, body: { ok: true, deleted: ['root'], failed: [{ sessionId: 'child', message: 'permission denied' }] } }, ['root'])
    const message = api.deletionFailure(result, copy)
    assert.match(message, /child/)
    assert.match(message, /permission denied/)
    assert.ok(message.includes(api.deletionNotice(result, copy)))
  }
})

test('known refusals and interrupted work use translated explanations', () => {
  for (const language of ['zh', 'en']) {
    const { api, copy } = harness({ language })
    for (const [code, expected] of [
      ['in-use', copy.inUse], ['not-archived', copy.notArchived], ['interrupted', copy.notFinished],
      ['detach-failed', copy.retirementFailed], ['retirement-failed', copy.retirementFailed], ['detach-unavailable', copy.detachUnavailable],
    ]) {
      const result = api.decodeDeletion({ status: 409, body: { ok: false, deleted: [], failed: [{ sessionId: 'root', code }] } }, ['root'])
      assert.ok(api.deletionFailure(result, copy).includes(expected))
    }
  }
})

test('stale-mark cleanup is successful but never described as deleting files', () => {
  const { api, copy } = harness()
  for (const body of [
    { ok: true, deleted: [], staleMarkPruned: true },
    { ok: true, deleted: [], failed: [], refused: [], staleMarksPruned: ['root'] },
  ]) {
    const result = api.decodeDeletion({ status: 200, body }, ['root'])
    assert.equal(api.deletionFailure(result, copy), null)
    assert.match(api.deletionNotice(result, copy), /no corresponding Session files were deleted/)
  }
})

test('row-menu callback refreshes and rejects partial or HTTP failures', async () => {
  for (const outcome of [
    { status: 200, body: { ok: false, deleted: ['child'], failed: [{ sessionId: 'root', message: 'permission denied' }] } },
    { status: 500, body: { ok: false, code: 'list-failed', message: 'listing unavailable' } },
  ]) {
    const h = harness({ responses: [outcome] })
    await assert.rejects(h.menu()(), /root/)
    assert.equal(h.refreshed, 1)
  }
  const success = harness({ responses: [complete('root')] })
  await success.menu()()
  assert.equal(success.refreshed, 1)
})

test('single-page callback keeps failed root selected and reports actual partial progress', async () => {
  const h = harness({ responses: [{ status: 200, body: { ok: false, deleted: ['child'], failed: [{ sessionId: 'root', code: 'interrupted' }] } }] })
  h.page().deleteOne({ id: 'root', title: 'Root' })
  await assert.rejects(h.context.__confirmation.onConfirm(), /root/)
  assert.equal(h.states[3].has('root'), true)
  assert.equal(h.states[6], 'Permanently deleted 1 session(s).')
  assert.equal(h.refreshed, 1)
})

test('single-page callback removes only a confirmed deleted or pruned root', async () => {
  for (const outcome of [complete('root'), { status: 200, body: { ok: true, deleted: [], staleMarkPruned: true } }]) {
    const h = harness({ responses: [outcome] })
    h.page().deleteOne({ id: 'root', title: 'Root' })
    await h.context.__confirmation.onConfirm()
    assert.equal(h.states[3].has('root'), false)
    assert.notEqual(h.states[6], null)
  }
})

test('bulk callback reports HTTP 500 instead of completing silently', async () => {
  const h = harness({ responses: [{ status: 500, body: { ok: false, code: 'list-failed', message: 'listing unavailable' } }] })
  h.page().batchDelete()
  await assert.rejects(h.context.__confirmation.onConfirm(), /root.*listing unavailable/)
  assert.equal(h.states[3].has('root'), true)
  assert.equal(h.states[4], false)
  assert.equal(h.states[5], null)
  assert.equal(h.states[6], null)
  assert.equal(h.refreshed, 1)
})

test('bulk callback handles invalid JSON and network errors, and still processes later rows', async () => {
  for (const first of [{ status: 502, raw: 'not JSON' }, new Error('network unavailable')]) {
    const h = harness({ ids: ['root', 'other'], selected: ['root', 'other'], responses: [first, complete('other')] })
    h.page().batchDelete()
    await assert.rejects(h.context.__confirmation.onConfirm(), /root/)
    assert.equal(h.states[3].has('root'), true)
    assert.equal(h.states[3].has('other'), false)
    assert.equal(h.states[6], 'Permanently deleted 1 session(s).')
    assert.equal(h.states[4], false)
  }
})

test('bulk callback distinguishes pruned marks from deletion and leaves unsuccessful rows selected', async () => {
  const h = harness({ ids: ['root', 'other'], selected: ['root', 'other'], responses: [
    { status: 409, body: { ok: false, deleted: [], failed: [], refused: [{ sessionId: 'root', code: 'in-use' }] } },
    { status: 200, body: { ok: true, deleted: [], failed: [], refused: [], staleMarksPruned: ['other'] } },
  ] })
  h.page().batchDelete()
  await assert.rejects(h.context.__confirmation.onConfirm(), /root/)
  assert.equal(h.states[3].has('root'), true)
  assert.equal(h.states[3].has('other'), false)
  assert.match(h.states[6], /no corresponding Session files were deleted/)
})
