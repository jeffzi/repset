# Empty-body ratio in Chromium: the decision set

This is the set Chromium's empty-body rule was placed from. `empty_body_ratio.py`'s `placement`
table reads its six cells and prints, for shared-state cases in Chromium and for per-call cases, the
threshold the fixed procedure of the record on the ratio to the empty body picks, or that none
separates. `empty-body-ratio-chromium-confirmation` holds a second run of the same six cells.

## What ran

`scripts/design/timing/measure-empty-body-ratio.ts` at repset `3801c25`, with a clean tree and a
current `dist/`, driven from Node v26.15.0. Each cell holds 310 accepted rounds; each round opens
one fresh headless browser per body of `scripts/design/timing/empty-body-ratio.bench.ts`, 12 bodies,
and each page reads its body and the empty body of its kind without the empty-body check. Every kept
line names the Chromium build it ran on. Each cell's `header.txt` names its start, its commit and
arguments, the machine, and each try's quiet wait and its start and end one-minute load.

The set measures both ends of the supported window, three cells each:

| Version                      | Argument                 | Cells                                         |
| ---------------------------- | ------------------------ | --------------------------------------------- |
| Chromium 143, 143.0.7499.192 | `--runtime chromium@143` | `143-m2-light`, `143-m2-load16`, `143-runner` |
| Chromium 160, 160.0.8195.19  | `--runtime chromium`     | `160-m2-light`, `160-m2-load16`, `160-runner` |

Chromium 143 is the oldest milestone `src/chromium-versions.json` listed at `3801c25`. Chromium 160
is the build playwright-core 1.66.0 pins.

| Cell suffix | Machine                                                                           | Load                                                                                                            | Argument       |
| ----------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------- |
| `m2-light`  | Apple M2 Max, Darwin 25.6.0                                                       | lightly loaded: each round waits for a one-minute load under 2.00 and is rejected when it ends at 3.00 or above | `--wait-quiet` |
| `m2-load16` | Apple M2 Max, Darwin 25.6.0                                                       | 16 busy workers beside every round, no round rejected                                                           | `--load 16`    |
| `runner`    | AMD EPYC 9V45 96-Core Processor, Linux 7.0.0-1024-azure (a GitHub Actions runner) | no busy workers, no quiet wait, no round rejected                                                               | none           |

The runner's cells are the `design-evidence-chromium-empty-body-probe-oldest` and
`design-evidence-chromium-empty-body-probe-playwright` artifacts of the evidence workflow's Chromium
probe job. The job checks that the runner reports the EPYC 9V45 before it measures; a job that
landed on another CPU stopped there and was run again.

No process failed. Only the two lightly loaded cells rejected rounds; their headers list each try.
