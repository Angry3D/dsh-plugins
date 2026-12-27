import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFile } from 'node:fs/promises'

const original = await readFile(new URL('../client.js', import.meta.url), 'utf8')
// Expose private callbacks in memory only. Production source/exports stay intact.
const dictionaryMarker = '    const COPY_KEYS = Object.keys(DICTIONARY.en)'
const pageMarker = '      /** Re-read the Host catalog and Workspace rows after a mutation. */'
const confirmMarker = '      if (confirm.getSnapshot().open) return'
for (const marker of [dictionaryMarker, pageMarker, confirmMarker]) assert.equal(original.split(marker).length, 2)
const source = original
  .replace(dictionaryMarker, `    globalThis.__test = { DICTIONARY, decodeDeletion, deletionNotice, deletionFailure, PurgeMenuItem, SessionManagerSection, useDeleteAvailable, refreshCatalog, runConfirm };\n${dictionaryMarker}`)
  .replace(pageMarker, `      globalThis.__page = { deleteOne, batchDelete, toggleArchive, batchToggleArchive, rows };\n${pageMarker}`)
  .replace(confirmMarker, `${confirmMarker}\n      globalThis.__confirmation = options;`)

const complete = id => ({ status: 200, body: { ok: true, deleted: [id], failed: [], refused: [] } })
function harness({ language = 'en', responses = [], selected = ['root'], ids = ['root'], archived = ids, summaries = {}, canDelete = true } = {}) {
  let definition, cursor = 0, responseIndex = 0, refreshed = 0, menuMode = false
  const states = [], requests = [], mutations = [], effects = [], progress = []
  const React = {
    Component: class {}, memo: value => value,
    createElement: (type, props, ...children) => ({ type, props, children }),
    useMemo: fn => fn(), useRef: value => ({ current: value }),
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    useState(initial) {
      const index = cursor++
      states[index] = menuMode ? canDelete : index === 3 ? new Set(selected) : typeof initial === 'function' ? initial() : initial
      return [states[index], value => {
        states[index] = typeof value === 'function' ? value(states[index]) : value
        if (index === 5) progress.push(value && [value.done, value.total])
      }]
    },
    useEffect(fn) { effects.push(fn) }, useLayoutEffect() {},
  }
  const context = {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
    setTimeout(fn) { queueMicrotask(fn); return 0 }, clearTimeout() {},
    AbortController,
    async fetch(route, init) {
      requests.push({ route, ...init })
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
    list: { subscribe() {}, getSnapshot: () => ({ ids, byId: Object.fromEntries(ids.map(id => [id, { title: id, displayTitle: id, ...summaries[id] }])) }) },
    async refresh() { refreshed += 1 },
  }
  const workspaces = {
    list: { subscribe() {}, getSnapshot: () => ({ items: [], archivedSessionIds: archived }) },
    async archiveSession(id) { mutations.push(['archive', id]) },
    async unarchiveSession(id) { mutations.push(['restore', id]) },
  }
  return {
    api, copy, context, states, requests, mutations, effects, sessions, progress, get refreshed() { return refreshed },
    menu() {
      cursor = 0
      menuMode = true
      const element = api.PurgeMenuItem({ sessionId: 'root', displayTitle: 'Root', t, useWorkspaces: select => select(workspaces.list.getSnapshot()), useMenuOpenState: () => [true, () => {}], refresh: () => api.refreshCatalog(sessions) })
      if (!element) return null
      element.props.onClick()
      return context.__confirmation.onConfirm
    },
    page() {
      cursor = 0
      menuMode = false
      const tree = api.SessionManagerSection({ sessions, workspaces, t, canDelete })
      return { ...context.__page, tree }
    },
  }
}

test('runtime dictionaries have matching keys and interpolation placeholders', () => {
  const { api } = harness()
  const { zh, en } = api.DICTIONARY
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  const slots = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
  for (const key of Object.keys(en)) assert.deepEqual(slots(zh[key]), slots(en[key]), key)
})

test('capability probe uses read-only GET; only an explicit true from a successful response enables delete', async () => {
  for (const [response, enabled] of [
    [{ status: 200, body: { delete: true } }, true], [{ status: 200, body: { delete: false } }, false],
    [{ status: 500, body: { delete: true } }, false], [{ status: 200, body: { delete: 'true' } }, false],
    [{ status: 200, raw: 'invalid' }, false], [new Error('unreachable'), false],
  ]) {
    const h = harness({ responses: [response] })
    assert.equal(h.api.useDeleteAvailable(), null)
    const cleanup = h.effects[0]()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.requests[0].route, '/api/session-manager/capabilities')
    assert.equal(h.requests[0].method ?? 'GET', 'GET')
    assert.equal(h.states[0], enabled)
    cleanup()
    assert.ok(h.requests[0].signal.aborted)
  }
})

test('unknown or unavailable deletion hides the menu and blocks only deletion in Settings', async () => {
  for (const canDelete of [null, false]) {
    const h = harness({ ids: ['root', 'active'], selected: ['root', 'active'], archived: ['root'], canDelete })
    assert.equal(h.menu(), null)
    const page = h.page()
    assert.ok(JSON.stringify(page.tree).includes(canDelete === null ? h.copy.checkingDelete : h.copy.deleteUnavailable))
    page.deleteOne(page.rows[0])
    page.batchDelete()
    assert.equal(h.context.__confirmation, undefined)
    await page.batchToggleArchive(true)
    await page.batchToggleArchive(false)
    await page.toggleArchive(page.rows[0])
    await page.toggleArchive(page.rows[1])
    assert.deepEqual(h.mutations, [['archive', 'active'], ['restore', 'root'], ['restore', 'root'], ['archive', 'active']])
    assert.deepEqual(h.requests, [])
  }
})

test('only archived roots are submitted; ordinary forks and rewinds remain independently visible', async () => {
  const ids = ['root', 'agent', 'side', 'fork', 'rewind']
  const h = harness({ ids, selected: ids, archived: ['root'], responses: [complete('root')], summaries: {
    agent: { origin: 'subagent', parentId: 'root' }, side: { origin: 'side', parentId: 'root' },
    fork: { parentId: 'root' }, rewind: { origin: 'rewind', parentId: 'root' },
  } })
  const page = h.page()
  assert.deepEqual(Array.from(page.rows, row => row.id), ['root', 'fork', 'rewind'])
  page.deleteOne(page.rows[1])
  assert.equal(h.context.__confirmation, undefined)
  page.batchDelete()
  assert.deepEqual([...h.context.__confirmation.lines], ['root'])
  assert.match(h.context.__confirmation.note, /2 unarchived/)
  assert.match(h.copy.confirmChildren, /subagent.*side conversations.*unarchived.*forks.*rewind/)
  await h.context.__confirmation.onConfirm()
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].route, '/api/session-manager/delete-many')
  assert.deepEqual(JSON.parse(h.requests[0].body), { sessionIds: ['root'] })
  assert.equal(h.requests[0].headers['content-type'], 'application/json')
  assert.equal(h.requests[0].method, 'POST')
  assert.equal(harness({ archived: [] }).menu(), null)
})

test('decoder refuses HTTP errors, invalid JSON, malformed arrays, and incomplete success claims', () => {
  const { api, copy } = harness()
  for (const outcome of [
    { status: 500, body: { ok: false, code: 'list-failed', message: 'listing unavailable' } },
    { status: 200 },
    { status: 200, body: { ok: true, deleted: ['root'], failed: {}, refused: [] } },
    { status: 200, body: { ok: true, deleted: ['root'], failed: [] } },
    { status: 200, body: { ok: false, deleted: ['root'], failed: [{ sessionId: 'root', code: 'interrupted' }], refused: [] } },
    { status: 200, body: { ok: true, deleted: ['root'], failed: [{ sessionId: 'child', code: 'delete-failed' }], refused: [] } },
    { status: 200, body: { ok: false, deleted: ['root'], failed: [], refused: [] } },
    { status: 500, body: complete('root').body }, complete('child'),
  ]) {
    const result = api.decodeDeletion(outcome, ['root'])
    assert.notEqual(api.deletionFailure(result, copy), null)
    assert.equal(api.deletionNotice(result, copy), null)
    assert.ok(result.failed.length > 0)
  }
})

test('partial failures show the confirmed count and the Host reason', () => {
  for (const language of ['zh', 'en']) {
    const { api, copy } = harness({ language })
    const result = api.decodeDeletion({ status: 200, body: { ok: false, deleted: ['child'], failed: [{ sessionId: 'root', code: 'delete-failed', message: 'permission denied' }], refused: [] } }, ['root'])
    const message = api.deletionFailure(result, copy)
    assert.match(message, /root/)
    assert.match(message, /permission denied/)
    assert.ok(message.includes(api.deletionNotice(result, copy)))
  }
})

test('known refusals and interrupted work use translated explanations', () => {
  for (const language of ['zh', 'en']) {
    const { api, copy } = harness({ language })
    for (const [code, expected] of [
      ['in-use', copy.inUse], ['not-archived', copy.notArchived], ['interrupted', copy.notFinished],
      ['delete-unavailable', copy.deleteUnavailable], ['unknown-session', copy.unknownSession],
      ['activity-unavailable', copy.activityUnavailable], ['list-failed', copy.listFailed], ['invalid-response', copy.invalidResponse],
    ]) {
      const result = api.decodeDeletion({ status: 409, body: { ok: false, deleted: [], failed: [], refused: [{ sessionId: 'root', code }] } }, ['root'])
      assert.ok(api.deletionFailure(result, copy).includes(expected))
    }
  }
})

test('a missing or failing optional catalog refresh does not mask a successful mutation', async () => {
  const h = harness({ responses: [complete('root'), complete('root')] })
  delete h.sessions.refresh
  h.menu()
  await h.api.runConfirm()
  h.sessions.refresh = async () => { throw new Error('refresh failed') }
  h.page().deleteOne({ id: 'root', title: 'Root' })
  await h.context.__confirmation.onConfirm()
  assert.equal(h.states[3].has('root'), false)
})

test('row-menu callback refreshes and rejects partial or HTTP failures', async () => {
  for (const outcome of [
    { status: 200, body: { ok: false, deleted: ['child'], failed: [{ sessionId: 'root', code: 'delete-failed', message: 'permission denied' }], refused: [] } },
    { status: 500, body: { ok: false, code: 'list-failed', message: 'listing unavailable' } },
  ]) {
    const h = harness({ responses: [outcome] })
    await assert.rejects(h.menu()(), /root/)
    assert.equal(h.refreshed, 1)
  }
  const success = harness({ responses: [complete('root')] })
  await success.menu()()
  assert.equal(success.refreshed, 1)
  assert.equal(success.requests[0].route, '/api/session-manager/delete')
  assert.equal(success.requests[0].method, 'POST')
  assert.equal(success.requests[0].headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(success.requests[0].body), { sessionId: 'root' })
})

test('single-page callback keeps failed root selected and reports actual partial progress', async () => {
  const h = harness({ responses: [{ status: 200, body: { ok: false, deleted: ['child'], failed: [{ sessionId: 'root', code: 'interrupted' }], refused: [] } }] })
  h.page().deleteOne({ id: 'root', title: 'Root' })
  await assert.rejects(h.context.__confirmation.onConfirm(), /root/)
  assert.equal(h.states[3].has('root'), true)
  assert.equal(h.states[6], null)
  assert.equal(h.states[7], `Permanently deleted 1 session(s). ${h.copy.reviewDeletion}`)
  assert.equal(h.refreshed, 1)
})

test('connection loss leaves a warning and refreshes without assuming the deletion failed', async () => {
  const h = harness({ responses: [new Error('offline')] })
  const page = h.page()
  page.deleteOne(page.rows[0])
  await h.api.runConfirm()
  assert.equal(h.states[6], null)
  assert.equal(h.states[7], h.copy.reviewDeletion)
  assert.equal(h.refreshed, 1)
  assert.equal(h.states[3].has('root'), true)
})

test('single-page callback leaves malformed or contradictory results selected', async () => {
  for (const outcome of [complete('child'), { status: 500, body: complete('root').body }, { status: 200, body: { ok: true, deleted: [], failed: [], refused: [] } }]) {
    const h = harness({ responses: [outcome] })
    h.page().deleteOne({ id: 'root', title: 'Root' })
    await assert.rejects(h.context.__confirmation.onConfirm(), /root/)
    assert.equal(h.states[3].has('root'), true)
    assert.equal(h.states[6], null)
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
    assert.equal(h.states[6], null)
    assert.equal(h.states[7], `Permanently deleted 1 session(s). ${h.copy.reviewDeletion}`)
    assert.equal(h.states[4], false)
  }
})

test('bulk callback advances once per root and does not re-submit a partially failed selection', async () => {
  const h = harness({ ids: ['root', 'other'], selected: ['root', 'other'], responses: [
    { status: 409, body: { ok: false, deleted: [], failed: [], refused: [{ sessionId: 'root', code: 'in-use' }] } },
    complete('other'),
  ] })
  h.page().batchDelete()
  await h.api.runConfirm()
  await h.api.runConfirm()
  assert.equal(h.requests.length, 2)
  assert.deepEqual(h.progress, [[0, 2], [1, 2], [2, 2], null])
  assert.equal(h.states[3].has('root'), true)
  assert.equal(h.states[3].has('other'), false)
  assert.equal(h.states[6], null)
  assert.equal(h.states[7], `Permanently deleted 1 session(s). ${h.copy.reviewDeletion}`)
})

test('a second action cannot replace an open confirmation', async () => {
  const h = harness({ ids: ['root', 'other'], responses: [complete('root')] })
  const page = h.page()
  page.deleteOne(page.rows[0])
  page.deleteOne(page.rows[1])
  await h.api.runConfirm()
  assert.deepEqual(JSON.parse(h.requests[0].body), { sessionId: 'root' })
  assert.equal(h.states[6], 'Permanently deleted 1 session(s).')
})
