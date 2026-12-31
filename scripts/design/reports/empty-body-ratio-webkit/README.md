# Empty-body ratio in WebKit: the decision set

WebKit's limit for
[shared-state cases](../../../../docs/design/README.md#shared-state-and-per-call-case), 6.86, was
placed from this set. For per-call cases the set alone would keep 1.42, but repset judges calibrated
ones at 1.51 on every runtime, a limit placed from
[the first decision set](../empty-body-ratio-decision/README.md). `empty_body_ratio.py`'s
`placement` table reads the set's three cells. It prints the outcome of
[record 11](../../../../docs/design/timing.md#11-a-body-too-close-to-the-empty-body-fails)'s fixed
procedure, once for shared-state cases in WebKit and once for per-call cases.
[The confirmation set](../empty-body-ratio-webkit-confirmation/README.md) holds a second run of the
same three cells.

## What ran

`scripts/design/timing/measure-empty-body-ratio.ts` with `--runtime webkit`, with a clean tree and a
current `dist/`, driven from Node v26.15.0. Each cell holds 310 accepted rounds. Each round opens
one fresh headless browser for each of the 12 bodies of
`scripts/design/timing/empty-body-ratio.bench.ts`. Each browser is one process of the set. Each page
reads its body and the empty body of its kind, without the empty-body check. The browser is WebKit
27.2, the build playwright-core 1.66.0 pins, and every kept line names it. Each cell's `header.txt`
names every start with its commit and arguments, the machine, and each try's quiet wait and its
start and end one-minute load.

| Cell        | Commit    | Machine                                                                           | Load                                                                                                            | Argument       |
| ----------- | --------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------- |
| `m2-light`  | `a1127ac` | Apple M2 Max, Darwin 25.6.0                                                       | lightly loaded: each round waits for a one-minute load under 2.00 and is rejected when it ends at 3.00 or above | `--wait-quiet` |
| `m2-load16` | `a1127ac` | Apple M2 Max, Darwin 25.6.0                                                       | 16 busy workers beside every round, no round rejected                                                           | `--load 16`    |
| `runner`    | `3da4fd6` | AMD EPYC 9V45 96-Core Processor, Linux 7.0.0-1024-azure (a GitHub Actions runner) | no busy workers, no quiet wait, no round rejected                                                               | none           |

The two commits differ in one figure of the code: `3da4fd6` lowered the shortest body the
calls-per-sample cap allows for, from 0.1 ns to 0.01 ns. The runner needs it. At `a1127ac`, 3074 of
its 3100 shared-state processes (310 rounds of 10 bodies) failed in `calibration`. WebKit's empty
body reads about 0.1 ns per call there, so it asked for more calls per sample than the cap. That
run's cell is not kept. On the M2 Max no process reached the old cap, and the new one changes
nothing under it.

The runner's cell is the `design-evidence-webkit-empty-body-probe` artifact of the
`webkit-empty-body-probe` job of `.github/workflows/design-evidence.yml`. The job checks that the
runner reports the EPYC 9V45 before it measures; a job that landed on another CPU stopped there and
was run again.

One process failed: in `m2-load16`, round 107, `object-2`, the page did not load within 30 s. Its
line keeps the error, and the cell holds 309 readings of that body.

`m2-light` holds four starts; the last three continued the series with `--resume`. The first was
paused after round 261 to free the machine. The second and third ended before round 266, because the
one-minute load had not fallen under 2.00 when the quiet wait ran out. In `m2-load16` the first of
eight starts measured every round, and the seven after it found nothing left to measure.

## Rejected rounds

Only `m2-light` rejected rounds. Each of these rounds was accepted on its second or third try. The
readings of the rejected tries are kept under `m2-light/rejected/`. The table lists each try
rejected for its end load, with its start and end load:

<!-- docs CODE
  src="../../tables/measure-empty-body-ratio-empty-body-ratio-webkit-m2-light-rejected.txt"
  lang="text"
-->

```text
# rounds rejected for their end load: each try's start and end one-minute load
round  try  start load  end load
    9    1        1.88      5.72
   17    1        1.98      3.29
   19    1        1.84      3.71
   43    1        1.87      4.67
   43    2        1.85      5.01
   97    1        1.88      3.52
  104    1        1.77      4.45
  131    1        1.53      5.33
  132    1        1.62      6.84
  146    1        1.96      7.08
  146    2        1.67      4.81
  158    1        1.67      4.25
  166    1        1.99      5.29
  173    1        1.74      4.05
  184    1        1.88      5.70
  194    1        1.92      5.48
  218    1        1.79      6.51
  218    2        1.87      5.40
  229    1        1.91      3.33
  233    1        1.86      4.91
  237    1        1.62      3.10
  241    1        1.60      3.25
  252    1        1.90      4.50
  255    1        1.73      7.36
  291    1        1.91      5.33
  291    2        1.64      4.45
```

<!-- /docs -->
