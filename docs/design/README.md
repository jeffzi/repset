# Design

Why repset measures the way it does, decision by decision. Each document walks through one part of
repset and states each decision with its reason. Some records also name what was tried instead, and
some say when to measure the choice again.

| Document                | What it covers                                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Timing](timing.md)     | How a process times one case, from the clock probe to the checks that keep it honest                                                                  |
| [Contests](contests.md) | How repset tells contenders apart: repetitions, the test, the floor, the defaults                                                                     |
| [Memory](memory.md)     | How `--measure memory` reads the heap bytes one call allocates and what it promises, and how `--measure retained` reads the bytes a call leaves alive |

When you change a constant or rule a record describes, update the record in the same commit, with
the measurement behind the change.

This page has these sections:

- [How a reading is made](#how-a-reading-is-made)
- [Why repset exists](#why-repset-exists)
- [Where the numbers come from](#where-the-numbers-come-from)
- [Glossary](#glossary)
- [Which principles the records apply](#which-principles-the-records-apply)
- [Not yet measured](#not-yet-measured)

## How a reading is made

A contest of two functions, `a` and `b`, shows how the pieces nest. Each level reduces the level
below it to one number.

1. **A sample** is the time of a batch of calls, divided by the number of calls in the batch. The
   batch's size is the case's [calls per sample](#calls-per-sample). A per-call case times each call
   on its own and sums those spans, so its setup and teardown stay off the clock.
2. **A timing attempt** is a run of samples, long enough to fill `minTime` (1000 ms by default) and
   `minSampleCount` (64 by default). For a [shared-state case](#shared-state-and-per-call-case) at a
   [calibrated count](#calibrated-and-fixed-count), repset keeps an attempt only when its median
   sample spans at least 200 [clock steps](#clock-step). Otherwise, or when the attempt fills its
   sample buffer before `minTime` and `minSampleCount` are met, it grows the count and times again,
   up to three attempts. A third discarded attempt fails the case in `calibration`. Every other case
   keeps its first attempt.
3. **A process** warms the body up, times attempts until one is kept or the third is discarded, and
   reports the kept attempt's median sample, as time per call. On Node, a shared-state case at a
   calibrated count also runs in the timing loop for 100 ms before its first attempt, the
   [loop warmup](#loop-warmup). repset starts a fresh process for every case, so no case reads after
   another.
4. **A repetition** starts one fresh process per contender, back to back, in a random order. It
   yields one number per pair of contenders: the log ratio `ln(median_b / median_a)` of the two
   processes' medians.
5. **A contest** runs a [signed-rank test](contests.md#4-an-exact-signed-rank-test) over the
   repetitions' log ratios, one test per pair, and corrects the p values with
   [Holm's method](contests.md#5-holm-over-every-pair-of-a-contest) across the pairs. A pair the
   test proves gets a verdict, unless its ratio sits within the contest's
   [timer floor](contests.md#7-a-pair-within-125-clock-steps-per-call-is-tied). The ratio the
   contest shows is e raised to the
   [Hodges–Lehmann estimate](contests.md#6-the-effect-a-hodgeslehmann-ratio-with-an-exact-interval)
   of the pair's log ratios.

A case outside a contest stops at the process: it runs once per runtime, and its reading is that
process's median.

```mermaid
flowchart TB
    accTitle: How a contest reading nests

    contest["Contest: signed-rank test per pair, Holm across pairs"]
    repetition["Repetition: log ratio of two process medians"]
    process["Process: median sample of the kept attempt"]
    attempt["Timing attempt: a run of samples, kept or timed again"]
    sample["Sample: time of a batch of calls ÷ calls"]

    contest -->|"over every repetition"| repetition
    repetition -->|"one fresh process per contender"| process
    process -->|"up to three attempts"| attempt
    attempt -->|"until minTime and minSampleCount"| sample
```

The [timing](timing.md) records explain the sample, the attempt and the process. The
[contest](contests.md) records explain the repetition and the test.

## Why repset exists

No JavaScript benchmark library met the requirements repset was built for. Most wrap the body in
code that changes how the engine compiles it, and in-process tools read each benchmark after
whatever ran before it. The [vision](../../VISION.md#problem) shows the numbers. These documents
explain how repset avoids both, and what that costs.

## Where the numbers come from

The figures come from measurements run while repset was built, mostly on one Apple M2 Max with Node
26 and Bun 1.4. The `Timing gate calibration` workflow calibrated the timing gate on GitHub's AMD
EPYC and Intel Xeon runners.

The contest records, and the timing and memory records that embed a table, read report sets
committed under `scripts/design/reports/`. A set holds the runs of one command line at one commit.
[The sets' README](../../scripts/design/reports/README.md) gives each set's script, arguments,
machine and load, and each set's header gives every run's one-minute load. `task design-tables` runs
each record's scripts on their sets and writes the tables to `scripts/design/tables/`. A record
embeds the tables it quotes, or names the record that does. A figure no table shows comes from the
measurements the next paragraph describes. The report sets ran on Node 26.13.1 and Bun 1.4.4, on the
M2 Max and on a GitHub-hosted runner with an AMD EPYC 9V45. Ten sets ran on Node 26.15.0 and Bun
1.4.5, on the M2 Max. Six of them measure the loop warmup and the per-call warmup's floor, or were
measured again because of them. The other four, behind memory records 4, 5, 14 and 16, were measured
again because the memory pass changed. The two Chromium empty-body sets ran on Chromium
143.0.7499.192 and 160.0.8195.19, and the two WebKit empty-body sets on WebKit 27.2. All four were
driven from Node 26.15, on the M2 Max and on a GitHub-hosted runner with an AMD EPYC 9V45. The
fixed-count empty-body set ran on Node 26.15.0 and Bun 1.4.5, on the same two machines. On the M2
Max, a lightly loaded run waited for a one-minute load under 2.0 before it started. The other runs
there ran beside 8 or 16 busy workers, except the two sets behind memory records 14 and 16, which
ran with neither.

The other figures come from measurements kept in no report set. Each ran one process at a time,
except timing record 11's counts beside 28 busy workers, which ran 14 at a time on Node 26.15 and
Bun 1.4.5 on the M2 Max. Comparisons ran in alternating back-to-back pairs, or with the order of the
variants rotated each round. Apart from the runs meant to test noise, and timing record 14's at a
`minTime` of 50 ms and 1000 ms, nothing else heavy on the CPU ran alongside. Those of record 14 ran
on Bun 1.4.5 on the M2 Max, at one-minute loads of 7.1 to 9.6. The contests records' worked example
reads one run of `examples/compare.bench.ts`. The other page-server figures in the Chromium parts of
timing records 3, 16 and 24 and memory records 3 and 8 ran on the M2 Max. They used Playwright
1.62.1 (Chromium 151) and 1.66.0 (Chromium 160), at one-minute loads of 3.4 to 4.7. They show that a
page reads values close to Node's, or about half of Node's for memory. They rank nothing against
Node. Memory record 3's figures for recursion ran on the M2 Max, on Chromium 143 and 160. Its
figures for timing with memory measured come from CI runs of the memory-timing check on
GitHub-hosted runners. Timing record 6's figures for WebKit's empty body ran on WebKit 27.2, driven
from Node 26.15, on the M2 Max and on a GitHub-hosted runner with an AMD EPYC 9V45. Timing record
24's figures for a computed import ran on Chromium 160 and WebKit 27.2, driven from Node 26.15, on
the M2 Max, at a one-minute load of 1.8 to 1.9. The WebKit figures of records 5 and 14 ran on the
same WebKit on the M2 Max. Record 9's count of freed objects ran in an emulated Linux container on
the M2 Max. Record 2's ran on the WebKit of Playwright 1.62.1.

Two limits apply throughout:

- **One machine.** Another CPU can move a figure, as the timing gate's calibration shows across
  runner models. A decision's reasoning holds; its exact numbers may not.
- **Memory figures belong to Node's V8,** unless a record names Chromium. V8 is the JavaScript
  engine inside Node. Page sizes, the pass's own bytes and the small-integer range are Node 26's. A
  Node release that changes them can move every memory figure. Chromium's V8 compresses pointers, so
  its bytes are about half of Node's.

### The A/A sets

Five report sets recur across the timing and contest records. Each holds one run of `aa.bench.ts`:
seven bodies, each an [A/A contest](#aa-contest) of two identical contenders, on Node and on Bun, at
100 repetitions. A set's name says where it ran:

- `aa-m2-light-1` and `aa-m2-light-2` ran on the M2 Max, lightly loaded.
- `aa-m2-load8` and `aa-m2-load16` ran on the M2 Max, under 8 and under 16 busy workers.
- `aa-runner` ran on a GitHub-hosted runner with an AMD EPYC 9V45.

## Glossary

The records use these terms without defining them. Engine terms are written for a reader who knows
no compiler internals.

### A/A contest

An A/A contest pits two copies of one function against each other.

### Allocation removal

The optimizer proves that no code outside a function can reach an object the function creates: the
function neither returns it nor stores it anywhere outside. The optimizer then stops allocating that
object.

### Band

The accuracy the memory pass promises: a clean reading lands within the larger of 8 bytes per call
and 0.2 % of what the body allocates.

### Body and case

A body is the function a benchmark times, its `fn`. A case is one registered benchmark: a body with
its name, its `setup` and `teardown`, and its settings. A contest's contenders are cases. In an A/A
set, each body is one contest of two identical cases.

### Calibrated and fixed count

A calibrated count of calls per sample is one repset settles itself, during warmup, by growing it
until a sample spans 200 clock steps. A fixed count is one the user sets with the
`REPSET_CALLS_PER_SAMPLE` environment variable; repset runs it as given.

### Calls per sample

How many calls of the body one sample times together. A short body needs many calls per sample, so
that a sample spans enough clock steps to be read accurately.

### Clean sample and clean pair

A memory sample is clean when no garbage collection ran between its two heap readings. A clean pair
is a body sample and the empty-body sample that follows it, both clean. A sample that is not clean
is flagged.

### Clock step

The smallest change the clock can show. Each measuring process probes it once, when timing starts.
On an Apple M2 Max it is 41 ns. repset sets the shortest a sample may be, and a contest's timer
floor, in clock steps; its warmup and timing budgets are fixed milliseconds.

### Dead-code elimination

Removing work whose result nothing uses. A body that returns a value nobody reads can lose that work
to the optimizer, and its reading then measures less than the body does.

### Empty body

A function that does nothing, timed the same way as the body. Its reading is the cost of the timing
loop alone. repset compares the body against it to catch a body the engine reduced to nothing, and
the memory pass subtracts it to cancel the pass's own bytes.

### Exception region

Code inside a `try`, `catch` or `finally` block. An engine can compile a loop differently when it
sits inside one.

### Family error rate

The probability that a contest makes at least one false claim across all its pairs. Holm's
correction holds it at 0.05, however many pairs a contest has.

### Inlining

Copying a called function's body into its caller, so the call itself disappears. The engine does it
to save the cost of a call. When the engine copies the body into the timing loop, the reading no
longer separates the body from the loop.

### Joint level

The level each interval of a group is set at so that all of them hold together at 95 %:
`1 − 0.05 / k` for a group of k intervals. A table's header names its joint level, such as
`1 − 0.05/14` for the 14 cells of `aa-m2-light-1`, which is 99.64 %.

### Log median

The natural logarithm of a process's median time per call. A repetition's log ratio is the
difference of its two processes' log medians.

### Loop warmup

On Node, the 100 ms a shared-state case at a calibrated count runs in the timing loop itself, after
the first collection and before the first timing attempt. Warmup runs in a loop of its own, so
without it the engine has yet to optimize the timing loop when timing starts.

### Memory pass

The part of a process that reads how many heap bytes one call allocates, when `--measure` includes
`memory`. It runs after timing, with samples of its own.

### Metric and compare, in gymrat

[gymrat](https://github.com/jeffzi/gymrat) times two revisions and compares them. A compare is one
such comparison run. A metric is one reading it compares, such as one body's time on one runtime.
Its noise band is the range of change it treats as noise rather than as a regression.

### Minor and full collection

A garbage collection frees memory the program no longer uses. A minor collection sweeps only the
young generation and is quick. A full collection sweeps the whole heap.

### Null distribution

How a test's statistic would be spread if the contenders were equal. When they are equal, each
repetition's log ratio is as likely to be positive as negative. Every pattern of plus and minus
signs on the ranks is then equally likely, so the signed-rank test finds its null distribution by
counting those patterns.

### One-minute load

An exponentially weighted average of the number of runnable threads, with a time constant of one
minute, as the operating system reports it. The load at the end of a run longer than a minute
describes mostly its last minute.

### On-stack replacement

The engine swaps a running loop's code for optimized code partway through a call.

### P value and two-sided test

A p value is the probability of a result at least as extreme as the one observed, if the two
contenders were in fact equal. A two-sided test counts extremes in both directions, faster and
slower, because repset does not assume which contender is faster.

### Page

A fixed-size block of memory the engine places objects in. V8 fills the young generation's 256 KiB
pages in order, so where an object lands depends on what was allocated before it.

### Phase

The step a case failed in, as the report and the table name it: `failed in calibration` means the
case failed while repset was settling its count. The records name phases such as `calibration`,
`optimized-away` and `child`.

### Pointer compression

A way to build V8 that stores each reference to an object in 32 bits instead of 64, to save memory.
Chrome builds V8 with it, which leaves a small integer 31 bits instead of 32.

### Promotion

Moving a surviving object from the young generation to the old one. Where the objects land in the
old generation decides how close together they sit in memory, which can change how fast a body walks
them.

### Quantized reading

A reading that can only take whole multiples of the clock step. When a sample spans few clock steps,
one step more or less is a large share of it, and the reading jumps between a few values.

### Resident memory

The memory the operating system holds for a process: the engine's heap and everything else the
process uses.

### Robust standard deviation

1.4826 times the median distance of a cell's log ratios from their median. A few far log ratios
barely move it, where they would inflate an ordinary standard deviation.

### Shared-state and per-call case

A shared-state case builds its state once with `setup` for timing, and every timed call of `fn`
reuses it. A run that measures memory or retained bytes beside time runs `setup` again on a runtime
that reads the heap, after timing, and `teardown` releases each state. A per-call case sets
`setupPerCall: true`: each call gets a fresh state, built before the call and torn down after it,
off the clock.

### Sink

A place a body's result is stored so the engine cannot treat the work as unused. repset keeps one
for shared-state cases; a benchmark can also keep its own, such as a module-level number it adds
into.

### Small integer

An integer small enough that V8 stores it in place, inside the variable, with no memory allocated.
Past that range, V8 stores the number as a separate 16-byte heap number, so every change to it
allocates.

### Spread

The standard deviation of a repetition's log ratio. The simulation of
[contests record 4](contests.md#4-an-exact-signed-rank-test) sets it to a stated value.

### Sweep, cell

A sweep is a measurement run that varies one setting, such as a count or a warmup, over several
bodies and many fresh processes, to see where a reading changes. A cell is one combination in a
sweep, such as one body on one runtime at one setting. An A/A set varies no setting, so its cell is
one body on one runtime, as its tables' `cell` column names it.

### Tier-up

An engine first runs a function through a quick, simple compiler. Once the function has run often
enough, the engine compiles it again with an optimizing compiler, and it runs faster. That switch is
the tier-up, and it can happen partway through a measurement.

### Timing attempt

One run of samples, timed after warmup and a forced collection, and on Node after the
[loop warmup](#loop-warmup) for the first attempt of a shared-state case at a calibrated count. A
process can discard an attempt and time another; the one it keeps gives the reading. The report's
`timingAttemptCount` says how many attempts a process took.

### Timing window

The span in which a process takes its timed samples, after warmup.

### V8

The JavaScript engine inside Node and Chrome. Bun runs a different engine, JavaScriptCore.

### Verdict words

- **Proven:** the signed-rank test passed for a pair, after Holm's correction.
- **Tied:** a pair got no verdict. The report's `tie` says why: `repetitions` when the test did not
  pass, `timer` when the timer floor withheld the verdict of a proven pair.
- **Found:** in a simulation, a test proved a real gap with the slower contender named slower.
- **Called:** a rule named one contender slower, rightly or not.

### Warmup

The calls repset runs before timing starts. They let the engine compile the body, and let repset
settle the calls per sample before any sample counts.

### Window of repetitions

A block of consecutive repetitions read as a contest of its own. The A/A analyses cut each contest
of 100 repetitions into windows of the default count, 7, to see how often a contest of that size
passes. A window of repetitions is not a timing window.

### Young and old generation

V8, the engine inside Node, splits its heap in two. New objects start in the young generation, which
is small and collected often. Objects that survive collections move to the old generation, which is
large and collected rarely.

## Which principles the records apply

[`VISION.md` § Principles](../../VISION.md#principles) ranks repset's principles. Four of them
decide most records:

- **#1, Honest numbers over convenience:**
  [nothing encloses the timed calls](timing.md#1-nothing-encloses-the-timed-calls),
  [per-call never batches](timing.md#13-per-call-never-batches),
  [the state in flight](timing.md#15-per-call-teardown-and-the-state-in-flight) and
  [memory's own samples](memory.md#1-memory-has-samples-of-its-own).
- **#4, Measured defaults over options:**
  [the warmup](timing.md#5-a-shared-state-case-warms-up-for-at-least-250-ms-and-16-samples),
  [the full budget per process](timing.md#17-each-process-keeps-the-full-budget),
  [the default repetition count](contests.md#8-the-default-the-fewest-repetitions-that-survive-one-dissent),
  [64 calls per memory sample](memory.md#5-64-calls-per-sample-with-no-warmup-calls),
  [21 clean pairs](memory.md#6-21-clean-pairs) and
  [memory off by default](memory.md#15-memory-is-opt-in).
- **#6, Isolated, and invisible to the user:**
  [one process per case](timing.md#16-one-process-per-case-runtime-and-repetition),
  [the result on file descriptor 3](timing.md#18-the-result-travels-on-file-descriptor-3),
  [the child's few modules](timing.md#20-under-bun-the-child-loads-as-few-modules-as-it-can) and
  [a contest's fresh processes](contests.md#1-repetitions-of-fresh-processes-one-per-contender-back-to-back).
- **#8, Diagnose loudly:**
  [the timing attempt that fails in `calibration`](timing.md#6-a-timing-attempt-that-falls-short-is-timed-again),
  [the empty-body check](timing.md#11-a-body-too-close-to-the-empty-body-fails),
  [`--expose-gc` in every child](timing.md#19-every-child-runs-with---expose-gc),
  [the tie on the timer](contests.md#7-a-pair-within-125-clock-steps-per-call-is-tied) and
  [memory on Node and Chromium only](memory.md#3-node-and-chromium-only).

## Not yet measured

These figures and rules appear in a record with no measurement behind them. Each keeps its record
until a measurement backs it or replaces it.

- [Timing #4](timing.md#4-a-sample-spans-at-least-200-clock-steps): the factor of 100 that grows a
  count whose samples read no clock change. `timing-loop-variants-growth` ran the factors 10, 100
  and 1000, but no process read a sample with no clock change, so the factor never acted. On Bun's 1
  µs case, the count sweep read +0.00 % at every count, with intervals reaching +1.40 %, so a shift
  under 1.40 % is not ruled out at 200 clock steps.
- [Timing #5](timing.md#5-a-shared-state-case-warms-up-for-at-least-250-ms-and-16-samples): the
  warmup's floors of 250 ms and 16 samples. The record compares the warmup only with a longer one,
  of 1250 ms. No recorded measurement compares it with a shorter one, or sets the 16 samples. The
  loop warmup's 100 ms was compared only with no loop warmup, not with another length.
- [Timing #6](timing.md#6-a-timing-attempt-that-falls-short-is-timed-again): what a second attempt
  does to the median, and to the mean of a body that allocates.
- [Timing #11](timing.md#11-a-body-too-close-to-the-empty-body-fails): the ratio of means at 1.42,
  for calibrated shared-state cases on Bun, for fixed counts above 1 and for any fixed count in a
  browser, comes from pmndrs/labs. The decision set found nothing that separates a removed
  shared-state body on Bun from a real one, and no empty-body set measured those fixed counts, so no
  table places it. Under 16 busy workers every Node ratio of medians at a calibrated count read
  about 0.55 times its lightly loaded value, 0.42 times for Node's per-call bodies, and no set
  measures why.
- [Timing #14](timing.md#14-per-call-warmup-and-timing-run-on-wall-time): the per-call warmup's
  floor of 500 ms was compared only with no floor, not with another length. The readings at a
  `minTime` of 50 ms are in no report set.
- [Timing #20](timing.md#20-under-bun-the-child-loads-as-few-modules-as-it-can): how far loaded
  module code that never runs moves a Bun reading.
- [Timing #22](timing.md#22-top-level-await-is-allowed): on Node's `inlined` body, top-level `await`
  read −0.00 % to +1.69 %, so a shift under 1.69 % is not ruled out.
- [Contests #4](contests.md#4-an-exact-signed-rank-test): the contaminated model's share of slow
  processes, 5 %, and their shift, 5 standard deviations of the normal part. The A/A sets'
  slow-shape tables measure both per cell, and record 5's grid uses them; records 1, 4 and 8 still
  use 5 % and 5.
- [Contests #7](contests.md#7-a-pair-within-125-clock-steps-per-call-is-tied): the floor's factor of
  1.25 is gymrat's. `floor-m2` found no wrong verdict at any factor from 1 to 2, and its gaps did
  not separate neighboring factors.
- [Memory #2](memory.md#2-the-reading-is-an-allocation-count): no recorded measurement compares the
  allocation count with `heapUsed`: none shows the count reading each body at its size, or
  `heapUsed` moving with where a sample starts on its page.
- [Memory #5](memory.md#5-64-calls-per-sample-with-no-warmup-calls): no measurement sets the budget
  of 16 000 000 bytes per sample from the profiler's time and resident memory per profile entry. No
  recorded measurement shows what the doubling start costs on a cold body.
- [Memory #8](memory.md#8-a-gcprofiler-per-sample-detects-a-collection-inside-it): no recorded
  measurement shows whether a collection inside a sample still moves the allocation count, which
  counts the objects a collection frees.
- [Memory #10](memory.md#10-per-call-states-are-built-before-the-first-mark): no recorded
  measurement gives the profiler's resident memory per profile entry, or a process's peak at the
  byte budget.
- [Memory #12](memory.md#12-within-8-bytes-per-call-or-02--of-the-bodys-size): the recorded
  measurements read the allocation count against the band only on bodies of 0 and 40 bytes per call,
  where the 8-byte floor sets it. In
  [Memory #5](memory.md#5-64-calls-per-sample-with-no-warmup-calls)'s start sweep, the array body
  read 8338.0 to 8368.0 bytes per call across starts after timing, and 8338.0 to 8344.0 alone, and
  no measurement gives its true size.
- [Memory #17](memory.md#17-retained-bytes-are-read-at-two-call-counts): no recorded measurement
  shows the retained figure's exactness, sets its 21 readings, compares a cold body's figure with
  the one read after timing, or gives the resident memory a retained sample costs.
