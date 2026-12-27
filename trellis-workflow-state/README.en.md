# Trellis workflow state

[中文](https://github.com/Angry3D/dsh-plugins/blob/main/trellis-workflow-state/README.md) · **English**

[English guide](https://github.com/Angry3D/dsh-plugins/blob/main/trellis-workflow-state/docs/DETAIL.en.md) · [中文说明](https://github.com/Angry3D/dsh-plugins/blob/main/trellis-workflow-state/docs/DETAIL.zh.md)

This private bundle adds the current Trellis workflow state to each parent turn and gives an active Trellis project a local `trellis_dispatch` tool for implement, check, and research roles.

## Activation and safety

The bundle is active only when both `.trellis/workflow.md` and `.dsh/skills/trellis-start/SKILL.md` exist. Task pointers are resolved below the real `.trellis/tasks` directory; missing or symlinked paths that resolve outside that directory are rejected. A dispatched child must use an existing directory under the same real Trellis root as its parent, so a nested Trellis project cannot silently replace the parent's workflow.

Only parent sessions with a valid task and a local `spawn` provider see the tool. Dispatch rechecks the task and stops if it changed or disappeared. The child gets one briefing on the first step of its first turn, for the task bound at dispatch. Subsequent messages cannot switch roles. Both current DSH parent relays and legacy direct prompts are supported.

## Configuration

The bundle's defaults are enabled, a 4000-character workflow contribution, role briefings enabled, and a 12000-character role-context budget. Workflow text such as `{{example}}` stays literal. The workflow cap includes both tags and the ellipsis. Role budgets are soft: whole manifest entries are omitted when needed; a manifest line is never cut in half.

## Local development

The source is tracked in this repository. In the profile's local `link:` setup, ordinary source edits are picked up when the plugin row reloads. Manifest or patch changes may require the normal plugin reload/restart reported by the running plugin manager; this document does not promise automatic hot reload for every DSH build.

Run the focused tests with the embedded DSH Node:

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test trellis-workflow-state/test/plugin.test.js
```

No package installation, network access, or profile change is required for these tests.
