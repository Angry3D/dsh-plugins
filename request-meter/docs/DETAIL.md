# Request readings

A standing pill under the composer that answers one question: for this model
request, when did the first chunk arrive and how long did the call take? When
the request settles the pill does not vanish — it falls back to a reading for
the loaded session record, and clicking it shows the last few requests.

## Two states

| Moment | Reading |
|---|---|
| A request is in flight | `waiting 1.2s` / `retrying 5.2s` / `first 0.8s · total 3.4s` |
| A retry is in flight | `retrying 89s`, counted from the **first failure**, not the request |
| The request just settled | the same reading, frozen for 3s, then the session reading |
| Idle | `median first 1.1s` |
| No reading in this session yet | hidden, but its width stays reserved |

`median first` is the **median** first-chunk latency over completed requests with
measured first chunks in the **loaded session record**: sort their first-chunk
times and take the middle one (the mean of the middle two for an even sample).
Compared with the mean, it is less sensitive to an unusually slow request, so it
reads as "what I usually wait", not "what the worst call cost". With very few
samples, even the median can change substantially.

The sample is the Host's **currently loaded session event window**, not a fixed
full-session total. Loading earlier history recalculates the statistics. The
tooltip's "Last N requests" counts completed requests in that window; only those
with measured first chunks contribute to the median.

## Colour

Three length bands: **under 10s green, 10–20s amber, 20s and beyond red**.

- The dot at the pill's left edge always carries the band; with nothing measured
  it stays neutral.
- A figure joins the band only once it leaves the normal range — the first-chunk
  figure, and the elapsed figure while waiting.
- **No phase gets a hue of its own**: the old blue for "requesting" is gone. While
  waiting the dot states the band and the text stays quiet.
- A retry is a warning state: dot and figure both turn amber.
- While a request runs the dot breathes; reduced-motion turns that off.

## Click for the recent list

Click (or Tab to it and press Enter) to open the panel, wearing the same skin as
the host's statistics dialogs: a heading row, a 0.5px rule, then one shared CSS
grid table (time on the left, first chunk, total time and speed on the right).

The heading only says what the list is (the last N requests). The session median
is **not** in the panel: its name lives in the pill and the tooltip, and a bare
seconds figure in the heading corner explains nothing. A **standing question
mark** sits at the right of the heading and explains the one thing in the list
that needs it — on hover (or Tab focus): `— tps: missing usage or a usable
generation window; speed unavailable`.

```
⏱ Last 10 requests                                      ?
────────────────────────────────────────────────────────
                first     total      speed
18:37:12        3.7s      5.7s      462 tps
18:37:04        4.0s      7.2s      299 tps
45m ago         3.0s      3.9s          —
2h ago          3.4s      7.2s      366 tps
```

**This is a table, not ten sentences.** `first`/`total`/`speed` appear once, in
the heading row, instead of riding inside every reading: each row used to spend
about 13 characters of wrapper on 9 characters of information, repeated ten
times, with a ~70px hole between the time column and the readings.

**Both time columns carry English units — `s` and `m`** (`8.2s`, `1m30s`,
`12m34s`) — whatever the UI language. Same reason as the speed column: they share
a table with `tps`, the eye is scanning figures rather than words, and a full-width
CJK unit costs about 12px against a short Latin one's 7px. (The pill keeps the
locale's units, since there the figures hang off the locale's labels.)

**The time column** reads as a wall clock to the second (`18:37:12`) while the
request is inside the last 30 minutes *and* the same day; otherwise it reads as
an age (`45m ago`, `2h ago`). Seconds matter because steps come in bursts — the
measured median gap between requests is 19.5s, and one screen of ten rows often
spans 52 seconds, where a minutes-only clock collapses into `18:41`×8, the same
fault as the `3m ago`×9 it replaced. Past half an hour the age reads better than
arithmetic on a clock, and a request from an earlier day always reads as an age
so a `23:55` can never sit under `00:05` as if the column were unsorted. `just
now` is gone with it: the newest rows carry a clock, so it only ever repeated.

**Alignment** comes from one CSS grid whose rows are `display: contents`, so the
columns line up across rows without fixed pixel widths. Each row is **two
groups**: the row's identity (its time) on the left, its three measurements
right-aligned as one block. The flexible column between them is the gap — about
60px at 24em, growing with the panel, with the two 12px column gaps as a floor on
a narrow viewport — which is deliberate grouping air rather than a hole in the
middle of a sentence. Numeric cells are right-aligned with
`tabular-nums`, so units end on one vertical line. Speed is a step quieter than
the durations (tertiary), leaving the first chunk as the subject. A cell with no
value shows a quiet `—`.

The panel is **as wide as it needs to be, and no wider**: `width: max-content`
with `min-width: 24em` and `max-width: 32em` (about 288px at the default type size,
scaling with the Settings font size).

- Everyday data: the min holds, so it is exactly 24em — the block stays put as
  digit counts change and the side margins stay stable.
- A minute-scale duration widens the first-chunk and total columns *together*
  (the grid shares its tracks), which can exceed the ~39px the everyday shape
  leaves; the dialog then grows by exactly that much. Measured while the units
  were still CJK: at a fixed 24em the row ran 12px into the 16px right padding
  and stopped 3.5px from the card edge. With the English units the full-width
  glyphs are gone and the same worst row (`1m30s` + `12m34s` + `682 tps`) clears
  with ~40px to spare — the yield stays as the guard for longer figures.
- The 32em ceiling keeps it from becoming a banner. It is right-anchored, so it
  grows leftward and never pushes the pill.

**Speed** is `output tokens ÷ (total − first)` — consistent with the two figures
beside it, so dividing them yourself gives the same number. Whole numbers from 10
up (`80 tps`), one decimal below (`4.0 tps`). The unit is written **tps** (tokens
per second), two characters shorter than `tok/s` in the tightest column of the
table. An unavailable speed reads `— tps`: usage or the first-chunk measurement
is missing, the generation window is non-positive, or the estimate exceeds
**9999 tps**. That ceiling is a display guard against treating buffered,
one-piece responses as extremely fast generation; the dash alone does not
identify the cause.

In the list the **first-chunk column carries all three bands**: green under 10s,
amber from 10s, red from 20s — the same scale the pill's **dot** speaks. Read down
the column and each row is a verdict (quick / slow / very slow) instead of a row of
identical figures. The dash (no first chunk ever seen) stays neutral: that is a
missing measurement, not a state. Times, totals and speeds stay neutral, so the
genuinely slow rows stand out on their own. In the pill the first-chunk figure
stays neutral below 10s, then turns amber from 10s and red from 20s, while the dot
always carries the band.

**A hover tooltip appears in the idle state only** — the host's own `Tooltip`
(above, 200ms, portalled), reading `Last 12 requests, median first
chunk 1.1s`. During a request it stays away so it cannot cover ticking numbers.

**The window is the truth, not a running tally**: every figure is folded out of
the Host's session event window on demand, and the plugin accumulates nothing
itself. That is not a matter of taste — it is how three concrete failures were
fixed:

- **A rebaseline** (`replace`: a reconnect re-sends the whole window) — with an
  append-only tally, any request whose end was not observed at that instant is
  lost forever, which measured out to "the pill vanishes right after a request".
- **A resumed session scope** — the Host retains a session only while something
  references it and the plugin *borrows*; once the scope retires and comes back,
  the same session hands out a **new binding object**, so a cache keyed on that
  identity starts from nothing.
- **Loading an older page** (`prepend`) inserts history in front of the window.

Folding is idempotent, so all three replays make the reading *more* correct
rather than reset it. The cost is why folding is split: durable events arrive a
handful of times per step, so refolding the whole window is linear and cheap,
while live chunks arrive per token and a pure-transient batch patches the open
row alone (a test asserts that a token flood never refolds).

**Nothing is written to disk or the session log** — but the reading can be
rebuilt from the session window, so **the list survives a reload**, and sessions
stay independent of one another.

## What the numbers mean

- **First chunk** — the first non-empty text, reasoning, or tool-argument delta
  (or a tool-call name), measured from `step/start` to that chunk's Host timestamp.
  Live frames are used when observed; otherwise the durable compact streams on
  `assistant/attempt` and `assistant/message` are scanned. If a failed attempt
  already produced output, that step keeps its first chunk through later retries
  and history rebuilds; replaying old output does not end an ongoing retry.
- **Total** — `step/start` to `assistant/message`: one model call. Tool execution
  time is not part of it, and a turn with several steps reports several readings.
- **Speed** — output tokens (`usage.outputTokens` on `assistant/message`, or on the
  `usage` stream chunk that arrives first) over the decode window (`total −
  first`), the same denominator the host's statistics use. No usage, a zero
  window, or a quotient above 9999 reads `— tps` instead.

Both boundaries come from the Session event window, which is the same fold the
host's session statistics use, so the durations agree with the statistics dialog.

## Clocks

Durations are always Host timestamps subtracted from each other. The client
clock only pushes the ticking figure forward between two events, and it is
corrected **only from freshly arrived events**: a replayed event's old timestamp
is never mistaken for "now". Taking over a request that is already in flight
therefore does not restart its elapsed clock, and the total can never read
shorter than the first chunk.

## Where it lives

`conversation.composer.dock`, the statistics row under the composer card, at the
far right: the context meter is rendered after the slot, so the registration uses
flex `order` to sit past it. The entry is additive: a fresh id, nothing replaced.

The row is centre-justified as a whole, so a width reserved on one side alone
would push the visible pills off-centre for good. The entry therefore renders an
equal-width invisible spacer at the opposite end: visible content stays centred
and the right slot simply fills in. Both widths share one constant (`15em`, about
180px at the default size), fixed so a number gaining a digit never moves the row.

`em` rather than `px` because the Settings content font size can change: the
reserve then grows with the type instead of clipping the reading. The catch is
that `em` resolves against each element's own `font-size`, so the invisible
spacer and the pill must share one declaration — when the spacer inherits a
different size the two halves differ silently (measured: 102 device px, which
pushed the three host pills 51px right). Both halves spread the same
`RESERVED_STYLE` to lock that down.

The pill is **left-aligned** inside the reserve: its left edge never moves, and a
longer reading eats the slack to its right instead of growing both ways. When a reading
does exceed it (a total crossing a minute, `total 1m05s`), the pill spills a few
pixels into the dock gap on both sides instead of truncating — no information
lost, and the row still does not move.

The pill itself copies the host's `StatsPills.module.css` metrics: `padding 1px
8px`, `border-radius: var(--dsw-radius-sm)`, the hover/expanded
`interactive-bg-hover` fill, and a `separator-primary` dot with 6px side margins.
The one deliberate departure from the host is that the label never ellipsizes.
