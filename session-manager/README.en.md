# Session manager

[中文](https://github.com/Angry3D/dsh-plugins/blob/main/session-manager/README.md) · **English**

Open **Settings → Session manager** to filter sessions by name, workspace and archive status. Archive, restore or permanently delete a selection with per-row progress. The **…** menu on an archived session also offers deletion.

Plugin 0.2.1 targets DSH `>=0.4.0-rc.1 <1.0.0-0`. For a local installation, select this directory under **Plugins → Add plugin**.

## Before you confirm deletion

**Deletion cannot be undone.** Only an archived session can be selected as the root of a deletion. DSH also deletes its subagent and side-conversation descendants, even when they are not archived. Ordinary forks and rewind branches remain intact.

The plugin refuses deletion if it detects activity in any of these sessions or cannot verify their status. After preflight it calls DSH's `workspaceRegistry.deleteSession` instead of manipulating directories or caches. Filtering, archiving and restoring remain available without deletion support.

Partial failure does not roll back completed deletions. Refresh and review the remaining sessions before retrying. See the [English guide](docs/DETAIL.en.md) or [中文说明](docs/DETAIL.zh.md).

## Development

From the repository root, without installing anything or starting a service:

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test session-manager/test/*.mjs
```

Tests use isolated data and never delete real sessions.
