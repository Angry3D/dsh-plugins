# Session manager

Open **Settings → Session manager** to filter sessions by name, workspace and archive status. Choose **Ungrouped** to find sessions outside any workspace. To put old conversations out of sight without losing them, **archive** them. You can restore them later.

## Bulk actions

1. Select individual sessions or use the header checkbox to select the filtered results.
2. Check the count on each action. Archive applies only to unarchived rows. Restore and permanent deletion apply only to archived rows. A mixed selection never archives a row just to delete it.
3. Before confirming permanent deletion, review the titles in the dialog and the scope below. To delete just one archived session and its descendants, use its **…** menu.

Bulk actions process one selection at a time. Progress counts rows processed, not just successful operations.

## What gets deleted?

**Deletion cannot be undone.** Only an archived session can be selected as the root of a deletion. DSH also deletes its subagent and side-conversation descendants, following both kinds of links recursively. **Those descendants need not be archived or visible in the filtered list.** Ordinary forks and rewind branches are not deleted with their parent.

For example, suppose an archived session has an unarchived side conversation and an ordinary fork. Confirming deletion removes the original session and the side conversation but keeps the fork. To keep the side conversation, do not delete its parent.

## If deletion is refused or interrupted

- **Busy or unknown status:** The plugin checks the selected session and the descendants that would be deleted. If it detects activity or cannot complete the check, it does not start that deletion. Verify that related tasks have finished before retrying.
- **Deletion unavailable:** If DSH lacks the required APIs or the storage backend does not support deletion, the plugin never falls back to deleting files itself. Filtering, archiving and restoring remain available.
- **Partial failure or lost connection:** Refresh the list, review the failures and check which descendants remain before retrying. Even if the parent is still present, some children may already be permanently gone. Completed deletions do not roll back.

## Compatibility and safeguards

Starting with plugin 0.2.0, the DSH range is `>=0.4.0-rc.1 <1.0.0-0`. During deletion the plugin blocks overlapping plugin deletions, restores and new model steps for the affected sessions. Preflight and deletion are not atomic. Avoid starting related work in another window while deletion is in progress.

The plugin calls DSH's `workspaceRegistry.deleteSession`. DSH requests that related work stop, acquires write locks, deletes session history and updates workspace, archive and pin records. The plugin no longer removes directories, clears caches or prunes stale archive marks itself. There is no fallback to the old deletion path.
