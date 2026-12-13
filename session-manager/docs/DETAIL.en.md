# Session manager

Two surfaces over one Host routine:

1. **Row menu — Delete permanently.** On a Session row's "..." menu, an
   *archived* Session gets one extra destructive row. Nothing changes for an
   ordinary conversation.
2. **Settings → Session manager.** A full page that lists every Session,
   filters by name and Workspace, and archives, restores, or permanently
   deletes the ones you select.

## Session manager

- **Filters.** Session name (substring, case-insensitive), Workspace (including
  an *Ungrouped* bucket for Sessions accounted to no Workspace), and state
  (all / archived only / active only). Both pickers are custom listboxes — native
  `<select>` is avoided on purpose — with a fixed-position popup, so the panel's
  scroll column cannot clip them, and full keyboard support (arrows, Home/End,
  Enter, Escape).
- **One scrolling region.** The shell gives a Settings section a scrollable
  content column. The page measures that column, sizes itself to it, and keeps
  the title, filters, batch bar, and column header outside the scroll — only
  the row list scrolls, so the batch actions stay in reach no matter how far
  down the list a selection is made.
- **Two columns.** *Session* and *Actions*, declared once as a shared grid
  template so the header and the body cannot drift apart. Each row leads with
  its archived/active tag, then the title, with Workspace and last update on a
  dimmer second line. The header's leading cell is a tri-state select-all
  checkbox. Row actions are icon buttons (archive, restore, delete) with
  `title` and a per-row accessible name.
- **Batch bar.** Always present at a fixed 40px height, showing the selected
  count against the filtered total. Its buttons only exist while something is
  selected and are laid out without wrapping, so the table below never moves,
  and each button is labelled with the number of rows it will actually touch.
- **Row actions** are icon buttons with a custom hover/focus tooltip rather
  than the native `title` popup; the store lives outside React state so
  sweeping across rows repaints the tooltip alone.
- **Mixed selections never widen an action.** Archiving acts only on the
  active rows, restoring and deleting only on the archived ones; the rest are
  skipped, not converted. The confirmation dialog lists exactly the Sessions
  it will delete and says how many active rows it is leaving alone.
- **Delegated children.** Sessions spawned by an agent stay hidden, as they are
  in the sidebar, and are removed together with their parent.
- **Navigation icon.** The page registers its own `settings.section.icon`; the
  Settings shell otherwise falls back to a generic gear for any section that
  registers none.

## Accessibility

The page exposes real structure so screen readers and the macOS accessibility
tree can read and drive it: the root is a labelled `section`, the list is a
`table` of `row` / `columnheader` / `cell` nodes, each row checkbox carries the
Session title as its accessible name, the header checkbox exposes the mixed
state through `indeterminate`, and results are announced through `status` /
`alert` live regions.

## Batch progress

The Host removes Sessions one at a time, so the Client asks for one Session per
request. Each finished Session advances a single `{ done, total }` reading,
published to **both** surfaces that can be visible at the time: the page's batch
bar, and the confirmation dialog that covers it.

- The dialog carries its own progress bar, because it is modal — a readout on
  the page underneath would be hidden exactly while the work runs.
- One request per Session, not one per batch. A batch could only move the
  readout once per ten Sessions, and a selection smaller than a batch moved it
  exactly once, after the last removal had already finished. The extra round
  trips cost milliseconds next to the removal itself.
- Every reading is followed by a frame. React batches everything written in one
  synchronous run, so without that yield a reading is merged into the next one —
  and the reading issued after the last Session used to be merged with the clear
  that followed it, leaving the bar at `0 / n` for the whole run and then
  removing it with the dialog.
- The finished reading stays on screen while the catalog reloads; the bar is
  cleared only when the dialog is about to close.
- Finished rows leave the selection as their removal completes, so the table
  shrinks in step with the readout.
- A Session whose request fails to reach the Host does not abandon the rest: it
  is recorded as a failure and the loop continues.
- Archive and restore use the same reporter, one reading per Session, so a long
  bulk archive is never indistinguishable from a frozen panel.

## What deletion does

1. The Client asks only for Sessions the Workspace registry lists as archived.
2. The Host reserves the parent and its recorded descendants before asynchronous
   checks. Overlapping deletion, restoration, and new model steps are blocked.
   A no-op restore of a fresh absent id joins the registry's serialized write
   queue, allowing any previously admitted restore to finish before the archive
   state is checked again.
3. The Host checks `workspace/session-activity` for the parent and each child.
   Each live Agent must also grant `runMaintenance`; waking input remains queued
   during file work. An unreadable activity answer, busy Agent, or missing
   maintenance API refuses deletion. Archive state and activity are checked
   again immediately before each directory removal.
4. Children are removed before their parent. For each removed directory, the
   Host registers the cache watch and immediately retires the resident Session.
   A filesystem or retirement failure stops the tree, preserving the parent and
   every untouched directory. Retirement failure keeps the affected tree fenced
   from restores, model steps, and further deletion until DSH restarts; a retry
   must not skip a failed resident child whose stored header is already gone.
5. Only after **all Agent maintenance tasks have settled** does the Host drop
   cache records, release Workspace accounting through `workspace.detachSession`,
   and clear archive marks for Sessions whose files and resident copies are gone.
   An unarchiving listener may wait on `agent.whenIdle()`; doing this inside
   maintenance would wait on the operation itself and deadlock.

A missing log is reported as a stale archive-mark cleanup, not a file deletion.
Its resident copy and cache still require cleanup, and a failed archive write
is reported as failure. The Client checks HTTP status and per-Session results,
shows actual deletions together with each failed id and reason, and retains
unsuccessful parent rows in the selection rather than treating HTTP 200 as
complete success.

Step 5 exists because `Workspace.sessionIds` is a durable account, not a live
view. Its getter *filters* ids it can no longer validate, and the registry only
prunes them when that record is next mutated. Explicitly releasing the id avoids
leaving a hidden account behind across restarts.

## The checkpoint a detach writes back

Detaching is also the live-to-cold moment the projection cache checkpoints on,
and that write is fire-and-forget: the cache's `session/disposed` listener starts
it without awaiting it, so the record can land after this plugin already removed
it. The first implementation slept 250 ms per Session and deleted again, which is
a guess with no correct value — a fast disk wastes the wait, a slow one outruns
it and leaves a resurrected record — and it cost 250 ms of wall clock per removed
Session, serialized, which was most of a bulk delete.

Instead, the Host watches the ids it removed and deletes the record the moment it
appears: the storage domain emits `domain/changed` once per durable write, in
write-chain order, carrying the domain, table, key, and operation. Removing a
record that has not been written yet is still done up front, so the common case
needs no second pass at all.

- **Watching is registered before the detach.** The write's event can be
  dispatched before the detach call returns, and a watcher added afterwards would
  miss it.
- **Every write inside the window is removed, not just the first.** A throttled
  checkpoint the cache had already started can land after the detach write,
  because its log flush delays the put, so the watch stays armed and each
  `put` for that key is deleted again.
- **A watch expires after 10 s.** A write that never arrives — a failed
  checkpoint, a composition without the cache — must not keep an entry alive.
  The timer is unref'd so it never holds the process open.
- **The event is the notification, not a transaction.** The write is already
  durable when it fires, so the handler only redoes the delete; a failure there
  is logged by the same routine that handles the first one.

## Retiring stale accounts

Step 5 stops this plugin from creating new dangling ids, but it cannot help with
marks left by an earlier version, or by a Session that disappeared some other
way — a log removed by hand, a run that crashed before finishing a delete.

So on every load the Host runs one sweep over the Workspace registry. It uses
the registry's own prune (`detachSession` funnels into the single `mutate` that
filters unvalidated candidates), which means it can only remove what a normal
write would eventually have removed anyway. Two guards keep it conservative:

- **It needs the raw row.** The check compares the stored `sessionIds` against
  the filtered getter, so it reads the record straight from the `workspace`
  storage domain. Without that domain it stands down rather than guess.
- **A whole record at a time.** `mutate` prunes every unvalidated id in the
  record it writes, so the sweep only touches a Workspace when *every* id it
  cannot validate is genuinely gone — no stored header, no live Session. A
  record that also holds a Session whose `cwd` no longer resolves is left
  alone, because that id is hidden but not dead.

The sweep is fire-and-forget so a slow listing cannot delay activation, and it
reports through the logger. An unreadable session listing skips it entirely:
absence of evidence is not evidence of absence.

## Retiring orphaned checkpoints

The `domain/changed` watch closes the window a fixed wait could only narrow, but
it cannot cover a process that stops between the detach write and the removal.
Nor can it clean up after an earlier version of this plugin, which removed a
Session the sleep-and-retry way.

So on every load the Host also sweeps the `session_projcache` table and retires
every record whose Session is gone — no stored header and no live Session. The
cache is derived data: such a record is never read again, it only occupies
memory and disk, and nothing else deletes it.

- **Fail closed.** An unreadable Session listing stands the sweep down; an
  unreadable cache table does the same. Missing records are re-derived on the
  next checkpoint, so standing down is always safe.
- **It waits for the domain.** The cache plugin opens its domain during its own
  mount, so the sweep retries briefly instead of mistaking "not open yet" for
  "not mounted".
- **A record watched by a running removal is left to that removal**, so the two
  paths cannot fight over the same key.

## Limits

- Only archived Sessions can be deleted, checked twice (Client and Host).
- A Session with a turn in flight is refused; stop it and retry. A Session that
  is merely resident from earlier in the run is deleted normally.
- Deletion is irreversible. The confirmation dialog lists the exact titles.
- This uses the shipped per-file storage layout. With another
  `sessionPersistence` backend the Host reports the Session as unsupported
  rather than guessing a path.
- Verified against installed DSH `0.3.0-rc.1`. `runMaintenance`, `whenIdle`, and
  `workspace/session-unarchiving` have public contracts. Resident Session
  retirement still relies on the runtime methods `liveEntryFor` and
  `detachEntered`, which DSH declares **private**; there is no public Session
  retirement-by-id API. Missing methods refuse resident deletion before file
  removal. A failed retirement after removal preserves the tree's archive marks
  and protection; restart DSH before retrying. Do not reload or disable this
  plugin merely to bypass that protection while the stale Session is resident.
- The projection-cache domain and Workspace-account cleanup are specific to the
  installed storage composition. Cache cleanup failures are logged; writes after
  the 10-second watch window rely on the next load's orphan sweep. These
  operations do not form a filesystem/registry transaction.

## Regression checks

From the repository root, run the Host and Client tests without installing or
starting any service:

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test session-manager/test/host.test.mjs session-manager/test/client.test.mjs
```

The Host suite uses simulated files and registry/Agent lifecycles; it never
removes real Sessions. It covers overlapping operations, maintenance settlement
before `whenIdle` listeners, resident retirement and compatibility failures,
parent preservation after child failure, repeated late checkpoint writes,
watch expiry, and unload. The Client suite covers partial/HTTP failures,
selection retention, and English/Chinese explanations. These checks do not
replace verification against each future DSH version.
