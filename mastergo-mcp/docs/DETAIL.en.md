# MasterGo design bridge

Connects MasterGo's MCP server to DSH, so the agent can read a design file directly, much like a local file: fetch the layer tree, pull the DSL for one section, render layers to images, or download the assets the designer exported.

## What it does

It starts `npx -y @mastergo/magic-mcp@0.2.26 --no-prefix` over stdio and registers the tools it declares as `mcp__mastergo__<tool>`. Once the bundle is enabled and connected, its tools are available to sessions in that profile without running the process by hand.

## Activation and network access

The sidebar **Plugins** switch affects the whole profile, including other sessions. Check its previous state and only enable it when needed and authorized. Leave it on if it was already on. Only undo changes made by this task; if the user changed the switch, other sessions still need it or ownership is unclear, ask before disabling it.

**Enabled does not mean connected.** If the credential provider is available but `MG_MCP_TOKEN` is missing, the client waits for credentials. When you save the token through DSH, the client retries on the change notification. Other initial connection failures also follow DSH's retry policy. Tools can appear on later turns only after a successful connection.

“Normally disabled” describes this repository's usage convention. The bundle patch does not force new installations to start disabled, and this document does not report the current live enable state.

A bundle linked from a local directory is not fully offline: `npx -y` can download the pinned upstream package and its dependencies, especially on first use or after its cache is cleared. Reading MasterGo designs also requires access to the MasterGo service. For a setup that must avoid package downloads, a separately prepared local server entry and a reviewed launch configuration are required; this bundle currently uses `npx`.

The capabilities fall into four groups:

- **Read structure**: `getPageLayers` lists every layer under a page or container; `getDesignSections` first returns a section overview (name, type, node count, and absolute position for each section), then fetches the full DSL for one section by `sectionIndex`; `getDsl` is the fallback entry point for the same data; `getMeta` supplies metadata for whole-site planning.
- **Fetch assets**: `downloadExportAssets` downloads the assets configured by the designer, `getExportList` lists that configuration without downloading, `extractSvg` extracts the SVG for one layer, and `renderLayers` renders any layer to PNG / JPG / WEBP.
- **Render and inspect**: rendered images come back to the conversation as attachments, so you can check the result before changing code.
- **Generate and write back**: `getD2c` fetches D2C data and writes it to disk, `applyDesign` replaces `@@SVG:key@@` placeholders with real vector icons, and `C2d` syncs code back to the design file.

## Usage

Give the agent a MasterGo link in the conversation, for example:

> Use mastergo to inspect the "top navigation interaction" section in `https://mastergo.com/file/xxx?page_id=74%3A10185`

When the link carries a `page_id`, the service asks the agent to enumerate top-level layers with `getPageLayers` first and restore them one by one; when it carries a concrete `layer_id`, the layer can be fetched directly.

## Known limits

- **A token is required**: the configuration contains only the reference `'${credential:MG_MCP_TOKEN}'`. Update the token through DSH's credential store; never paste it into chat or source files. If tools remain unavailable, check connection logs, network access and `npx`, then reload as needed.
- **20 MB per layer**: a layer over the limit returns error code 10017. Use `getPageLayers` to split it into smaller layers instead of retrying the same call.
- **The first call is slow**: `npx` has to resolve the package and complete the handshake, so a cold start can take a dozen seconds; the server is also slow to return the DSL for a large layer, which is why one tool call is allowed 180 seconds.
- **Tool names have a double prefix**: upstream names the tool `mcp__getDesignSections` itself, so it arrives as `mcp__mastergo__mcp__getDesignSections`. Calls are unaffected.
- **The server sends long instructions**: a successful connection also carries a DSL workflow note, which takes up part of the context.
