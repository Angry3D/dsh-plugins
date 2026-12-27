/** Session manager: admission checks only. DSH owns deletion and all storage. */
import { randomUUID } from 'node:crypto'

export const name = 'session-manager'
export const inject = ['connection', 'sessionPersistence', 'workspaceRegistry', 'sessions']

const MAX_BATCH = 200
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
  const deleting = new Set()
  let closing = false
  ctx.effect(() => () => { closing = true }, 'session-manager: deletion lifecycle')
  ctx.on('workspace/session-unarchiving', ({ sessionId }) => {
    if (deleting.has(sessionId)) throw new Error('session-manager: deletion-in-progress')
  })

  // Keep new model steps out of the checked tree, including newly created children.
  // Do not hold Agent maintenance locks: DSH must release those Agents itself.
  function blocked(agent) {
    if (!deleting.size) return false
    if (deleting.has(agent.id)) return true
    let session = agent.session ?? ctx.sessions.get(agent.id)
    const seen = new Set()
    while (session) {
      const id = session.id ?? session.header.id
      if (deleting.has(id)) return true
      if (seen.has(id) || !isDependent(session.header)) return false
      seen.add(id)
      const parent = session.header.parentSession
      if (!parent) return false
      if (deleting.has(parent)) return true
      session = ctx.sessions.get(parent)
    }
    return false
  }
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    if (blocked(agent)) return { kind: 'reject' }
    const decision = await next()
    return blocked(agent) ? { kind: 'reject' } : decision
  })

  async function deleteOne(sessionId, signal, result) {
    const refuse = code => result.refused.push({ sessionId, code })
    const fail = code => result.failed.push({ sessionId, code })
    const interrupted = () => closing || signal.aborted
    if (interrupted()) return refuse('interrupted')
    if (!canDelete(ctx)) return refuse('delete-unavailable')
    const registry = ctx.workspaceRegistry
    const archived = () => registry.archivedSessionIds.includes(sessionId)
    if (!archived()) return refuse('not-archived')
    // Never queue a second preflight behind a deletion with a stale activity check.
    if (deleting.size) return refuse('in-use')
    deleting.add(sessionId)
    try {
      let ids
      try {
        const stored = await ctx.sessionPersistence.list({ signal })
        ids = deletionScope(sessionId, stored, ctx.sessions.list())
      } catch {
        return fail(interrupted() ? 'interrupted' : 'list-failed')
      }
      if (!ids.length) return refuse('unknown-session')
      if (interrupted()) return refuse('interrupted')
      for (const id of ids) deleting.add(id)

      // Drain restores already admitted before our unarchiving listener took effect.
      // An absent id is a documented no-op on the registry's serialized write queue.
      const barrier = `session-manager-barrier-${randomUUID()}`
      if (registry.archivedSessionIds.includes(barrier)) return refuse('interrupted')
      await registry.unarchiveSession(barrier)
      if (!archived()) return refuse('not-archived')

      // DSH's deleteSession stops work rather than refusing it. Ask about every
      // affected Session first, with the root last, immediately before handoff.
      for (const id of [...ids].reverse()) {
        if (interrupted()) return refuse('interrupted')
        let activity
        try {
          activity = await ctx.waterfall('workspace/session-activity', { sessionId: id }, async () => [])
        } catch {
          return refuse('activity-unavailable')
        }
        if (!Array.isArray(activity)) return refuse('activity-unavailable')
        if (activity.length > 0) return refuse('in-use')
      }
      if (interrupted()) return refuse('interrupted')
      if (!canDelete(ctx)) return refuse('delete-unavailable')
      if (!archived()) return refuse('not-archived')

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
            if (error.sessionId === sessionId && Array.isArray(remaining) && remaining.includes(sessionId) &&
                remaining.every(id => deleting.has(id))) {
              const stillPresent = new Set(remaining)
              result.deleted.push(...ids.filter(id => !stillPresent.has(id)))
            }
            break
          }
        }
        return fail('delete-failed')
      }
      if (!Array.isArray(gone) || !gone.includes(sessionId) || !gone.every(id => deleting.has(id)) ||
          new Set(gone).size !== gone.length) return fail('invalid-response')
      result.deleted.push(...gone)
    } catch {
      fail('delete-failed')
    } finally {
      deleting.clear()
    }
  }

  ctx.connection.fetch.register({
    path: '/api/session-manager/capabilities', methods: ['GET'], requestBody: 'buffered',
    fetch: async () => respond(200, { delete: !closing && canDelete(ctx) }),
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
        for (const id of new Set(ids)) {
          if (!result.deleted.includes(id)) await deleteOne(id, request.signal, result)
        }
        const ok = !result.failed.length && !result.refused.length
        const status = result.deleted.length ? 200 : result.failed.length ? 500 : 409
        return respond(status, { ok, ...result })
      },
    })
  }
}
