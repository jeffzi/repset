# Timing inside one process

How repset times one case inside a process of its own, and why. This document groups the records by
topic:

- [The timed call](#the-timed-call)
- [The clock](#the-clock)
- [Warmup and timing attempts](#warmup-and-timing-attempts)
- [The collection before timing](#the-collection-before-timing)
- [The empty-body check](#the-empty-body-check)
- [The per-call lifecycle](#the-per-call-lifecycle)
- [The process boundary](#the-process-boundary)
- [The checks that keep the readings honest](#the-checks-that-keep-the-readings-honest)
- [What this means for a reading](#what-this-means-for-a-reading), when you read a result

Each record states a decision and why repset made it. Some records also name what was tried instead,
and some say when to measure the choice again. Terms such as clock step, calls per sample, timing
attempt, phase and sweep are defined in the [glossary](README.md#glossary).

## The timed call

### 1. Nothing encloses the timed calls

The loops that time the body, and the loops that time the empty body, are plain synchronous loops.
No `try`, `catch`, `finally`, `async` function, generator or Promise surrounds the timed calls.
Error handling and teardown live in the function that calls those loops.

**Why.** On Node, an exception region or an `async` function around a hot loop changes how the
engine compiles the loop. A 1 µs body read 1110 ns in a plain loop and 2866 ns inside `try`. A `try`
two frames up does not reach the loop's compile, so the caller can handle errors safely.

**Tried instead.** Existing libraries. mitata's `AsyncFunction` sampler read the same body at 2917
ns. On Node, the other libraries surveyed read close to the plain loop on this body, but fell short
of repset's other requirements (see the [vision](../../VISION.md#problem)).

**Revisit when** a Node or Bun major changes how it compiles a function holding an exception region.

### 2. Under Bun, `noInline` on the body

Under Bun, repset passes the body and the empty body to `noInline` from `bun:jsc`, so each stays a
call of its own.

**Why.** Without it, Bun compiles a short body into the loop around it, and the reading is the
loop's and the body's together. `noInline` must reach the body, not the loop around it. A 1 µs body
read 817 ns with `noInline` on the timing loop. With it on the body, it read 592 ns, close to a
plain loop.

**Tried instead.** `noInline` on the timing loop or on the function that takes one sample. For
browsers, which have no `noInline`, call-through substitutes such as `Reflect.apply`; none kept the
body a call of its own without adding time.

**Revisit when** a Bun release changes `noInline`, or repset times bodies in a browser.

## The clock

### 3. The clock step is probed once, at startup

Each process probes the clock step once, when it starts. It reads the clock through a discarded pass
of 2000 changes, then takes the smallest change across a second pass. The rules on a sample's length
are multiples of that clock step.

**Why.** repset never assumes a clock. On the M2 Max, the probe read the true 41 ns step in 2000 of
2000 fresh processes.

**Tried instead.** Probing again when the result looks too coarse. A misread, rare in earlier
sweeps, multiplies the calls per sample by two or three but leaves the median where it was. Most
misreads also came with a process that was slow for other reasons, which a second probe would not
fix.

**Revisit when** repset runs on a clock other than a 41 ns step, or the probe changes.

### 4. A sample spans at least 200 clock steps

repset grows the calls per sample until one sample spans at least 200 clock steps.

**Why.** At 200 clock steps, one clock step is at most 0.5 % of a sample.
[gymrat](https://github.com/jeffzi/gymrat) is the comparison tool repset's timing gate runs on. It
flags a reading under 200 clock steps as quantized, and 0.5 % is the floor of its noise band. For a
shared-state case at a calibrated count, the rule holds for the median sample of a kept attempt (see
[timing again](#6-a-timing-attempt-that-falls-short-is-timed-again)). A per-call case at a
calibrated count reaches it only through warmup, and repset never checks it again. A fixed count
runs as the user set it, so its samples span 200 clock steps only when the count is large enough.

A sample that reads no clock change gives no span to scale the count by, so repset multiplies the
count by 100 and tries again. The factor of 100 was never measured either.

**Tried instead.** 100 clock steps, the rule in use before repset. No sweep of the count itself was
run, so 200 is on the list of figures [not yet measured](README.md#not-yet-measured).

**Revisit when** a comparison tool repset feeds changes its quantization threshold.

## Warmup and timing attempts

### 5. A shared-state case warms up for at least 250 ms and 16 samples

A shared-state case warms up for at least 250 ms and at least 16 samples before timing starts. The
empty-body run warms up the same way. A per-call case warms up on wall time instead, under
[record 14's rule](#14-per-call-warmup-and-timing-run-on-wall-time).

**Why.** Warmup grows the calls per sample until a sample spans 200 clock steps. Every case runs in
[a process of its own](#16-one-process-per-case-runtime-and-repetition), so every case is read at
the same point after launch.

**Tried instead.** A 1250 ms warmup for bodies that allocate. It settled one body of five, on Node
only, and one body's median still rose 7 % about 2.3 s after launch, whatever the warmup.

**Revisit when** a Node or Bun major changes when the optimizer tiers up.

### 6. A timing attempt that falls short is timed again

For a shared-state case at a calibrated count, repset discards a timing attempt whose median sample
spans under 200 clock steps. It grows the count and times again, up to three attempts.

**Why.** On Node, a body can keep getting faster after warmup ends, so samples shrink below 200
clock steps during timing. In one sweep, 28 of 96 Node processes did this. repset checks each
attempt after it ends, outside the timing loop. An attempt whose median sample spans under 200 clock
steps, or that filled its buffer, is discarded. The count grows from that attempt's shortest sample,
and repset collects and times again. A third short attempt fails the case in phase `calibration`. So
does a count that would pass a cap set by the shortest body repset can time, 0.1 ns per call.

A second attempt costs about 0.8 s and does not move the median. It does lower an allocating body's
mean: 3 % on Node and 8 % on Bun, against a process that kept its first attempt.

**Tried instead.**

- Settling the count again for a few samples before timing. It fixed some bodies but not others: the
  speed-up came later.
- Growing the count from the discarded attempt's median sample. The second attempt then often fell
  just short again and needed a third.

**Revisit when** a Node major changes when the optimizer tiers up, or users report `calibration`
failures.

### 7. The sample buffer is sized from the budget

repset allocates the buffer that holds the samples before timing, so nothing allocates inside the
timing loop. The buffer holds as many samples of 200 clock steps as `minTime` takes, rounded up,
plus `minSampleCount`. Every per-call case sizes it that way, at a calibrated or a fixed count, and
so does a shared-state case at a calibrated count. A shared-state case at a fixed count counts
samples of warmup's shortest sample length instead.

**Why.** Timing runs on `minTime`, so the buffer must hold every sample a full budget can take at
the calibrated count. A run that fills its buffer stops there.

**Tried instead.** A 2000-sample cap for per-call cases. It cut timing short on most per-call
benchmarks under Bun, and removing it moved no Bun median by more than 0.4 %.

**Revisit when** the way the buffer's size is computed changes.

### 8. The return sink

For a shared-state case, repset keeps what `fn` returns in a local and stores the last value once
per sample, after the second clock read. For a per-call case, it discards what `fn` returns.

**Why.** Without a sink, Node can drop work whose result goes nowhere: one body lost a third of its
work. A store on every call would add about 2 ns to every call. A per-call case needs no sink,
because each call gets a fresh state. A sink there raised Bun's mean by 10 % on a body returning new
objects.

The sink does not save a small pure body whose state never changes: Node can still reduce it to the
empty loop, and the [empty-body check](#11-a-body-under-142-times-the-empty-body-fails) fails it.

**Tried instead.** A store on every call, to a module variable or a holder object. A sink for
per-call cases.

**Revisit when** a Node or Bun release changes how it eliminates dead code in loops.

## The collection before timing

### 9. A forced collection before every timing attempt, with one state alive

repset forces a garbage collection before each timing attempt. For a per-call case, one state that
was built and run stays alive across that collection.

**Why.** Collecting gives every attempt the same starting heap. For a per-call case, collecting with
no state alive made the first 16 timed samples of two bodies read 4.7 and 3.6 times slower on Node.
With one state alive, nothing moved.

**Tried instead.** Collecting with no state alive.

**Revisit when** a Node major changes how a full collection treats young objects.

### 10. The collection is a minor one, then a full one

The collection before each timing attempt is a minor collection followed by a full one.

**Why.** On Node, a full collection that finds the case's state still young promotes it to the old
generation, spread over many pages. A body that walks that state then reads up to 2.3 times slower
in that process. No recorded measurement backs the 2.3 times figure, so it is on the list of figures
[not yet measured](README.md#not-yet-measured). A minor collection first compacts the state, so the
full one moves it as a block. The timing accuracy check's baseline loop collects the same way.

**Tried instead.** A full collection alone, as v0.1.0 and v0.2.0 did. With the minor collection
removed, the timing accuracy check's 1 µs bodies read slow in some Node processes. repset read at
least 5 % above the baseline in 17 of 36 processes.

**Revisit when** a Node major changes promotion. Before then, measure a body that walks its state
with and without the minor collection, and record the result here.

## The empty-body check

### 11. A body under 1.42 times the empty body fails

A case whose mean per call is under 1.42 times the empty body's fails in phase `optimized-away`.

**Why.** A body the engine optimized away reads like the loop around it. After timing the body,
repset times an empty body in the same lifecycle, over 64 samples, and compares the two means. A
reading of nothing is not a reading, so repset fails rather than warns
([vision principle 8, Diagnose loudly](../../VISION.md#principles)).

The threshold comes from [pmndrs/labs](https://github.com/pmndrs/labs), a JavaScript benchmark
library. Real bodies clear it by far: the shortest warmed bodies measured cleared it 220 times over
on Bun and 1860 times on Node. At one call per sample the empty body reads one clock step, so there
the check only catches bodies under about 1.4 clock steps.

**Tried instead.** A check that only warns.

**Revisit when** a body that does real work fails `optimized-away`, or one that does nothing passes.

### 12. The body runs first, and the empty run has loops of its own

repset times the body before anything else runs through the timing loops, and forces no collection
before the body's first state is built. The empty body runs after the body, in loops of its own that
have the same shape as the body's.

**Why.** On Node, running another function through the timing loops first changes how the engine
compiles the body. So does a collection before the body's setup. Some bodies read up to 78 % slow.
For the same reason, a timing loop that has already run the body reads the empty body about six
times slow, so the empty run cannot share it. No recorded measurement backs either figure, so both
are on the list of figures [not yet measured](README.md#not-yet-measured).

**Tried instead.** Running the empty body first. It left the reading unchanged in the prototype
timing loop, but repset's own timing loops read some bodies up to 78 % slow.

**Revisit when** the timing loops or the empty run change shape.

## The per-call lifecycle

### 13. Per-call never batches

For a per-call case, each call gets its own pair of clock reads, and a sample sums those spans.

**Why.** No setup or teardown lands inside a span. Building several states before one pair of clock
reads read 1 to 10 % higher than summed spans, and up to 89 % higher with thousands of states built
ahead. Summed spans stay unbiased in the mean even under a coarse clock.

**Tried instead.** Batching calls over states built ahead of the clock reads.

**Revisit when** per-call bodies under 1 µs become common.

### 14. Per-call warmup and timing run on wall time

A per-call case warms up for at most 1000 samples, and stops sooner once it has run 3000 ms and 16
samples. Its timing budget counts wall time, every `setup` and `teardown` call included.

**Why.** A per-call body builds a fresh state every call, so a budget in wall time bounds what a
case costs. Against fixed counts, it moved no median and cut the per-call set's time by a fifth to a
quarter.

**Tried instead.** Fixed counts. A tighter budget, which moved the shortest per-call body by 7 to 8
%.

**Revisit when** per-call bodies far outside 1 to 5 µs become common.

### 15. Per-call teardown and the state in flight

For a per-call case, repset records which state a sample holds, outside every pair of clock reads,
and marks when the case's `teardown` is running.

**Why.** A per-call case can fail in `setup`, `fn` or `teardown` with a state still alive. repset
must know which state to tear down, and whether teardown itself threw. Neither the record nor the
mark moved a median by more than about 1 %.

**Tried instead.** Marking the state in an array slot cleared to `undefined`.

**Revisit when** the way a per-call sample tracks its state changes.

## The process boundary

### 16. One process per case, runtime and repetition

repset starts a fresh process for each case, on each runtime, in each repetition. The parent process
never imports a benchmark file.

**Why.** A body measured in a process that already measured others can read very differently. In a
shared process that measured ten benchmarks in turn, 7 of 10 moved on at least one runtime in one of
two orders, one by +242 % on Bun. What carries over was not isolated.

**Tried instead.** Measuring several benchmarks in one shared process.

**Revisit when** a runtime can reset compiled code between cases.

### 17. Each process keeps the full budget

Every process times for the full budget, 1000 ms (`minTime`) and 64 samples (`minSampleCount`) by
default, whatever the repetition count.

**Why.** A contest repeats each contender in many processes. Splitting `minTime` across them would
make each run shorter, and a shorter run moved a 100 µs body's median on Node by 2.6 %.

**Tried instead.** Splitting a contest's budget across its repetitions.

**Revisit when** contests need to run faster and a shorter budget is shown to keep the median.

### 18. The result travels on file descriptor 3

A child process sends its result to the parent as one JavaScript Object Notation (JSON) line on file
descriptor 3, with a synchronous write.

**Why.** A synchronous write needs no callback before the child exits, so a child that ends at once
still delivers. A benchmark file's `console.log` goes to stdout and never mixes with the result.

**Tried instead.** Node's inter-process communication (IPC) channel. It lost a 1 MB result whenever
the child exited before the send called back.

**Revisit when** Node or Bun changes how a child's extra pipes behave at exit.

### 19. Every child runs with `--expose-gc`

repset starts every child process with `--expose-gc`, and a child that finds no collector fails.

**Why.**
[The collection before timing](#9-a-forced-collection-before-every-timing-attempt-with-one-state-alive)
needs a collector. A child without one fails in phase `child` rather than skip the collection and
read a different heap ([vision principle 8, Diagnose loudly](../../VISION.md#principles)).

**Revisit when** a runtime exposes a collector another way.

### 20. Under Bun, the child loads as few modules as it can

A child process loads only what measuring needs: the measuring code, the `bench` function, the code
that talks to the parent, a few generic helpers and Node built-ins.

**Why.** Under Bun, loaded module code moves timed calls even when it never runs, in either
direction. On 1 µs bodies, loading a module that never ran moved readings by −44 to +14 ns.

**Revisit when** a sweep sizes the effect of an ordinary benchmark file's imports.

### 21. Collections are counted only on Node

On Node, repset counts the `gc` performance entries that fall inside the timing window, and waits
two timer turns for Node to deliver them. Under Bun, it counts none.

**Why.** The count tells a body that allocated from one that did not. Bun lists no `gc` entry type,
so repset starts no observer there and reports no collections.

**Revisit when** Bun delivers `gc` entries.

### 22. Top-level `await` is allowed

The child awaits the benchmark file's import, so top-level `await` finishes before cases register.

**Why.** A WebAssembly module's setup needs it. Measured, it moved no reading beyond normal noise on
either runtime, so repset does not warn about it.

## The checks that keep the readings honest

### 23. Three timing checks in continuous integration

repset's continuous integration (CI) runs three timing checks: the timing gate, the timing accuracy
check and the memory-timing check.

**Why.** Each answers a different question.

- **The timing gate** asks whether a change moved repset's readings. Through gymrat, it times the
  base revision's repset and the change's on the same runner, alternating their processes. Runner
  noise hits both sides alike, so the gate needs no margin. It fails only when the same metric
  regresses in two compares in a row. On unchanged code across 12 calibration runs, no run failed.
- **The timing accuracy check** asks whether repset's readings are right at all. It times two 1 µs
  bodies through repset and through a baseline loop at repset's counts, and judges them strictly. A
  shared runner's noise can tip it either way, so CI reports it without failing. Run it alone on a
  quiet machine before a release.
- **The memory-timing check** asks whether measuring memory moves a body's timing. It fails when the
  timing differs significantly, in the same direction, in both rounds.

**Tried instead.**

- A baseline loop at its own counts. It read 31 to 37 ns off until it took repset's counts.
- A fixed tolerance on Node's accuracy check, ruled out without a trial. On Node, a fifth of
  processes on a 1 µs body run up to 1.7 times slow in a plain loop too, so a fixed tolerance would
  fail identical code.
- A margin on the accuracy check in CI. It followed whichever runner the job drew. The gate replaced
  it.

**Revisit when** Node or Bun is bumped, the gated bodies change, or a runner reports a new central
processing unit (CPU) model: rerun the gate's calibration workflow.

## What this means for a reading

- **On Node, `p99`, the 99th-percentile sample, includes a body's slow first samples.** Some bodies
  run up to 1.8 times slower for their first 1024 samples. The median ignores them, but dropping
  them lowered `p99` by up to 18 %. repset keeps those samples because no fixed cut fits every body.
- **An allocating body's mean depends on its process's history.** A process that timed it twice
  reads a lower mean (see [timing again](#6-a-timing-attempt-that-falls-short-is-timed-again)).
  Compare allocating bodies by their medians, or compare means only at the same
  `timingAttemptCount`.
- **On Node, a body that walks thousands of objects depends on what its process ran first.** One
  such body read 8 % higher after its process loaded more modules, in repset and a plain loop alike.
  Compare such readings only with the same repset version on the same runtime.
- **Under Bun, a benchmark file's imports can move its readings** (see
  [module loading](#20-under-bun-the-child-loads-as-few-modules-as-it-can)). Keep benchmark files to
  the imports their cases need.
