import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const source = await readFile(new URL('../index.js', import.meta.url), 'utf8')
let script = source
for (const [original, replacement] of [
  ["import { rm, stat, realpath } from 'node:fs/promises'", 'const { rm, stat, realpath } = __fs'],
  ["import { dirname } from 'node:path'", 'const { dirname } = __path'],
  ["import { randomUUID } from 'node:crypto'", 'const { randomUUID } = __crypto'],
]) {
  assert.ok(script.includes(original), `Host import fixture must match: ${original}`)
  script = script.replace(original, replacement)
}
script = script.replace(/^export /gm, '') + '\nglobalThis.__apply = apply;'

const snapshot = (id, parentSession) => ({
  header: { id, cwd: '/virtual-project', ...(parentSession === undefined ? {} : { parentSession }) },
  location: { kind: 'jsonl', path: `/virtual-sessions/${id}/events.jsonl` },
})
const deferred = () => Promise.withResolvers()

function harness(options = {}) {
  const state = {
    snapshots: options.snapshots ?? [snapshot('root')],
    archived: options.archived ?? ['root'], removed: [], statted: [], unarchiveRequests: [],
    events: new Map(), effects: [], routes: new Map(), agents: options.agents ?? new Map(),
    liveSessions: options.liveSessions ?? new Map(), detached: [], timers: [], warnings: [],
    checkpoints: new Map((options.checkpoints ?? []).map(id => [id, { cached: true }])), cacheDeletes: [],
  }
  state.emit = (name, value) => Promise.all((state.events.get(name) ?? []).map(listener => listener(value)))
  state.putCheckpoint = async id => {
    state.checkpoints.set(id, { cached: true })
    await state.emit('domain/changed', { domain: 'session_projcache', table: 'sessions', key: id, operation: 'put' })
  }
  const cacheTable = {
    keys: () => [...state.checkpoints.keys()],
    async delete(id) {
      state.cacheDeletes.push(id)
      await options.beforeCacheDelete?.(id, state)
      return state.checkpoints.delete(id)
    },
  }
  const storageDomain = options.cache ? { get: name => name === 'session_projcache' ? { table: () => cacheTable } : undefined } : undefined
  const directories = new Set(state.snapshots.map(entry => dirname(entry.location.path)))
  let operationTail = Promise.resolve()
  const registry = {
    get archivedSessionIds() { return state.archived }, list: () => [],
    unarchiveSession(id) {
      state.unarchiveRequests.push(id)
      options.onEnqueue?.(id, state)
      const result = operationTail.then(async () => {
        if (!state.archived.includes(id)) return
        const settled = await Promise.allSettled((state.events.get('workspace/session-unarchiving') ?? []).map(fn => Promise.resolve().then(() => fn({ sessionId: id }))))
        const errors = settled.filter(item => item.status === 'rejected').map(item => item.reason)
        if (errors.length > 0) throw new AggregateError(errors)
        await options.beforePublish?.(id, state)
        state.archived = state.archived.filter(value => value !== id)
      })
      operationTail = result.catch(() => {})
      return result
    },
  }
  const context = {
    __path: { dirname }, __crypto: { randomUUID: () => `fixture-${state.unarchiveRequests.length}` },
    __fs: {
      async stat(path) {
        state.statted.push(path)
        await options.beforeStat?.(path, state)
        if (!directories.has(path)) throw new Error(`ENOENT: ${path}`)
        return { isDirectory: () => true }
      },
      async rm(path) {
        // Mock only: no filesystem deletion is performed by this suite.
        await options.beforeRemove?.(path, state)
        if (options.failDirectory === path) throw new Error(`simulated permission failure: ${path}`)
        state.removed.push(path)
        directories.delete(path)
        state.snapshots = state.snapshots.filter(entry => dirname(entry.location.path) !== path)
      },
      async realpath(path) { return path },
    },
    Response, AggregateError,
    setTimeout(callback, ms) {
      const timer = { callback, ms, unrefed: false, cleared: false, unref() { this.unrefed = true } }
      state.timers.push(timer)
      return timer
    },
    clearTimeout(timer) { timer.cleared = true },
  }
  vm.runInNewContext(script, context, { filename: 'session-manager/index.js' })
  const ctx = {
    get: name => name === 'agents' ? state.agents : name === 'storageDomain' ? storageDomain : undefined,
    on(name, listener) {
      const listeners = state.events.get(name) ?? []
      listeners.push(listener)
      state.events.set(name, listeners)
    },
    effect(effect) { const dispose = effect(); if (typeof dispose === 'function') state.effects.push(dispose) },
    logger: { warn(...args) { state.warnings.push(args) } },
    connection: { fetch: { register(route) { state.routes.set(route.path, route) } } },
    sessionPersistence: { list: async () => { if (options.listError) throw new Error('listing unavailable'); return [...state.snapshots] } },
    workspaceRegistry: registry,
    sessions: {
      get: id => state.liveSessions.get(id), list: () => [...state.liveSessions.values()],
      ...(options.missingApi === 'liveEntryFor' ? {} : {
        liveEntryFor(session) { return options.missingEntry ? undefined : { id: session.id, session } },
      }),
      ...(options.missingApi === 'detachEntered' ? {} : {
        async detachEntered(entry) {
          state.detached.push(entry.id)
          await options.onDetach?.(entry, state)
          if (!options.keepResident) state.liveSessions.delete(entry.id)
        },
      }),
    },
    waterfall: async (_name, request) => options.activity ? options.activity(request.sessionId, state) : [],
  }
  context.__apply(ctx)
  async function request(payload, batch = false) {
    const route = state.routes.get(`/api/session-manager/${batch ? 'delete-many' : 'delete'}`)
    const response = await route.fetch(new Request('http://audit.invalid/session-manager', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    }))
    return { status: response.status, body: await response.json() }
  }
  return {
    state, registry, request,
    single: id => request({ sessionId: id }), batch: ids => request({ sessionIds: ids }, true),
    preStep: (id, next, parentSession) => state.events.get('agent/pre-step')[0]({ agent: { session: { id, header: { parentSession } } } }, next),
    unload() { for (const dispose of state.effects) dispose(); state.events.clear() },
  }
}

function idleAgent() {
  let settled = Promise.resolve()
  return {
    locked: false, entered: 0,
    whenIdle() { return settled },
    runMaintenance(task) {
      if (this.locked) throw new Error('another activity owns the Agent')
      this.locked = true; this.entered += 1
      const done = deferred()
      settled = done.promise
      return Promise.resolve(task(new AbortController().signal)).finally(() => {
        this.locked = false
        done.resolve()
      })
    },
  }
}

test('invalid requests and listing failures never delete files', async () => {
  const h = harness()
  assert.equal((await h.single('')).status, 400)
  assert.equal((await h.batch([null, 2, ''])).status, 400)
  assert.equal((await h.batch(Array(201).fill('root'))).status, 400)
  assert.equal((await harness({ listError: true }).single('root')).body.code, 'list-failed')
  assert.deepEqual(h.state.removed, [])
})

test('ordinary or active Sessions are refused, including malformed activity answers', async () => {
  assert.equal((await harness({ archived: [] }).single('root')).body.code, 'not-archived')
  for (const activity of [() => ['turn'], () => undefined, () => { throw new Error('activity failed') }]) {
    const h = harness({ activity })
    assert.equal((await h.single('root')).body.code, 'in-use')
    assert.deepEqual(h.state.removed, [])
  }
})

test('archive change during activity validation is rechecked before removal', async () => {
  const h = harness({ activity(_id, state) { state.archived = []; return [] } })
  assert.equal((await h.single('root')).body.code, 'not-archived')
  assert.deepEqual(h.state.removed, [])
})

test('archive change or new activity during stat is rechecked immediately before removal', async () => {
  const restored = harness({ beforeStat(_path, state) { state.archived = [] } })
  assert.equal((await restored.single('root')).body.code, 'not-archived')
  assert.deepEqual(restored.state.removed, [])
  const busy = harness({ beforeStat(_path, state) { state.busy = true }, activity(_id, state) { return state.busy ? ['turn'] : [] } })
  assert.equal((await busy.single('root')).body.code, 'in-use')
  assert.deepEqual(busy.state.removed, [])
})

test('a previously admitted restore finishes before the absent-id queue barrier', async () => {
  const admitted = deferred(), release = deferred(), barrierQueued = deferred()
  const h = harness({
    beforePublish(id) { if (id === 'root') { admitted.resolve(); return release.promise } },
    onEnqueue(id) { if (id.startsWith('session-manager-barrier-')) barrierQueued.resolve() },
  })
  const restore = h.registry.unarchiveSession('root')
  await admitted.promise
  const purge = h.single('root')
  await barrierQueued.promise
  assert.deepEqual(h.state.removed, [])
  release.resolve()
  await restore
  assert.equal((await purge).body.code, 'not-archived')
  assert.deepEqual(h.state.removed, [])
})

test('deletion vetoes new restores and model steps, including overlapping descendants', async () => {
  const entered = deferred(), release = deferred()
  const h = harness({ snapshots: [snapshot('root'), snapshot('child', 'root')], archived: ['root', 'child'],
    beforeRemove() { entered.resolve(); return release.promise },
  })
  const purge = h.single('root')
  await entered.promise
  await assert.rejects(h.registry.unarchiveSession('root'), error => error instanceof AggregateError && error.errors[0].message.includes('deletion-in-progress'))
  assert.equal((await h.single('child')).body.code, 'in-use')
  let called = false
  assert.equal((await h.preStep('root', async () => { called = true; return { kind: 'enter' } })).kind, 'reject')
  assert.equal((await h.preStep('new-child', async () => { called = true; return { kind: 'enter' } }, 'root')).kind, 'reject')
  assert.equal(called, false)
  release.resolve()
  assert.equal((await purge).body.ok, true)
  assert.deepEqual(h.state.removed, ['/virtual-sessions/child', '/virtual-sessions/root'])
  assert.deepEqual(h.state.archived, [])
  assert.equal((await h.preStep('root', async () => ({ kind: 'enter', messages: [] }))).kind, 'enter')
})

test('pre-step rechecks its fence after downstream middleware awaited', async () => {
  const nextEntered = deferred(), nextRelease = deferred(), removeEntered = deferred(), removeRelease = deferred()
  const h = harness({ beforeRemove() { removeEntered.resolve(); return removeRelease.promise } })
  const proposed = h.preStep('root', async () => { nextEntered.resolve(); await nextRelease.promise; return { kind: 'enter', messages: [] } })
  await nextEntered.promise
  const purge = h.single('root')
  await removeEntered.promise
  nextRelease.resolve()
  assert.equal((await proposed).kind, 'reject')
  removeRelease.resolve()
  await purge
})

test('idle live Agents hold maintenance through all file work; busy maintenance is refused', async () => {
  const agent = idleAgent()
  const h = harness({ agents: new Map([['root', agent]]), beforeRemove() { assert.equal(agent.locked, true) } })
  assert.equal((await h.single('root')).body.ok, true)
  assert.equal(agent.entered, 1)
  assert.equal(agent.locked, false)
  const busyAgent = idleAgent(); busyAgent.locked = true
  const busy = harness({ agents: new Map([['root', busyAgent]]) })
  assert.equal((await busy.single('root')).body.code, 'in-use')
  assert.deepEqual(busy.state.removed, [])
})

test('child filesystem failure stops the tree and preserves the archived parent for retry', async () => {
  const h = harness({ snapshots: [snapshot('root'), snapshot('child', 'root')], failDirectory: '/virtual-sessions/child' })
  const result = await h.single('root')
  assert.equal(result.status, 500)
  assert.equal(result.body.ok, false)
  assert.deepEqual(result.body.failed.map(entry => entry.sessionId), ['child', 'root'])
  assert.deepEqual(h.state.removed, [])
  assert.deepEqual(h.state.archived, ['root'])
  // The failed request released both its deletion fence and its veto.
  await h.registry.unarchiveSession('root')
  assert.deepEqual(h.state.archived, [])
})

test('partial deletion reports actual successes and every untouched target', async () => {
  const h = harness({ snapshots: [snapshot('root'), snapshot('a', 'root'), snapshot('b', 'root')], failDirectory: '/virtual-sessions/a' })
  const result = await h.single('root')
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, false)
  assert.deepEqual(result.body.deleted, ['b'])
  assert.deepEqual(result.body.failed.map(entry => entry.sessionId), ['a', 'root'])
  assert.deepEqual(h.state.archived, ['root'])
})

test('stale archive marks are successful cleanup, not claimed file deletions', async () => {
  const single = harness({ snapshots: [] })
  assert.deepEqual((await single.single('root')).body, { ok: true, deleted: [], staleMarkPruned: true })
  assert.deepEqual(single.state.removed, [])
  const batch = harness({ snapshots: [] })
  const result = await batch.batch(['root', 'root'])
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, true)
  assert.deepEqual(result.body.deleted, [])
  assert.deepEqual(result.body.staleMarksPruned, ['root'])
})

test('batch continues after a refused root and does not claim complete success', async () => {
  const h = harness({ snapshots: [snapshot('root'), snapshot('other')], archived: ['root', 'other'], activity(id) { return id === 'root' ? ['turn'] : [] } })
  const result = await h.batch(['root', 'other'])
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, false)
  assert.deepEqual(result.body.deleted, ['other'])
  assert.deepEqual(result.body.refused, [{ sessionId: 'root', code: 'in-use' }])
})

test('unloading while the no-op barrier is queued neither restores nor deletes the target', async () => {
  const admitted = deferred(), release = deferred(), queued = deferred()
  const h = harness({ snapshots: [snapshot('root'), snapshot('other')], archived: ['root', 'other'],
    beforePublish(id) { if (id === 'other') { admitted.resolve(); return release.promise } },
    onEnqueue(id) { if (id.startsWith('session-manager-barrier-')) queued.resolve() },
  })
  const earlier = h.registry.unarchiveSession('other')
  await admitted.promise
  const purge = h.single('root')
  await queued.promise
  h.unload()
  release.resolve()
  await earlier
  const result = await purge
  assert.equal(result.body.ok, false)
  assert.deepEqual(h.state.archived, ['root'])
  assert.deepEqual(h.state.removed, [])
})

const liveSession = (id, parentSession) => ({ id, header: { id, cwd: '/virtual-project', ...(parentSession === undefined ? {} : { parentSession }) } })

test('archive cleanup waits until every maintenance task ends before listeners await whenIdle', { timeout: 1000 }, async () => {
  const root = idleAgent(), child = idleAgent()
  const h = harness({
    snapshots: [snapshot('root'), snapshot('child', 'root')], archived: ['root', 'child'],
    agents: new Map([['root', root], ['child', child]]),
    liveSessions: new Map([['root', liveSession('root')], ['child', liveSession('child', 'root')]]),
    onDetach(_entry, state) { assert.equal(root.locked && child.locked, true); assert.equal(state.removed.length > 0, true) },
  })
  const cleanup = []
  h.state.events.get('workspace/session-unarchiving').push(async ({ sessionId }) => {
    assert.equal(root.locked, false)
    assert.equal(child.locked, false)
    await Promise.all([root.whenIdle(), child.whenIdle()])
    cleanup.push(sessionId)
  })
  const result = await h.single('root')
  assert.equal(result.body.ok, true)
  assert.deepEqual(h.state.detached, ['child', 'root'])
  assert.deepEqual(cleanup, ['child', 'root'])
  assert.equal(h.state.liveSessions.size, 0)
  assert.deepEqual(h.state.archived, [])
})

test('missing resident detach compatibility APIs refuse deletion before removing any files', async () => {
  for (const missingApi of ['liveEntryFor', 'detachEntered']) {
    const h = harness({ liveSessions: new Map([['root', liveSession('root')]]), missingApi })
    const result = await h.single('root')
    assert.equal(result.status, 500)
    assert.equal(result.body.failed[0].code, 'detach-unavailable')
    assert.deepEqual(h.state.removed, [])
    assert.deepEqual(h.state.archived, ['root'])
    await h.registry.unarchiveSession('root')
    assert.deepEqual(h.state.archived, [])
  }
})

test('failed child retirement preserves its parent and keeps restore and model-step protection after the request', async () => {
  for (const mode of ['throw', 'still-resident', 'missing-entry']) {
    const h = harness({
      snapshots: [snapshot('root'), snapshot('child', 'root')], archived: ['root', 'child'],
      liveSessions: new Map([['child', liveSession('child', 'root')]]),
      missingEntry: mode === 'missing-entry', keepResident: mode === 'still-resident',
      onDetach() { if (mode === 'throw') throw new Error('retirement failed') },
    })
    const result = await h.single('root')
    assert.equal(result.body.ok, false)
    assert.deepEqual(result.body.deleted, ['child'])
    assert.deepEqual(result.body.failed.map(entry => entry.sessionId), ['child', 'root'])
    assert.deepEqual(h.state.removed, ['/virtual-sessions/child'])
    assert.deepEqual(h.state.archived, ['root', 'child'])
    await assert.rejects(h.registry.unarchiveSession('child'), /AggregateError/)
    await assert.rejects(h.registry.unarchiveSession('root'), /AggregateError/)
    assert.equal((await h.single('root')).body.code, 'retirement-failed')
    assert.deepEqual(h.state.removed, ['/virtual-sessions/child'])
    assert.equal((await h.preStep('root', async () => ({ kind: 'enter' }))).kind, 'reject')
    assert.equal((await h.preStep('child', async () => ({ kind: 'enter' }))).kind, 'reject')
    assert.equal((await h.preStep('new-descendant', async () => ({ kind: 'enter' }), 'child')).kind, 'reject')
    assert.equal(h.state.liveSessions.has('child'), true)
  }
})

test('stale archive cleanup reports an unarchive failure instead of claiming success', async () => {
  const h = harness({ snapshots: [], beforePublish(id) { if (id === 'root') throw new Error('registry write failed') } })
  const result = await h.single('root')
  assert.equal(result.status, 500)
  assert.equal(result.body.ok, false)
  assert.equal(result.body.staleMarkPruned, undefined)
  assert.match(result.body.failed[0].message, /registry write failed/)
  assert.deepEqual(h.state.archived, ['root'])
})

test('checkpoint writes during and after detach are removed repeatedly until the watch expires', async () => {
  const h = harness({ cache: true, liveSessions: new Map([['root', liveSession('root')]]),
    async onDetach(entry, state) { await state.putCheckpoint(entry.id); assert.equal(state.checkpoints.has(entry.id), false) },
  })
  assert.equal((await h.single('root')).body.ok, true)
  assert.equal(h.state.checkpoints.has('root'), false)
  const timer = h.state.timers.find(timer => timer.ms === 10_000)
  assert.equal(timer.unrefed, true)
  for (let index = 0; index < 2; index += 1) {
    await h.state.putCheckpoint('root')
    assert.equal(h.state.checkpoints.has('root'), false)
  }
  await h.state.putCheckpoint('other')
  assert.equal(h.state.checkpoints.has('other'), true)
  timer.callback()
  await h.state.putCheckpoint('root')
  assert.equal(h.state.checkpoints.has('root'), true)
})

test('stale resident cleanup watches checkpoint writes before its detach', async () => {
  const h = harness({ snapshots: [], cache: true, liveSessions: new Map([['root', liveSession('root')]]),
    async onDetach(entry, state) { await state.putCheckpoint(entry.id); assert.equal(state.checkpoints.has(entry.id), false) },
  })
  assert.equal((await h.single('root')).body.staleMarkPruned, true)
  assert.deepEqual(h.state.detached, ['root'])
  await h.state.putCheckpoint('root')
  assert.equal(h.state.checkpoints.has('root'), false)
})

test('unload clears checkpoint watches and cache deletion errors remain contained', async () => {
  let fail = true
  const h = harness({ cache: true, beforeCacheDelete() { if (fail) throw new Error('cache unavailable') } })
  assert.equal((await h.single('root')).body.ok, true)
  await h.state.putCheckpoint('root')
  assert.equal(h.state.warnings.length > 0, true)
  fail = false
  await h.state.putCheckpoint('root')
  assert.equal(h.state.checkpoints.has('root'), false)
  const timer = h.state.timers.find(timer => timer.ms === 10_000)
  h.unload()
  assert.equal(timer.cleared, true)
  await h.state.putCheckpoint('root')
  assert.equal(h.state.checkpoints.has('root'), true)
})
