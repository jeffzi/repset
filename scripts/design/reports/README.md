# Design report sets

Each directory here is one report set: the starts of one command line at one commit, or, for a set
split into cells, of one command line and one commit per cell, with the files it kept. The design
records under `docs/design/` read these sets through the tables `task design-tables` writes to
`scripts/design/tables/`, as `<script>-<set>-<table>.txt`. Each script prints its other tables from
a kept set on request. A table changes only through its script or its set.

Every set's header names its commit, with a clean tree and a current `dist/`, the machine, the
arguments, and each run's or round's quiet wait and its start and end one-minute load. A set
measured by `run.ts` keeps its header in `<series>-set.txt` and one `<series>-NN.txt` per run; a set
measured by a round script keeps it in `header.txt`. Reports are stored formatted and compressed, as
`.json.gz` (`task prepare-design-reports`).

Under busy workers, a round script's header prints the same start load for every round of a start:
the load read once, before the workers started. The start of
`empty-body-ratio-confirmation/m2-load16` that ran rounds 1 to 141 prints 23.37 for each of them.

The commits the sets name belong to pull request branches; the table under [The sets](#the-sets)
gives each commit's pull request. `main` receives squash merges, so none of them is on `main`. Fetch
the branch, or `refs/pull/<number>/head` with the number from that table, to check a set out at its
commit.

## Machines and load

- **The M2 Max:** Apple M2 Max, Darwin 25.6.0, Node v26.13.1 and Bun 1.4.4, or Node v26.15.0 and Bun
  1.4.5 for the sets at `62f71c0`, `1b44363`, `1ef90dd` and `5dc0d9d`. Every set but the runner's
  was measured there from a git checkout built at its commit.
- **The runner:** a GitHub Actions `ubuntu-latest` runner whose CPU read AMD EPYC 9V45 96-Core
  Processor, Linux 7.0.0-1020-azure, Node v26.13.1 and Bun 1.4.4. The evidence workflow
  (`.github/workflows/design-evidence.yml`) checks the CPU before it measures; a job that drew
  another CPU was run again alone.
- **The Chromium sets:** `empty-body-ratio-chromium` and its confirmation ran Chromium
  143.0.7499.192 and 160.0.8195.19, driven from Node v26.15.0, on the same M2 Max and on runners
  whose CPU read the same EPYC 9V45, under Linux 7.0.0-1024-azure.
- **The WebKit sets:** `empty-body-ratio-webkit` and its confirmation ran WebKit 27.2, driven from
  Node v26.15.0, on the same M2 Max and on runners whose CPU read the same EPYC 9V45, under Linux
  7.0.0-1024-azure.
- **The fixed-count set:** `empty-body-ratio-fixed-count` ran Node v26.15.0 and Bun 1.4.5 on the
  same M2 Max and on a runner whose CPU read the same EPYC 9V45, under Linux 7.0.0-1024-azure.
- **Lightly loaded** (`--wait-quiet`): before each run or round the series waits for a one-minute
  load under 2.00, and rejects a run or round that ends at 3.00 or above, the quiet load plus the
  measuring process's own busy thread. A rejected run or round is measured again; a start allows
  three tries per run or round it still asks for. The decision set is the exception: measured before
  the end rule changed, it rejected a round that ended at 2.00 or above, as its header states.
- **Under busy workers** (`--load 8`, `--load 16`): that many workers spin beside every run or
  round, and none is rejected for its load.
- **On the runner:** no busy workers, no quiet wait, and nothing rejected for its load.
- **With no quiet wait:** the two `memory-spread` sets ran on the M2 Max while it was in use, at
  one-minute loads of 3.68 to 10.08, and nothing was rejected for its load. The records quote their
  bytes per call, never their timings.

The one-minute load is an exponentially weighted average of the number of runnable threads, with a
time constant of one minute. The end load of a run longer than a minute describes mostly its last
minute, not the whole run.

Headers written at `704a247` print each load rounded to the nearest hundredth; from `4f2dd9d` they
print it rounded down, so a load under a threshold never prints at it. Round 56 of
`empty-body-ratio-confirmation/m2-light` prints an end load of 3.00 and was accepted: its load was
under 3.0.

## The sets

Each set was measured on the branch of one pull request, at one commit, except the two WebKit sets,
whose runner cell ran at a different commit from their M2 Max cells:

| Commit    | Pull request | Sets                                                                                                                                                                                                                 |
| --------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `f6af5ef` | #41          | `empty-body-ratio-decision`                                                                                                                                                                                          |
| `704a247` | #41          | every set not listed in another row                                                                                                                                                                                  |
| `4f2dd9d` | #41          | `empty-body-ratio-bench-m2`                                                                                                                                                                                          |
| `3801c25` | #55          | `empty-body-ratio-chromium` and `empty-body-ratio-chromium-confirmation`                                                                                                                                             |
| `62f71c0` | #59          | `timing-loop-variants-collection`, `timing-loop-variants-order`, `timing-loop-variants-empty`, `timing-loop-variants-loop-warmup`, `timing-loop-variants-per-call-warmup` and `empty-body-ratio-warmup-confirmation` |
| `1b44363` | #62          | `memory-pass-variants-collection` and `memory-pass-variants-start`                                                                                                                                                   |
| `1ef90dd` | #63          | `memory-spread-time-and-memory` and `memory-spread-memory-only`                                                                                                                                                      |
| `a1127ac` | #66          | the two M2 Max cells of `empty-body-ratio-webkit`                                                                                                                                                                    |
| `3da4fd6` | #66          | the runner's cells of `empty-body-ratio-webkit` and `empty-body-ratio-webkit-confirmation`                                                                                                                           |
| `f21cda4` | #66          | the two M2 Max cells of `empty-body-ratio-webkit-confirmation`                                                                                                                                                       |
| `5dc0d9d` | #66          | `empty-body-ratio-fixed-count`                                                                                                                                                                                       |

"Records" names the records of `docs/design/` that read each set.

| Set                                      | Script and bench file                                                                                               | Arguments                                                                                                            | Measured            | Machine and load        | Records                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------- | ----------------------- | -------------------------------------------- |
| `aa-m2-light-1`                          | `contests/run.ts` on `contests/aa.bench.ts`                                                                         | `--wait-quiet --runtime node,bun --contest-repetition-count 100`                                                     | 1 run               | M2 Max, lightly loaded  | Contests 1, 2, 4, 5, 6, 7, 8, 9; Timing 4, 6 |
| `aa-m2-light-2`                          | `contests/run.ts` on `contests/aa.bench.ts`                                                                         | `--wait-quiet --runtime node,bun --contest-repetition-count 100`                                                     | 1 run               | M2 Max, lightly loaded  | Contests 1, 2, 4, 6, 8                       |
| `aa-m2-load8`                            | `contests/run.ts` on `contests/aa.bench.ts`                                                                         | `--load 8 --runtime node,bun --contest-repetition-count 100`                                                         | 1 run               | M2 Max, 8 busy workers  | Contests 1, 2, 4, 6, 8                       |
| `aa-m2-load16`                           | `contests/run.ts` on `contests/aa.bench.ts`                                                                         | `--load 16 --runtime node,bun --contest-repetition-count 100`                                                        | 1 run               | M2 Max, 16 busy workers | Contests 1, 2, 4, 6, 8                       |
| `aa-runner`                              | `contests/run.ts` on `contests/aa.bench.ts`                                                                         | `--runtime node,bun --contest-repetition-count 100`                                                                  | 1 run               | runner                  | Contests 1, 2, 4, 5, 6, 8; Timing 4, 6       |
| `gaps-m2`                                | `contests/run.ts` on `contests/gaps.bench.ts`                                                                       | `--runs 20 --wait-quiet`                                                                                             | 20 runs             | M2 Max, lightly loaded  | Contests 8                                   |
| `floor-m2`                               | `contests/run.ts` on `contests/floor.bench.ts`                                                                      | `--runs 5 --wait-quiet --contest-repetition-count 100`                                                               | 5 runs              | M2 Max, lightly loaded  | Contests 7                                   |
| `count-pair-<runtime>-<case>`            | `contests/count.ts` on `contests/count.bench.ts`                                                                    | `--runtime <runtime> --case <case> --rounds 12 --wait-quiet`                                                         | 12 rounds each      | M2 Max, lightly loaded  | Contests 9                                   |
| `count-sweep-<runtime>-<case>`           | `contests/count.ts` on `contests/count.bench.ts`                                                                    | `--runtime <runtime> --case <case> --counts <six counts> --rounds 12 --wait-quiet`                                   | 12 rounds each      | M2 Max, lightly loaded  | Contests 9; Timing 4                         |
| `judge-cost-m2`                          | `contests/judge-cost.ts`                                                                                            | `--wait-quiet`                                                                                                       | 5 rounds            | M2 Max, lightly loaded  | Contests 4                                   |
| `empty-body-ratio-decision`              | `timing/measure-empty-body-ratio.ts` on `timing/empty-body-ratio.bench.ts`                                          | per cell; see [the decision set's README](empty-body-ratio-decision/README.md)                                       | 310 rounds per cell | three cells             | Timing 11                                    |
| `empty-body-ratio-confirmation`          | `timing/measure-empty-body-ratio.ts` on `timing/empty-body-ratio.bench.ts`                                          | `m2-light`: `--wait-quiet`; `m2-load16`: `--load 16`; `runner`: none                                                 | 310 rounds per cell | three cells             | Timing 11                                    |
| `empty-body-ratio-warmup-confirmation`   | `timing/measure-empty-body-ratio.ts` on `timing/empty-body-ratio.bench.ts`                                          | `m2-light`: `--wait-quiet`; `m2-load16`: `--load 16`                                                                 | 310 rounds per cell | two M2 Max cells        | Timing 11                                    |
| `empty-body-ratio-chromium`              | `timing/measure-empty-body-ratio.ts` on `timing/empty-body-ratio.bench.ts`                                          | per cell; see [the Chromium set's README](empty-body-ratio-chromium/README.md)                                       | 310 rounds per cell | six cells               | Timing 11                                    |
| `empty-body-ratio-chromium-confirmation` | `timing/measure-empty-body-ratio.ts` on `timing/empty-body-ratio.bench.ts`                                          | as `empty-body-ratio-chromium`                                                                                       | 310 rounds per cell | six cells               | Timing 11                                    |
| `empty-body-ratio-webkit`                | `timing/measure-empty-body-ratio.ts` on `timing/empty-body-ratio.bench.ts`                                          | per cell; see [the WebKit set's README](empty-body-ratio-webkit/README.md)                                           | 310 rounds per cell | three cells             | Timing 11                                    |
| `empty-body-ratio-webkit-confirmation`   | `timing/measure-empty-body-ratio.ts` on `timing/empty-body-ratio.bench.ts`                                          | as `empty-body-ratio-webkit`; see [the WebKit confirmation's README](empty-body-ratio-webkit-confirmation/README.md) | 310 rounds per cell | three cells             | Timing 11                                    |
| `empty-body-ratio-fixed-count`           | `timing/measure-empty-body-ratio.ts` on `timing/empty-body-ratio.bench.ts`                                          | per cell; see [the fixed-count set's README](empty-body-ratio-fixed-count/README.md)                                 | 310 rounds per cell | three cells             | Timing 11                                    |
| `empty-body-ratio-bench-m2`              | `contests/run.ts` on `timing/empty-body-ratio.bench.ts`                                                             | `--runs 59 --keep-going --wait-quiet --runtime node,bun`                                                             | 59 runs             | M2 Max, lightly loaded  | Timing 11                                    |
| `empty-body-ratio-bench-runner`          | `contests/run.ts` on `timing/empty-body-ratio.bench.ts`                                                             | `--runs 59 --keep-going --runtime node,bun`                                                                          | 59 runs             | runner                  | Timing 11                                    |
| `timing-loop-variants-collection`        | `timing/timing-loop-variants.ts` on `timing/timing-loop-variants.bench.ts`                                          | `--measure collection --rounds 100 --wait-quiet`                                                                     | 100 rounds          | M2 Max, lightly loaded  | Timing 10                                    |
| `timing-loop-variants-order`             | `timing/timing-loop-variants.ts` on `timing/timing-loop-variants.bench.ts`                                          | `--measure order --rounds 100 --wait-quiet`                                                                          | 100 rounds          | M2 Max, lightly loaded  | Timing 12                                    |
| `timing-loop-variants-empty`             | `timing/timing-loop-variants.ts` on `timing/timing-loop-variants.bench.ts`                                          | `--measure empty --rounds 12 --wait-quiet`                                                                           | 12 rounds           | M2 Max, lightly loaded  | Timing 12                                    |
| `timing-loop-variants-growth`            | `timing/timing-loop-variants.ts` on `timing/timing-loop-variants.bench.ts`                                          | `--measure growth --rounds 12 --wait-quiet`                                                                          | 12 rounds           | M2 Max, lightly loaded  | Timing 4                                     |
| `timing-loop-variants-loop-warmup`       | `timing/timing-loop-variants.ts` on `timing/timing-loop-variants.bench.ts`                                          | `--measure loop-warmup --rounds 100 --wait-quiet`                                                                    | 100 rounds          | M2 Max, lightly loaded  | Timing 5, 6, 9                               |
| `timing-loop-variants-per-call-warmup`   | `timing/timing-loop-variants.ts` on `timing/timing-loop-variants.bench.ts`                                          | `--measure per-call-warmup --rounds 100 --wait-quiet`                                                                | 100 rounds          | M2 Max, lightly loaded  | Timing 14                                    |
| `top-level-await`                        | `timing/top-level-await.ts` on `timing/with-top-level-await.bench.ts` and `timing/without-top-level-await.bench.ts` | `--rounds 100 --wait-quiet`                                                                                          | 100 rounds          | M2 Max, lightly loaded  | Timing 22                                    |
| `memory-pass-variants-collection`        | `memory/memory-pass-variants.ts`                                                                                    | `--measure collection --rounds 59 --wait-quiet`                                                                      | 59 rounds           | M2 Max, lightly loaded  | Memory 4                                     |
| `memory-pass-variants-start`             | `memory/memory-pass-variants.ts`                                                                                    | `--measure start --rounds 59 --wait-quiet`                                                                           | 59 rounds           | M2 Max, lightly loaded  | Memory 5                                     |
| `memory-spread-time-and-memory`          | `contests/run.ts` on `memory/memory-spread.bench.ts`                                                                | `--runs 20 --runtime node --contest-repetition-count 1 --measure time,memory`                                        | 20 runs             | M2 Max, no quiet wait   | Memory 14, 16                                |
| `memory-spread-memory-only`              | `contests/run.ts` on `memory/memory-spread.bench.ts`                                                                | `--runs 20 --runtime node --contest-repetition-count 1 --measure memory`                                             | 20 runs             | M2 Max, no quiet wait   | Memory 14, 16                                |
| `pilot-<set>`                            | as `<set>`                                                                                                          | as `<set>`, at `--rounds 12`                                                                                         | 12 rounds each      | M2 Max, lightly loaded  | none                                         |

Script paths are under `scripts/design/`. The four count pairs cover `setup-per-call` and
`shared-state-1us`, and the four count sweeps `shared-state-50ns` and `shared-state-1us`, each on
Node and on Bun. A sweep's six counts are 1/8, 1/4, 1/2, 1, 2 and 4 times the count its case
calibrates to, rounded to a whole number; its header names them.

A pilot set ran 12 rounds of the script whose rounds it sized: `count-pair-*`,
`timing-loop-variants-collection`, `-order` and `-empty`, and `top-level-await`. The set itself then
ran the rounds the pilot asked for, at least 12 and at most 100. The three `timing-loop-variants`
pilots sized the sets first measured at `704a247`; the sets at `62f71c0` ran the same number of
rounds. No record quotes a pilot's figure as a comparison's result.

Every run of both `empty-body-ratio-bench-*` sets exits 1, and the sets keep every one: the bench
holds bodies that fail the empty-body check by design.

The run of `aa-runner` exits 1 too, and the set keeps it. On Bun, both `aa-allocating` contenders
failed the empty-body check in their first repetition, reading 4.813 and 4.898 ns per call against
an empty body of 3.451 and 3.541 ns, so that contest was not judged. Every other contest finished.
The four M2 Max A/A runs exit 0.

## What each set depends on

A set describes the code at its commit. It depends on `src/`, `package-lock.json`, `mise.lock`, the
script that measured it, with the modules of `scripts/design/` the script imports, and its bench
file. For a set measured by `run.ts`, the script is `run.ts` and `command.ts`. A change to any of
them that changes what the set measures, or which of its runs or rounds it accepts, means measuring
that set again; a change to how a script prints means printing its tables again.

`4f2dd9d` changed `accepted-runs.ts`, which every script imports. A run kept as failed, which only
`run.ts` with `--keep-going` keeps, is now rejected when it ends at 3.00 or above under
`--wait-quiet`, and loads print rounded down. Of the `704a247` sets, only
`empty-body-ratio-bench-m2` had kept such runs, so it alone was measured again at `4f2dd9d`. Every
other set accepts the same runs and rounds under `4f2dd9d`, and its tables print the same.

`0ede270` gave Node's shared-state cases a loop warmup before their first timing attempt, and every
per-call case a warmup of at least 500 ms. Every set at an earlier commit was measured without them.
These were measured again at `62f71c0`, which holds both:

- `timing-loop-variants-collection`, `-order` and `-empty`, because the loop warmup now runs between
  what they vary and the first attempt.
- The two M2 Max cells of the empty-body confirmation, as `empty-body-ratio-warmup-confirmation`,
  because both warmups change the body's side of the ratio and not the empty body's.

The memory pass changed after `704a247`, which read `heapUsed`: it now counts allocations with V8's
sampling heap profiler, and doubles up to its starting calls. `memory-pass-variants-collection` and
`memory-pass-variants-start` were measured again at `1b44363`, and the two `memory-spread` sets at
`1ef90dd`, on that pass.

The A/A sets' discard and warmup counts, and `timing-loop-variants-growth`, describe the code before
both warmups. Timing records 4 and 6 say so. The other empty-body sets, the runner's cells included,
were not measured again: their ratios describe the code before both warmups. A page gets no loop
warmup, so in the two Chromium sets only the per-call floor is missing. The two WebKit sets were
measured with it. The fixed-count set was measured with both in the code, but a shared-state case at
a fixed count gets no loop warmup. Every other remaining set that compares contenders or variants
gave them all the same warmup.

## Rejected and interrupted rounds

Two runs were rejected, both in `empty-body-ratio-bench-m2`, and each was accepted on its next try.
Their headers are kept under the set's `rejected/` directory.

| Set                         | Run | Try | Start load | End load |
| --------------------------- | --- | --- | ---------- | -------- |
| `empty-body-ratio-bench-m2` | 34  | 1   | 1.58       | 3.55     |
| `empty-body-ratio-bench-m2` | 57  | 1   | 1.96       | 7.26     |

The rejected rounds of the decision set, of the two WebKit sets and of the fixed-count set are
listed in their READMEs: [the decision set's](empty-body-ratio-decision/README.md),
[the WebKit set's](empty-body-ratio-webkit/README.md),
[its confirmation's](empty-body-ratio-webkit-confirmation/README.md) and
[the fixed-count set's](empty-body-ratio-fixed-count/README.md). The two WebKit sets and the
fixed-count set keep the readings under `m2-light/rejected/`; the decision set's are kept outside
the repository.

The table below lists the rejected rounds of every other set, each with its start and end one-minute
load; each was accepted on its next try. The set's header lists each one. The sets at `62f71c0` and
`3801c25` keep the readings under their `rejected/` directories; the others' are kept outside the
repository.

| Set                                                   | Round | Try | Start load | End load |
| ----------------------------------------------------- | ----- | --- | ---------- | -------- |
| `empty-body-ratio-confirmation/m2-light`              | 124   | 1   | 1.89       | 3.66     |
| `empty-body-ratio-confirmation/m2-light`              | 154   | 1   | 2.00       | 3.09     |
| `empty-body-ratio-confirmation/m2-light`              | 184   | 1   | 1.94       | 3.09     |
| `empty-body-ratio-confirmation/m2-light`              | 244   | 1   | 1.85       | 3.21     |
| `empty-body-ratio-warmup-confirmation/m2-light`       | 25    | 1   | 1.77       | 4.66     |
| `empty-body-ratio-warmup-confirmation/m2-light`       | 158   | 1   | 1.87       | 3.43     |
| `empty-body-ratio-warmup-confirmation/m2-light`       | 243   | 1   | 1.81       | 6.57     |
| `empty-body-ratio-chromium/143-m2-light`              | 19    | 1   | 1.62       | 3.29     |
| `empty-body-ratio-chromium/143-m2-light`              | 24    | 1   | 1.84       | 30.59    |
| `empty-body-ratio-chromium/143-m2-light`              | 154   | 1   | 1.92       | 3.32     |
| `empty-body-ratio-chromium/160-m2-light`              | 90    | 1   | 1.90       | 3.10     |
| `empty-body-ratio-chromium/160-m2-light`              | 231   | 1   | 1.69       | 3.04     |
| `empty-body-ratio-chromium/160-m2-light`              | 290   | 1   | 1.53       | 3.15     |
| `empty-body-ratio-chromium/160-m2-light`              | 310   | 1   | 1.88       | 3.16     |
| `empty-body-ratio-chromium-confirmation/143-m2-light` | 259   | 1   | 1.89       | 5.35     |
| `empty-body-ratio-chromium-confirmation/160-m2-light` | 123   | 1   | 1.41       | 9.29     |
| `timing-loop-variants-loop-warmup`                    | 35    | 1   | 1.77       | 8.59     |
| `timing-loop-variants-loop-warmup`                    | 99    | 1   | 1.82       | 3.87     |
| `pilot-top-level-await`                               | 12    | 1   | 1.97       | 3.90     |

The decision set's `m2-light` cell holds ten starts, four of which measured no round; its
`header.txt` lists each one. The READMEs of the two WebKit sets and of the fixed-count set describe
their own starts. Outside those four sets, two starts ended early without a rejection, and the
series continued each with `--resume`:

- `timing-loop-variants-per-call-warmup`: round 19 did not start, because the one-minute load had
  not fallen under 2.00 when the quiet wait ran out. Nothing of that round was measured.
- `empty-body-ratio-confirmation/m2-load16`: the series was paused during round 142 to free the
  machine. The processes that round had finished are kept outside the repository; they were not
  rejected for their load. The round was measured again in full. Shortly before the pause, a short
  benchmark of another library ran on the same machine beside some of the rounds before 142. Those
  rounds are kept, since the cell rejects no round for its load, but they ran beside more than the
  cell's 16 workers.
