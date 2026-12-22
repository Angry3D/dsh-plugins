# Request readings

[中文](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/README.md) · **English**

A DeepSeek Harness plugin that puts one reading pill below the composer or at
the right of the conversation header and answers one question: how fast did this
model request start? Below the composer remains the default. The two positions
are mutually exclusive, so the pill is never shown twice.

![The panel of recent requests: a coloured first-chunk column, total time, and output speed with a dash where speed could not be measured](https://raw.githubusercontent.com/Angry3D/dsh-plugins/dsh-request-meter@0.3.1/request-meter/docs/preview.png)

The image shows the below-composer position. Changing position does not change
the statistics or the recent-requests panel.

- **While a request runs** — the first-chunk latency, then the running total.
- **While it retries** — how long it has been waiting, counted from the first
  failure rather than from the request.
- **When the session is idle** — the median first chunk of the ten most recent
  requests.
  Median, not mean, so one unusually slow request does not become "what I
  usually wait".
- **On click** — the last ten requests, each with its first chunk, total time and
  output speed in TPS (tokens per second).

No extra model call is made and nothing is written to the session log. Statistics
are calculated and cached in memory, with no separate metric data saved; after
a reload, reconnect or session resume, they are rebuilt from the loaded Session
event window. **The host persists the position preference across restarts. The
save layer follows the host's existing configuration override rules.**

## Install

```bash
dsh plugin add @relaxcoder/dsh-request-meter
```

It can also be installed from a local checkout, which is how it is developed:

```text
plugin_manager  action:install_bundle  target:/absolute/path/to/dsh-plugins/request-meter
```

By default, the plugin appears at the right edge of the dock row below the
composer. No configuration is needed to start using it.

## Choose the display position

Open **Plugin management → Request readings details → Display settings**. Under
**Capsule position**, select either **Below composer** or **Conversation header
right**, then click **Save**. The pill moves to the chosen position when saving
succeeds.

You can also open the pill and press the switch at the **right of the
recent-requests panel's header** — a top edge with one arrow pointing at the
target position — to move it to the other position in one press. It reads and
writes the same configuration as the details page, and the pill moves as soon as
the switch succeeds. The single
`position` setting accepts only `composer` (below the composer, the default) or
`header` (conversation header right). By default, it is shared by sessions in the
current profile, not saved separately for each session. The save layer follows
the host's existing configuration override rules, and the choice survives a
restart.

Only one pill is shown, in the selected position. If an embedded view does not
provide a header slot, selecting the header position leaves the pill absent in
that view; it does not fall back to below the composer. Narrow screens may show
an abbreviated reading. The full information remains available in the popover
and accessible labels (aria).

## How the numbers are measured

| Reading | Span | Notes |
|---|---|---|
| First chunk | `step/start` → the first non-empty text, reasoning or tool-argument fragment | When the live frame was missed (a reconnect, or taking over a running request), the durable assistant stream is used instead |
| Total | `step/start` → `assistant/message` | One model call. Tool execution is not included, so a turn with several steps produces several readings |
| TPS | Output tokens ÷ (total − first chunk) | The unit is in the column heading, so cells hold bare numbers; `—` when unmeasurable (no usage report, no positive generation window, or the quotient exceeds 9999) |

Both boundaries come from the same fold the host's own session statistics use.

Three length bands colour the reading: under 10s green, 10–20s amber, 20s and
beyond red. The dot always carries the band; a figure joins it only once it
leaves the normal range, so a normal request stays quiet.

## Limits

- **The median is the dialog's ten rows, not the session's.** A request outside
  them cannot move the figure, so the pill and the list always agree; loading
  earlier history leaves it unchanged. A request whose first chunk was never
  measured is skipped rather than counted as zero.
- **When there are no readings yet**, below-composer mode hides the pill but
  reserves its existing space to avoid shifting neighbouring pills. Header mode
  renders nothing and leaves no blank space.
- **A retry that never produces output keeps counting.** That is deliberate: the
  figure is the time spent waiting, not the time spent generating.
- **One reading per model call.** A turn that calls tools several times shows the
  latest call, not a sum over the turn.

## Development

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/reading.test.mjs
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/position.test.mjs
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/config.test.mjs
```

The readings test drives the client module with synthetic Session events; the
position test checks mutually exclusive registrations and settings lifecycles.
Neither needs a browser or a React renderer, and neither is a visual-layout test.
The configuration test uses the real Schema, preferring package dependencies.
In DSH Desktop, with `DSH_INSTALL_DIR` pointing to the host installation directory,
it can borrow the installed Schema through the bundled Electron binary's
ASAR-aware loading, without installing a temporary copy.

During local linked development, source edits apply after the plugin reloads.
Changes to `cordis.patch.yml` or `package.json` require reassembling the plugin;
new dependencies also need to be installed.

The full guide is the [English detail page](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/docs/DETAIL.en.md), with a
[中文详情](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/docs/DETAIL.zh.md) companion.

## License

MIT.
