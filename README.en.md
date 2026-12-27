# DSH plugins

[中文](README.md) · **English**

A growing collection of DeepSeek Harness (DSH) plugin bundles, kept in one
repository and linked into a DSH profile. Each directory is one package.

No build step is required. Harness loads source or configuration directly, so
an edit takes effect when the plugin reloads.

## Plugins

| Package | Default | What it does | Docs |
|---|---|---|---|
| [`session-manager`](session-manager/) | on | Settings page to filter, archive, restore, and permanently delete archived Sessions; also a delete entry in the Session row menu | [EN](session-manager/docs/DETAIL.en.md) · [中文](session-manager/docs/DETAIL.zh.md) |
| [`request-meter`](request-meter/) | on | A reading pill below the composer or at the right of the conversation header: first-chunk latency and total time of the live request, the median first chunk when idle, and the last ten requests with TPS on click | [README](request-meter/README.md) |
| [`trellis-workflow-state`](trellis-workflow-state/) | on | Per-turn Trellis workflow snapshots and `trellis_dispatch` role dispatch inside projects initialized with `trellis init --dsh` | [EN](trellis-workflow-state/docs/DETAIL.en.md) · [中文](trellis-workflow-state/docs/DETAIL.zh.md) |
| [`mastergo-mcp`](mastergo-mcp/) | off | Connects MasterGo's design MCP server; the access token is read from the credential store | [EN](mastergo-mcp/docs/DETAIL.en.md) · [中文](mastergo-mcp/docs/DETAIL.zh.md) |

`mastergo-mcp` is off by default. While enabled it costs roughly 20k tokens of
context on every request, for every Session in the profile, so turn it on for a
design task and off when the task ends.

`request-meter` is published to npm as `@relaxcoder/dsh-request-meter`; the
other packages stay `private: true` and are installed from this repository.
Their versions record how much each package has moved rather than resolving
anything.

## Requirements

- DeepSeek Harness within the target package's `engines.dsh` range; see [Compatibility](#compatibility).
- A DSH profile whose Plugin Manager can install a local directory.
- Before linking `request-meter` locally, run `pnpm install --frozen-lockfile` in its directory to install runtime dependencies.

## Installing

Point Plugin Manager at one package directory (**Plugins → Add plugin**), or use
the agent tool:

```text
plugin_manager  action:install_bundle  target:/absolute/path/to/dsh-plugins/session-manager
```

The profile records a `link:` dependency, so this checkout stays the source of
truth and a later edit applies after the plugin reloads. Install only the
packages you want.

## Developing

A plain source edit needs nothing but a reload of the plugin row. A change to a
bundle patch (`cordis.patch.yml`) or to a manifest needs a reinstall:

```text
plugin_manager  action:remove_bundle   target:@local/<name>
plugin_manager  action:install_bundle  target:/absolute/path/to/dsh-plugins/<dir>
```

Renaming a package needs the same pair: the old dependency has to go before the
new one can be installed, otherwise the install reports `already-installed`.

Test suites live in `test/` beside the packages that have them. Run them with the
Electron binary that ships with DSH, not a system `node`:

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/*.mjs request-meter/test/*.mjs session-manager/test/*.mjs trellis-workflow-state/test/*.js
```

Several tests resolve DSH packages from inside `app.asar`, which an ordinary
Node runtime cannot read.

## Compatibility

`engines.dsh` controls loading, not which versions have been tested. DSH includes
prereleases, so `<1.0.0-0` excludes even the first 1.0 prerelease.

| Package | DSH range | Check on upgrade |
|---|---|---|
| `request-meter` | `>=0.3.0-rc.1 <1.0.0-0` | Session events, display positions and settings persistence |
| `trellis-workflow-state` | `>=0.3.0-rc.1 <1.0.0-0` | Workflow context and subagent dispatch |
| `mastergo-mcp` | `>=0.3.0-rc.1` | Built-in MCP client configuration |
| `session-manager` | `>=0.4.0-rc.1 <1.0.0-0` | Check archive status and descendant activity before delegating deletion to DSH. Filtering, archive and restore remain available without deletion support. |

Run the tests and check the affected features on DSH upgrades. An in-range
upgrade alone needs no release. Adapt to incompatible APIs or narrow the range.
The version boundary tests check admission only and never touch real sessions.

## Versioning

One version per package. A version is an anchor, not a resolution input, so it
moves only when the anchor earns its keep:

- before publishing or handing a package to someone else;
- to mark a revision worth returning to;
- after a change that alters behaviour you rely on.

Routine commits leave `version` alone; otherwise the field becomes noise and
every merge conflicts on it. Tag a released revision with the package name,
because the repository holds several packages:

```bash
git tag dsh-session-manager@0.2.0
```

Start at `0.x` and stay there while the shape is still moving. `1.0.0` promises
a stable surface to depend on, and nothing here has that yet.

## Layout

```text
.
├── session-manager/        # Host half (index.js) + Client half (client.js)
├── request-meter/
├── trellis-workflow-state/ # Host only, plus role briefs under roles/
└── mastergo-mcp/           # configuration-only bundle: no JavaScript
```

Each package carries a `package.json`, a `cordis.patch.yml` bundle patch, its
`locale/`, an `icon.svg`, and `docs/` with the detail page for both languages.

## Secrets

No credential belongs in this repository. `mastergo-mcp` reads its token through
`${credential:MG_MCP_TOKEN}`; the value lives in `~/.dsh/.credentials.yaml`
(mode `0600`, outside the repository) and is redacted from diagnostics.

## License

MIT, see [LICENSE](LICENSE).
