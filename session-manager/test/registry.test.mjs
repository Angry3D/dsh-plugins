import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../index.js'

// Use the installed registry and Cordis event bus, never the running application's
// Context. Both storage layers and the HTTP transport live entirely in memory.
const install = process.env.DSH_INSTALL_DIR
const options = { skip: !install && 'Run with the DSH Electron runtime', timeout: 5000 }
const tree = ['root', 'worker', 'side']
const others = ['fork', 'rewind']

async function fixture(t, { active, fail, supported = true, addDuring } = {}) {
  const require = createRequire(join(install, 'package.json'))
  const { Context } = require('@deepseek-ai/cordis')
  const { WorkspaceRegistry } = require('@deepseek-ai/dsh-workspace')
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())

  const headers = [
    { id: 'root' },
    { id: 'worker', parentSession: 'root', origin: 'subagent' },
    { id: 'side', parentSession: 'worker', origin: 'side' },
    { id: 'fork', parentSession: 'root' },
    { id: 'rewind', parentSession: 'root', origin: 'rewind' },
  ]
  const records = new Map(headers.map(header => [header.id, { header }]))
  const reserved = [], released = [], stopped = [], announced = []
  const sessionPersistence = {
    capabilities: () => ({ delete: supported }),
    async list({ signal } = {}) {
      signal?.throwIfAborted()
      if (addDuring === 'handoff' && checked.includes('root') && !signal) addLate()
      return [...records.values()]
    },
    stat: async id => records.get(id),
    async reserveDeletion(id) {
      reserved.push(id)
      return {
        async delete() {
          if (id === fail) throw new Error('simulated persistence failure')
          records.delete(id)
        },
        async release() { released.push(id) },
      }
    },
  }
  let state = { initialized: true, workspaceIds: ['project'], archivedSessionIds: ['root'], pinnedSessionIds: ['side', 'fork'] }
  const workspaces = new Map([['project', { title: 'Project', defaultEnvironmentId: 'env', sessionIds: [...records.keys()] }]])
  workspaces.update = async (id, update) => {
    const value = update(workspaces.get(id))
    workspaces.set(id, value)
    return value
  }
  const tables = { workspaces, environments: new Map([['env', { resources: [{ kind: 'dir', path: '/virtual' }] }]]) }
  const domain = {
    global: { get: () => state, async set(next) { state = next } },
    table: key => tables[key],
    async close() {},
  }
  const routes = new Map()
  const services = {
    storageDomain: { open: async () => domain },
    sessionPersistence,
    sessions: { list: () => [], get: () => undefined },
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } } },
  }
  for (const [key, value] of Object.entries(services)) {
    ctx.provide(key)
    ctx.set(key, value)
  }
  const checked = []
  const addLate = () => records.set('late', { header: { id: 'late', origin: 'side', parentSession: 'root' } })
  ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
    checked.push(sessionId)
    if (sessionId === 'root' && addDuring === 'activity') addLate()
    return sessionId === active ? [{ kind: 'turn' }] : next()
  })
  ctx.on('workspace/session-stop', ({ sessionIds }) => { stopped.push(...sessionIds) })
  ctx.on('workspace/session-deleted', ({ sessionIds }) => { announced.push(...sessionIds) })
  await ctx.plugin(WorkspaceRegistry)
  assert.deepEqual(ctx.workspaceRegistry.archivedSessionIds, ['root'])
  await apply(ctx)

  const capabilities = await routes.get('/api/session-manager/capabilities').fetch()
  assert.deepEqual(await capabilities.json(), { delete: supported })
  const path = '/api/session-manager/delete'
  const response = await routes.get(path).fetch(new Request(`http://test.invalid${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 'root' }),
  }))
  const body = await response.json()
  return { status: response.status, body, state, reserved, released, stopped, announced, stored: [...records.keys()], members: workspaces.get('project').sessionIds }
}

test('DSH registry removes delegated and side descendants, not ordinary forks or rewinds', options, async t => {
  const result = await fixture(t)
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, true)
  assert.deepEqual(result.body.deleted, tree)
  assert.deepEqual(result.stopped, tree)
  assert.deepEqual(result.reserved, tree)
  assert.deepEqual(result.released, tree)
  assert.deepEqual(result.announced, tree)
  assert.deepEqual(result.stored, others)
  assert.deepEqual(result.members, others)
  assert.deepEqual(result.state.archivedSessionIds, [])
  assert.deepEqual(result.state.pinnedSessionIds, ['fork'])
})

test('a busy nested side session blocks the registry before any stop or reservation', options, async t => {
  const result = await fixture(t, { active: 'side' })
  assert.equal(result.status, 409)
  assert.equal(result.body.ok, false)
  assert.deepEqual(result.body.refused, [{ sessionId: 'root', code: 'in-use' }])
  assert.deepEqual(result.stopped, [])
  assert.deepEqual(result.reserved, [])
  assert.deepEqual(result.stored, [...tree, ...others])
  assert.deepEqual(result.state.archivedSessionIds, ['root'])
})

test('a real registry partial failure reports only confirmed deletions and keeps the archived root', options, async t => {
  const result = await fixture(t, { fail: 'worker' })
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, false)
  assert.deepEqual(result.body.failed, [{ sessionId: 'root', code: 'delete-failed' }])
  assert.deepEqual(result.body.deleted, ['side'])
  assert.deepEqual(result.announced, ['side'])
  assert.deepEqual(result.released, tree)
  assert.deepEqual(result.stored, ['root', 'worker', ...others])
  assert.deepEqual(result.members, result.stored)
  assert.deepEqual(result.state.archivedSessionIds, ['root'])
})

test('a new side conversation during activity checks prevents all stop and deletion calls', options, async t => {
  const result = await fixture(t, { addDuring: 'activity', active: 'late' })
  assert.equal(result.status, 409)
  assert.deepEqual(result.body.refused, [{ sessionId: 'root', code: 'scope-changed' }])
  assert.deepEqual(result.stopped, [])
  assert.deepEqual(result.reserved, [])
  assert.deepEqual(result.stored, [...tree, ...others, 'late'])
})

test('a change inside DSH after handoff reports actual confirmed deletions with a warning', options, async t => {
  const result = await fixture(t, { addDuring: 'handoff' })
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, false)
  assert.deepEqual(result.body.warnings, [{ sessionId: 'root', code: 'scope-changed' }])
  assert.deepEqual(result.body.deleted, result.announced)
  assert.ok(result.body.deleted.includes('late'))
  assert.deepEqual(result.stored, others)
})

test('partial failure after scope drift counts the members DSH actually removed', options, async t => {
  const result = await fixture(t, { addDuring: 'handoff', fail: 'worker' })
  assert.equal(result.body.ok, false)
  assert.deepEqual(result.body.deleted, result.announced)
  assert.deepEqual(result.body.deleted, ['late', 'side'])
  assert.deepEqual(result.body.failed, [{ sessionId: 'root', code: 'delete-failed' }])
})

test('a backend without delete support disables deletion without affecting stored sessions', options, async t => {
  const result = await fixture(t, { supported: false })
  assert.equal(result.status, 409)
  assert.deepEqual(result.body.refused, [{ sessionId: 'root', code: 'delete-unavailable' }])
  assert.deepEqual(result.stopped, [])
  assert.deepEqual(result.reserved, [])
  assert.deepEqual(result.stored, [...tree, ...others])
})
