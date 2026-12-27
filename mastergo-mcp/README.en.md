# MasterGo MCP (enable on demand)

[中文](https://github.com/Angry3D/dsh-plugins/blob/main/mastergo-mcp/README.md) · **English**

A configuration-only bundle that mounts MasterGo's MCP server into DSH's `desktop`
profile.

[English guide](https://github.com/Angry3D/dsh-plugins/blob/main/mastergo-mcp/docs/DETAIL.en.md) · [中文功能说明](https://github.com/Angry3D/dsh-plugins/blob/main/mastergo-mcp/docs/DETAIL.zh.md)

**Usage rule: keep it off, turn it on only when you need it.** Resident tools and
server instructions add context cost. This is not a default that the package
enforces on a fresh install: the current patch does not declare `disabled: true`,
so read the actual state from the **Plugins** page in the sidebar.

## Toggling

```
# on
plugin_manager  action:set_bundle  target:@local/mastergo-mcp  enabled:true

# off
plugin_manager  action:set_bundle  target:@local/mastergo-mcp  enabled:false
```

The **Plugins** page in the sidebar toggles the same thing; the list under
**Settings** is read-only. A toggle changes only the enabled state — the source
stays, and the credential stays in the credential store.

Two things to know:

- **Enabled does not mean connected.** Only after a successful connection can tools
  appear on later turns, subject to DSH's configuration and policy.
- The granularity is the whole profile: while it is on, other Sessions under
  `desktop` can use the server too, not only the current conversation.

## Usage rules

1. Check the previous state before starting a design task. If already enabled,
   use it without turning it off afterward.
2. If disabled, enable it temporarily only when needed and authorized by the user.
   Explain that the change affects the entire profile.
3. Only undo changes made by this task. Check again before restoring the switch.
   If other sessions still need it, the user changed it, or ownership is unclear,
   ask before disabling it. Report the actual result; never infer ownership from
   the topic of a conversation.

## Resident cost

These are observations from an earlier connection, not a fixed per-request token increase.

| Content | Bytes |
|---|---|
| Server instructions (DSL workflow notes) | 46,986 |
| Schema and descriptions of 15 tools | 47,510 |
| **Total** | **94,496 bytes** |

The bundle uses `toolLoading: eager`; enable the bundle only when needed. Both
[DSH 0.3.0-rc.1](https://unpkg.com/@deepseek-ai/dsh-mcp-client@0.3.0-rc.1/README.md#known-limitations-and-deferred-work)
and 0.4.0-rc.1 support on-demand loading, but inherited `tools.restrict()` masks
do not filter tools loaded that way. MasterGo includes write-back operations,
so the bundle preserves existing restrictions rather than trading them for fewer
tool definitions. Server instructions still cost context with either strategy.

## Tools

Structure: `mcp__getPageLayers`, `mcp__getDesignSections`, `mcp__getDsl`,
`mcp__getMeta`
Assets: `mcp__downloadExportAssets`, `mcp__getExportList`, `mcp__extractSvg`,
`mcp__renderLayers`
Code: `mcp__getD2c`, `mcp__applyDesign`, `mcp__getComponentGenerator`,
`mcp__getFlutterGenerator`
Reverse: `mcp__C2d`
Misc: `mcp__getComponentLink`, `version_0_2_26`

Upstream names its tools with the `mcp__` prefix already, so they arrive here
double-prefixed as `mcp__mastergo__mcp__xxx`. Calling them is unaffected.

## Local bundle and network access

A local `link:` means only that the bundle source comes from this machine. It is
not fully offline. The current entry is
`npx -y @mastergo/magic-mcp@0.2.26 --no-prefix`, so the first run, or a
low cache, may download the upstream package and its dependencies; reading a
design also requires access to MasterGo's service.

If downloading the program must be avoided, prepare an already-installed server
entry and review the corresponding launch configuration. This bundle does not
offer that switch today.

## Configuration notes

- `command: npx`, `args: ['-y', '@mastergo/magic-mcp@0.2.26', '--no-prefix']` —
  **pinned on purpose**, so an upstream upgrade cannot break the tool names.
- Store or update `MG_MCP_TOKEN` in DSH's credential store, never in the repository.
  The configuration holds only `'${credential:MG_MCP_TOKEN}'`. With `expandTemplates: true`,
  the client resolves it at runtime and redacts it from diagnostics.
- `failOnStartupError: false` keeps the client in `waiting-credentials` when the
  provider is available but the token is missing. A notification for that reference
  triggers another lookup and a connection attempt if configured. Other initial
  connection failures also follow DSH's retry policy. If tools remain unavailable,
  check connection logs, network access and `npx`, then reload as needed. A missing
  credential provider is a separate failure from a missing token.
- `maxInstructionBytes: 65536`: upstream's instructions are 46,986 bytes, above
  DSH's 32,768 default, which would refuse the connection. Do not put this back
  to the default.
- `toolCallTimeoutMs: 180000`: large layer DSLs are slow to return.

## Pitfalls

- **20 MB per layer.** Going over returns error code 10017; split the request
  with `getPageLayers` instead of retrying the same one.
- **~10 s cold start.** `npx` resolves the package and completes the MCP
  handshake; after that it is normal.
- **With `page_id` in the URL** you must enumerate top-level layers with
  `getPageLayers` first; only a `layer_id` can be fetched directly.

## Offline tests

Run from the repository root. Tests use an in-memory credential stub, never read real
tokens, and do not run `npx` or contact MasterGo.

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test mastergo-mcp/test/*.mjs
```
