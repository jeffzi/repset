# Design

Why repset measures the way it does, decision by decision. Each document walks through one part of
repset and states each decision with its reason. Some records also name what was tried instead, and
some say when to measure the choice again.

| Document                | What it covers                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------ |
| [Timing](timing.md)     | How a process times one case, from the clock probe to the checks that keep it honest |
| [Contests](contests.md) | How repset tells contenders apart: repetitions, the test, the floor, the defaults    |
| [Memory](memory.md)     | How `--measure memory` reads the heap bytes one call allocates, and what it promises |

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
   sample buffer, it grows the count and times again, up to three attempts; a third discarded
   attempt fails the case in `calibration`. Every other case keeps its first attempt.
3. **A process** warms the body up, times attempts until one is kept or the third is discarded, and
   reports the kept attempt's median sample, as time per call. repset starts a fresh process for
   every case, so no case reads after another.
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
26 and Bun 1.4. The contest records' runs used Node 26.13.1 and Bun 1.4.4, and their A/A contests
also ran on a GitHub-hosted runner with an AMD EPYC 9V45. The timing gate was calibrated on GitHub's
AMD EPYC runners. Each measurement ran one process at a time. Comparisons ran in alternating
back-to-back pairs, or with the order of the variants rotated each round. Apart from the runs meant
to test noise, on a shared runner or under deliberate load, nothing else heavy on the central
processing unit (CPU) ran alongside. The contest records are the exception: their runs could not
keep the machine quiet, so each record states its one-minute load. Every contest figure comes from a
script under `scripts/design/contests/`, named in its record. Two exceptions apply: the worked
example reads one run of `examples/compare.bench.ts`, and record 9 quotes an earlier, unrecorded 14
% only to say its rerun did not reproduce it.

Two limits apply throughout:

- **One machine.** Another CPU can move a figure, as the timing gate's calibration shows across
  runner models. A decision's reasoning holds; its exact numbers may not.
- **Memory figures belong to one V8,** the JavaScript engine inside Node. Page sizes, the pass's own
  bytes and the small-integer range are Node 26's. A Node release that changes them can move every
  memory figure.

## Glossary

The records use these terms without defining them. Engine terms are written for a reader who knows
no compiler internals.

### Clock step

The smallest change the clock can show. Each process probes it once, at startup. On an Apple M2 Max
it is 41 ns. repset sets the shortest a sample may be, and a contest's timer floor, in clock steps;
its warmup and timing budgets are fixed milliseconds.

### Warmup

The calls repset runs before timing starts. They let the engine compile the body, and let repset
settle the calls per sample before any sample counts.

### Timing window

The span in which a process takes its timed samples, after warmup.

### Calls per sample

How many calls of the body one sample times together. A short body needs many calls per sample, so
that a sample spans enough clock steps to be read accurately.

### Sweep, cell

A sweep is a measurement run that varies one setting, such as a count or a warmup, over several
bodies and many fresh processes, to see where a reading changes. A cell is one combination in a
sweep, such as one body on one runtime at one setting.

### P value and two-sided test

A p value is the probability of a result at least as extreme as the one observed, if the two
contenders were in fact equal. A two-sided test counts extremes in both directions, faster and
slower, because repset does not assume which contender is faster.

### Null distribution

How a test's statistic would be spread if the contenders were equal. When they are equal, each
repetition's log ratio is as likely to be positive as negative. Every pattern of plus and minus
signs on the ranks is then equally likely, so the signed-rank test finds its null distribution by
counting those patterns.

### Family error rate

The probability that a contest makes at least one false claim across all its pairs. Holm's
correction holds it at 0.05, however many pairs a contest has.

### A/A contest

An A/A contest pits two copies of one function against each other.

### Spread

The standard deviation of a repetition's log ratio. The simulation of
[contests record 4](contests.md#4-an-exact-signed-rank-test) sets it to a stated value.

### Metric and compare, in gymrat

[gymrat](https://github.com/jeffzi/gymrat) times two revisions and compares them. A compare is one
such comparison run. A metric is one reading it compares, such as one body's time on one runtime.
Its noise band is the range of change it treats as noise rather than as a regression.

### Calibrated and fixed count

A calibrated count of calls per sample is one repset settles itself, during warmup, by growing it
until a sample spans 200 clock steps. A fixed count is one the user sets with the
`REPSET_CALLS_PER_SAMPLE` environment variable; repset runs it as given.

### Shared-state and per-call case

A shared-state case builds its state once with `setup`, and every call of `fn` reuses it. A per-call
case sets `setupPerCall: true`: each call gets a fresh state, built before the call and torn down
after it, off the clock.

### Quantized reading

A reading that can only take whole multiples of the clock step. When a sample spans few clock steps,
one step more or less is a large share of it, and the reading jumps between a few values.

### Timing attempt

One run of samples, timed after warmup and a forced collection. A process can discard an attempt and
time another; the one it keeps gives the reading. The report's `timingAttemptCount` says how many
attempts a process took.

### Phase

The step a case failed in, as the report and the table name it: `failed in calibration` means the
case failed while repset was settling its count. The records name phases such as `calibration`,
`optimized-away` and `child`.

### Empty body

A function that does nothing, timed the same way as the body. Its reading is the cost of the timing
loop alone. repset compares the body against it to catch a body the engine reduced to nothing, and
the memory pass subtracts it to cancel the pass's own bytes.

### Memory pass

The part of a process that reads how many heap bytes one call allocates, when `--measure` includes
`memory`. It runs after timing, with samples of its own.

### Clean sample and clean pair

A memory sample is clean when no garbage collection ran between its two heap readings. A clean pair
is a body sample and the empty-body sample that follows it, both clean. A sample that is not clean
is flagged.

### Band

The accuracy the memory pass promises: a clean reading lands within the larger of 8 bytes per call
and 0.2 % of what the body allocates.

### Sink

A place a body's result is stored so the engine cannot treat the work as unused. repset keeps one
for shared-state cases; a benchmark can also keep its own, such as a module-level number it adds
into.

### Exception region

Code inside a `try`, `catch` or `finally` block. An engine can compile a loop differently when it
sits inside one.

### V8

The JavaScript engine inside Node and Chrome. Bun runs a different engine, JavaScriptCore.

### Young and old generation

V8, the engine inside Node, splits its heap in two. New objects start in the young generation, which
is small and collected often. Objects that survive collections move to the old generation, which is
large and collected rarely.

### Minor and full collection

A garbage collection frees memory the program no longer uses. A minor collection sweeps only the
young generation and is quick. A full collection sweeps the whole heap.

### Promotion

Moving a surviving object from the young generation to the old one. Where the objects land in the
old generation decides how close together they sit in memory, which can change how fast a body walks
them.

### Tier-up

An engine first runs a function through a quick, simple compiler. Once the function has run often
enough, the engine compiles it again with an optimizing compiler, and it runs faster. That switch is
the tier-up, and it can happen partway through a measurement.

### Inlining

Copying a called function's body into its caller, so the call itself disappears. The engine does it
to save the cost of a call. When the engine copies the body into the timing loop, the reading no
longer separates the body from the loop.

### Dead-code elimination

Removing work whose result nothing uses. A body that returns a value nobody reads can lose that work
to the optimizer, and its reading then measures less than the body does.

### Page

A fixed-size block of memory the engine places objects in. V8 fills the young generation's 256 KiB
pages in order, so where an object lands depends on what was allocated before it.

### Resident memory

The memory the operating system holds for a process: the engine's heap and everything else the
process uses.

### Small integer

An integer small enough that V8 stores it in place, inside the variable, with no memory allocated.
Past that range, V8 stores the number as a separate 16-byte heap number, so every change to it
allocates.

### Pointer compression

A way to build V8 that stores each reference to an object in 32 bits instead of 64, to save memory.
Chrome builds V8 with it, which leaves a small integer 31 bits instead of 32.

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
  [the empty-body check](timing.md#11-a-body-under-142-or-151-times-the-empty-body-fails),
  [`--expose-gc` in every child](timing.md#19-every-child-runs-with---expose-gc),
  [the tie on the timer](contests.md#7-a-pair-within-125-clock-steps-per-call-is-tied) and
  [memory on Node only](memory.md#3-node-only).

## Not yet measured

These figures and rules appear in a record with no measurement behind them. Each keeps its record
until a measurement backs it or replaces it.

- [Timing #4](timing.md#4-a-sample-spans-at-least-200-clock-steps): the count of 200 clock steps was
  never swept, nor the factor of 100 that grows a count whose samples read no clock change.
- [Timing #10](timing.md#10-the-collection-is-a-minor-one-then-a-full-one): no recorded measurement
  shows a body reading 2.3 times slower after a full collection alone.
- [Timing #12](timing.md#12-the-body-runs-first-and-the-empty-run-has-loops-of-its-own): no recorded
  measurement shows the 78 % slowdown or the empty body reading six times slow.
- [Timing #22](timing.md#22-top-level-await-is-allowed): no recorded measurement shows top-level
  `await` moving no reading beyond normal noise.
- [Contests #4](contests.md#4-an-exact-signed-rank-test): the contaminated model's share of slow
  processes, 5 %, and their shift, 5 standard deviations of the normal part, were never measured.
  `noise.py` reads a slow process's excess in standard deviations of the whole log median, a
  different unit from the model's.
- [Memory #4](memory.md#4-a-forced-collection-before-every-sample): no recorded measurement shows
  the pass halving its calls twice, from 64 to 16, without the collection.
- [Memory #2](memory.md#2-the-reading-is-an-allocation-count): no recorded measurement compares the
  allocation count with `heapUsed`: none shows the count reading each body at its size, or
  `heapUsed` moving with where a sample starts on its page.
- [Memory #5](memory.md#5-64-calls-per-sample-with-no-warmup-calls): no sweep has started the pass
  under 64 calls since the empty-body subtraction was added, and none sets the budget of 1 000 000
  allocations per sample from the profiler's time and native memory per allocation.
- [Memory #8](memory.md#8-a-gcprofiler-per-sample-detects-a-collection-inside-it): no recorded
  measurement shows whether a collection inside a sample still moves the allocation count, which
  counts the objects a collection frees.
- [Memory #12](memory.md#12-within-8-bytes-per-call-or-02--of-the-bodys-size): no recorded
  measurement reads the allocation count against the band.
