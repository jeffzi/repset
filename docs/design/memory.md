# Memory

How `--measure memory` reads the heap bytes one call allocates, and why. This document groups the
records by topic: the pass itself, the accuracy it promises, where it runs and what it costs, and
how contests use it.

Each record says what the code does and why. Where they apply, it also says what was tried instead
and when the choice should be measured again.

## The pass

### 1. Memory has samples of its own

`measureCase` in `src/child.ts` runs the memory pass after timing, with samples of its own.

**Why.** A memory sample forces a collection, reads the heap, calls `fn` a number of times and reads
the heap again. Timing forbids both the collection and the heap reads inside its samples (see
[timing](timing.md#1-nothing-encloses-the-timed-calls)), so neither measurement runs inside the
other's samples.

**Tried instead.** Reading the heap around timing samples, as mitata does (see
[the reading](#2-the-reading-is-heapused)).

### 2. The reading is `heapUsed`

`processHeapUsed` in `src/child.ts` reads `process.memoryUsage().heapUsed`.

**Why.** It is the one Node reading that held every test body within its band from 64 calls per
sample. It counts the JavaScript heap only: an `ArrayBuffer`'s backing store lives outside it, so a
1 KiB `Uint8Array` reads its 200 bytes on the heap.

**Tried instead.**

- **`external` and `arrayBuffers`.** Both read 0 for a plain object.
- **`total_allocated_bytes`** from `v8.getHeapStatistics()`, a counter collections do not lower. It
  moves in steps of about 256 KiB, so a 40-byte object would need some 33 000 calls per sample.
- **mitata's method,** V8's used heap size plus memory allocated outside the heap, around timed
  batches. It read a 40-byte object at half its size, and a body allocating 256 KiB per call at
  under 1 % of it.

**Revisit when** a Node major changes `memoryUsage()`.

### 3. Node only

`HEAP_READING_RUNTIMES` in `src/measure/runtime.ts`. A Bun child returns `memory: null`, and a run
that asks for memory alone on runtimes that cannot read it exits with an error.

**Why.** None of Bun's five heap readings moved between collections: they read 0 bytes for every
body.

**Revisit when** Bun reports allocation between collections.

### 4. A forced collection before every sample

`openSample` in `src/child.ts` runs a minor collection, then a full one, starts the collection
detector, then reads the heap.

**Why.** The collection empties the young generation, so every sample starts at the same point on
its page. That makes a clean sample's reading repeat exactly from process to process. Without it, a
body that allocates a 1024-element array per call filled the young generation sooner. The pass then
halved its calls per sample from 64 to 16 on collections it would not have met.

**Revisit when** a Node major changes the young generation's sizing.

### 5. 64 calls per sample, with no warmup calls

`PASS_CALLS` in `src/child.ts`.

**Why.** The pass starts at 64 calls per sample with no warmup. That was the smallest setting that
held every test body within its band, both after timing and alone. At 64 calls a per-call case also
holds at most 64 states at once (see
[per-call states](#10-per-call-states-are-built-before-the-first-reading)).

**Tried instead.**

- **Fewer calls.** 1, 4 and 16 calls failed, because the pass's own 288 bytes per sample, divided by
  the calls, swamped small bodies. The
  [empty-body subtraction](#7-each-body-sample-is-paired-with-an-empty-body-sample) now cancels
  those bytes, but no sweep has started under 64 since.
- **12 800 warmup calls,** the first design. Its readings turned out to measure two artifacts: a
  benchmark's accumulator that had outgrown a small integer (see
  [the sink advice](#13-keep-a-sink-that-lives-across-calls-a-small-integer)), and collections
  inside samples.

**Revisit when** a sweep starts the pass under 64 calls with the subtraction on. A lower count would
make the pass cheaper (see [the cost](#15-memory-is-opt-in)).

### 6. 21 clean pairs

`PASS_PAIRS` in `src/child.ts`.

**Why.** The pass reads the median of 21 clean pairs. A process's first 6 samples read high, so with
11 samples the median landed among them, at 56 bytes per call for a body that allocates nothing. 21
samples put them safely in the tail.

**Tried instead.** 11 samples, which failed. 41, which held but costs twice as much.

**Revisit when** a Node release changes how many early samples read high.

### 7. Each body sample is paired with an empty-body sample

`takePairs`, `sampleDelta` and `emptyBody` in `src/child.ts`.

**Why.** Each body sample is followed by a sample of a function that does nothing, at the same
count, read the same way. The reading is the median of the paired differences, divided by the calls.
The difference cancels the bytes the pass itself allocates, so a body that allocates nothing reads
exactly 0, and a 40-byte object reads exactly 40.

**Tried instead.** No subtraction, which left 4.5 bytes per call of the pass's own at 64 calls.

**Revisit when** the pass's own bytes per sample change.

### 8. A `GCProfiler` per sample detects a collection inside it

`gcProfilerDetector` in `src/child.ts` loads `node:v8` only when the pass runs.

**Why.** A minor collection between a sample's two readings frees the sample's own garbage, so the
difference reads too low. A fresh `GCProfiler` per sample counts the collections inside it. Checked
against `--trace-gc` over 7560 samples, it flagged exactly the interrupted ones.

**Tried instead.** `gc` performance entries. They flag the same samples but need a timer turn
between samples: over 30 cells they added 25 times the wall time `GCProfiler` added.

**Revisit when** Node changes `GCProfiler`.

### 9. On a flagged pair, halve the calls and start again

`takePairs` in `src/child.ts`.

**Why.** A collection inside a sample means the count is too large for the young generation. The
pass discards the pairs taken at the current count, halves it and starts again. At one call per
sample it retakes up to 21 extra pairs. A case with no clean pair reads `null`.

**Tried instead.**

| Policy              | What it does on a flagged sample         | Result                         |
| ------------------- | ---------------------------------------- | ------------------------------ |
| `keep`              | Counts it                                | Reads interrupted bodies low   |
| `redraw`            | Takes it again at the same count         | Keeps no sample on some bodies |
| `redraw-then-halve` | Redraws, then halves                     | Correct, but a third slower    |
| `halve`             | Discards the count's pairs and halves it | Correct, and the fastest       |

**Revisit when** users report bodies that halve down to one call.

### 10. Per-call states are built before the first reading

`passPerCall`, `buildStates` and `tearDownStates` in `src/child.ts`.

**Why.** With `setupPerCall`, the pass builds every state a sample uses before the sample's first
reading and tears it down after the second, so only `fn` allocates between them. Starting at 64
calls caps the states alive at once: the heaviest per-call cases peaked at about 200 MiB of resident
memory at 64 calls, against nearly 2 GiB at 4096. Every torn-down state is released before the next
sample, so its collection cannot land between a later sample's readings.

**Tried instead.** Larger counts, whose states cost resident memory.

**Revisit when** per-call states grow far past 0.4 MiB each.

### 11. A shared-state return value is stored after the second reading

`consumed` in `src/child.ts`.

**Why.** As in [timing](timing.md#8-the-return-sink), a shared-state body's result goes into a local
and is stored once per sample, after the second reading. The engine cannot drop the body, and the
store adds nothing between the readings. A per-call body's result is discarded, as in timing.

## The accuracy promise

### 12. Within 8 bytes per call, or 0.2 % of the body's size

Nothing in the code enforces it. `tests/child.test.ts` holds bodies that allocate nothing at exactly
0, and a 40-byte object within 1 byte per call.

**Why.** A clean sample reads a little more than its body allocates. V8 allocates young objects in
order through 256 KiB pages. An allocation that does not fit the room left on a page starts the next
one, and that room is never used. `heapUsed` counts it as used. A page of small objects loses 8 to
40 bytes. The pass cannot see page positions from JavaScript, so it cannot subtract these tails.
Instead, repset promises a band: the larger of 8 bytes per call and 0.2 % of what the body
allocates.

- **The 8-byte floor.** The smallest allocation is a 16-byte heap number. 8 is the largest floor at
  which the band around 0 and the band around 16 do not overlap, so one extra number per call always
  shows.
- **The 0.2 % fraction.** The worst clean reading was 0.098 % over its body's size, on a body
  allocating 49 200 bytes per call. 0.1 % would leave about a byte per call of margin, and one probe
  of the same body read 0.129 %. 0.2 % is the smallest candidate above every clean reading recorded.

No test pins the fraction.

**Tried instead.**

- **Subtracting the tails with a page model.** A model of 256 KiB pages predicted all 15 clean
  shared-state readings to the byte. The pass still cannot read page positions, so the model
  explains the excess without removing it.
- **Tracing the per-call excess.** In the per-call lifecycle, the first allocation's place on its
  page moves with the calls per sample, and no explanation matched every reading. The band replaced
  that work.

**Revisit when** a Node major changes the young generation's pages, or a body reads outside its
band.

### 13. Keep a sink that lives across calls a small integer

Advice to users, in the README.

**Why.** A body that adds into a number kept across calls, such as a module-level sink never reset,
allocates once that number outgrows a small integer. On Node, past 2³¹ − 1 every add allocates 16
bytes, so the body's bytes per call depend on how many calls ran before. Masking it, as in
`sink = (sink + x) & 0x3fffffff`, keeps it an integer V8 stores in place.

**Tried instead.** `sink = (sink + x) | 0`. With pointer compression, as Chrome builds V8, a small
integer has 31 bits, so `| 0` would still allocate past 2³⁰ − 1.

## Where it runs, and what it costs

### 14. In the measuring child, after timing

`measureCase` in `src/child.ts` runs the pass after `measure` returns. With `--measure memory` alone
it runs no timing first, and a case whose timing failed runs no pass.

**Why.** Every body read within its band both after timing and alone, so the pass shares the
measuring child. A child of its own per case would have added about 3 s over 33 cases for no gain.

**Tried instead.** A child of its own per case.

**Revisit when** a body reads differently after timing than alone, by more than its band.

### 15. Memory is opt-in

`DEFAULT_MEASURE` in `src/options.ts` is `["time"]`.

**Why.** The pass costs wall time on every case. On one library's 31 benchmarks it added about 20 s
to a 55 s run that only timed, most of it on per-call cases. A run that only times should not pay
that. A project that keeps allocation budgets asks for it with `--measure time,memory`, or
`--measure memory` to skip timing.

**Tried instead.** Memory on by default.

**Revisit when** the pass gets much cheaper.

## Contests

### 16. A contender's memory is read once, after timing

The measuring request in `src/run.ts` asks for memory in the first repetition only. `repetitionsOf`
in `src/schedule.ts` runs a memory-only contest once.

**Why.** Repetitions exist to order timings, which vary from process to process. Read after timing,
every body with a known size read the same bytes per call in every process, so one read is enough.
Ranks and verdicts come from time only. A contest measured for memory alone runs once and judges
nothing.

That agreement does not cover every body. After timing, a few larger benchmarks with no known size
still varied across processes. One update step over a few thousand objects read from about 19 900 to
27 800 bytes per call. Run alone, with no timing first, even bodies with a known size varied
slightly, by a fraction of a byte.

**Tried instead.** Reading memory in every repetition, which would pay
[the pass's cost](#15-memory-is-opt-in) once per repetition.

**Revisit when** contest bodies are seen to vary in bytes per call across processes after timing.
