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

- Once enabled, the tools become available on **later turns**. Which tools are
  actually presented is decided by DSH's configuration and policy.
- The granularity is the whole profile: while it is on, other Sessions under
  `desktop` can use the server too, not only the current conversation.

## Usage rules

The user only reaches for this occasionally, so an agent that turns the bundle on
must follow these:

1. **Enable it for the current task only.** Never "leave it on just in case".
2. **Turn it off when the task ends** — as soon as the result is delivered or the
   user says it is no longer needed, set `enabled:false` and say so in the reply.
3. **Clean up on discovery.** If a later conversation is clearly unrelated to
   design work and the bundle is still on, switch it off first.
4. Say "I'll turn it off when we're done" when enabling, so the user knows the
   action has a beginning and an end.

The reason: the resident cost applies to every Session in the profile, not just
this conversation.

## Resident cost

These are observations from an earlier connection. Upstream tools and DSH's
on-demand presentation can change what is actually sent; they are not a fixed
per-request token increase.

| Content | Bytes |
|---|---|
| Server instructions (DSL workflow notes) | 46,986 |
| Schema and descriptions of 15 tools | 47,510 |
| **Total** | **~94 KB ≈ 20k tokens per turn** |

One tool alone, `mcp__getDesignSections`, accounts for 9,869 bytes.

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
- `MG_MCP_TOKEN` is not written into the configuration; it is
  `'${credential:MG_MCP_TOKEN}'`. With `expandTemplates: true`, DSH's credentials
  service resolves it at runtime and redacts it in diagnostics. The value lives
  under `refs:` in `~/.dsh/.credentials.yaml` (0600, outside this repository).
  Switching accounts touches that one place, not the code.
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
- The same configuration also exists in Codex. For occasional use, driving it
  there is less effort.
