/** Session manager: admission checks only. DSH owns deletion and all storage. */
import { randomUUID } from 'node:crypto'

export const name = 'session-manager'
export const inject = ['connection', 'sessionPersistence', 'workspaceRegistry', 'sessions']

const MAX_BATCH = 200
const PREFLIGHT_MS = 10_000
const CONTINUE_AFTER = new Set(['not-archived', 'in-use', 'unknown-session'])
const validId = value => typeof value === 'string' && value.trim() !== ''
const isDependent = header => header.origin === 'subagent' || header.origin === 'side'

/** Mirror DSH's deletion scope for activity checks, never for issuing child deletes. */
function deletionScope(root, stored, live) {
  const children = new Map()
  let known = false
  for (const { header } of [...stored, ...live]) {
    if (!validId(header.id)) throw new Error('Missing Session id')
    // A hidden dependent cannot be submitted as a standalone management row.
    if (header.id === root) {
      if (isDependent(header)) return []
      known = true
    }
    if (!isDependent(header) || header.parentSession === undefined) continue
    if (!children.has(header.parentSession)) children.set(header.parentSession, [])
    children.get(header.parentSession).push(header.id)
  }
  if (!known) return []
  // Set iteration includes new entries, and terminates even with cyclic lineage.
  const ids = new Set([root])
  for (const id of ids) {
    for (const child of children.get(id) ?? []) ids.add(child)
  }
  return [...ids]
}

function canDelete(ctx) {
  try {
    const registry = ctx.workspaceRegistry
    return typeof registry.deleteSession === 'function' &&
      typeof registry.unarchiveSession === 'function' && Array.isArray(registry.archivedSessionIds) &&
      typeof ctx.sessionPersistence.list === 'function' && ctx.sessionPersistence.capabilities()?.delete === true &&
      typeof ctx.sessions.list === 'function' && typeof ctx.sessions.get === 'function' &&
      typeof ctx.waterfall === 'function'
  } catch {
    return false
  }
}

function respond(status, data) {
  return Response.json(data, { status, headers: { 'cache-control': 'no-store' } })
}

export function apply(ctx) {
  const shutdown = new AbortController()
  const preparing = new Set()
  let operation
  ctx.effect(() => () => shutdown.abort(), 'session-manager: deletion lifecycle')
  ctx.on('workspace/session-unarchiving', ({ sessionId }) => {
    if (operation?.ids.has(sessionId)) throw new Error('session-manager: deletion-in-progress')
  })
  // DSH reports its actual deletion set here (root first). On partial failure
  // subtract survivors from that set, not from a possibly stale plugin snapshot.
  ctx.on('workspace/session-stop', ({ sessionIds }) => {
    if (operation?.committed && sessionIds[0] === operation.root && sessionIds.every(validId)) {
      operation.actual = new Set(sessionIds)
    }
  })

  // Check live ancestry too: a newly created side conversation may not have
  // appeared in the first persistence listing. A fork is always independent.
  function affected(agent, ids) {
    if (ids.has(agent.id)) return true
    let session = agent.session ?? ctx.sessions.get(agent.id)
    const seen = new Set()
    while (session) {
      const id = session.id ?? session.header.id
      if (ids.has(id)) return true
      if (seen.has(id) || !isDependent(session.header)) return false
      seen.add(id)
      const parent = session.header.parentSession
      if (!parent) return false
      if (ids.has(parent)) return true
      session = ctx.sessions.get(parent)
    }
    return false
  }
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    // A rejection ends a DSH turn. Never manufacture an idle Session by
    // rejecting a step during admission. Instead let the work win the race.
    if (operation?.committed && affected(agent, operation.ids)) return { kind: 'reject' }
    if (operation && !operation.committed) operation.observed.add(agent)
    preparing.add(agent)
    try { return await next() } finally { preparing.delete(agent) }
  })

  async function preflight(op, root, signal) {
    const registry = ctx.workspaceRegistry
    const scope = async () => {
      const stored = await ctx.sessionPersistence.list({ signal })
      signal.throwIfAborted()
      return deletionScope(root, stored, ctx.sessions.list())
    }
    let ids
    try { ids = await scope() } catch { return 'list-failed' }
    if (!ids.length) return 'unknown-session'
    signal.throwIfAborted()
    op.ids = new Set(ids)

    // Drain restores admitted before our listener took effect. DSH documents
    // unarchiving an absent id as a no-op on its serialized registry queue.
    const barrier = `session-manager-barrier-${randomUUID()}`
    if (registry.archivedSessionIds.includes(barrier)) return 'interrupted'
    await registry.unarchiveSession(barrier)
    if (!registry.archivedSessionIds.includes(root)) return 'not-archived'
    for (const id of ids.reverse()) {
      signal.throwIfAborted()
      let activity
      try {
        activity = await ctx.waterfall('workspace/session-activity', { sessionId: id }, async () => [])
      } catch { return 'activity-unavailable' }
      if (!Array.isArray(activity)) return 'activity-unavailable'
      if (activity.length) return 'in-use'
    }
    signal.throwIfAborted()
    // deleteSession takes its own snapshot. Do not knowingly hand it a tree
    // different from the one we checked. DSH has no atomic conditional delete.
    let fresh
    try { fresh = await scope() } catch { return 'list-failed' }
    if (fresh.length !== op.ids.size || fresh.some(id => !op.ids.has(id))) return 'scope-changed'
  }

  // Only race the read-only preflight. A late provider can never reach the
  // destructive call, and a cancellation after handoff cannot unlock it early.
  async function admit(op, sessionId, requestSignal) {
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), PREFLIGHT_MS)
    const signal = AbortSignal.any([requestSignal, shutdown.signal, timeout.signal])
    const cancelled = Promise.withResolvers()
    const onAbort = () => cancelled.resolve()
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const issue = await Promise.race([preflight(op, sessionId, signal), cancelled.promise])
      return signal.aborted ? (timeout.signal.aborted ? 'preflight-timeout' : 'interrupted') : issue
    } catch {
      return signal.aborted ? 'interrupted' : 'activity-unavailable'
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
  }

  async function deleteOne(sessionId, signal, result) {
    const refuse = code => result.refused.push({ sessionId, code })
    const fail = code => result.failed.push({ sessionId, code })
    const interrupted = () => shutdown.signal.aborted || signal.aborted
    if (interrupted()) return refuse('interrupted')
    if (!canDelete(ctx)) return refuse('delete-unavailable')
    const registry = ctx.workspaceRegistry
    const archived = () => registry.archivedSessionIds.includes(sessionId)
    if (!archived()) return refuse('not-archived')
    // Never queue a second preflight behind a deletion with a stale activity check.
    if (operation) return refuse('deletion-busy')
    const op = { root: sessionId, ids: new Set([sessionId]), observed: new Set(preparing), committed: false }
    operation = op
    try {
      const issue = await admit(op, sessionId, signal)
      if (interrupted()) return refuse('interrupted')
      if (issue) return issue === 'list-failed' ? fail(issue) : refuse(issue)
      if (!canDelete(ctx)) return refuse('delete-unavailable')
      if (!archived()) return refuse('not-archived')
      for (const agent of op.observed) if (affected(agent, op.ids)) return refuse('in-use')
      op.observed.clear()
      op.committed = true

      let gone
      try {
        gone = await registry.deleteSession(sessionId)
      } catch (error) {
        switch (error?.name) {
          case 'WorkspaceUnknownSessionError': return refuse('unknown-session')
          case 'WorkspaceSessionDeleteUnsupportedError': return refuse('delete-unavailable')
          case 'WorkspaceSessionReleaseTimeoutError':
          case 'SessionAlreadyOwnedError': return refuse('in-use')
          case 'WorkspaceSessionDeleteFailedError': {
            // Only count members DSH confirmed gone. A registry write failure
            // reports the whole set as remaining, even if some logs are gone.
            const remaining = error.remainingSessionIds
            if (op.actual && error.sessionId === sessionId && Array.isArray(remaining) && remaining.includes(sessionId) &&
                remaining.every(id => op.actual.has(id))) {
              const stillPresent = new Set(remaining)
              for (const id of op.actual) if (!stillPresent.has(id)) result.deleted.push(id)
            }
            break
          }
        }
        return fail('delete-failed')
      }
      if (!Array.isArray(gone) || !gone.includes(sessionId) || !gone.every(validId) ||
          new Set(gone).size !== gone.length) return fail('invalid-response')
      result.deleted.push(...gone)
      if (gone.length !== op.ids.size || gone.some(id => !op.ids.has(id))) {
        result.warnings = [{ sessionId, code: 'scope-changed' }]
      }
    } catch {
      fail('delete-failed')
    } finally {
      operation = undefined
    }
  }

  ctx.connection.fetch.register({
    path: '/api/session-manager/capabilities', methods: ['GET'], requestBody: 'buffered',
    fetch: async () => respond(200, { delete: !shutdown.signal.aborted && canDelete(ctx) }),
  })
  for (const batch of [false, true]) {
    ctx.connection.fetch.register({
      path: `/api/session-manager/${batch ? 'delete-many' : 'delete'}`,
      methods: ['POST'], requestBody: 'buffered',
      async fetch(request) {
        const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
        if (request.method !== 'POST' || type !== 'application/json') return respond(400, { ok: false, code: 'bad-request' })
        const body = await request.json().catch(() => null)
        const ids = batch ? body?.sessionIds : [body?.sessionId]
        if (!Array.isArray(ids) || !ids.length || !ids.every(validId)) return respond(400, { ok: false, code: 'bad-request' })
        if (ids.length > MAX_BATCH) return respond(400, { ok: false, code: 'too-many', limit: MAX_BATCH })
        const result = { deleted: [], failed: [], refused: [] }
        let halted = false
        for (const id of new Set(ids)) {
          if (result.deleted.includes(id)) continue
          if (halted) {
            result.refused.push({ sessionId: id, code: 'interrupted' })
            continue
          }
          await deleteOne(id, request.signal, result)
          const refusal = result.refused.at(-1)
          halted = !!result.warnings || result.failed.length > 0 || (refusal?.sessionId === id && !CONTINUE_AFTER.has(refusal.code))
        }
        const ok = !result.failed.length && !result.refused.length && !result.warnings
        const status = result.deleted.length ? 200 : result.failed.length ? 500 : 409
        return respond(status, { ok, ...result })
      },
    })
  }
}
