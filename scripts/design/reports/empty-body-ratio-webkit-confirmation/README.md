# Empty-body ratio in WebKit: the confirmation set

This set tests the two thresholds that [the decision set](../empty-body-ratio-webkit/README.md)
gives for WebKit, 6.86 for shared-state cases and 1.42 for per-call ones. It confirms both: none of
its 9 shared-state and 6 per-call counts holds a process on the wrong side. It was measured after
the thresholds were placed. `empty_body_ratio.py`'s
[`confirmation` table](../../tables/empty_body_ratio-empty-body-ratio-webkit-confirmation-confirmation.txt)
counts, in each of the three cells, the processes of the removed bodies (`nothing`,
`roots-4-unused`, `per-call-nothing`) at or above their threshold, and those of the placing bodies
(`object-2`, `per-call-sort`) under it. It does not count `counter`, a real body that reads under
6.86 in every process on the M2 Max and in 307 of 310 on the runner. repset judges calibrated
per-call cases at 1.51 on every runtime. The `cells` table shows that this set separates there too:
`per-call-nothing` never reads above 1.161, and `per-call-sort` never under 27.259.

## What ran

This set ran the same command line, bodies, browser and Node version as the decision set, on the
same machines. [The decision set's README](../empty-body-ratio-webkit/README.md) describes them.
Each cell holds 310 accepted rounds of 12 bodies on WebKit 27.2.

| Cell        | Commit    | Machine                                                                           | Load                                                                                                            | Argument       |
| ----------- | --------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------- |
| `m2-light`  | `f21cda4` | Apple M2 Max, Darwin 25.6.0                                                       | lightly loaded: each round waits for a one-minute load under 2.00 and is rejected when it ends at 3.00 or above | `--wait-quiet` |
| `m2-load16` | `f21cda4` | Apple M2 Max, Darwin 25.6.0                                                       | 16 busy workers beside every round, no round rejected                                                           | `--load 16`    |
| `runner`    | `3da4fd6` | AMD EPYC 9V45 96-Core Processor, Linux 7.0.0-1024-azure (a GitHub Actions runner) | no busy workers, no quiet wait, no round rejected                                                               | none           |

`f21cda4` adds WebKit's limit to repset's optimized-away check. The measuring script turns that
check off, so the two commits measure the same thing.

In the accepted rounds, three processes failed, each because the page did not load within 30 s. They
are `object-1` in round 82 and `object-4` in round 284 of `m2-load16`, and `object-8` in round 121
of `runner`. Their lines keep the error, and each of these cells holds 309 readings of that body.
The runner's job ended as failed because of its one error.

`m2-light` holds six starts, each after the first with `--resume`. The first was stopped during
round 1, the second after round 109 and the third while it waited for a quiet machine, each time to
free the machine. The fourth and fifth ended before round 110, because the one-minute load had not
fallen under 2.00 when the quiet wait ran out. The sixth measured rounds 110 to 310.

## Rejected rounds

Only `m2-light` rejected rounds, more than the decision set's cell did, because the machine was in
use for much of the series. The table below lists each try rejected for its end load, with its start
and end load. Each of these rounds was accepted on its second or third try. The readings of the
rejected tries are kept under `m2-light/rejected/`. One of them, `per-call-sort` in round 3's first
try, failed because its browser was closed while it ran; the browser's directory is cut from its
error.

<!-- docs CODE
  src="../../tables/measure-empty-body-ratio-empty-body-ratio-webkit-confirmation-m2-light-rejected.txt"
  lang="text"
-->

```text
# rounds rejected for their end load: each try's start and end one-minute load
round  try  start load  end load
    1    1        1.89      4.26
    1    2        1.84      3.30
    3    1        1.77     40.65
    3    2        1.81      6.09
   12    1        1.81      5.97
   34    1        1.45      6.16
   34    2        1.91      5.14
   59    1        1.64      3.91
   77    1        1.50      4.92
   90    1        1.77      6.25
   94    1        1.32      3.89
   99    1        1.68      3.11
  110    1        1.61      6.43
  113    1        1.77      5.78
  128    1        1.71      3.44
  139    1        1.94      5.17
  140    1        1.85      4.36
  140    2        1.76      3.59
  148    1        1.66      5.42
  149    1        1.93      5.25
  152    1        1.60      5.20
  152    2        1.73      3.90
  154    1        1.74      4.70
  160    1        1.64      5.22
  160    2        1.93      5.32
  162    1        1.85      7.65
  163    1        1.49      5.33
  164    1        1.55      5.53
  173    1        1.51      6.11
  175    1        1.84      4.76
  178    1        1.95      4.93
  188    1        1.91      4.32
  190    1        1.55      5.70
  192    1        1.80      3.20
  198    1        1.51      6.55
  198    2        1.70      3.43
  201    1        1.69      5.25
  210    1        1.76      5.64
  213    1        1.86      7.45
  220    1        1.97      7.07
  220    2        1.95      4.06
  237    1        1.67      6.69
  240    1        1.49      3.25
  241    1        1.57      4.82
  247    1        1.92      6.79
  252    1        1.96      6.00
  259    1        1.85      4.60
  268    1        1.87      3.04
  274    1        1.81      6.70
  279    1        1.71      5.07
  282    1        1.94      7.13
  285    1        1.66      4.15
  301    1        1.65      4.10
  306    1        1.87      4.70
  306    2        1.81      4.52
```

<!-- /docs -->
