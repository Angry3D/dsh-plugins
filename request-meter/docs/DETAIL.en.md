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

While a request is in flight its row sits on top and counts as one of the ten: the
list always has ten rows, so it does not change height when a request starts or ends.

## Reading the numbers

| Reading | Span | Notes |
|---|---|---|
| First chunk | `step/start` → the first non-empty text, reasoning or tool-argument fragment | Falls back to the durable assistant stream when the live frame was missed |
| Total | `step/start` → `assistant/message`, one model call | Tool execution is not included |
| TPS | output tokens ÷ (total − first chunk) | The heading carries the unit, so cells hold bare numbers; `—` when there is no usage report or no usable generation window |

`median first` is the median, not the mean: one unusually slow request does not
become the number you see. The sample is the ten rows the dialog lists, so the
figure and the list can always be checked against each other.

## Colour

Three bands — under 10 s green, 10–20 s amber, 20 s and beyond red. The dot always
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
  Statistics are calculated and cached in memory, with no separate metric data
  saved; after a reload, reconnect or session resume, they are rebuilt from the
  loaded session event window. The host persists the position preference across
  restarts. The save layer follows the host's existing configuration override rules.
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
new dependencies also need to be installed. It can also be installed from a local
checkout:

```text
plugin_manager  action:install_bundle  target:/absolute/path/to/dsh-plugins/request-meter
```
