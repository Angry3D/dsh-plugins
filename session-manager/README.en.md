# Session manager

[中文](https://github.com/Angry3D/dsh-plugins/blob/main/session-manager/README.md) · **English**

[English guide](https://github.com/Angry3D/dsh-plugins/blob/main/session-manager/docs/DETAIL.en.md) · [中文说明](https://github.com/Angry3D/dsh-plugins/blob/main/session-manager/docs/DETAIL.zh.md)

Two surfaces over one Host routine: archive, restore and permanently delete
Sessions — and, for a delete, every Session delegated from the one you picked.

- **Row menu — Delete permanently.** On a Session row's "..." menu, an
  *archived* Session gets one extra destructive row. Nothing changes for an
  ordinary conversation.
- **Settings → Session manager.** A full page listing every Session, filtered by
  name, Workspace and state, with archive, restore and delete over a selection
  and per-row batch progress.

## What deletion does

Only archived Sessions can be deleted, and the check runs twice, in the Client
and again in the Host. A Session with a turn in flight is refused; a Session
that is merely resident from earlier in the run is deleted normally.

A delete removes the whole tree, children first, and stops at the first failure
so the parent and untouched descendants stay available for inspection instead of
being orphaned. Each removed Session is then detached from the Host, its
projection-cache checkpoint is dropped, and its Workspace accounting is
released. The confirmation dialog lists the exact titles; the operation is
irreversible.

## After a failed retirement

A resident Session that cannot be retired safely keeps its entire tree fenced:
restores, model steps and further deletion are refused until DSH restarts. That
is deliberate — a retry must not skip a child whose files are gone but whose
live copy still exists. Do not reload or disable this plugin to bypass the
fence.

## Development

From the repository root, without installing anything or starting a service:

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test session-manager/test/host.test.mjs session-manager/test/client.test.mjs
```

The Host suite drives simulated files and registry/Agent lifecycles and never
removes real Sessions. Compatibility with the installed DSH, including the
private retirement methods this plugin relies on, is recorded under Limits in
the [English guide](https://github.com/Angry3D/dsh-plugins/blob/main/session-manager/docs/DETAIL.en.md).
