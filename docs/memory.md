# Measuring memory

repset can read two byte counts of a case on Node and in Chromium: the heap bytes one call of `fn`
allocates, and the bytes each further call leaves alive. This page says what each count holds, how
exact it is and what it costs. To start measuring, see [Measure memory](../README.md#measure-memory)
in the README.

- [Choose what to measure](#choose-what-to-measure)
- [What `memory` counts](#what-memory-counts)
- [What `retained` counts](#what-retained-counts)
- [How exact `memory` is](#how-exact-memory-is)
- [When a collection interferes](#when-a-collection-interferes)
- [Without `time`](#without-time)
- [With `setupPerCall`](#with-setuppercall)
- [In a contest](#in-a-contest)
- [In Chromium](#in-chromium)
- [On Bun](#on-bun)
- [Under `--permission`](#under---permission)
- [What it costs](#what-it-costs)

## Choose what to measure

`--measure` takes any of `time`, `memory` and `retained`, separated by commas. The table shows the
columns of what you name, with `memory` then `retained` last:

| Flag                             | What the table shows                             |
| -------------------------------- | ------------------------------------------------ |
| `--measure time`, the default    | The timing columns                               |
| `--measure time,memory`          | The timing columns, then `memory`                |
| `--measure time,memory,retained` | The timing columns, then `memory` and `retained` |
| `--measure memory`               | `memory` alone, without timing                   |
| `--measure retained`             | `retained` alone, without timing                 |

repset reports the bytes and never judges them against a budget.

## What `memory` counts

`memory` is the bytes one call allocates on the JavaScript heap. The sampling heap profiler of V8,
Node's JavaScript engine, counts them. The count includes objects that a garbage collection frees
before the sample ends.

An `ArrayBuffer`'s backing store lives outside the heap, so a `Uint8Array` reads only its object on
the heap.

A number kept across calls allocates once it outgrows a small integer: on Node, every add past 2³¹ −
1 allocates 16 bytes. If `fn` adds into a module-level variable that is never reset (a sink), its
bytes per call then depend on how many calls ran before. Keep such a sink small, for example
`sink = (sink + x) & 0x3fffffff`.

## What `retained` counts

`retained` is the bytes each further call of `fn` leaves alive. It counts the objects a sample
allocated that are still reachable once the sample ends and a full collection has run. repset reads
this at two call counts, so state the body replaces cancels out. It does not subtract older objects
a call releases, so `retained` is not the growth of the heap.

- **A reading of 0.** A typical call leaves nothing more alive. The body may still allocate, which
  `memory` shows, or grow by rare reallocation, described next.
- **Growth by rare reallocation.** Some bodies grow only the backing store of an array or a `Map`,
  such as by pushing numbers. They read 0 at the median, because most readings fall between two
  reallocations. The growth shows in `measurements[].retained.stats.max` in
  [the JSON report](json-report.md#measurements).

## How exact `memory` is

repset subtracts the bytes of an empty function measured the same way, so a body that allocates
nothing reads 0. It promises a reading within the larger of 8 bytes per call and 0.2 % of what the
body allocates. Nothing checks that promise during a run.

## When a collection interferes

To read `memory`, repset pairs each sample of the body with a sample of the empty function. A pair
is clean when no garbage collection ran during either sample. When a collection runs, repset halves
the calls per sample and starts its count of clean pairs again.

At one call per sample there is nothing left to halve. repset then keeps the clean pairs it has and
takes each disturbed pair again, up to 21 extra pairs, so a reading can rest on fewer than 21 pairs.
A row reads `no clean pair` when a collection disturbed every one of them.

## Without `time`

A run that does not measure `time` reads each body cold, before V8 has optimized it. The reading can
then be higher or lower than one taken after timing, and some bodies vary from process to process.
It can be higher because an unoptimized call can allocate objects the optimizer later removes.

## With `setupPerCall`

repset sets up every call of a sample before it runs the first, so one sample's states are alive
together: up to 64 of them. To read an empty call, it also sets up and tears down states it never
passes to `fn`. State shared across calls, such as a pool or a cache, must therefore handle 64
states alive at once, and states that `fn` never receives.

## In a contest

repset reads each contender's bytes once, in its first repetition. Read after timing, bytes per call
agree across processes where times do not. Ranks and ratios still come from time, so a contest
measured without `time` runs once, whatever `contestRepetitionCount` says. It shows each contender's
bytes and ranks nothing.

## In Chromium

repset reads both counts in Chromium with V8's sampling heap profiler, as on Node, and drives it
from outside the page. The profiler counts only what the sample loop allocates, so the page's own
messaging around each sample adds nothing.

Bytes do not compare between Node and Chromium. Chromium stores each pointer in 4 bytes where Node
stores 8. The same body often reads about half as many bytes there. One small object reads 40 bytes
per call on Node and 20 in Chromium. A body that builds an array of pairs reads 49 200 and 24 600.
[Record 3](design/memory.md#3-node-and-chromium-only) of the design records has the full table.

No collection check runs in Chromium, so a row never reads `no clean pair` there. A collection
inside a sample frees nothing the reading counts, so Chromium needs no check.

## On Bun

Bun has no heap reading. Its tables have no `memory` or `retained` column, and a line under their
heading names the runtimes that measure them. A run that does not measure `time` measures nothing on
Bun, but Bun must still be installed when `runtimes` lists it. When Bun is its only runtime, the run
stops with exit code 2.

## Under `--permission`

repset reads both counts through Node's inspector. Under Node's `--permission`, allow it with
`--allow-inspector`, or each case fails in [phase `child`](json-report.md#results).

## What it costs

- **Time.** Both counts force full collections around every sample, and the profiler records every
  allocation, so a run takes longer the more the body allocates. repset reads both counts after it
  has timed the case, so timings are unaffected.
- **Resident memory.** The profiler uses resident memory in proportion to what a sample allocates.
  repset keeps a sample under 16 MB of allocations by taking fewer calls per sample for a heavier
  body. A sample takes at least one call, so a body that allocates more than 16 MB in one call costs
  resident memory in proportion to that call. A `retained` reading also takes samples at twice its
  calls per sample, so at least two. A body over 8 MB per call therefore passes the 16 MB bound
  there, and can cost the resident memory of up to two calls: the profiler drops what a collection
  frees, so the cost follows how much of both calls is still alive.

[How repset reads memory](design/memory.md) explains why each of these rules is what it is.
