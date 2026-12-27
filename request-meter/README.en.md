# Request readings

[中文](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/README.md) · **English**

A DeepSeek Harness plugin that puts one reading pill below the composer or at
the right of the conversation header and answers one question: how fast did this
model request start?

![The panel of recent requests: a coloured first-chunk column, total time, and output speed with a dash where speed could not be measured](https://raw.githubusercontent.com/Angry3D/dsh-plugins/main/request-meter/docs/preview.png)

- **While a request runs** — the first-chunk latency, then the running total.
- **While it retries** — how long it has been waiting, counted from the first
  failure rather than from the request.
- **When the session is idle** — the median first chunk of the ten most recent
  requests.
- **On click** — the last ten requests, each with its first chunk, total time and
  TPS (tokens per second).

## Install

DSH range: `>=0.3.0-rc.1 <1.0.0-0`, including later 0.x prereleases. Automated tests run on DSH `0.4.0-rc.1`.

```bash
dsh plugin add @relaxcoder/dsh-request-meter
```

Below the composer by default, with no configuration needed.

## Choose the display position

Open **Plugin management → Request readings details → Display settings**, pick
**Below composer** or **Conversation header right**, and click **Save**. Or open
the pill and press the switch at the right of the panel's header to move it in
one press.

## More

How the numbers are measured, the colour bands, the limits and the development
notes are in the [English detail page](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/docs/DETAIL.en.md),
with a [中文详情](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/docs/DETAIL.zh.md) companion.

## License

MIT.
