![The panel of recent requests: a coloured first-chunk column, total time, and output speed with a dash where speed could not be measured](preview.png)

A reading below the composer or at the right of the conversation header that
answers one question: how fast did this model request start? Below the composer
remains the default. The two positions are mutually exclusive, so the pill is
never shown twice. The image above shows the below-composer position.

## What it shows

| Moment | Reading |
|---|---|
| A request is running | `first 0.8s · total 3.4s`, or `waiting 1.2s` before the first chunk arrives |
| A request is retrying | `retrying 89s`, counted from the first failure rather than from the request |
| The request just finished | the same reading, held for three seconds |
| The session is idle | `median first 1.1s` over the last ten requests |
| Nothing measured yet | below-composer mode hides the pill but reserves its existing space; header mode renders nothing and leaves no blank space |

Click the pill, or press Enter while it has focus, for the last ten requests —
each with its first chunk, total time and TPS (tokens per second).

The list shows up to ten rows. A request in flight occupies the top row and counts toward that limit.

After 24 hours the time column shows whole days (`6d ago`). After 30 days it shows the local date (`2026-11-29`). Hover over a time to see the local completion date and time to the second.

## Reading the numbers

| Reading | Span | Notes |
|---|---|---|
| First chunk | `step/start` → the first non-empty text, reasoning or tool-argument fragment | Falls back to the durable assistant stream when the live frame was missed |
| Total | `step/start` → `assistant/message`, one model call | Tool execution is not included |
| TPS | output tokens ÷ (total − first chunk) | The heading carries the unit, so cells hold bare numbers; `—` when there is no usage report or no usable generation window |

TPS, median latency and colour bands use the original millisecond measurements.
Only displayed values are rounded. For example, a first chunk at 851 ms and an
end at 949 ms both display as `0.9s`, but the generation window is 98 ms.
An output of 10 tokens in that window gives about 102 TPS.

`median first` is the median, not the mean, so one unusually slow request has
less influence on the reading.

## Colour

Three bands — under 10 s green, 10 s to under 20 s amber, 20 s and beyond red. The dot always
carries the band; a figure joins it only once it leaves the normal range, so a
normal request stays quiet.

## Limits

- The median covers the ten requests in the dialog, not the whole session; an
  older request outside them cannot move it. A request that never produced a
  first chunk is skipped, not counted as zero.
- One reading per model call, so a turn that calls tools several times shows its
  latest call rather than a sum over the turn.
- A retry that never produces output keeps counting, by design: the figure is
  time spent waiting, not time spent generating.
- Nothing is written to the session log and no extra model call is made.
  The meter caches the last ten completed readings in memory and updates them
  incrementally. Unrelated tool results do not trigger a recalculation. The cache
  does not keep a session alive after the host releases it. A reload, reconnect
  or session resume rebuilds the readings from the loaded session event window.
- When the header position is selected, an embedded view without a header slot
  does not show the pill and does not fall back to below the composer.
- Narrow screens may show an abbreviated reading. The full information remains
  available in the popover and accessible labels (aria).

## Where to find it

By default, the right edge of the dock row below the composer, beside the host's
own statistics pills. No configuration is needed to start using it. You can also
choose the right of the conversation header. Changing position does not change
the first-chunk, total-time, TPS, last-ten-request, median or retry calculations.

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

Run from the package directory. The contract test compares synthetic compact streams with DSH's own session statistics. The readings test drives the client module with synthetic Session events; the
position test checks mutually exclusive registrations and settings lifecycles.
Neither needs a browser or a React renderer, and neither is a visual-layout test.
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
