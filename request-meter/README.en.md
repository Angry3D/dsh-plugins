# Request readings

[中文](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/README.md) · **English**

A DeepSeek Harness plugin that puts one reading under the composer and answers
one question: how fast did this model request start?

![The panel of recent requests: a coloured first-chunk column, total time, and output speed with a dash where speed could not be measured](https://cdn.jsdelivr.net/npm/@relaxcoder/dsh-request-meter@0.2.2/docs/preview.png)

- **While a request runs** — the first-chunk latency, then the running total.
- **While it retries** — how long it has been waiting, counted from the first
  failure rather than from the request.
- **When the session is idle** — the median first chunk of the ten most recent
  requests.
  Median, not mean, so one unusually slow request does not become "what I
  usually wait".
- **On click** — the last ten requests, each with its first chunk, total time and
  output speed.

Nothing is written to disk and no extra model call is made. Every figure is
folded from the Session event window, which is what lets the reading survive a
reload, a reconnect, and a session resumed from earlier history.

## Install

```bash
dsh plugin add @relaxcoder/dsh-request-meter
```

It can also be installed from a local checkout, which is how it is developed:

```text
plugin_manager  action:install_bundle  target:/absolute/path/to/dsh-plugins/request-meter
```

The plugin appears in the dock row under the composer, at its right edge, and
needs no configuration.

## How the numbers are measured

| Reading | Span | Notes |
|---|---|---|
| First chunk | `step/start` → the first non-empty text, reasoning or tool-argument fragment | When the live frame was missed (a reconnect, or taking over a running request), the durable assistant stream is used instead |
| Total | `step/start` → `assistant/message` | One model call. Tool execution is not included, so a turn with several steps produces several readings |
| Speed | Output tokens ÷ (total − first chunk) | Shown as `— tps` when there is no usage report, no positive generation window, or the quotient exceeds 9999 |

Both boundaries come from the same fold the host's own session statistics use.

Three length bands colour the reading: under 10s green, 10–20s amber, 20s and
beyond red. The dot always carries the band; a figure joins it only once it
leaves the normal range, so a normal request stays quiet.

## Limits

- **The median is the dialog's ten rows, not the session's.** A request outside
  them cannot move the figure, so the pill and the list always agree; loading
  earlier history leaves it unchanged. A request whose first chunk was never
  measured is skipped rather than counted as zero.
- **The reading is hidden until a request completes**, and the space it occupies
  stays reserved so the neighbouring dock pills never move.
- **A retry that never produces output keeps counting.** That is deliberate: the
  figure is the time spent waiting, not the time spent generating.
- **One reading per model call.** A turn that calls tools several times shows the
  latest call, not a sum over the turn.

## Development

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/reading.test.mjs
```

The suite drives the bundled client module with synthetic Session events, with no
browser and no React renderer. It needs the Electron binary that ships with DSH,
because it resolves DSH packages from inside `app.asar`.

A plain source edit applies after the plugin reloads. A change to
`cordis.patch.yml` or to `package.json` needs a reinstall.

The full guide is the [English detail page](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/docs/DETAIL.en.md), with a
[中文详情](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/docs/DETAIL.zh.md) companion.

## License

MIT.
