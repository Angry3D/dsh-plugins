/** Exercise only in-memory registry, activity and request doubles; never open a profile. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'

const session = (id, parentSession, origin) => ({ id, header: { id, parentSession, origin } })
const root = session('root')
const child = session('child', 'root', 'subagent')
const side = session('side', 'child', 'side')
const fork = session('fork', 'root')
const rewind = session('rewind', 'root', 'rewind')

function fixture({ stored = [root], live = [], archived = ['root'] } = {}) {
  const calls = [], checks = [], events = new Map(), routes = new Map(), cleanup = []
  const registry = {
    archivedSessionIds: archived,
    async unarchiveSession(sessionId) {
      if (!archived.includes(sessionId)) return
      await events.get('workspace/session-unarchiving')({ sessionId })
      archived.splice(archived.indexOf(sessionId), 1)
    },
    async deleteSession(id) { calls.push(id); return [id] },
  }
  const ctx = {
    on(key, handler) { events.set(key, handler) },
    effect(start) { cleanup.push(start()) },
    connection: { fetch: { register(route) { routes.set(route.path, route) } } },
    workspaceRegistry: registry,
    sessions: { list: () => live, get: id => live.find(item => item.id === id) },
    sessionPersistence: { capabilities: () => ({ delete: true }), list: async () => stored },
    async waterfall(event, { sessionId }, next) {
      assert.equal(event, 'workspace/session-activity')
      checks.push(sessionId)
      return next()
    },
  }
  apply(ctx)
  async function request(endpoint, options) {
    const route = routes.get(`/api/session-manager/${endpoint}`)
    const response = await route.fetch(new Request(`https://example.invalid${route.path}`, options))
    return { status: response.status, body: await response.json() }
  }
  const post = (endpoint, payload, signal) => request(endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal,
  })
  return {
    calls, checks, ctx, registry, request,
    single: (sessionId = 'root', signal) => post('delete', { sessionId }, signal),
    batch: sessionIds => post('delete-many', { sessionIds }),
    preStep: (session, next = async () => ({ kind: 'enter' })) => events.get('agent/pre-step')({ agent: { session } }, next),
    unload: () => cleanup.forEach(fn => fn()),
  }
}

test('startup and capability discovery do not read or modify Session history', async () => {
  const h = fixture()
  h.ctx.sessionPersistence.list = () => assert.fail('unexpected persistence read')
  assert.deepEqual((await h.request('capabilities')).body, { delete: true })
  assert.deepEqual(h.calls, [])
  assert.deepEqual(h.checks, [])
})

test('missing APIs or unsupported persistence disable deletion, with no fallback', async () => {
  for (const disable of [
    h => { delete h.registry.deleteSession },
    h => { delete h.registry.unarchiveSession },
    h => { delete h.ctx.sessions.list },
    h => { delete h.ctx.waterfall },
    h => { delete h.ctx.sessionPersistence.capabilities },
    h => { h.ctx.sessionPersistence.capabilities = () => ({ delete: false }) },
    h => { h.ctx.sessionPersistence.capabilities = () => { throw Error('offline') } },
  ]) {
    const h = fixture()
    disable(h)
    assert.deepEqual((await h.request('capabilities')).body, { delete: false })
    assert.equal((await h.single()).body.refused[0].code, 'delete-unavailable')
    assert.deepEqual(h.calls, [])
  }
})

test('invalid JSON, wrong content type, invalid or oversized requests never reach deletion', async () => {
  const h = fixture()
  for (const [type, body] of [['text/plain', '{"sessionId":"root"}'], ['application/json', '{']]) {
    assert.equal((await h.request('delete', { method: 'POST', headers: { 'content-type': type }, body })).status, 400)
  }
  for (const ids of [[], ['root', null], [' '], Array(201).fill('root')]) assert.equal((await h.batch(ids)).status, 400)
  assert.equal((await h.single('')).status, 400)
  assert.deepEqual(h.calls, [])
})

test('unarchived or missing roots are refused, stale marks are not silently restored', async () => {
  const missing = fixture({ stored: [] })
  assert.equal((await missing.single()).body.refused[0].code, 'unknown-session')
  assert.deepEqual(missing.registry.archivedSessionIds, ['root'])
  const ordinary = fixture({ archived: [] })
  assert.equal((await ordinary.single()).body.refused[0].code, 'not-archived')
  assert.deepEqual([...missing.calls, ...ordinary.calls], [])
})

test('hidden subagents and side conversations cannot be targeted as standalone rows', async () => {
  const h = fixture({ stored: [root, child, side], archived: ['child', 'side'] })
  assert.equal((await h.batch(['child', 'side'])).body.refused.length, 2)
  assert.deepEqual(h.calls, [])
})

test('preflight matches DSH: live and stored descendants, not forks or rewinds; one root call', async () => {
  const h = fixture({ stored: [child, fork, rewind], live: [root, child, side] })
  h.registry.deleteSession = async id => { h.calls.push(id); return [id, 'child', 'side'] }
  const { body } = await h.single()
  assert.deepEqual(h.checks, ['side', 'child', 'root'])
  assert.deepEqual(h.calls, ['root'])
  assert.deepEqual(body, { ok: true, deleted: ['root', 'child', 'side'], failed: [], refused: [] })
})

test('a deep descendant with activity blocks the whole tree, even beyond eight generations', async () => {
  const chain = [root]
  for (let i = 1; i <= 12; i++) chain.push(session(String(i), chain.at(-1).id, 'side'))
  const h = fixture({ stored: chain })
  h.ctx.waterfall = async (_, { sessionId }) => sessionId === '12' ? [{ kind: 'turn' }] : []
  assert.equal((await h.single()).body.refused[0].code, 'in-use')
  assert.deepEqual(h.calls, [])
})

test('malformed or failed activity check and unreadable lists fail closed', async () => {
  for (const check of [async () => null, async () => { throw Error('failed') }]) {
    const h = fixture()
    h.ctx.waterfall = check
    assert.equal((await h.single()).body.refused[0].code, 'activity-unavailable')
    assert.deepEqual(h.calls, [])
  }
  const h = fixture()
  h.ctx.sessionPersistence.list = async () => { throw Error('unavailable') }
  assert.equal((await h.single()).body.failed[0].code, 'list-failed')
  assert.deepEqual(h.calls, [])
})

test('recheck archive status after an earlier restore and again after activity preflight', async () => {
  for (const stage of ['queue', 'activity']) {
    const h = fixture()
    const restore = () => { h.registry.archivedSessionIds = []; return [] }
    if (stage === 'queue') h.registry.unarchiveSession = async id => { assert.notEqual(id, 'root'); restore() }
    else h.ctx.waterfall = restore
    assert.equal((await h.single()).body.refused[0].code, 'not-archived')
    assert.deepEqual(h.calls, [])
  }
})

test('block concurrent deletes, restores and new model steps only during the operation', async () => {
  const h = fixture({ stored: [root, child], archived: ['root', 'child'] })
  const entered = Promise.withResolvers(), finish = Promise.withResolvers(), resume = Promise.withResolvers()
  const step = h.preStep(root, () => resume.promise)
  h.registry.deleteSession = async () => { entered.resolve(); return finish.promise }
  const pending = h.single()
  await entered.promise
  resume.resolve({ kind: 'enter' })
  assert.equal((await step).kind, 'reject')
  await assert.rejects(h.registry.unarchiveSession('root'), /deletion-in-progress/)
  assert.equal((await h.single('child')).body.refused[0].code, 'in-use')
  for (const target of [root, child, side]) assert.equal((await h.preStep(target)).kind, 'reject')
  for (const target of [fork, rewind]) assert.equal((await h.preStep(target)).kind, 'enter')
  finish.reject(Error('failed'))
  assert.equal((await pending).body.failed[0].code, 'delete-failed')
  await h.registry.unarchiveSession('root')
  assert.equal((await h.preStep(root)).kind, 'enter')
})

test('cancellation, unload and capability changes during preflight prevent handoff', async () => {
  for (const change of ['cancel', 'unload', 'capability']) {
    const h = fixture(), controller = new AbortController()
    h.ctx.waterfall = async () => {
      if (change === 'cancel') controller.abort()
      if (change === 'unload') h.unload()
      if (change === 'capability') h.ctx.sessionPersistence.capabilities = () => ({ delete: false })
      return []
    }
    assert.equal((await h.single('root', controller.signal)).body.ok, false)
    assert.deepEqual(h.calls, [])
  }
})

test('validate official return value before claiming success', async () => {
  for (const answer of [undefined, [], ['child'], ['root', null], ['root', 'other'], ['root', 'root']]) {
    const h = fixture()
    h.registry.deleteSession = async () => answer
    const { body } = await h.single()
    assert.deepEqual(body.deleted, [])
    assert.equal(body.failed[0].code, 'invalid-response')
  }
})

test('partial error reports only confirmed removals; no disk or cache repair', async () => {
  const h = fixture({ stored: [root, child, side] })
  h.registry.deleteSession = async () => { throw Object.assign(Error(), {
    name: 'WorkspaceSessionDeleteFailedError', sessionId: 'root', remainingSessionIds: ['root', 'child'],
  }) }
  const { status, body } = await h.single()
  assert.equal(status, 200)
  assert.equal(body.ok, false)
  assert.deepEqual(body.deleted, ['side'])
  assert.equal(body.failed[0].sessionId, 'root')
})

test('unrelated or malformed partial results never count as confirmed deletions', async () => {
  for (const [sessionId, remainingSessionIds] of [['other', ['root']], ['root', null], ['root', []], ['root', ['root', 'other']]]) {
    const h = fixture({ stored: [root, child] })
    h.registry.deleteSession = async () => { throw Object.assign(Error(), {
      name: 'WorkspaceSessionDeleteFailedError', sessionId, remainingSessionIds,
    }) }
    const { body } = await h.single()
    assert.equal(body.ok, false)
    assert.deepEqual(body.deleted, [])
  }
})

test('batch de-duplicates and continues after rejections and failures', async () => {
  const ids = ['root', 'busy', 'missing', 'failed', 'ok']
  const h = fixture({ stored: ids.map(id => session(id)), archived: ids.slice(1) })
  h.ctx.waterfall = async (_, { sessionId }) => sessionId === 'busy' ? [{ kind: 'turn' }] : []
  h.registry.deleteSession = async id => {
    h.calls.push(id)
    if (id === 'missing') throw Object.assign(Error(), { name: 'WorkspaceUnknownSessionError' })
    if (id === 'failed') throw Error('offline')
    return [id]
  }
  const { body } = await h.batch([...ids, 'ok'])
  assert.equal(body.ok, false)
  assert.deepEqual(h.calls, ['missing', 'failed', 'ok'])
  assert.deepEqual(body.deleted, ['ok'])
  assert.deepEqual(body.refused.map(item => item.code), ['not-archived', 'in-use', 'unknown-session'])
  assert.deepEqual(body.failed, [{ sessionId: 'failed', code: 'delete-failed' }])
})
