![The panel of recent requests: a coloured first-chunk column, total time, and output speed with a dash where speed could not be measured](preview.png)

The pill below the composer tells you what you're waiting for and how long it's taking. Click it or press Enter while it has focus to open recent requests. Press Esc to close. The image shows the earlier panel; 0.4.0 adds outcomes, sample counts and speed indicators.

## What it shows

| Moment | Reading |
|---|---|
| A request is running | `first 0.8s · total 3.4s`, or `waiting 1.2s` before the first chunk arrives |
| A request is retrying | `retrying 12s` starts at the first retry notice in a continuous wait, including backoff and the new attempt, until new output or the end of the request |
| Tools or context compaction | Time in this stage. Overlapping tools run on one clock, from the first call to the last result |
| Between steps | `processing`, with elapsed turn time if its start is known |
| A request just ended | If no other activity takes over, the reading stays until three seconds after the request ended |
| The session is idle | `median first` over the last ten ended requests. If none has a first chunk, `no first chunk` still opens the history |
| Nothing measured yet | below-composer mode hides the pill but reserves its existing space; header mode renders nothing and leaves no blank space |

The panel holds ten rows. A waiting, streaming or retrying request takes the first row. Tools, compaction and processing take none. `Ended: first chunk 7/9 · reliable TPS 5/9` means that seven of the nine ended requests on screen had a first chunk and five passed the speed checks. A request in flight is not in the denominator.

The time column marks failed, cancelled, interrupted or incomplete requests and retry counts. A successful retry is not a failure. Hover for the local completion time and a failure category such as a timeout or rate limit, never the raw upstream error. After 24 hours the column shows whole days; after 30 days it shows the local date.

## First chunk and total time

One model step is one request. Retries in that step share a row. A turn may have several rows.

- **First chunk** runs from `step/start` to the first meaningful output: text, reasoning, a tool name or tool arguments. It need not be the first visible character. Committed streams correct the live reading, preserving any first output from a failed attempt.
- **Total** runs from `step/start` to `assistant/message`, including retries within the step but not tool execution afterwards. Without a final message, the end of the step or turn closes the row. During a retry the running figure shows the retry wait; the ended row shows the whole step.
- **Median first** uses measured first chunks in the last ten ended requests. Missing values are not zeros. A retry can still contribute a first chunk even when it has no TPS.
- **Colours**: green below 10 s, amber from 10 s to under 20 s, red from 20 s. Until the first chunk arrives, the dot tracks the full wait from the request start, even during retries. Tools, compaction and missing readings use a neutral dot.

## Reading TPS

TPS is the final message's output token count divided by generation time in seconds (total minus first-chunk latency). It uses raw milliseconds, not rounded cells, and does not count fragments as tokens. It measures what DSH observes, not the model's internal speed.

| Display | Meaning |
|---|---|
| `80` | Passed the checks and counts toward reliable TPS |
| `≈102` | Low confidence: a short generation window, bunched output or an unusual rate |
| `—` | No reliable speed, e.g. retries, interruptions, missing usage or one-shot output. Not zero and not necessarily a failure |
| Blank | The request is still in flight |

Hover over `≈` or `—` for the reason. For example, a first chunk at 851 ms and an end at 949 ms both display as `0.9s`. Ten tokens spread across those 98 ms give `≈102`; all ten arriving at once give `—`.

### How 0.4.0 rates a sample

These are display heuristics, not limits on model performance. A reason to withhold a speed takes precedence over low confidence.

1. Only normally completed, unretried messages with valid usage and timing qualify. The meter shows `—` for generation under 50 ms, over 5,000 TPS, or a span between first and last meaningful output shorter than `max(10 ms, 10% of generation time)`.
2. It marks `≈` for generation under 250 ms, output spread over less than half the generation window, over 1,000 TPS, or over 400 TPS when generation accounts for less than 20% of total time.
3. When generation takes less than 20% of total time, lasts under 250 ms or exceeds 1,000 TPS, the meter compares earlier samples from the same session, provider and model. Above four times the median, it shows `—`. Below a 5% share, the limit drops to twice the median and too few samples means `≈`.
4. A comparison needs at least three earlier samples. Each session keeps up to eight provider/model pairs and nine qualifying samples per pair. Only reliable speeds with at least a 20% generation share enter the baseline. Samples can precede the ten visible rows and never replace this request's own rate. Loading older history may change a confidence mark but not the original timings.

## Limits

- Only the loaded DSH event window and session state are used. No extra history or model requests, session-log writes or metric uploads. Only the position preference persists. Readings update incrementally in memory and rebuild on reconnect or resume.
- Timers pause when the page is hidden and catch up on return. A manual compaction start found only in history, without a matching end, does not start a clock.
- When the header position is selected, an embedded view without a header slot
  does not show the pill and does not fall back to below the composer.
- Narrow screens may show an abbreviated reading. The full information remains
  available in the popover and accessible labels (aria).

## Choose the display position

1. Open **Plugin management → Request readings details → Display settings**.
2. Under **Capsule position**, select either **Below composer** or **Conversation header right**.
3. Click **Save**. The pill moves to the chosen position when saving succeeds.

The right of the recent-requests panel's header carries a one-press switch (a top edge with one arrow
pointing at the target position): it moves the pill to the other position, switching
immediately when it succeeds. It reads and writes the same single `position`
setting as the form above: `composer` (below the composer, the default) or
`header` (conversation header right). Only one position is used at a time. A
refused switch explains itself under the panel's heading and leaves the pill
where it is.

By default, the position setting is shared by sessions in the current profile,
not saved separately for each session. The save layer follows the host's existing
configuration override rules, and the choice survives a restart.

## Development

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/*.mjs
```

Run from the package directory. Contract tests use DSH's stream and session statistics modules with synthetic inputs. Other tests cover replay, retries, tools, compaction, speed confidence, virtual clocks, both positions and settings lifecycles.
These tests need no browser or React renderer and do not verify visual layout.
The configuration test uses the real Schema, preferring package dependencies.
In DSH Desktop, with `DSH_INSTALL_DIR` pointing to the host installation directory,
it can borrow the installed Schema through the bundled Electron binary's
ASAR-aware loading, without installing a temporary copy.

During local linked development, source edits apply after the plugin reloads.
Changes to `cordis.patch.yml` or `package.json` require reassembling the plugin;
new dependencies also need to be installed. It can also be installed from a local
checkout:

```text
plugin_manager  action:install_bundle  target:/absolute/path/to/dsh-plugins/request-meter
```
