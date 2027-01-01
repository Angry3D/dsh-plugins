# Request readings

[中文](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/README.md) · **English**

One pill below the composer or at the right of the DeepSeek Harness conversation header shows how long the first chunk took and whether you're waiting for the model, tools or context compaction.

![The panel of recent requests: a coloured first-chunk column, total time, and output speed with a dash where speed could not be measured](https://raw.githubusercontent.com/Angry3D/dsh-plugins/main/request-meter/docs/preview.png)

The image shows an earlier panel. **0.4.1** removes the sample count row at the top without changing how first-chunk latency or TPS is calculated.

- **During a request**, see the wait, then first-chunk latency alongside the running total. The retry clock starts at the first retry in a continuous wait.
- **Tools and compaction** have their own clocks and take no request rows. Between steps the pill reads “processing”.
- **When idle**, see the median first-chunk latency over the last ten ended requests. Hover over the pill for sample counts. If none has a first chunk, “no first chunk” still opens the history.
- **Click to expand** for failures, cancellations, interruptions and retries. Plain TPS values passed the checks, `≈` means low confidence and `—` means no reliable speed. Hover for the reason.

The meter uses the session events DSH has already loaded. It makes no extra requests and stores no readings on disk.

## Install

DSH range: `>=0.3.0-rc.1 <1.0.0-0`, including later 0.x prereleases. Automated tests use DSH `0.4.0-rc.2` modules with isolated data.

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
