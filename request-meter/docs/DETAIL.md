![The panel of recent requests: a coloured first-chunk column, total time, and output speed with a dash where speed could not be measured](preview.png)

A reading in the composer dock that answers one question: how fast did this model
request start?

## What it shows

| Moment | Reading |
|---|---|
| A request is running | `first 0.8s · total 3.4s`, or `waiting 1.2s` before the first chunk arrives |
| A request is retrying | `retrying 89s`, counted from the first failure rather than from the request |
| The request just finished | the same reading, held for three seconds |
| The session is idle | `median first 1.1s` over the last ten requests |
| Nothing measured yet | hidden, with its width still reserved |

Click the pill, or press Enter while it has focus, for the last ten requests —
each with its first chunk, total time and output speed.

## Reading the numbers

| Reading | Span | Notes |
|---|---|---|
| First chunk | `step/start` → the first non-empty text, reasoning or tool-argument fragment | Falls back to the durable assistant stream when the live frame was missed |
| Total | `step/start` → `assistant/message`, one model call | Tool execution is not included |
| Speed | output tokens ÷ (total − first chunk) | `— tps` when there is no usage report or no usable generation window |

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
- Nothing is written to the session log and no extra model call is made. After a
  reload the history is rebuilt from the session record, so it survives.

## Where to find it

The dock row under the composer, at its right edge, beside the host's own
statistics pills. It needs no configuration.
