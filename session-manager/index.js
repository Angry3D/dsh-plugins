/**
 * Session manager — Host half.
 *
 * The shipped persistence seam has no delete API, so this plugin removes
 * archived Sessions by (1) proving each id is in the Workspace registry's
 * archive set, (2) removing that Session's storage directory together with the
 * directories of Sessions delegated from it, (3) dropping the matching
 * projection-cache record when that domain is mounted — including a checkpoint
 * the cache writes back after the detach, caught on `domain/changed` instead of
 * being waited out — and (4) dropping the archive mark through the official
 * registry call for every Session it actually removed.
 *
 * Two routes share one routine: a single-id request from the row menu, and a
 * batch request from the Session-manager settings page.
 *
 * @module @local/dsh-session-manager
 */
import { rm, stat, realpath } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

export const name = 'session-manager'
export const inject = ['connection', 'sessionPersistence', 'workspaceRegistry', 'sessions']

/** Exact Fetch route the row menu posts one Session id to. */
const ROUTE_SINGLE = '/api/session-manager/delete'

/** Exact Fetch route the Session-manager page posts a selection to. */
const ROUTE_BATCH = '/api/session-manager/delete-many'

/** Bounds the recursive child walk so a corrupt header graph cannot stall the Host. */
const MAX_DEPTH = 8

/** Upper bound on one batch request, so a giant selection cannot pin the event loop. */
const MAX_BATCH = 200

/** Domain name the shipped projection cache registers; absent when that plugin is not mounted. */
const PROJECTION_CACHE_DOMAIN = 'session_projcache'

/** Table keyed by Session id inside the projection-cache domain. */
const PROJECTION_CACHE_TABLE = 'sessions'

/**
 * How long a removed Session is watched for the checkpoint the projection cache
 * writes back after its detach. Normally that write lands in milliseconds and
 * the record is removed as soon as it does; the cap only stops a Session whose
 * write never arrives from being watched forever.
 */
const CHECKPOINT_WATCH_MS = 10_000

/**
 * How long one retry waits for the projection cache to open its domain, so the
 * load-time checkpoint sweep can look at it. Four attempts bound the wait.
 */
const CHECKPOINT_SWEEP_RETRY_MS = 250

/**
 * @param status - HTTP status for the outcome.
 * @param body - JSON body describing what happened.
 * @returns one JSON response.
 */
function reply(status, body) {
  return Response.json(body, { status })
}

function failureMessage(error) {
  if (error instanceof AggregateError) return error.errors.map(failureMessage).join('; ') || String(error)
  return String(error?.message ?? error)
}

/**
 * Directory holding one Session's log, taken from the backend's own location so
 * no path is reconstructed from an id.
 * @param snapshot - stored Session snapshot.
 * @returns the Session's own storage directory.
 */
function sessionDirectory(snapshot) {
  if (snapshot.location?.kind !== 'jsonl') {
    throw new Error(`session '${snapshot.header.id}' is not backed by a per-Session log`)
  }
  const directory = dirname(snapshot.location.path)
  if (directory === snapshot.location.path || directory.length === 0) {
    throw new Error(`unexpected stored layout for session '${snapshot.header.id}'`)
  }
  return directory
}

/**
 * Collect one Session and every Session delegated from it, breadth first.
 * @param root - the Session named by the caller.
 * @param snapshots - every stored Session snapshot.
 * @returns the root followed by its descendants.
 */
function collectTargets(root, snapshots) {
  const targets = [root]
  const seen = new Set([root.header.id])
  let frontier = [root.header.id]
  for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0; depth += 1) {
    const next = []
    for (const parent of frontier) {
      for (const candidate of snapshots) {
        if (candidate.header.parentSession !== parent) continue
        if (seen.has(candidate.header.id)) continue
        seen.add(candidate.header.id)
        targets.push(candidate)
        next.push(candidate.header.id)
      }
    }
    frontier = next
  }
  return targets
}

export function apply(ctx) {
  // Reserve the whole deletion tree before any asynchronous safety check. This
  // prevents overlapping purge requests and fences newly proposed model steps.
  const deleting = new Set()
  const retirementFailed = new Set()
  const removed = new Set()
  let closing = false
  ctx.effect(() => () => { closing = true }, 'session-manager: deletion lifecycle')
  const deletionBusy = new Error('session-manager: deletion-in-progress')
  const retirementBusy = new Error('session-manager: retirement-failed')
  ctx.on('workspace/session-unarchiving', ({ sessionId }) => {
    if (retirementFailed.has(sessionId)) throw retirementBusy
    if (deleting.has(sessionId) && !removed.has(sessionId)) throw deletionBusy
  })
  function deletionBlocked(session) {
    let current = session
    const seen = new Set()
    for (let depth = 0; current !== undefined && depth <= MAX_DEPTH; depth += 1) {
      const id = current.id ?? current.header?.id
      if (deleting.has(id) || retirementFailed.has(id)) return true
      if (seen.has(id)) return false
      seen.add(id)
      const parent = current.header?.parentSession
      if (typeof parent !== 'string') return false
      if (deleting.has(parent) || retirementFailed.has(parent)) return true
      current = ctx.sessions.get(parent)
    }
    return false
  }
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    if (deletionBlocked(agent.session)) return { kind: 'reject' }
    const decision = await next()
    // Another pre-step middleware can await while a purge acquires its fence.
    return deletionBlocked(agent.session) ? { kind: 'reject' } : decision
  })

  /**
   * Drop the persisted projection checkpoint of one removed Session. The
   * domain is optional: a composition without the cache plugin simply has no
   * record to delete, and a failure here never turns a completed file removal
   * into a failed request.
   * @param sessionId - the Session whose cached checkpoint is dropped.
   */
  async function dropCachedCheckpoint(sessionId) {
    const facility = ctx.get('storageDomain')
    if (facility === undefined) return
    try {
      const domain = facility.get(PROJECTION_CACHE_DOMAIN)
      if (domain === undefined) return
      await domain.table(PROJECTION_CACHE_TABLE).delete(sessionId)
    } catch (error) {
      ctx.logger?.warn?.(`session-manager: projection cache cleanup for '${sessionId}' failed: %s`, error)
    }
  }

  /**
   * Removed Sessions whose detach checkpoint may still be on its way.
   *
   * Detaching makes the projection-cache plugin write one last checkpoint, and
   * its `session/disposed` listener does not await that write: the record can
   * land after this plugin has already dropped it. The earlier implementation
   * slept 250ms per Session and deleted again, which both wasted that time on
   * every removal and still only guessed at how long a disk write takes. The
   * storage domain announces every durable write on `domain/changed` in
   * write-chain order, so the record is now removed the moment it appears.
   *
   * Keyed by Session id; the value is the timeout that stops watching.
   */
  const pendingCheckpointPurge = new Map()

  /**
   * Watch one removed Session for a late checkpoint write.
   *
   * Registering the id before the detach matters: the write's `domain/changed`
   * event can be dispatched before the detach call returns to this routine, and
   * a watcher registered afterwards would miss it.
   * @param sessionId - the Session whose checkpoint should not survive.
   */
  function watchCheckpoint(sessionId) {
    if (pendingCheckpointPurge.has(sessionId)) return
    if (ctx.get('storageDomain') === undefined) return
    const timer = setTimeout(() => {
      pendingCheckpointPurge.delete(sessionId)
    }, CHECKPOINT_WATCH_MS)
    // A pending watch is housekeeping, not work: never hold the process open.
    timer.unref?.()
    pendingCheckpointPurge.set(sessionId, timer)
  }

  /**
   * Drop checkpoints the cache writes back for a Session this plugin removed.
   *
   * One listener serves every Session: the event carries the domain, the table
   * and the key, and only removals this plugin started are tracked. The watch is
   * not dropped on the first write: a throttled checkpoint the cache had already
   * started can land after the detach write, because its log flush delays the
   * put. Every write for a Session that no longer exists is garbage, so each one
   * is removed until the watch window closes.
   */
  ctx.on('domain/changed', (change) => {
    if (change?.domain !== PROJECTION_CACHE_DOMAIN) return
    if (change.table !== PROJECTION_CACHE_TABLE || change.operation !== 'put') return
    if (!pendingCheckpointPurge.has(change.key)) return
    void dropCachedCheckpoint(change.key)
  })

  // Watching is bounded by design: a Session whose write never arrives must not
  // keep a timer alive after the plugin is gone.
  ctx.effect(() => () => {
    for (const timer of pendingCheckpointPurge.values()) clearTimeout(timer)
    pendingCheckpointPurge.clear()
  }, 'session-manager: checkpoint watches')

  /**
   * Whether this Session still has activity that forbids removing its log.
   *
   * Archiving does not unload a Session that was opened during this run, so a
   * mere `sessions.get()` hit only proves residency — not work in flight.
   * `workspace/session-activity` is the documented seam the registry itself
   * consults before archiving: `dsh-agent` answers `turn` while the loop is
   * inside a turn, and `dsh-subagent` answers for running descendants. An empty
   * answer means nothing is writing, so the files can go.
   *
   * @param sessionId - the Session about to be removed.
   * @returns true only when a listener reports live work.
   */
  async function sessionActive(sessionId) {
    // Without the seam, fall back to the conservative residency test the Host
    // used before this fix rather than refusing every removal outright.
    if (typeof ctx.waterfall !== 'function') {
      return ctx.sessions.get(sessionId) !== undefined
    }
    try {
      const activity = await ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
      return !Array.isArray(activity) || activity.length > 0
    } catch {
      // A listener that throws is not evidence of safety: refuse instead.
      return true
    }
  }

  /**
   * Remove one archived Session and everything delegated from it.
   *
   * @param sessionId - Session the caller wants gone.
   * @param snapshots - every stored Session snapshot, listed once per request.
   * @returns the removed ids, the per-Session failures, and a refusal code.
   */
  async function purgeOne(sessionId, snapshots) {
    const refused = code => ({ deleted: [], failed: [], refusal: code })
    const archived = () => ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)
    if (!archived()) return refused('not-archived')
    const root = snapshots.find(entry => entry.header.id === sessionId)
    const targets = root === undefined ? [] : collectTargets(root, snapshots)
    const ids = targets.length === 0 ? [sessionId] : targets.map(target => target.header.id)
    if (ids.some(id => retirementFailed.has(id))) return refused('retirement-failed')
    if (ids.some(id => deleting.has(id))) return refused('in-use')
    for (const id of ids) deleting.add(id)

    // Existing idle Agents own a real maintenance phase, not merely an idle
    // status snapshot: waking input stays queued until all file work settles.
    async function maintain(index, signals, task) {
      if (index === ids.length) return task(signals)
      const agent = ctx.get('agents')?.get(ids[index])
      if (agent === undefined) return maintain(index + 1, signals, task)
      if (typeof agent.runMaintenance !== 'function') return refused('in-use')
      let entered = false
      try {
        return await agent.runMaintenance(signal => {
          entered = true
          return maintain(index + 1, [...signals, signal], task)
        })
      } catch (error) {
        if (!entered) return refused('in-use')
        throw error
      }
    }

    try {
      for (const id of ids) {
        if (closing || await sessionActive(id)) return refused('in-use')
      }
      // A no-op on a fresh, absent id joins the registry's public write queue.
      // Earlier restores have finished durability AND state publication when it
      // returns. It dispatches no target unarchiving hooks and cannot restore the
      // target later if this plugin unloads while the operation is still queued.
      // Do this before maintenance: a queued restore may await an Agent's idle.
      let barrierId
      do { barrierId = `session-manager-barrier-${randomUUID()}` }
      while (ctx.workspaceRegistry.archivedSessionIds.includes(barrierId) || snapshots.some(entry => entry.header.id === barrierId) || ctx.sessions.get(barrierId) !== undefined)
      try {
        await ctx.workspaceRegistry.unarchiveSession(barrierId)
      } catch (error) {
        return { deleted: [], failed: [{ sessionId, message: `archive admission failed: ${failureMessage(error)}` }], refusal: undefined }
      }
      if (closing) return { deleted: [], failed: [{ sessionId, code: 'interrupted' }], refusal: undefined }
      if (!archived()) return refused('not-archived')

      const cwdOf = new Map()
      const outcome = await maintain(0, [], async signals => {
        const cancelled = () => closing || signals.some(signal => signal.aborted)
        for (const id of ids) {
          if (cancelled() || await sessionActive(id)) return refused('in-use')
          const resident = ctx.sessions.get(id)
          if (resident !== undefined && (typeof ctx.sessions.liveEntryFor !== 'function' || typeof ctx.sessions.detachEntered !== 'function')) {
            return { deleted: [], failed: [{ sessionId: id, code: 'detach-unavailable' }], refusal: undefined }
          }
        }
        if (!archived()) return refused('not-archived')
        if (root === undefined) {
          watchCheckpoint(sessionId)
          const detached = await detachResident(sessionId)
          if (!detached) {
            retirementFailed.add(sessionId)
            return { deleted: [], failed: [{ sessionId, code: 'detach-failed' }], refusal: undefined }
          }
          removed.add(sessionId)
          return refused('already-gone')
        }

        const deleted = []
        const failed = []
        // Children go first. On a failure, keep the parent and untouched
        // descendants available for inspection/retry instead of orphaning them.
        const ordered = [...targets].reverse()
        let stopped
        let index = 0
        for (; index < ordered.length; index += 1) {
          const target = ordered[index]
          try {
            const directory = sessionDirectory(target)
            const info = await stat(directory)
            if (!info.isDirectory()) throw new Error(`not a directory: ${directory}`)
            const active = await sessionActive(target.header.id)
            stopped = cancelled() ? 'interrupted' : !archived() ? 'not-archived' : active ? 'in-use' : undefined
            if (stopped !== undefined) break
            // No asynchronous gap between the last archive check and rm.
            await rm(directory, { recursive: true, force: true })
            removed.add(target.header.id)
            deleted.push(target.header.id)
            cwdOf.set(target.header.id, target.header.cwd)
            watchCheckpoint(target.header.id)
            if (!await detachResident(target.header.id)) {
              // A removed child no longer appears in persistence listings. Keep
              // this whole tree fenced so a retry cannot bypass that resident
              // child and delete its parent before the Host is restarted.
              for (const id of ids) retirementFailed.add(id)
              failed.push({ sessionId: target.header.id, code: 'detach-failed' })
              stopped = 'detach-failed'
              index += 1
              break
            }
          } catch (error) {
            failed.push({ sessionId: target.header.id, message: failureMessage(error) })
            stopped = 'interrupted'
            index += 1
            break
          }
        }
        if (stopped !== undefined) {
          if (deleted.length === 0 && (stopped === 'not-archived' || stopped === 'in-use')) return refused(stopped)
          for (const target of ordered.slice(index)) {
            failed.push({ sessionId: target.header.id, code: stopped })
          }
        }

        // Every removed Session was detached immediately after its rm; keeping
        // this phase free of registry writes avoids unarchiving deadlocks.
        return { deleted, failed, refusal: undefined }
      })
      const cleanupIds = outcome.refusal === 'already-gone' ? [sessionId] : outcome.deleted
      for (const id of cleanupIds) {
        await dropCachedCheckpoint(id)
        await detachFromWorkspaces(id, cwdOf.get(id))
        if (ctx.sessions.get(id) !== undefined) continue
        if (!ctx.workspaceRegistry.archivedSessionIds.includes(id)) continue
        try {
          await ctx.workspaceRegistry.unarchiveSession(id)
        } catch (error) {
          outcome.failed.push({ sessionId: id, message: `unarchive failed: ${failureMessage(error)}` })
        }
      }
      // A missing log is only successfully pruned when its archive write also
      // succeeds. Otherwise the routes must expose the cleanup failure.
      if (outcome.refusal === 'already-gone' && outcome.failed.length > 0) outcome.refusal = undefined
      return outcome
    } finally {
      for (const id of ids) {
        deleting.delete(id)
        removed.delete(id)
      }
    }
  }

  /**
   * Drop a removed Session from the one Workspace that owned it.
   *
   * `Workspace.sessionIds` is a durable account, not a live view: its getter
   * filters out ids it can no longer validate, while the stored record keeps
   * them. So a deletion that does not ask the owner to release the id leaves a
   * permanently dangling entry behind. That is also why this cannot pre-check
   * `sessionIds` — the getter would already have hidden the very entry being
   * removed.
   *
   * Only the owning Workspace is written to. `detachSession` funnels through
   * the entity's single `mutate`, which also prunes any *other* unvalidated
   * candidate in that record; calling it on an unrelated Workspace would
   * therefore touch rows this deletion has no business changing.
   *
   * @param sessionId - the Session whose files were just removed.
   * @param cwd - that Session's canonical cwd, which is what the owning
   * Workspace's path must equal.
   */
  async function detachFromWorkspaces(sessionId, cwd) {
    const registry = ctx.workspaceRegistry
    if (typeof registry?.list !== 'function' || cwd === undefined) return
    // Workspace paths are stored canonicalized, so a raw header cwd would only
    // match by accident. `realpath` is the same canon the registry applied; if
    // it fails the entry is already unvalidatable and the registry's own prune
    // will retire it on that record's next mutation.
    let canonical
    try {
      canonical = await realpath(cwd)
    } catch {
      return
    }
    for (const workspace of registry.list()) {
      if (workspace.path !== canonical) continue
      try {
        await workspace.detachSession(sessionId)
      } catch (error) {
        ctx.logger?.warn?.(
          `session-manager: detaching '%s' from workspace '%s' failed: %s`,
          sessionId,
          workspace.id,
          error,
        )
      }
    }
  }

  /**
   * Remove one removed Session from the live store so the sidebar stops
   * rendering it.
   *
   * A Session opened during this run keeps a complete in-memory copy even after
   * its log is gone, so leaving it registered would show a conversation whose
   * files no longer exist. The installed DSH build exposes `liveEntryFor` and
   * `detachEntered` at runtime, but declares both private in SessionStore. This
   * is a version-bound compatibility bridge, not a public retirement API. We
   * verify disappearance; missing methods refuse removal before touching files.
   *
   * @param sessionId - the Session whose files were just removed.
   */
  async function detachResident(sessionId) {
    const session = ctx.sessions.get(sessionId)
    if (session === undefined) return true
    try {
      if (typeof ctx.sessions.liveEntryFor !== 'function' || typeof ctx.sessions.detachEntered !== 'function') return false
      const entry = ctx.sessions.liveEntryFor(session)
      if (entry === undefined) return false
      await ctx.sessions.detachEntered(entry)
      return ctx.sessions.get(sessionId) === undefined
    } catch (error) {
      ctx.logger?.warn?.(`session-manager: detaching '%s' failed: %s`, sessionId, failureMessage(error))
      return false
    }
  }

  /**
   * Read one request body as JSON.
   * @param request - the incoming Fetch request.
   * @returns the decoded value, or undefined when the body is not JSON.
   */
  async function readJson(request) {
    try {
      return await request.json()
    } catch {
      return undefined
    }
  }

  /**
   * Retire Session ids a Workspace still stores but that no longer exist.
   *
   * A Workspace's membership list is a durable account, not a live view: its
   * getter hides ids whose Session is gone, but the stored record only drops
   * them when that record is written again. Deleting an archived Session used
   * to leave such ids behind, and any other way a Session disappears — a log
   * removed by hand, a crashed run — leaves the same mark until the owning
   * Workspace happens to be written for some unrelated reason.
   *
   * The sweep borrows the registry's own prune: `detachSession` funnels into the
   * single `mutate` that filters every unvalidated candidate, so it can only
   * remove ids that a normal write would have removed anyway. That prune covers
   * a whole record at once, so the sweep runs only where it can prove the point
   * — a Workspace whose *every* unvalidated id is genuinely gone. A record that
   * also holds an id with a header but an unusable cwd is left untouched rather
   * than silently ungrouped.
   */
  async function sweepWorkspaceAccounts() {
    const registry = ctx.workspaceRegistry
    if (typeof registry?.list !== 'function') return

    // The gate compares the stored record against the filtered getter, so it
    // needs the raw row. Only the domain table keeps it; without that the sweep
    // cannot prove what it would remove and therefore stands down.
    let table
    try {
      table = ctx.get('storageDomain')?.get('workspace')?.table?.('workspaces')
    } catch {
      table = undefined
    }
    if (typeof table?.get !== 'function') return

    // Fail closed: an unreadable listing is not evidence that Sessions are gone.
    let headers
    try {
      headers = (await ctx.sessionPersistence.list()).map(snapshot => snapshot.header.id)
    } catch (error) {
      ctx.logger?.warn?.(`session-manager: workspace sweep skipped, listing Sessions failed: %s`, error)
      return
    }
    const existing = new Set(headers)
    for (const session of ctx.sessions?.list?.() ?? []) existing.add(session.header.id)

    let retired = 0
    for (const workspace of registry.list()) {
      let raw
      try {
        raw = table.get(workspace.id)?.sessionIds
      } catch {
        continue
      }
      if (!Array.isArray(raw)) continue

      const kept = new Set(workspace.sessionIds)
      const stale = raw.filter(id => !kept.has(id))
      if (stale.length === 0) continue

      const survivors = stale.filter(id => existing.has(id))
      if (survivors.length > 0) {
        ctx.logger?.warn?.(
          `session-manager: workspace '%s' keeps %d unusable-but-present Session(s); left untouched`,
          workspace.id,
          survivors.length,
        )
        continue
      }

      try {
        // One detach is enough: the resulting mutate prunes every stale id.
        await workspace.detachSession(stale[0])
        retired += stale.length
      } catch (error) {
        ctx.logger?.warn?.(`session-manager: workspace '%s' sweep failed: %s`, workspace.id, error)
      }
    }

    if (retired > 0) {
      ctx.logger?.info?.(`session-manager: retired %d stale Session id(s) from Workspace accounts`, retired)
    }
  }

  /**
   * Retire checkpoint records whose Session no longer exists.
   *
   * Removing a Session detaches it, and that detach makes the projection-cache
   * plugin write one last checkpoint. The record is dropped as soon as it
   * appears (`domain/changed`), so a record only outlives its Session when the
   * process stops between the write and the removal — or when an earlier
   * version of this plugin removed a Session the old way. The cache is a
   * derived cache: a record for a Session that no longer exists is never read,
   * it only occupies memory and disk, and nothing else deletes it.
   *
   * Fail closed, like the Workspace sweep: an unreadable Session listing is not
   * evidence that any Session is gone, so the sweep stands down instead.
   */
  async function sweepOrphanedCheckpoints() {
    // The cache plugin opens its domain asynchronously during its own mount, so
    // a sweep that runs first finds no table. Wait for it briefly instead of
    // giving up: a composition without the cache simply exhausts the retries.
    let table
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (attempt > 0) await new Promise(resolve => { setTimeout(resolve, CHECKPOINT_SWEEP_RETRY_MS) })
      try {
        const domain = ctx.get('storageDomain')?.get(PROJECTION_CACHE_DOMAIN)
        table = domain === undefined ? undefined : domain.table(PROJECTION_CACHE_TABLE)
      } catch (error) {
        ctx.logger?.warn?.(`session-manager: checkpoint sweep skipped, cache domain unavailable: %s`, error)
        return
      }
      if (typeof table?.keys === 'function') break
      table = undefined
    }
    if (table === undefined) return

    let keys
    try {
      keys = [...table.keys()]
    } catch (error) {
      ctx.logger?.warn?.(`session-manager: checkpoint sweep skipped, cache table unreadable: %s`, error)
      return
    }
    if (keys.length === 0) return

    let headers
    try {
      headers = (await ctx.sessionPersistence.list()).map(snapshot => snapshot.header.id)
    } catch (error) {
      ctx.logger?.warn?.(`session-manager: checkpoint sweep skipped, listing Sessions failed: %s`, error)
      return
    }
    const existing = new Set(headers)
    for (const session of ctx.sessions?.list?.() ?? []) existing.add(session.header.id)

    // A record watched by a running removal is that removal's business.
    const orphans = keys.filter(id => !existing.has(id) && !pendingCheckpointPurge.has(id))
    if (orphans.length === 0) return

    let retired = 0
    for (const id of orphans) {
      try {
        if (await table.delete(id)) retired += 1
      } catch (error) {
        ctx.logger?.warn?.(`session-manager: retiring checkpoint '${id}' failed: %s`, error)
      }
    }
    if (retired > 0) {
      ctx.logger?.info?.(`session-manager: retired %d checkpoint(s) left by removed Sessions`, retired)
    }
  }

  ctx.connection.fetch.register({
    path: ROUTE_SINGLE,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const payload = await readJson(request)
      const sessionId = payload?.sessionId
      if (typeof sessionId !== 'string' || sessionId.length === 0) {
        return reply(400, { ok: false, code: 'bad-request' })
      }

      let snapshots
      try {
        snapshots = await ctx.sessionPersistence.list()
      } catch (error) {
        return reply(500, { ok: false, code: 'list-failed', message: failureMessage(error) })
      }

      const outcome = await purgeOne(sessionId, snapshots)
      if (outcome.refusal === 'not-archived') return reply(409, { ok: false, code: 'not-archived' })
      if (outcome.refusal === 'in-use') return reply(409, { ok: false, code: 'in-use' })
      if (outcome.refusal === 'retirement-failed') return reply(409, { ok: false, code: 'retirement-failed' })
      if (outcome.refusal === 'already-gone') {
        return reply(200, { ok: true, deleted: [], staleMarkPruned: true })
      }
      if (outcome.deleted.length === 0) {
        return reply(500, { ok: false, code: 'delete-failed', deleted: [], failed: outcome.failed })
      }
      return reply(200, { ok: outcome.failed.length === 0, deleted: outcome.deleted, failed: outcome.failed })
    },
  })

  ctx.connection.fetch.register({
    path: ROUTE_BATCH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const payload = await readJson(request)
      const requested = payload?.sessionIds
      if (!Array.isArray(requested) || requested.length === 0) {
        return reply(400, { ok: false, code: 'bad-request' })
      }
      if (requested.length > MAX_BATCH) {
        return reply(400, { ok: false, code: 'too-many', limit: MAX_BATCH })
      }
      // Keep only the first occurrence of each id and drop non-strings.
      const ids = [...new Set(requested.filter(id => typeof id === 'string' && id.length > 0))]
      if (ids.length === 0) return reply(400, { ok: false, code: 'bad-request' })

      let snapshots
      try {
        snapshots = await ctx.sessionPersistence.list()
      } catch (error) {
        return reply(500, { ok: false, code: 'list-failed', message: failureMessage(error) })
      }

      const deleted = []
      const failed = []
      const refused = []
      const staleMarksPruned = []
      for (const id of ids) {
        const outcome = await purgeOne(id, snapshots)
        if (outcome.refusal !== undefined && outcome.refusal !== 'already-gone') {
          refused.push({ sessionId: id, code: outcome.refusal })
          continue
        }
        if (outcome.refusal === 'already-gone') staleMarksPruned.push(id)
        deleted.push(...outcome.deleted)
        failed.push(...outcome.failed)
      }

      const completed = deleted.length > 0 || staleMarksPruned.length > 0
      const ok = completed && failed.length === 0 && refused.length === 0
      return reply(completed ? 200 : 409, { ok, deleted: [...new Set(deleted)], failed, refused, staleMarksPruned })
    },
  })

  // Self-healing, not a one-off: residue left by an earlier version, or by any
  // Session that disappears outside this plugin, is retired on every load. The
  // sweep is fire-and-forget so a slow listing cannot delay activation, and it
  // reports through the logger rather than failing the plugin.
  void sweepWorkspaceAccounts().catch((error) => {
    ctx.logger?.warn?.(`session-manager: workspace sweep failed: %s`, error)
  })

  // The same self-healing for the projection cache: a checkpoint whose Session
  // is gone can only be left behind by a process that stopped mid-removal.
  void sweepOrphanedCheckpoints().catch((error) => {
    ctx.logger?.warn?.(`session-manager: checkpoint sweep failed: %s`, error)
  })
}
