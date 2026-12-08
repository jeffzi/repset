# Memory

How `--measure memory` reads the heap bytes one call allocates, how `--measure retained` reads the
bytes a call leaves alive, and why. This document groups the records by topic:

- [The pass](#the-pass) itself
- [The accuracy promise](#the-accuracy-promise)
- [Where it runs, and what it costs](#where-it-runs-and-what-it-costs)
- [Contests](#contests), and how they use memory
- [What a call leaves alive](#what-a-call-leaves-alive), read by `--measure retained`

Each record states a decision and why repset made it. Some records also name what was tried instead,
and some say when to measure the choice again. Terms such as band, sweep, clean pair and sink are
defined in the [glossary](README.md#glossary).

## The pass

### 1. Memory has samples of its own

The memory pass runs after timing, with samples of its own.

**Why.** A memory sample forces a collection, starts counting allocations, calls `fn` a number of
times and stops counting. These records call that start and stop the sample's two marks. Timing
forbids both the collection and the count inside its samples (see
[nothing encloses the timed calls](timing.md#1-nothing-encloses-the-timed-calls)), so neither
measurement runs inside the other's samples.

**Tried instead.** Reading the heap around timing samples, as mitata does (see
[the reading](#2-the-reading-is-an-allocation-count)).

### 2. The reading is an allocation count

The memory pass counts the bytes each sample allocates with V8's sampling heap profiler, on a
`node:inspector` session, at a 1-byte sampling interval. It counts the objects a collection inside
the sample frees too. The session connects when the pass starts, after timing. The profiler starts
after the [collection check](#8-a-gcprofiler-per-sample-detects-a-collection-inside-it) starts and
stops after the check stops: stopping the profiler forces a full collection, which the check would
otherwise flag in every sample. When the session cannot connect, as under `--permission` without
`--allow-inspector`, the pass fails in phase `child`.

**Why.** A count holds only the objects the sample allocated. `heapUsed` was the reading before it.
It also counted the room V8 leaves unused at the end of a young-generation page when the next
allocation does not fit. Once V8 allocates a body's objects in old space, it also counted the room
left at the end of old-space allocation buffers. A `heapUsed` reading therefore moved with where a
sample started on its page. The count covers the JavaScript heap only: an `ArrayBuffer`'s backing
store lives outside it. The measurements that compare the two readings are on the list of figures
[not yet measured](README.md#not-yet-measured).

**Tried instead.**

- **`external` and `arrayBuffers`.** Both read 0 for a plain object.
- **`total_allocated_bytes`** from `v8.getHeapStatistics()`, a counter collections do not lower. It
  moves in steps of about 256 KiB, so a 40-byte object would need some 33 000 calls per sample.
- **mitata's method,** V8's used heap size plus memory allocated outside the heap, around timed
  batches. It read a 40-byte object at half its size, and a body allocating 256 KiB per call at
  under 1 % of it.

**Revisit when** a Node major changes the sampling heap profiler.

### 3. Node only

repset reads memory on Node only. A Bun child returns `memory: null`, and a run that asks for memory
alone on runtimes that cannot read it exits with an error.

**Why.** None of Bun's five heap readings moved between collections: they read 0 bytes for every
body.

**Revisit when** Bun reports allocation between collections.

### 4. A forced collection before every sample

Before every memory sample, the pass runs a minor collection, then a full one, starts the
[collection check](#8-a-gcprofiler-per-sample-detects-a-collection-inside-it), then starts the
count.

**Why.** The collection empties the young generation, so a sample meets a collection only when its
own calls fill it. Without it, a body that allocates a 1024-element array per call filled the young
generation sooner. The pass then halved its calls per sample twice, from 64 to 16, on collections it
would not have met. No recorded measurement backs that halving, so it is on the list of figures
[not yet measured](README.md#not-yet-measured).

**Revisit when** a Node major changes the young generation's sizing.

### 5. 64 calls per sample, with no warmup calls

The pass starts its pairs at 64 calls per sample, or fewer under a budget of 16 000 000 bytes per
sample. Before its first sample, the pass calls `fn` once, outside the profiler, to check that its
result has no callable `then`, as a Promise does. It then takes body samples at 1, 2, 4 and so on
calls, each taken as any sample is. It doubles while the last sample had no collection inside and
twice its bytes stay under the budget, up to 64 calls. The pairs start at the last count taken. A
doubling sample that a collection lands inside, or that reads the budget or more, ends the doubling,
and the pairs start at half its calls, at least 1. These are up to seven samples, 127 calls of the
body at most, and apart from that check the pass calls the body nowhere else before its pairs. A
body that allocates 250 000 bytes or more per call starts under 64 calls.

**Why.** 64 calls was the smallest setting that held every test body within its band, both after
timing and alone. At 64 calls a per-call case also holds at most 64 states at once (see
[per-call states](#10-per-call-states-are-built-before-the-first-mark)).

The budget bounds the profile entries a sample records, which the profiler's time and resident
memory grow with. It counts bytes, not entries, because one call's count of entries moves with how
far V8 has optimized the body (see [tier-up](README.md#tier-up)). In some optimized code the
profiler records several objects as one entry of their combined size, while the bytes stay the same.
No entry is smaller than 16 bytes, the size of a heap number, so 16 000 000 bytes hold a sample to
at most 1 000 000 entries.

The pass doubles from 1 call instead of sizing its start from the allocations of a single probe
call, because no single call bounds the calls after it. A cold body can allocate little in an early
call, while V8 replaces its loop midway (see
[on-stack replacement](README.md#on-stack-replacement)), and then allocate in full in the calls that
follow. Doubling meets those calls at 1 or 2 calls per sample, where they cost about one call's
entries. The budget's figure is on the list of figures
[not yet measured](README.md#not-yet-measured).

**Tried instead.**

- **Fewer calls.** 1, 4 and 16 calls failed, because the pass's own 288 bytes per sample, divided by
  the calls, swamped small bodies. The
  [empty-body subtraction](#7-each-body-sample-is-paired-with-an-empty-body-sample) now cancels
  those bytes, but no sweep has started under 64 since, so 64 is on the list of figures
  [not yet measured](README.md#not-yet-measured).
- **12 800 warmup calls,** the first design. Its readings turned out to measure two artifacts: a
  benchmark's accumulator that had outgrown a small integer (see
  [the sink advice](#13-keep-a-sink-that-lives-across-calls-in-the-small-integer-range)), and
  collections inside samples.

**Revisit when** a sweep starts the pass under 64 calls with the subtraction on. A lower count would
make the pass cheaper (see [the cost](#15-memory-is-opt-in)).

### 6. 21 clean pairs

The pass reads the median of 21 clean pairs of samples.

**Why.** A process's first 6 pairs read high, so with 11 pairs the median landed among them, at 56
bytes per call for a body that allocates nothing. 21 pairs put them safely in the tail.

**Tried instead.** 11 pairs, which failed. 41, which held but costs twice as much.

**Revisit when** a Node release changes how many early samples read high.

### 7. Each body sample is paired with an empty-body sample

Each body sample is followed by a sample of a function that does nothing, at the same count, read
the same way. The reading is the median of the paired differences, divided by the calls.

**Why.** The difference cancels the bytes the pass itself allocates, so a body that allocates
nothing reads exactly 0, and a 40-byte object reads exactly 40.

**Tried instead.** No subtraction, which left 4.5 bytes per call of the pass's own at 64 calls.

**Revisit when** the pass's own bytes per sample change.

### 8. A `GCProfiler` per sample detects a collection inside it

A fresh `GCProfiler` per sample counts the collections between the sample's two marks. repset loads
`node:v8` only when the pass runs.

**Why.** Under `heapUsed`, the reading before the allocation count, a minor collection between a
sample's two marks freed the sample's own garbage, so the difference read too low. Checked against
`--trace-gc` over 7560 samples, the check flagged exactly the interrupted ones. The count includes
the objects a collection frees, so whether the check is still needed is on the list of figures
[not yet measured](README.md#not-yet-measured).

**Tried instead.** `gc` performance entries. They flag the same samples but need a timer turn
between samples: over 30 cells they added 25 times the wall time `GCProfiler` added.

**Revisit when** Node changes `GCProfiler`.

### 9. On a flagged pair, halve the calls and start again

When a collection lands inside a sample, the pass discards the pairs taken at the current count,
halves the count and starts again.

**Why.** A collection inside a sample means the count is too large for the young generation. At one
call per sample it retakes up to 21 extra pairs. A case with no clean pair reads `null`.

**Tried instead.**

| Policy              | What it does on a flagged sample         | Result                         |
| ------------------- | ---------------------------------------- | ------------------------------ |
| `keep`              | Counts it                                | Reads interrupted bodies low   |
| `redraw`            | Takes it again at the same count         | Keeps no sample on some bodies |
| `redraw-then-halve` | Redraws, then halves                     | Correct, but a third slower    |
| `halve`             | Discards the count's pairs and halves it | Correct, and the fastest       |

**Revisit when** users report bodies that halve down to one call.

### 10. Per-call states are built before the first mark

With `setupPerCall`, the pass builds every state a sample uses before the sample's first mark, and
tears them down after the second.

**Why.** Only `fn` then allocates between the two marks. Starting at 64 calls caps the states alive
at once. On the pass that read `heapUsed`, before the profiler, the heaviest per-call cases peaked
at about 200 MiB of resident memory at 64 calls, against nearly 2 GiB at 4096. That figure leaves
out the profiler's own cost. Every torn-down state is released before the next sample, so its
collection cannot land between a later sample's marks. The doubling samples build and tear down
their states the same way.

The profiler's resident memory grows with the entries a sample records, most of it when the profile
is read back through the inspector. For a body whose bytes per call are steady, the
[byte budget](#5-64-calls-per-sample-with-no-warmup-calls) bounds that cost per sample. A body whose
one call allocates past the budget costs memory in proportion, at one call per sample, since no
sample holds fewer calls. A cold body can cost about one such call before the optimizer's
[allocation removal](README.md#allocation-removal) takes out its allocations.

**Tried instead.** Larger counts, whose states cost resident memory.

**Revisit when** per-call states grow far past 0.4 MiB each.

### 11. A shared-state return value is stored after the second mark

As in [the timing return sink](timing.md#8-the-return-sink), a shared-state body's result goes into
a local and is stored once per sample, after the second mark. A per-call body's result is discarded,
as in timing.

**Why.** The engine cannot drop the body, and the store adds nothing between the marks.

## The accuracy promise

### 12. Within 8 bytes per call, or 0.2 % of the body's size

repset promises that a clean reading lands within the larger of 8 bytes per call and 0.2 % of what
the body allocates. Nothing checks the promise at run time. The test suite holds bodies of known
size within their band, from 0 to 49 200 bytes per call, as shared-state and as per-call cases, at
64 calls per sample. It also holds the 49 200-byte body within its band with V8's young-generation
semi-space capped at 1 MB (`--max-semi-space-size=1`), where V8 allocates its objects in old space.

**Why.** The band is the promise repset makes, wider than any reading the pass has shown, so a
reading inside it says the body allocates about that much.

- **The 8-byte floor.** The smallest allocation is a 16-byte heap number. At an 8-byte floor, the
  bands around 0 and around 16 meet only at 8, so one extra number per call shows unless the reading
  lands exactly halfway.
- **The 0.2 % fraction.** The pass's worst clean reading was 0.098 % over its body's size, on a body
  allocating 49 200 bytes per call, at 512 calls per sample. 0.1 % would leave about a byte per call
  of margin. A probe outside the pass read the same body up to 0.132 % over; that probe adds 4640
  bytes of its own to each sample. 0.2 % is the next tenth of a percent above every reading
  recorded; no other fraction was measured. All of them were `heapUsed` readings.

**Tried instead.**

- **Subtracting the tails with a page model,** while the pass read `heapUsed`. A model of 256 KiB
  pages predicted all 15 clean shared-state readings to the byte. The pass could not read page
  positions, so the model explained the excess without removing it.
- **Tracing the per-call excess,** while the pass read `heapUsed`. In the per-call lifecycle, the
  first allocation's place on its page moved with the calls per sample, and no explanation matched
  every reading. The band replaced that work.

**Revisit when** a Node major changes the sampling heap profiler, or a body reads outside its band.

### 13. Keep a sink that lives across calls in the small-integer range

When a body adds into a number it keeps across calls, repset advises keeping that number in the
small-integer range, for example by masking it.

**Why.** A body that adds into a number kept across calls, such as a module-level sink never reset,
allocates once that number outgrows a small integer. On Node, past 2³¹ − 1 every add allocates 16
bytes, so the body's bytes per call depend on how many calls ran before. Masking it, as in
`sink = (sink + x) & 0x3fffffff`, keeps it an integer V8 stores in place.

**Tried instead.** `sink = (sink + x) | 0`. With pointer compression, as Chrome builds V8, a small
integer has 31 bits, so `| 0` would still allocate past 2³⁰ − 1.

## Where it runs, and what it costs

### 14. In the measuring child, after timing

The memory pass runs in the child process that timed the case, once timing ends. With
`--measure memory` alone it runs no timing first, and a case whose timing failed runs no pass.

**Why.** Every body read within its band both after timing and alone, so the pass shares the
measuring child. A child of its own per case would have added about 3 s over 33 cases for no gain.

**Tried instead.** A child of its own per case.

**Revisit when** a body reads differently after timing than alone, by more than its band.

### 15. Memory is opt-in

repset measures time alone unless asked for memory: `--measure` defaults to `time`.

**Why.** The pass costs wall time on every case. On one library's 31 benchmarks it added about 20 s
to a 55 s run that only timed, most of it on per-call cases. A run that only times should not pay
that. A project that keeps allocation budgets asks for it with `--measure time,memory`, or
`--measure memory` to skip timing.

**Tried instead.** Memory on by default.

**Revisit when** the pass gets much cheaper.

## Contests

### 16. A contender's memory is read once, after timing

A contest reads each contender's memory in its first repetition only. A contest measured for memory
alone runs one repetition.

**Why.** Repetitions exist to order timings, which vary from process to process. A test body with a
known size has bytes per call known in advance, such as a body that allocates nothing or one 40-byte
object. Read after timing, every such body read the same bytes per call in every process, so one
read is enough. Ranks and verdicts come from time only. A contest measured for memory alone runs
once and judges nothing.

That agreement does not cover every body. After timing, a few larger benchmarks with no known size
still varied across processes. One update step over a few thousand objects read from about 19 900 to
27 800 bytes per call. Run alone, with no timing first, even bodies with a known size varied
slightly, by a fraction of a byte.

**Tried instead.** Reading memory in every repetition, which would pay
[the pass's cost](#15-memory-is-opt-in) once per repetition.

**Revisit when** contest bodies are seen to vary in bytes per call across processes after timing.

## What a call leaves alive

### 17. Retained bytes are read at two call counts

`--measure retained` reports the bytes each further call of `fn` leaves alive. A sample's retained
bytes are the bytes it allocated that are still reachable when it ends. An object counts when the
sample allocated it and it survives the full collection that stopping the profiler forces. This is
not heap growth, since older objects the sample released are not subtracted.

The profiler reads them with `includeObjectsCollectedByMajorGC` and
`includeObjectsCollectedByMinorGC` off, so its profile holds only what is still alive. Each reading
takes a body sample and an empty-body sample at a count `n` and at twice that count. It subtracts
the empty-body sample from the body sample at each count. The reading is that difference at twice
the count, less the difference at the count, all divided by the count: `(D(2n) − D(n)) / n`, where
`D(c)` is the body sample's bytes less the empty-body sample's at `c` calls. The count is half the
calls the [doubling samples](#5-64-calls-per-sample-with-no-warmup-calls) leave the pairs to start
at, and at least 1. A body that starts its pairs at 64 is therefore read at 32 and 64. The pass
takes 21 readings, as many as its [clean pairs](#6-21-clean-pairs), all at the same count.

**Why.** A body's retained bytes have a part that grows with the calls and a part that does not. The
part that does not grow is state the body replaces, such as a fixed ring it refills. It also
includes the pass's own hold on a shared-state body's last result (see
[the return value](#11-a-shared-state-return-value-is-stored-after-the-second-mark)). The difference
between two counts cancels that part, so what remains is what each call adds. A body that replaces
its state reads 0 at any count, and a body that keeps one object per call reads that object's size.

A retained sample needs no
[collection check](#8-a-gcprofiler-per-sample-detects-a-collection-inside-it): a collection inside
it frees only what is no longer reachable, which the reading leaves out anyway. So none of the 21
readings is dropped, and the count never halves.

A body that grows by rare reallocation, as an array or a `Map` does when it outgrows its store,
reads 0 at the median: most readings fall between two reallocations. The growth shows in the
maximum. A body measured without `time` is read cold, before
[allocation removal](README.md#allocation-removal) has taken out allocations it would take out after
timing, so its figure can differ from the one read after timing.

**Tried instead.** Retained bytes at one count, over its calls. That figure counts the part that
does not grow with the calls once per sample. A body that only refills a fixed ring would therefore
read more bytes per call the fewer its calls, while nothing accumulates.

**Revisit when** a body's retained bytes per call are seen to move with the count.
