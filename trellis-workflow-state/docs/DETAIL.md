# Trellis workflow state

A machine-level DeepSeek Harness plugin that brings two Trellis behaviors closer to the Codex experience: a workflow-state snapshot for each user turn, and explicit Trellis-role dispatch. It activates only inside a project initialized with `trellis init --dsh`.

## What it does

| Capability | How it works |
| --- | --- |
| Workflow state | Reads `.trellis/workflow.md` once on the first model step of each top-level turn, then exposes that turn's state through a DSH dynamic runtime-context snapshot. Tool continuations reuse the same snapshot. |
| Trellis dispatch | Adds a `trellis_dispatch` tool with `implement`, `check`, and `research` roles. It uses the local DSH `spawn` provider, supplies the active task path and role brief to the child, and caps recursion at one level. |
| Ordinary subagents | The existing DSH `subagent` tool remains unchanged for non-Trellis delegation. Unmarked child sessions receive no Trellis role brief. |

## Project gate

Both files must exist in the nearest project root discovered from the session cwd:

- `.trellis/workflow.md`
- `.dsh/skills/trellis-start/SKILL.md`

Project discovery starts from the real session directory. Task directories must resolve below the real `.trellis/tasks` directory, and that directory must remain inside the real project. Missing paths and links to external tasks are rejected. A task's `task.json` and role manifest must also resolve inside that task. Links that stay within these boundaries are supported.

A Trellis project initialized only for Codex is untouched. The plugin is installed in the local DSH profile; a project file does not cause DSH to load or execute plugin code.

## Workflow-state behavior

The first pre-step of each top-level turn reads the task pointer, `task.json`, and `workflow.md`. The plugin caches that result for the remainder of the turn. DSH's runtime-context snapshot mechanism avoids repeating unchanged content and reissues the current snapshot after compaction. A later turn reads the latest task status.

The displayed text is extracted from `[workflow-state:<status>]` blocks in `.trellis/workflow.md`; prompt text is not duplicated in the plugin. With no active task it uses `no_task`; an unreadable active task uses `task_error`; if a matching status block is absent, a short generic fallback points to `workflow.md`.

A direct user prompt containing the configured standalone skip keyword suppresses only Trellis state for that turn. The keyword is read from `.trellis/config.yaml` → `prompt_injection.skip_keyword` using DSH's `js-yaml` dependency; its default is `no-trellis`.

## Trellis-role dispatch

Use `trellis_dispatch` for work that should run as one of the Trellis roles:

- `implement` — make the scoped task changes and run relevant checks.
- `check` — review the completed changes against the task and its requirements.
- `research` — investigate and persist findings without editing code.

The tool requires an active task and runs only through the local `spawn` provider so the child has this plugin available. It adds the internal first-line marker `trellis-role: <role>` and a second-line `trellis-task: <real task path>` binding. The child receives `roles/<role>.md`, that selected task path, and the role's curated JSONL manifest where applicable. Changing or removing the parent's current-task pointer after dispatch does not redirect the child to another task. An unusable binding does not fall back to a different task.

The child's working directory must exist inside the same real Trellis project as the parent. Normal subdirectories and internal directory links work; links outside the project and nested Trellis projects are rejected before a child is started. Research intentionally receives neither implement nor check manifests. Oversized manifests are shortened only by omitting whole entries; the core role rules and task path are retained.

The general `subagent` tool remains available for ordinary independent delegation. Do not use external Codex/Claude subagent providers for Trellis roles because those child sessions do not run this DSH plugin.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Master switch for Trellis workflow context and role briefing. |
| `maxChars` | `4000` | Maximum rendered workflow-state characters. |
| `briefDispatchedRoles` | `true` | Brief explicitly marked child sessions. |
| `roleBudgetChars` | `12000` | Target budget for a child role brief; role rules and task path are never truncated. |

## Local source and validation

The source is tracked in this repository. When a profile already links this directory with `link:`, ordinary source changes take effect after the plugin reloads. They do not require publishing a package. A link alone does not guarantee live hot reload; follow the running plugin manager's result for manifest or patch changes. Renaming or removing a package can break an existing link.

Run the regression suite from the repository root:

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test trellis-workflow-state/test/plugin.test.js
```

The suite uses temporary projects and a captured dispatch service; it does not start real child agents or install a bundle.

## Limits

- Only activates in a project initialized with `trellis init --dsh`; a Codex-only Trellis project is untouched.
- `trellis_dispatch` requires an active Trellis task and the local `spawn` subagent provider.
- Recursion is capped at one level.
- File and config parsing failures never reject an Agent turn; the dispatcher stays unavailable while workflow-state behavior and ordinary DSH tools continue.
