# Timing inside one process

How repset times one case inside a process of its own, and why. This document groups the records by
topic:

- [The timed call](#the-timed-call)
  - [1. Nothing encloses the timed calls](#1-nothing-encloses-the-timed-calls)
  - [2. Under Bun, `noInline` on the body](#2-under-bun-noinline-on-the-body)
- [The clock](#the-clock)
  - [3. The clock step is probed once, when timing starts](#3-the-clock-step-is-probed-once-when-timing-starts)
  - [4. A sample spans at least 200 clock steps](#4-a-sample-spans-at-least-200-clock-steps)
- [Warmup and timing attempts](#warmup-and-timing-attempts)
  - [5. A shared-state case warms up for at least 250 ms and 16 samples](#5-a-shared-state-case-warms-up-for-at-least-250-ms-and-16-samples)
  - [6. A timing attempt that falls short is timed again](#6-a-timing-attempt-that-falls-short-is-timed-again)
  - [7. The sample buffer is sized from the budget](#7-the-sample-buffer-is-sized-from-the-budget)
  - [8. The return sink](#8-the-return-sink)
- [The collection before timing](#the-collection-before-timing)
  - [9. A forced collection before every timing attempt, with one state alive](#9-a-forced-collection-before-every-timing-attempt-with-one-state-alive)
  - [10. The collection is a minor one, then a full one](#10-the-collection-is-a-minor-one-then-a-full-one)
- [The empty-body check](#the-empty-body-check)
  - [11. A body too close to the empty body fails](#11-a-body-too-close-to-the-empty-body-fails)
  - [12. The body runs first, and the empty run has loops of its own](#12-the-body-runs-first-and-the-empty-run-has-loops-of-its-own)
- [The per-call lifecycle](#the-per-call-lifecycle)
  - [13. Per-call never batches](#13-per-call-never-batches)
  - [14. Per-call warmup and timing run on wall time](#14-per-call-warmup-and-timing-run-on-wall-time)
  - [15. Per-call teardown and the state in flight](#15-per-call-teardown-and-the-state-in-flight)
- [The process boundary](#the-process-boundary)
  - [16. One process per case, runtime and repetition](#16-one-process-per-case-runtime-and-repetition)
  - [17. Each process keeps the full budget](#17-each-process-keeps-the-full-budget)
  - [18. The result travels on file descriptor 3](#18-the-result-travels-on-file-descriptor-3)
  - [19. Every child runs with `--expose-gc`](#19-every-child-runs-with---expose-gc)
  - [20. Under Bun, the child loads as few modules as it can](#20-under-bun-the-child-loads-as-few-modules-as-it-can)
  - [21. Collections are counted only on Node](#21-collections-are-counted-only-on-node)
  - [22. Top-level `await` is allowed](#22-top-level-await-is-allowed)
- [The checks that keep the readings honest](#the-checks-that-keep-the-readings-honest)
  - [23. Three timing checks in continuous integration](#23-three-timing-checks-in-continuous-integration)
- [The browser page](#the-browser-page)
  - [24. A page loads each module unbundled](#24-a-page-loads-each-module-unbundled)
- [What this means for a reading](#what-this-means-for-a-reading), when you read a result

Each record states a decision and why repset made it. Some records also name what was tried instead,
and some say when to measure the choice again. A record that embeds tables puts them last, in a
folded block under **Evidence.** Terms such as clock step, calls per sample, timing attempt, phase,
sweep and joint level are defined in the [glossary](README.md#glossary).

Some records read the A/A sets, such as `aa-m2-light-1` and `aa-runner`.
[The A/A sets](README.md#the-aa-sets) says what each set holds and where it ran.

## The timed call

### 1. Nothing encloses the timed calls

The loops that time the body, and the loops that time the empty body, are plain synchronous loops,
each in a function of its own. No `try`, `catch`, `finally`, `async` function, generator or Promise
lies between that function and the timed calls. Error handling and teardown live in its callers.

The samplers, which call those functions and collect between them, are generators. A sampler yields
only a collection that answers later, before the loop that follows it starts, so its caller can wait
there. Where the collection answers at once, the sampler yields nothing: no Promise or turn of the
event loop comes between the collection and the timed samples.

**Why.** On Node, an exception region or an `async` function around a hot loop changes how the
engine compiles the loop. A 1 µs body read 1110 ns in a plain loop and 2866 ns inside `try`. A `try`
two frames up does not reach the loop's compile, so the caller can handle errors safely.

**Tried instead.** Existing libraries. mitata, a JavaScript benchmark library, read the same body at
2917 ns with its `AsyncFunction` sampler. On Node, the other libraries surveyed read close to the
plain loop on this body, but fell short of repset's other requirements (see the
[vision](../../VISION.md#problem)).

**Revisit when** a Node or Bun major changes how it compiles a function holding an exception region.

### 2. Under Bun, `noInline` on the body

Under Bun, repset passes the body and the empty body to `noInline` from `bun:jsc`, so each stays a
call of its own. In a browser, repset wraps the body in nothing. As on Node, a short body can be
compiled into the loop around it.

**Why.** Without it, Bun compiles a short body into the loop around it, and the reading is the
loop's and the body's together. `noInline` must reach the body, not the loop around it. A 1 µs body
read 817 ns with `noInline` on the timing loop. With it on the body, it read 592 ns, close to a
plain loop.

**Tried instead.** `noInline` on the timing loop or on the function that takes one sample. For
browsers, which have no `noInline`, call-through substitutes such as `Reflect.apply`; none kept the
body a call of its own without adding time. WebKit's engine is Bun's, and there the place of the
loop moves a reading too. The 1 µs body read 720 ns in a loop at a module's top level, and 920 to
930 ns in a loop inside a function, where repset's own loops are. `Reflect.apply` read 940 to 950 ns
in both.

**Revisit when** a Bun release changes `noInline`, or a browser gains a way to keep a call of its
own.

## The clock

### 3. The clock step is probed once, when timing starts

Each measuring process probes the clock step once, when timing starts: after the benchmark file's
import and before warmup (`src/measure/measure.ts:323`). It reads the clock through a discarded pass
of 2000 changes, then takes the smallest change across a second pass. The rules on a sample's length
are multiples of that clock step.

**Why.** repset never assumes a clock. The probe's readings are in the kept lines of the
[empty-body check](#11-a-body-too-close-to-the-empty-body-fails)'s sets. On the M2 Max, whose clock
steps by 41.67 ns, 22 314 of 22 319 lightly loaded Node and Bun processes read 41 or 42 ns. Under 16
busy workers, 88 % of Node's processes did and 95 % of Bun's, and the largest reading was 375 ns.

In a browser, the probe reads the page's clock. In a cross-origin isolated page, that clock steps by
5 µs in Chromium and 20 µs in WebKit. All 44 640 Chromium processes and all 22 316 WebKit ones read
exactly that, on both machines. repset's page server sends the headers that isolate the page. A case
on a page that is not isolated fails in phase `child` rather than be timed on a coarser clock.
Calibration needs no change. At 200 steps, a sample spans 1 ms in Chromium, where an 80 µs body
takes 14 calls per sample and an 8 µs body about 141. In WebKit a sample spans 4 ms.

A short body is another matter. Two clock reads around an empty body read 94 ns in Chromium 160, 32
ns in WebKit and 20 ns on Node. Each figure is the median empty reading of `per-call-nothing` in the
empty-body check's sets, on the M2 Max lightly loaded. Under the empty-body check, a `setupPerCall`
body must therefore read above about 142 ns in Chromium and 48 ns in WebKit, against about 31 ns on
Node. On the EPYC 9V45 runner, WebKit's two reads take 47 ns, so the body must read above about 71
ns.

**Tried instead.** Probing again when the result looks too coarse. Where repset calibrates the calls
per sample, a clock step read too coarse can only raise them, so each sample spans more true clock
steps than the rule asks. At a fixed count of one call per sample on Node and Bun, it also raises
the least that the [empty-body check](#11-a-body-too-close-to-the-empty-body-fails) counts for the
empty body: at 375 ns, the check would fail a shared-state body under about 533 ns.

**Revisit when** the probe changes, or a browser changes the clock step of an isolated page.

### 4. A sample spans at least 200 clock steps

repset grows the calls per sample until one sample spans at least 200 clock steps, counted to the
nearest whole step.

**Why.** At 200 clock steps, one clock step is at most 0.5 % of a sample.
[gymrat](https://github.com/jeffzi/gymrat) is the comparison tool repset's timing gate runs on. It
flags a reading under 200 clock steps as quantized, and 0.5 % is the floor of its noise band. For a
shared-state case at a calibrated count, the rule holds for the median sample of a kept attempt (see
[timing again](#6-a-timing-attempt-that-falls-short-is-timed-again)). repset rounds a span to the
nearest whole clock step before it compares (`resolutionsIn`, `src/measure/sampler.ts:229-231`), so
a median of 199.6 steps counts as 200. A per-call case at a calibrated count reaches the rule only
through warmup, and repset never checks it again. A fixed count runs as the user set it, so its
samples span 200 clock steps only when the count is large enough.

[The A/A sets](README.md#the-aa-sets) show where calibration lands. In `aa-m2-light-1`, on the
lightly loaded M2 Max, the median process's median sample spanned 204.3 to 354.7 clock steps, for
every body that ran more than one call per sample. On the runner, in `aa-runner`, it spanned 205.3
to 432.1. There one process of Bun's 50 ns body read 199.6 steps, which rounds to 200. Bun's
per-call body read as low as 143.7: warmup settled its count, and nothing checked it again. Both
sets predate the [loop warmup](#5-a-shared-state-case-warms-up-for-at-least-250-ms-and-16-samples)
and the [500 ms floor of a per-call warmup](#14-per-call-warmup-and-timing-run-on-wall-time), which
let a count grow for longer before timing.

`count.ts` swept fixed counts on two shared-state cases, at 1/8, 1/4, 1/2, 1, 2 and 4 times the
count each calibrates to: about 25 to 800 clock steps per sample. Against the count at 4 times, the
50 ns case read +4.44 % on Node at 27.4 steps per sample, and +4.24 % on Bun at 26.4. At about 100
steps it read +0.93 % on Node and +0.49 % on Bun. At its calibrated count, about 206 steps, it read
+0.43 % on Node and +0.37 % on Bun. So on the 50 ns case, at 200 clock steps the reading sits within
the 0.5 % the rule allows on both runtimes, and at 100 it does not on Node. The 1 µs case read +0.26
% on Node at one call, 23.4 steps, and +0.12 % at its calibrated count. On Bun it read +0.00 % at
every count, but its interval reached +1.40 % at 1, 4 and 7 calls, so a shift under 1.40 % is not
ruled out there.

A sample that reads no clock change gives no span to scale the count by, so warmup multiplies the
count by 100 and tries again (`calibratedCount`, `src/measure/sampler.ts:257-271`). The next sample
that reads a clock change scales the count straight to 200 steps, rounded up, and a count never
shrinks. `timing-loop-variants.ts` ran the factors 10, 100 and 1000 on two bodies sized for Node's
clock step, 12 rounds each. On Node, they took 0.065 and 0.360 clock steps per call; on Bun, 0.367
and 1.121, so Bun ran no body far under one step. In no process did warmup read a sample with no
clock change, so the factor never acted, and the settled calls per sample matched across factors.
That set predates the loop warmup, whose rounds can grow a count again. The factor of 100 stays on
the list of figures [not yet measured](README.md#not-yet-measured).

**Tried instead.** 100 clock steps, the rule in use before repset. On the sweep's 50 ns case, a
sample of about 100 steps read up to 0.93 % above one of about 800, past the 0.5 % floor of gymrat's
noise band.

**Revisit when** a comparison tool repset feeds changes its quantization threshold.

**Evidence.** The figures in this record come from `uv run scripts/design/timing/calibration.py` on
`aa-m2-light-1` and `aa-runner`, `node --import tsx scripts/design/contests/count.ts` on the
`count-sweep-*` sets, and `node --import tsx scripts/design/timing/timing-loop-variants.ts` on
`timing-loop-variants-growth`. The [reports README](../../scripts/design/reports/README.md) lists
each set's machine, commit and load.

<details>
<summary>Tables for record 4</summary>

Calibration, lightly loaded and on the runner:

<!-- docs CODE
  src="../../scripts/design/tables/calibration-aa-m2-light-1-calibration.txt"
  lang="text"
-->

```text
Calibration: calls per sample, median sample's span in clock steps, warmup, timing
runtime  body               n    calls  span   lowest  warmup    max     ms
bun      aa-100us           200  1      3724   3630    1616      1652    1000
bun      aa-1us             200  7      214.4  214.4   27995.5   28037   1000
bun      aa-50ns            200  72     204.3  201.2   29319     29665   1000
bun      aa-allocating      200  2029   206.3  204.3   23624     24383   1000
bun      aa-each            200  10     226.6  204.3   26543.5   29436   1000
bun      aa-inlined         200  10     226.6  204.3   26548     29465   1000
bun      aa-setup-per-call  200  7      214.4  213.4   1000      1000    1000
node     aa-100us           200  1      2258   2256    2511      2532    1000
node     aa-1us             200  9      210.4  210.4   27734.5   27832   1000
node     aa-50ns            200  172    206.3  206.3   28051.5   28176   1000
node     aa-allocating      200  3112   354.7  338.4   16181.5   16850   1000
node     aa-each            200  10     226.6  204.3   145562.5  151290  1000
node     aa-inlined         200  10     215.5  208.3   150684.5  267189  1000
node     aa-setup-per-call  200  4      240.9  237.8   1000      1000    1000
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/calibration-aa-runner-calibration.txt"
  lang="text"
-->

```text
Calibration: calls per sample, median sample's span in clock steps, warmup, timing
runtime  body               n    calls  span   lowest  warmup    max     ms
bun      aa-100us           200  1      3527   735.6   1701      1986    1000
bun      aa-1us             200  7      217.5  204.6   27484.5   39239   1000
bun      aa-50ns            200  68     205.3  199.6   29310.5   202473  1000
bun      aa-allocating      0    n/a    n/a    n/a     n/a       n/a     n/a
bun      aa-each            200  13     211.2  201.8   28488     151927  1000
bun      aa-inlined         200  13     215.1  200.6   27759.5   37420   1000
bun      aa-setup-per-call  200  6      227.6  143.7   1000      1000    1000
node     aa-100us           200  1      1440   711.5   3214      3375    1000
node     aa-1us             200  15     220.7  207.1   21236.5   27572   1000
node     aa-50ns            200  248    207    200.5   22409     95716   1000
node     aa-allocating      200  5162   432.1  235.7   10636     15865   1000
node     aa-each            200  14     220.6  199.7   120957.5  152039  1000
node     aa-inlined         200  14     219.3  200.5   120886    152770  1000
node     aa-setup-per-call  200  5      214.9  208.7   1000      1000    1000
```

<!-- /docs -->

The count sweep, per case and runtime:

<!-- docs CODE
  src="../../scripts/design/tables/count-count-sweep-node-shared-state-50ns-counts.txt"
  lang="text"
-->

```text
# each count's processes over 12 rounds
count  processes  median ns/call  log spread  distinct medians  clock steps
   22         12           51.14      0.00 %                 1         27.4
   43         12           49.42      0.00 %                 3         51.8
   86         12           49.42      0.00 %                 1        103.7
  172         12           49.17      0.14 %                 3        206.3
  344         12           49.06      0.09 %                 4        411.6
  688         12           48.99      0.10 %                 7        822.1
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-sweep-node-shared-state-50ns-ratios.txt"
  lang="text"
-->

```text
# each count over 688: Hodges–Lehmann ratio, exact interval, signed-rank p
count  ratio to 688      low     high   level        p
   22       +4.44 %  +4.37 %  +4.50 %  99.0 %  4.88e-4
   43       +0.93 %  +0.86 %  +0.99 %  99.0 %  4.88e-4
   86       +0.93 %  +0.86 %  +0.99 %  99.0 %  4.88e-4
  172       +0.43 %  +0.19 %  +0.49 %  99.0 %  9.77e-4
  344       +0.19 %  +0.12 %  +0.31 %  99.0 %  4.88e-4
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-sweep-bun-shared-state-50ns-counts.txt"
  lang="text"
-->

```text
# each count's processes over 12 rounds
count  processes  median ns/call  log spread  distinct medians  clock steps
    9         12          120.33      1.50 %                 4         26.4
   18         12          118.06      0.97 %                 3         51.8
   37         12          116.00      5.36 %                 2        104.7
   73         12          115.86      0.00 %                 3        206.3
  146         12          115.58      0.07 %                 4        411.6
  292         12          115.44      0.04 %                 5        822.1
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-sweep-bun-shared-state-50ns-ratios.txt"
  lang="text"
-->

```text
# each count over 292: Hodges–Lehmann ratio, exact interval, signed-rank p
count  ratio to 292      low      high   level        p
    9       +4.24 %  +2.25 %   +4.24 %  99.0 %  4.88e-4
   18       +1.28 %  +0.29 %   +2.27 %  99.0 %  4.88e-4
   37       +0.49 %  +0.42 %  +10.25 %  99.0 %  4.88e-4
   73       +0.37 %  +0.31 %   +0.37 %  99.0 %  4.88e-4
  146       +0.12 %  +0.00 %   +0.12 %  99.0 %  0.00146
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-sweep-node-shared-state-1us-counts.txt"
  lang="text"
-->

```text
# each count's processes over 12 rounds
count  processes  median ns/call  log spread  distinct medians  clock steps
    1         12          959.00      1.90 %                 3         23.4
    2         12          958.50      0.00 %                 1         46.8
    5         12          958.40      0.33 %                 4        116.9
    9         12          958.33      0.00 %                 3        210.4
   18         12          958.33      0.11 %                 4        420.7
   36         12          957.18      0.10 %                 6        840.5
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-sweep-node-shared-state-1us-ratios.txt"
  lang="text"
-->

```text
# each count over 36: Hodges–Lehmann ratio, exact interval, signed-rank p
count  ratio to 36      low     high   level        p
    1      +0.26 %  +0.08 %  +2.43 %  99.0 %  4.88e-4
    2      +0.14 %  +0.08 %  +0.26 %  99.0 %  4.88e-4
    5      +0.16 %  +0.07 %  +0.56 %  99.0 %  4.88e-4
    9      +0.12 %  +0.06 %  +0.24 %  99.0 %  0.00244
   18      +0.06 %  -0.12 %  +0.24 %  99.0 %    0.146
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-sweep-bun-shared-state-1us-counts.txt"
  lang="text"
-->

```text
# each count's processes over 12 rounds
count  processes  median ns/call  log spread  distinct medians  clock steps
    1         12         1250.00      0.00 %                 2         30.5
    2         12         1250.00      0.86 %                 4         61.0
    4         12         1250.00      0.84 %                 5        122.0
    7         12         1250.00      0.69 %                 4        213.4
   14         12         1250.00      0.99 %                 3        426.8
   28         12         1250.00      1.08 %                 3        853.7
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-sweep-bun-shared-state-1us-ratios.txt"
  lang="text"
-->

```text
# each count over 28: Hodges–Lehmann ratio, exact interval, signed-rank p
count  ratio to 28      low     high   level        p
    1      +0.00 %  +0.00 %  +1.40 %  99.0 %   0.0151
    2      +0.00 %  +0.00 %  +0.82 %  99.0 %  4.88e-4
    4      +0.00 %  -1.26 %  +1.40 %  99.0 %   0.0781
    7      +0.00 %  +0.00 %  +1.40 %  99.0 %  4.88e-4
   14      +0.00 %  +0.00 %  +0.18 %  99.0 %  4.88e-4
```

<!-- /docs -->

The growth factor:

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-growth-steps.txt"
  lang="text"
-->

```text
# steps: median time per call in clock steps over every factor
body        runtime  processes  steps
part-step   bun      36         1.121
under-step  bun      36         0.367
part-step   node     36         0.360
under-step  node     36         0.065
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-growth-growth.txt"
  lang="text"
-->

```text
# growth: applied when warmup read no clock change; medians; warmup in ms, reading in ns/call
body        runtime  factor  group    processes  samples  calls   warmup  reading
part-step   bun      10      applied  0          n/a      n/a     n/a     n/a
part-step   bun      10      other    12         29088.0  185.0   250.1   45.95
part-step   bun      100     applied  0          n/a      n/a     n/a     n/a
part-step   bun      100     other    12         29020.5  185.0   250.1   45.95
part-step   bun      1000    applied  0          n/a      n/a     n/a     n/a
part-step   bun      1000    other    12         29370.0  185.0   250.1   45.95
under-step  bun      10      applied  0          n/a      n/a     n/a     n/a
under-step  bun      10      other    12         28991.0  567.0   250.2   15.05
under-step  bun      100     applied  0          n/a      n/a     n/a     n/a
under-step  bun      100     other    12         28975.0  567.0   250.2   15.02
under-step  bun      1000    applied  0          n/a      n/a     n/a     n/a
under-step  bun      1000    other    12         28986.0  566.5   250.1   15.04
part-step   node     10      applied  0          n/a      n/a     n/a     n/a
part-step   node     10      other    12         27446.5  586.0   250.1   14.97
part-step   node     100     applied  0          n/a      n/a     n/a     n/a
part-step   node     100     other    12         27461.5  585.5   250.1   14.67
part-step   node     1000    applied  0          n/a      n/a     n/a     n/a
part-step   node     1000    other    12         27593.5  586.0   250.1   14.63
under-step  node     10      applied  0          n/a      n/a     n/a     n/a
under-step  node     10      other    12         29312.0  3530.5  250.1   2.68
under-step  node     100     applied  0          n/a      n/a     n/a     n/a
under-step  node     100     other    12         29266.5  3529.5  250.1   2.68
under-step  node     1000    applied  0          n/a      n/a     n/a     n/a
under-step  node     1000    other    12         29215.0  3525.5  250.1   2.68
```

<!-- /docs -->

</details>

## Warmup and timing attempts

### 5. A shared-state case warms up for at least 250 ms and 16 samples

A shared-state case warms up for at least 250 ms and at least 16 samples before timing starts. The
empty-body run warms up the same way. A per-call case warms up on wall time instead, under
[record 14's rule](#14-per-call-warmup-and-timing-run-on-wall-time).

On Node, a shared-state case at a calibrated count then gets a loop warmup. After
[the first collection](#9-a-forced-collection-before-every-timing-attempt-with-one-state-alive) and
before the first timing attempt, the body runs for at least 100 ms in the timing loop itself, in
rounds of about 20 ms. Between rounds, repset checks the median sample. When it spans under 200
clock steps, the calls per sample grow from the round's shortest sample, as they do after a
discarded attempt. No sample of the loop warmup reaches the statistics; `warmupSampleCount` counts
them. A fixed count, a per-call case, and any case on Bun or in a browser get no loop warmup.

**Why.** Warmup grows the calls per sample until a sample spans 200 clock steps. Every case runs in
[a process of its own](#16-one-process-per-case-runtime-and-repetition), so every case is read at
the same point after launch. The floors themselves, 250 ms and 16 samples, are on the list of
figures [not yet measured](README.md#not-yet-measured).

Node optimizes the timing loop apart from the warmup loop. A body that warmup left at 200 clock
steps can get faster once timing starts, and its first attempt then falls short. The loop warmup
moves that speed-up ahead of the first attempt. `timing-loop-variants.ts` ran 100 rounds on Node,
lightly loaded, each with one process per variant. Without the loop warmup, `each` and `inlined`
discarded an attempt in 100 of 100 processes each. With it, neither discarded one. The other three
bodies discarded none either way.

The loop warmup moved no median by more than 0.13 %. Fewer processes read slow with it, 2 of 100
against 7 on `each` and 1 against 4 on `inlined`, but counts that small do not separate the two. So
what it saves is the discarded attempt's time: 100 ms of loop warmup in place of an attempt that can
last almost all of `minTime`.

WebKit has no such attempt to save. `each`, `inlined` and `inlined8` ran there in 10 processes each,
and all 30 kept their first timing attempt.

**Tried instead.** No loop warmup, which discarded an attempt in every process of `each` and
`inlined`. A 1250 ms warmup for bodies that allocate. It settled one body of five, on Node only, and
one body's median still rose 7 % about 2.3 s after launch, whatever the warmup.

**Revisit when** a Node major changes when the optimizer tiers up: run
`timing-loop-variants.ts --measure loop-warmup` again. A Bun major that does so reopens the 250 ms
and 16-sample floors, which no script measures yet.

**Evidence.** The loop warmup's figures come from
`node --import tsx scripts/design/timing/timing-loop-variants.ts` on
`timing-loop-variants-loop-warmup`:

<details>
<summary>Tables for record 5</summary>

`repset` is the rule as described, `cold-loop` runs no loop warmup, and `collect-after` runs the
first collection after the loop warmup.

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-loop-warmup-processes.txt"
  lang="text"
-->

```text
# processes: medians in ns per call; slow: over 10 % above the body and runtime's fastest
body          runtime  variant        processes  median   mean     slow
allocating    node     cold-loop      100        3.97     4.34     0
allocating    node     collect-after  100        3.99     4.36     0
allocating    node     repset         100        3.96     4.33     0
each          node     cold-loop      100        929.10   935.68   7
each          node     collect-after  100        929.10   937.38   8
each          node     repset         100        929.10   936.19   2
inlined       node     cold-loop      100        883.30   894.37   4
inlined       node     collect-after  100        883.30   902.63   6
inlined       node     repset         100        883.30   891.42   1
square-roots  node     cold-loop      100        986.11   1021.55  0
square-roots  node     collect-after  100        986.11   1021.89  0
square-roots  node     repset         100        986.11   1023.21  0
walk-objects  node     cold-loop      100        3611.00  3629.88  0
walk-objects  node     collect-after  100        3611.00  3637.03  0
walk-objects  node     repset         100        3611.00  3631.75  0
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-loop-warmup-estimates.txt"
  lang="text"
-->

```text
# estimates over repset: ratio over the paired rounds, interval at joint level 1 − 0.05/10
body          runtime  variant        ratio    low      high
allocating    node     cold-loop      +0.13 %  -0.05 %  +0.31 %
allocating    node     collect-after  +0.58 %  +0.36 %  +0.81 %
each          node     cold-loop      +0.11 %  -0.01 %  +0.22 %
each          node     collect-after  +0.17 %  +0.01 %  +0.34 %
inlined       node     cold-loop      +0.00 %  -0.01 %  +0.23 %
inlined       node     collect-after  +0.00 %  -0.00 %  +0.23 %
square-roots  node     cold-loop      +0.00 %  +0.00 %  +0.00 %
square-roots  node     collect-after  +0.00 %  -0.23 %  +0.00 %
walk-objects  node     cold-loop      +0.00 %  -0.19 %  +0.00 %
walk-objects  node     collect-after  +0.19 %  +0.00 %  +0.19 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-loop-warmup-slow-counts.txt"
  lang="text"
-->

```text
# slow counts against repset: Fisher's p, power at 0.05/10, rounds for 80 % power
body          runtime  variant        slow      repset    p      power  rounds
allocating    node     cold-loop      0 of 100  0 of 100  1.00   0.000  >200
allocating    node     collect-after  0 of 100  0 of 100  1.00   0.000  >200
each          node     cold-loop      7 of 100  2 of 100  0.170  0.063  >200
each          node     collect-after  8 of 100  2 of 100  0.101  0.111  >200
inlined       node     cold-loop      4 of 100  1 of 100  0.369  0.008  >200
inlined       node     collect-after  6 of 100  1 of 100  0.118  0.068  >200
square-roots  node     cold-loop      0 of 100  0 of 100  1.00   0.000  >200
square-roots  node     collect-after  0 of 100  0 of 100  1.00   0.000  >200
walk-objects  node     cold-loop      0 of 100  0 of 100  1.00   0.000  >200
walk-objects  node     collect-after  0 of 100  0 of 100  1.00   0.000  >200
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-loop-warmup-discards.txt"
  lang="text"
-->

```text
# discards: the processes that discarded a timing attempt
body          runtime  variant        processes  discarded
allocating    node     cold-loop      100        0
allocating    node     collect-after  100        0
allocating    node     repset         100        0
each          node     cold-loop      100        100
each          node     collect-after  100        100
each          node     repset         100        0
inlined       node     cold-loop      100        100
inlined       node     collect-after  100        53
inlined       node     repset         100        0
square-roots  node     cold-loop      100        0
square-roots  node     collect-after  100        0
square-roots  node     repset         100        0
walk-objects  node     cold-loop      100        0
walk-objects  node     collect-after  100        0
walk-objects  node     repset         100        0
```

<!-- /docs -->

</details>

### 6. A timing attempt that falls short is timed again

For a shared-state case at a calibrated count, repset discards a timing attempt whose median sample
spans under 200 clock steps. It grows the count and times again, up to three attempts.

**Why.** On Node, a body can keep getting faster after warmup ends, so samples shrink below 200
clock steps during timing. The
[loop warmup](#5-a-shared-state-case-warms-up-for-at-least-250-ms-and-16-samples) catches the bodies
known to do that, and this rule catches one that speeds up later. repset checks each attempt after
it ends, outside the timing loop. An attempt whose median sample spans under 200 clock steps is
discarded. So is one that filled its buffer before both `minTime` and `minSampleCount` had passed;
an attempt that fills it later is kept (`isKept`, `src/measure/sampler.ts:530-532`). The count grows
from that attempt's shortest sample, and repset collects and times again. A third short attempt
fails the case in phase `calibration`. So does a count that would pass a cap set by the shortest
body repset can time, 0.01 ns per call.

That shortest body must be well under what the shared-state empty body reads. repset calibrates an
empty body after every shared-state case at a calibrated count, so on a runtime where the empty body
passes the cap, each of those cases fails. A case at a fixed count skips the cap. The fastest empty
body measured is WebKit's. On the EPYC 9V45 runner, WebKit 27.2 ran the empty loop in 0.084 to 0.117
ns per call, against 0.14 to 0.15 ns on the M2 Max. The cap must also stay under 2³¹, so that the
loop's counter fits an int32. At 0.01 ns, WebKit's 20 µs clock step, the coarsest of any runtime,
gives a cap of 400 million calls.

A second attempt adds one more attempt's time to the process. What it does to the median, and to the
mean of a body that allocates, is on the list of figures
[not yet measured](README.md#not-yet-measured).

In the A/A sets, every Node process of `aa-each` and `aa-inlined` discarded its first attempt in
`aa-m2-light-1`: 200 of 200 each. On the runner, 185 and 187 of 200 did. Elsewhere few did. On the
runner, 10 of 200 did in Bun's 50 ns body, 2 in Bun's `aa-each` and 1 in Node's 50 ns body. None did
in the other bodies of either set. Both sets predate the loop warmup. With it, `each` and `inlined`
discarded no attempt in 100 Node processes each, in
[record 5's tables](#5-a-shared-state-case-warms-up-for-at-least-250-ms-and-16-samples).

**Tried instead.**

- Settling the count again for a few samples before timing. It fixed some bodies but not others: the
  speed-up came later.
- Growing the count from the discarded attempt's median sample. The second attempt then often fell
  just short again and needed a third.
- A cap at 0.1 ns per call. On the runner, WebKit's empty body passed it: 3074 of 3100 shared-state
  processes failed in `calibration`.

**Revisit when** a Node major changes when the optimizer tiers up, users report `calibration`
failures, or a runtime's clock step nears 107 µs, where the cap reaches 2³¹.

**Evidence.** The figures in this record come from
`node --import tsx scripts/design/contests/analyze-aa.ts` on `aa-m2-light-1` and `aa-runner`, its
`timer` table's `discarded` column:

<details>
<summary>Tables for record 6</summary>

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-light-1-timer.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 1949697419, joint level 1 − 0.05/14
# report 1: failed results 0

# timer
report  cell                    a median    equal  distinct  resolution  floor    gap      discarded
1       node aa-50ns            49.1744 ns  36     27/200    0.488 %     0.609 %  0.000 %  0
1       node aa-1us             958.333 ns  41     10/200    0.475 %     0.594 %  0.000 %  0
1       node aa-100us           92584.0 ns  10     26/200    0.044 %     0.055 %  0.022 %  0
1       node aa-each            929.200 ns  21     39/200    0.630 %     0.788 %  0.000 %  200
1       node aa-inlined         883.400 ns  5      48/200    0.663 %     0.829 %  0.000 %  200
1       node aa-allocating      4.67794 ns  0      191/200   0.297 %     0.371 %  0.073 %  0
1       node aa-setup-per-call  2468.75 ns  3      120/200   0.415 %     0.519 %  0.191 %  0
1       bun aa-50ns             116.319 ns  34     17/200    0.518 %     0.648 %  0.000 %  0
1       bun aa-1us              1255.86 ns  64     10/200    0.466 %     0.583 %  0.000 %  0
1       bun aa-100us            152667 ns   4      33/200    0.027 %     0.034 %  0.000 %  0
1       bun aa-each             929.200 ns  64     5/200     0.490 %     0.613 %  0.000 %  0
1       bun aa-inlined          929.200 ns  79     4/200     0.490 %     0.613 %  0.000 %  0
1       bun aa-allocating       4.17723 ns  0      153/200   0.489 %     0.611 %  0.025 %  0
1       bun aa-setup-per-call   1255.86 ns  9      30/200    0.466 %     0.583 %  0.005 %  0
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-runner-timer.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 2127748179, joint level 1 − 0.05/13
# report 1: failed results 2
# report 1: bun aa-allocating: a contender failed

# timer
report  cell                    a median    equal  distinct  resolution  floor    gap      discarded
1       node aa-50ns            41.3592 ns  0      196/200   0.505 %     0.631 %  0.043 %  1
1       node aa-1us             741.829 ns  0      162/200   0.481 %     0.602 %  0.009 %  0
1       node aa-100us           72183.5 ns  1      173/200   0.139 %     0.173 %  0.129 %  0
1       node aa-each            783.921 ns  0      191/200   0.595 %     0.744 %  1.153 %  185
1       node aa-inlined         794.145 ns  0      181/200   0.581 %     0.726 %  0.572 %  187
1       node aa-allocating      4.24643 ns  0      200/200   0.425 %     0.531 %  0.011 %  0
1       node aa-setup-per-call  2149.10 ns  0      186/200   0.465 %     0.582 %  0.138 %  0
1       bun aa-50ns             119.445 ns  0      182/200   0.515 %     0.644 %  0.300 %  10
1       bun aa-1us              1248.40 ns  0      156/200   0.483 %     0.604 %  0.529 %  0
1       bun aa-100us            140589 ns   0      197/200   0.135 %     0.169 %  0.162 %  0
1       bun aa-each             645.923 ns  0      140/200   0.564 %     0.705 %  0.131 %  2
1       bun aa-inlined          662.538 ns  2      107/200   0.549 %     0.686 %  0.233 %  0
1       bun aa-setup-per-call   1520.67 ns  0      193/200   0.658 %     0.823 %  0.111 %  0
```

<!-- /docs -->

</details>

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

The sink does not save a small pure body whose state never changes. In the
[decision set](#11-a-body-too-close-to-the-empty-body-fails), Node reduced the pure body
(`roots-4-unused`) to the empty loop in every process on the M2 Max lightly loaded and on the
runner. Under 16 busy workers on the M2 Max, all 310 processes read at most 1.087 times the empty
body, where the body Node keeps, `roots-4`, never read under 2.040.
[Record 11](#11-a-body-too-close-to-the-empty-body-fails)'s placement classes only 251 of those 310
as removed. It classes a process by which median is nearer: that of the do-nothing body (`nothing`)
or that of `roots-4`. Under that load the do-nothing body's median ratio falls to 0.553. Bun reduced
the pure body in 2 of 310 on the M2 Max lightly loaded and in 14 of 310 on the runner, and not at
all under load. A process that reads like the empty loop fails the empty-body check.

**Tried instead.** A store on every call, to a module variable or a holder object. A sink for
per-call cases.

**Revisit when** a Node or Bun release changes how it eliminates dead code in loops.

## The collection before timing

### 9. A forced collection before every timing attempt, with one state alive

repset forces a garbage collection before each timing attempt. For a per-call case, one state that
was built and run stays alive across that collection. It is torn down, and no longer reachable,
before repset takes the first timed sample or starts
[counting collections](#21-collections-are-counted-only-on-node).

**Why.** Collecting clears what earlier work left on the heap, so an attempt does not pay for
warmup's garbage or for a discarded attempt's. On Node, the first attempt of a shared-state case at
a calibrated count is the exception. The
[loop warmup](#5-a-shared-state-case-warms-up-for-at-least-250-ms-and-16-samples) runs after the
collection, so that attempt starts with about 100 ms of the body's garbage. On a body that
allocates, that garbage did not show: its mean read 4.33 ns with the loop warmup and 4.34 ns without
it, over 100 processes each.

The first collection comes before the loop warmup because collecting after it costs time. The
`collect-after` rows of
[record 5's tables](#5-a-shared-state-case-warms-up-for-at-least-250-ms-and-16-samples) show it. The
allocating body read +0.58 % slower that way, with an interval of +0.36 % to +0.81 %. `each` still
discarded an attempt in 100 of 100 processes, and `inlined` in 53.

For a per-call case, collecting with no state alive made the first 16 timed samples of two bodies
read 4.7 and 3.6 times slower on Node. With one state alive, nothing moved.

In WebKit, the collection answers later. No launch flag gives a WebKit page a collector, so the
parent process exposes a `gc` function to the page. That function asks Playwright's
`page.requestGC()` for a full collection and returns a promise. repset waits for that promise before
each timing attempt and before the empty run's timed samples. Without the wait, the first samples
would run while the collection is still to come, and one of them would pay for it. On Linux on x64,
one such call freed 100 of 100 objects that nothing referenced. On Node, on Bun and in Chromium the
collector answers at once, and [nothing waits](#1-nothing-encloses-the-timed-calls).

**Tried instead.** Collecting with no state alive. Collecting after the loop warmup, which read the
allocating body +0.58 % slower and left the discards in place. In WebKit, the engine's debugging
global `$vm`, whose `gc` answers at once. Only a variable of macOS's process launcher turns it on,
and repset runs WebKit on Linux and Windows too.

**Revisit when** a Node major changes how a full collection treats young objects, or WebKit gives a
page a collector that answers at once.

### 10. The collection is a minor one, then a full one

The collection before each timing attempt is a minor collection followed by a full one. In WebKit it
is a full one alone, since a minor one cannot be asked for there.

**Why.** On Node, a full collection that finds the case's state still young promotes it to the old
generation, spread over many pages. A minor collection first compacts the state, so the full one
moves it as a block. The timing accuracy check's baseline loop collects the same way.

Measured, the minor collection makes a small difference. `timing-loop-variants.ts` ran 100 rounds on
Node, lightly loaded, each with one process per variant. A body that walks a few thousand objects
built in `setup` read +0.38 % slower after a full collection alone than after repset's minor then
full. The interval of that difference was +0.19 % to +0.76 %. The 1 µs square-root loop, which holds
no such state, read +0.00 %, −0.00 % to +0.23 %. No process of either variant read slow: 0 of 100
each.

**Tried instead.** A full collection alone, as v0.1.0 and v0.2.0 did: the measurement above.

**Revisit when** a Node major changes promotion: run `timing-loop-variants.ts --measure collection`
again.

**Evidence.** The figures in this record come from
`node --import tsx scripts/design/timing/timing-loop-variants.ts` on
`timing-loop-variants-collection`:

<details>
<summary>Tables for record 10</summary>

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-collection-estimates.txt"
  lang="text"
-->

```text
# estimates over repset: ratio over the paired rounds, interval at joint level 1 − 0.05/2
body          runtime  variant    ratio    low      high
square-roots  node     full-only  +0.00 %  -0.00 %  +0.23 %
walk-objects  node     full-only  +0.38 %  +0.19 %  +0.76 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-collection-processes.txt"
  lang="text"
-->

```text
# processes: median in ns per call; slow: over 10 % above the body and runtime's fastest
body          runtime  variant    processes  median   slow
square-roots  node     full-only  100        976.83   0
square-roots  node     repset     100        963.00   0
walk-objects  node     full-only  100        3611.00  0
walk-objects  node     repset     100        3600.75  0
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-collection-slow-counts.txt"
  lang="text"
-->

```text
# slow counts against repset: Fisher's p, power at 0.05/2, rounds for 80 % power
body          runtime  variant    slow      repset    p     power  rounds
square-roots  node     full-only  0 of 100  0 of 100  1.00  0.000  >200
walk-objects  node     full-only  0 of 100  0 of 100  1.00  0.000  >200
```

<!-- /docs -->

</details>

## The empty-body check

### 11. A body too close to the empty body fails

A case that reads too close to the empty body of its lifecycle fails in phase `optimized-away`:

- A per-call case whose calls per sample were calibrated fails when its median per call is under
  1.51 times the empty body's median.
- On Node and in Chromium, a shared-state case whose calls per sample were calibrated fails when its
  median per call is under 1.42 times the empty body's median. In WebKit it fails under 6.86 times.
- On Node and Bun at a fixed count of one call per sample, a case fails when its median per call is
  under 1.51 times the empty body's median for a per-call case, and under 1.42 times for a
  shared-state one. An empty body's median under one clock step counts as one step.
- Every other process fails when its mean per call is under 1.42 times the empty body's mean: a
  calibrated shared-state case on Bun, a case at a fixed count above 1, and a case at any fixed
  count in a browser.

`checks.ratioToEmptyBody` is the ratio the process was judged by. It is of medians for a calibrated
per-call case, for a calibrated shared-state case on Node, in Chromium or in WebKit, and for any
case at a fixed count of one call per sample on Node or Bun, where the divisor is one clock step
when the empty body's median is less. It is of means otherwise.

Everywhere but at a fixed count of one call per sample on Node and Bun, an empty body that reads 0
ns while the body reads above 0 fails the case in phase `child` instead: the clock is too coarse for
the empty body's count, and the ratio would be infinite. The error names the zero reading, the
body's reading and that count. An empty body and a body that both read 0 ns still fail in phase
`optimized-away`, at either kind of count.

**Why.** A body the engine optimized away reads like the loop around it. After timing the body,
repset times an empty body in the same lifecycle, over 64 samples, and compares the two. A reading
of nothing is not a reading, so repset fails rather than warns
([vision principle 8, Diagnose loudly](../../VISION.md#principles)).

`empty_body_ratio.py` placed each threshold from the
[decision set](../../scripts/design/reports/empty-body-ratio-decision/README.md). The set holds 310
processes per runtime and body in three cells: the M2 Max lightly loaded, the M2 Max under 16 busy
workers, and an AMD EPYC 9V45 runner. For each kind of case, the script reads two bounds on the
ratio of medians, each the worst over the cells:

- **The removed side's bound** is the highest a body the engine removed reads: the 95 % upper bound
  of the 99th percentile.
- **The real side's bound** is the lowest a real body reads: the 95 % lower bound of the 1st
  percentile. The real body is `per-call-sort` for per-call cases and `object-2` for shared-state
  cases.

A threshold fits only above the removed side's bound and at or under the real side's:

| Kind of case         | Removed side's bound | Real side's bound | Outcome                           |
| -------------------- | -------------------: | ----------------: | --------------------------------- |
| Per-call             |                1.502 |            26.098 | 1.51, on medians                  |
| Shared-state on Node |                1.123 |             4.381 | 1.42, on medians                  |
| Shared-state on Bun  |                1.247 |             0.780 | Nothing separates: 1.42, on means |

The per-call threshold is 1.51, the lowest two-decimal value above the removed side's bound. In no
cell does the do-nothing per-call body (`per-call-nothing`) pass 1.502 against the empty body. The
sorting body (`per-call-sort`) never reads under 26.098, and so clears 1.51 in every cell. No
per-call body of that set read between 1.502 and 26.098, so the threshold sits at the removed side's
bound rather than midway. A second run of the same three cells, `empty-body-ratio-confirmation`,
confirmed 1.51 in all 12 per-call counts: no removed process read at or above it, and no sorting
process read under it.

The decision set and its confirmation predate the
[loop warmup](#5-a-shared-state-case-warms-up-for-at-least-250-ms-and-16-samples) and the
[500 ms floor of a per-call warmup](#14-per-call-warmup-and-timing-run-on-wall-time). Both run for
the body alone and not for the empty body, so either could move a ratio. A third run,
`empty-body-ratio-warmup-confirmation`, measured the two M2 Max cells again with both in place. It
confirms the thresholds in all 12 of its counts, 8 per-call and 4 shared-state on Node: no removed
process read at or above its threshold, and no real one read under it. The runner's cells were not
measured again, so they still describe the code before both warmups.

Shared-state cases are placed per runtime, since the runtimes read them apart. On Node the procedure
keeps 1.42, on medians, because the ratio of medians separates. In no cell does Node's removed side
pass 1.123, and `object-2` never reads under 4.381. The confirmation set confirms 1.42 in all 6 of
Node's shared-state counts.

Means would not do on Node. Under 16 busy workers, a few samples the system paused raise the empty
body's mean far more than its median. Real bodies then read a ratio of means as low as 0.132
(`counter`) and 0.407 (`object-1`), while their ratios of medians stay at or above 1.164 and 4.314.

The ratio of medians moves with load too. Under 16 busy workers, every Node shared-state body reads
about 0.55 times its lightly loaded ratio: the do-nothing body's median ratio is 0.553 against
0.996, `counter`'s 1.188 against 2.138, and `roots-4`'s 2.081 against 3.743. Node's per-call bodies
read about 0.42 times theirs: 0.427 against 1.013 for the do-nothing one, and 49.110 against 117.460
for the sorting body. So under that load Node's empty run reads slower against the body's run,
whatever the body, and no set measures why. The cost is `counter`, an increment about half a
nanosecond above the loop: at 1.188 it fails in most processes there. On the M2 Max lightly loaded
and on the runner it reads at least 1.858.

On Bun nothing separates. On the runner, the 2-field allocation (`object-2`) reads as low as 0.780
times the empty body's median. That is under the 1.247 the do-nothing body reaches against the empty
body. The difference of the two medians over the larger standard deviation does not separate them
either. A body costing about a nanosecond above the loop cannot be told from one the engine removed.
So shared-state cases on Bun keep the ratio of means at 1.42, from
[pmndrs/labs](https://github.com/pmndrs/labs), a JavaScript benchmark library. On Bun on the EPYC
9V45, five shared-state bodies no engine can remove fail it in 57 to 59 of 59 processes of
`empty-body-ratio-bench-runner`: `counter`, `object-1`, `object-2`, `roots-1` and `roots-2`. On the
M2 Max, `empty-body-ratio-bench-m2` fails none of them.

One call per sample has a set of its own,
[`empty-body-ratio-fixed-count`](../../scripts/design/reports/empty-body-ratio-fixed-count/README.md).
It holds the same 12 bodies and a shared-state one of about 1 µs (`microsecond`), 310 processes each
on Node and on Bun, in the same three machine states. At one call, a few samples the system paused
can raise the empty body's mean above a real body's. On the runner, one Node process of
`microsecond` reads a ratio of means of 1.054 and fails at 1.42. Its ratio of medians never reads
under 12.048 in any cell, and that of `per-call-sort` never under 16.060, so neither body fails on
medians.

Heavier load fails real bodies more often. Beside 28 busy workers, with 14 processes at a time on
the M2 Max, 3 of 266 Node processes of a real body failed on means. On medians, 0 of 307 failed on
Node and 0 of 346 on Bun. These counts are in no report set.

Means also let do-nothing bodies pass. Under 16 busy workers, they pass 7 of 310 processes of the
do-nothing shared-state body on Node and 8 on Bun, and 26 and 8 of the do-nothing per-call body.
Medians fail every one, in every cell.

An empty body's median can read 0 ns at one call, since one call takes less time than one step of
the M2 Max's clock. On the lightly loaded M2 Max it does so in 56 to 86 of 310 Node processes,
depending on the body. Failing those would fail real bodies, so repset counts such a median as one
step, the shortest time the clock can show. No empty median read 0 ns on Bun or on the runner.

The cost falls on bodies of a few nanoseconds: at one call, every one in the set fails in every
process on medians. Means already failed them in 289 or more of 310. One call of such a body reads
about one clock step on the M2 Max, as the empty body does, so there the check fails any body under
about 1.4 clock steps, or 1.5 for a per-call case.

No empty-body set measured a fixed count above 1, so those counts keep the ratio of means at 1.42. A
browser keeps it at every fixed count: its clock steps by 5 µs in Chromium and 20 µs in WebKit, so
at one call a body of 1 µs and the empty body both read a median of 0 ns.

Chromium has sets of its own, since a page runs the bodies on another V8 build, behind another
clock.
[`empty-body-ratio-chromium`](../../scripts/design/reports/empty-body-ratio-chromium/README.md)
holds the same 12 bodies, 310 processes each, one fresh browser per process. It measures both ends
of the supported window: Chromium 143 (143.0.7499.192), the oldest milestone repset supports, and
Chromium 160 (160.0.8195.19), the build playwright-core 1.66.0 pins. Each runs in the same three
machine states, for six cells. The procedure places Chromium's shared-state cases on their own and
keeps 1.42, on medians, as on Node. In no cell does Chromium's removed side pass 1.086, and
`object-2` never reads under 8.378. The difference of the medians does not qualify.

Chromium's set alone would keep 1.42 for per-call cases too: its removed side reaches 1.118, and
`per-call-sort` never reads under 20.769. The per-call threshold covers every runtime, and 1.51
separates Chromium's per-call bodies as well. A second run of the six cells,
`empty-body-ratio-chromium-confirmation`, confirms 1.42 for both kinds: none of its 18 shared-state
and 12 per-call counts contradicts it. 1.51 separates that set's per-call bodies too: the removed
side reaches 1.210, and `per-call-sort` never reads under 20.620. Both Chromium sets predate the 500
ms floor of a per-call warmup, so their per-call figures describe the code before it. Chromium gets
no loop warmup, so its shared-state figures are unaffected.

The ratio of means would separate in Chromium too. No removed shared-state process reads a ratio of
means above 1.079, and the lowest real body, `counter`, never reads under 2.242. The rule takes
medians because the procedure places on them, and because a sample the system paused moves a mean
far more than a median. Load moves Chromium's ratios far less than Node's: under 16 busy workers on
Chromium 143, the do-nothing body's median ratio reads 0.998 against 0.999 lightly loaded, and
`counter`'s 2.132 against 2.126.

Only the two ends of the window were measured. A milestone between them, or one released after 160,
uses the same rule.

WebKit has a set of its own too.
[`empty-body-ratio-webkit`](../../scripts/design/reports/empty-body-ratio-webkit/README.md) holds
the same 12 bodies, 310 processes each, in the same three machine states, on WebKit 27.2, the one
build repset runs. The procedure places WebKit's shared-state cases at 6.86, on medians. 1.42 does
not fit there. WebKit drops most of the work of four square roots whose sum goes unused
(`roots-4-unused`), but the body still reads about twice the empty body. At the median it reads
1.998 on the M2 Max and 2.357 on the runner, and it never reads above 2.585. `object-2` never reads
under 18.186. The threshold is the geometric mean of the two bounds, as far from one as from the
other in ratio. The difference of the medians does not qualify.

The cost is `counter`, the one real body of the set that fails at 6.86. It fails in every process on
the M2 Max, where it reads 4.051 to 4.315, and in 302 of 310 on the runner. No threshold with any
margin would keep it: on the runner it reads as low as 2.646, against the 2.585 a removed body
reaches. So WebKit fails a shared-state case that costs only a few tenths of a nanosecond above the
loop. An increment is one. The next cheapest body, `roots-1`, never reads under 10.989.

WebKit's set alone would keep 1.42 for per-call cases, as Chromium's would: its removed side reaches
1.141, and `per-call-sort` never reads under 28.175. 1.51 separates WebKit's per-call bodies as
well. Load does not pull the two sides together: under 16 busy workers `roots-4-unused` reads 2.000
at the median, against 1.998 lightly loaded, and `object-2` 22.610 against 19.147.

A second run of the same three cells,
[`empty-body-ratio-webkit-confirmation`](../../scripts/design/reports/empty-body-ratio-webkit-confirmation/README.md),
confirms the WebKit set's thresholds, 6.86 for shared-state cases and 1.42 for per-call ones. None
of its 9 shared-state and 6 per-call counts holds a process on the wrong side. Its removed
shared-state side reaches 2.451, and `object-2` never reads under 17.510. 1.51 separates its
per-call bodies as well: the removed side reaches 1.161, and `per-call-sort` never reads under
27.259. `counter` fails there too, in every process on the M2 Max and in 307 of 310 on the runner.

**Tried instead.** A check that only warns. The ratio of means at 1.42 for per-call cases too, and
for shared-state cases on Node and in Chromium.

**Revisit when** Node or Bun is bumped, or a runner reports a CPU model the decision set did not
measure: rerun the empty-body probe and read the placement again, then rerun it with
`--calls-per-sample 1` and read the `rules` table again. For Chromium, revisit when the weekly
`Update dependencies` run marks a `Chromium <milestone>` line failed, and a case there failed in
`optimized-away`: rerun the Chromium probe on that milestone. For WebKit, revisit when
playwright-core pins another WebKit version: rerun the WebKit probe.

**Evidence.** The figures in this record come from
`uv run scripts/design/timing/empty_body_ratio.py` on `empty-body-ratio-decision`,
`empty-body-ratio-confirmation`, `empty-body-ratio-warmup-confirmation`,
`empty-body-ratio-chromium`, `empty-body-ratio-chromium-confirmation`, `empty-body-ratio-webkit`,
`empty-body-ratio-webkit-confirmation`, `empty-body-ratio-fixed-count`, `empty-body-ratio-bench-m2`
and `empty-body-ratio-bench-runner`.

<details>
<summary>Tables for record 11</summary>

The decision set's placement per kind. `N` is the removed side's bound: the highest 95 % upper bound
of the 99th percentile, over the removed side's cells. `L` is the real side's bound: the lowest 95 %
lower bound of the 1st percentile, over the real body's cells. The `ratio` statistic is the ratio of
medians. The `difference` statistic is the difference of the two medians over the larger standard
deviation. A statistic qualifies when a two-decimal threshold fits above `N` and at or under `L`:

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-decision-placement.txt"
  lang="text"
-->

```text
Placement per kind: the pure body's cells, N and L per statistic, the outcome, each body at it
shared-state node  pure body  m2-light  node  removed
shared-state node  pure body  m2-load16  node  251 of 310 removed  0 at or above
shared-state node  pure body  runner  node  removed
shared-state node  ratio  N  1.123
shared-state node  ratio  L  object-2  4.381  qualifies
shared-state node  difference  N  2.252
shared-state node  difference  L  object-2  0.003  does not qualify
shared-state node  outcome  keeps 1.42
shared-state node  m2-light  node  counter  passes
shared-state node  m2-light  node  object-1  passes
shared-state node  m2-light  node  object-4  passes
shared-state node  m2-light  node  object-8  passes
shared-state node  m2-light  node  roots-1  passes
shared-state node  m2-light  node  roots-2  passes
shared-state node  m2-light  node  roots-4  passes
shared-state node  m2-load16  node  counter  fails
shared-state node  m2-load16  node  object-1  passes
shared-state node  m2-load16  node  object-4  passes
shared-state node  m2-load16  node  object-8  passes
shared-state node  m2-load16  node  roots-1  passes
shared-state node  m2-load16  node  roots-2  passes
shared-state node  m2-load16  node  roots-4  passes
shared-state node  runner  node  counter  passes
shared-state node  runner  node  object-1  passes
shared-state node  runner  node  object-4  passes
shared-state node  runner  node  object-8  passes
shared-state node  runner  node  roots-1  passes
shared-state node  runner  node  roots-2  passes
shared-state node  runner  node  roots-4  passes
shared-state bun  pure body  m2-light  bun  2 of 310 removed
shared-state bun  pure body  m2-load16  bun  not removed here
shared-state bun  pure body  runner  bun  14 of 310 removed
shared-state bun  ratio  N  1.247
shared-state bun  ratio  L  object-2  0.780  does not qualify
shared-state bun  difference  N  2.865
shared-state bun  difference  L  object-2  -0.159  does not qualify
shared-state bun  outcome  nothing separates
per-call  ratio  N  1.502
per-call  ratio  L  per-call-sort  26.098  qualifies
per-call  outcome  threshold 1.51
```

<!-- /docs -->

Each body's ratios per cell:

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-decision-cells.txt"
  lang="text"
-->

```text
Ratio of medians, measured median / empty median per process; bounds at 95 %
dir        runtime  body              n    failed  lowest  p1 bound  median   p99 bound  highest
m2-light   bun      counter           310  0       1.456   1.456     1.745    1.959      1.959
m2-light   bun      nothing           310  0       0.948   0.948     1.029    1.142      1.142
m2-light   bun      object-1          310  0       1.961   1.961     2.498    2.722      2.722
m2-light   bun      object-2          310  0       1.999   1.999     2.491    2.751      2.751
m2-light   bun      object-4          310  0       2.307   2.307     2.760    3.355      3.355
m2-light   bun      object-8          310  0       2.878   2.878     3.540    4.111      4.111
m2-light   bun      per-call-nothing  310  0       0.929   0.929     0.997    1.153      1.153
m2-light   bun      per-call-sort     310  0       33.975  33.975    39.857   41.308     41.308
m2-light   bun      roots-1           310  0       3.380   3.380     3.871    4.245      4.245
m2-light   bun      roots-2           310  0       3.363   3.363     3.872    4.238      4.238
m2-light   bun      roots-4           310  0       3.451   3.451     3.876    4.355      4.355
m2-light   bun      roots-4-unused    310  0       1.675   1.675     2.144    2.410      2.410
m2-light   node     counter           310  0       1.858   1.858     2.138    2.282      2.282
m2-light   node     nothing           310  0       0.870   0.870     0.996    1.078      1.078
m2-light   node     object-1          310  0       6.936   6.936     8.034    8.357      8.357
m2-light   node     object-2          310  0       7.259   7.259     8.151    8.582      8.582
m2-light   node     object-4          310  0       7.458   7.458     8.633    8.987      8.987
m2-light   node     object-8          310  0       8.989   8.989     10.334   11.075     11.075
m2-light   node     per-call-nothing  310  0       0.855   0.855     1.013    1.155      1.155
m2-light   node     per-call-sort     310  0       82.686  82.686    117.460  125.165    125.165
m2-light   node     roots-1           310  0       3.218   3.218     3.741    3.762      3.762
m2-light   node     roots-2           310  0       3.069   3.069     3.743    3.762      3.762
m2-light   node     roots-4           310  1       3.307   3.307     3.743    3.765      3.765
m2-light   node     roots-4-unused    310  0       0.955   0.955     1.082    1.123      1.123
m2-load16  bun      counter           310  0       0.679   0.679     0.685    1.905      1.905
m2-load16  bun      nothing           310  0       0.370   0.370     0.405    1.109      1.109
m2-load16  bun      object-1          310  0       1.003   1.003     2.227    6.064      6.064
m2-load16  bun      object-2          310  0       1.074   1.074     2.227    6.003      6.003
m2-load16  bun      object-4          310  0       1.082   1.082     2.658    7.212      7.212
m2-load16  bun      object-8          310  0       1.577   1.577     3.910    10.939     10.939
m2-load16  bun      per-call-nothing  310  0       0.669   0.669     1.008    1.502      1.502
m2-load16  bun      per-call-sort     310  0       26.098  26.098    27.061   40.868     40.868
m2-load16  bun      roots-1           310  0       1.474   1.474     1.525    4.253      4.253
m2-load16  bun      roots-2           310  0       1.473   1.473     1.525    4.241      4.241
m2-load16  bun      roots-4           310  0       1.499   1.499     1.525    4.247      4.247
m2-load16  bun      roots-4-unused    310  0       0.803   0.803     0.843    2.246      2.246
m2-load16  node     counter           310  0       1.164   1.164     1.188    2.154      2.154
m2-load16  node     nothing           310  0       0.532   0.532     0.553    1.008      1.008
m2-load16  node     object-1          310  0       4.314   4.314     4.470    8.295      8.295
m2-load16  node     object-2          310  0       4.381   4.381     4.478    20.933     20.933
m2-load16  node     object-4          310  0       4.627   4.627     4.761    8.989      8.989
m2-load16  node     object-8          310  0       5.303   5.303     5.730    11.751     11.751
m2-load16  node     per-call-nothing  310  0       0.394   0.394     0.427    1.236      1.236
m2-load16  node     per-call-sort     310  0       41.642  41.642    49.110   122.810    122.810
m2-load16  node     roots-1           310  0       1.980   1.980     2.080    3.765      3.765
m2-load16  node     roots-2           310  0       1.995   1.995     2.081    3.778      3.778
m2-load16  node     roots-4           310  0       2.040   2.040     2.081    3.769      3.769
m2-load16  node     roots-4-unused    310  0       0.491   0.491     0.601    1.087      1.087
runner     bun      counter           310  0       0.843   0.843     0.907    1.429      1.429
runner     bun      nothing           310  0       0.949   0.949     1.071    1.247      1.247
runner     bun      object-1          310  0       0.778   0.778     1.114    1.182      1.182
runner     bun      object-2          310  0       0.780   0.780     1.130    1.882      1.882
runner     bun      object-4          310  0       1.000   1.000     1.205    2.137      2.137
runner     bun      object-8          310  0       1.283   1.283     1.390    2.049      2.049
runner     bun      per-call-nothing  310  0       0.957   0.957     1.021    1.188      1.188
runner     bun      per-call-sort     310  0       45.351  45.351    48.148   66.544     66.544
runner     bun      roots-1           310  0       1.073   1.073     1.157    1.449      1.449
runner     bun      roots-2           310  0       0.967   0.967     1.149    1.382      1.382
runner     bun      roots-4           310  0       1.985   1.985     2.391    2.826      2.826
runner     bun      roots-4-unused    310  0       1.534   1.534     1.864    3.432      3.432
runner     node     counter           310  0       3.085   3.085     3.986    4.256      4.256
runner     node     nothing           310  0       0.776   0.776     1.016    1.086      1.086
runner     node     object-1          310  0       9.331   9.331     13.117   28.572     28.572
runner     node     object-2          310  0       10.181  10.181    13.461   32.389     32.389
runner     node     object-4          310  0       9.916   9.916     14.275   26.662     26.662
runner     node     object-8          310  0       14.119  14.119    19.336   26.947     26.947
runner     node     per-call-nothing  310  0       0.877   0.877     1.048    1.180      1.180
runner     node     per-call-sort     310  0       51.763  51.763    61.674   67.203     67.203
runner     node     roots-1           310  0       3.413   3.413     4.486    4.814      4.814
runner     node     roots-2           310  0       3.681   3.681     4.481    4.803      4.803
runner     node     roots-4           310  0       3.313   3.313     4.483    4.782      4.782
runner     node     roots-4-unused    310  0       0.786   0.786     1.035    1.093      1.093

Ratio of means, measured mean / empty mean per process; bounds at 95 %
dir        runtime  body              lowest  p1 bound  median   p99 bound  highest
m2-light   bun      counter           1.460   1.460     1.762    2.050      2.050
m2-light   bun      nothing           0.820   0.820     1.033    1.143      1.143
m2-light   bun      object-1          2.606   2.606     3.189    3.514      3.514
m2-light   bun      object-2          2.621   2.621     3.190    3.535      3.535
m2-light   bun      object-4          3.161   3.161     3.773    4.338      4.338
m2-light   bun      object-8          4.485   4.485     5.218    5.823      5.823
m2-light   bun      per-call-nothing  0.903   0.903     0.999    1.157      1.157
m2-light   bun      per-call-sort     34.241  34.241    40.306   41.954     41.954
m2-light   bun      roots-1           3.340   3.340     3.895    4.278      4.278
m2-light   bun      roots-2           3.070   3.070     3.890    4.311      4.311
m2-light   bun      roots-4           3.430   3.430     3.896    4.397      4.397
m2-light   bun      roots-4-unused    1.675   1.675     2.158    2.412      2.412
m2-light   node     counter           1.792   1.792     2.102    2.958      2.958
m2-light   node     nothing           0.878   0.878     0.981    1.038      1.038
m2-light   node     object-1          7.104   7.104     8.516    8.901      8.901
m2-light   node     object-2          7.248   7.248     8.780    9.396      9.396
m2-light   node     object-4          6.833   6.833     9.549    9.951      9.951
m2-light   node     object-8          10.075  10.075    11.882   12.583     12.583
m2-light   node     per-call-nothing  0.804   0.804     1.010    1.149      1.149
m2-light   node     per-call-sort     83.729  83.729    118.910  126.368    126.368
m2-light   node     roots-1           3.208   3.208     3.678    3.800      3.800
m2-light   node     roots-2           3.211   3.211     3.686    3.830      3.830
m2-light   node     roots-4           3.250   3.250     3.682    3.864      3.864
m2-light   node     roots-4-unused    0.736   0.736     1.064    1.100      1.100
m2-load16  bun      counter           0.118   0.118     1.224    5.448      5.448
m2-load16  bun      nothing           0.051   0.051     0.742    4.874      4.874
m2-load16  bun      object-1          0.354   0.354     3.644    21.936     21.936
m2-load16  bun      object-2          0.309   0.309     3.656    24.238     24.238
m2-load16  bun      object-4          0.599   0.599     4.424    21.930     21.930
m2-load16  bun      object-8          1.341   1.341     6.702    32.135     32.135
m2-load16  bun      per-call-nothing  0.251   0.251     1.009    3.024      3.024
m2-load16  bun      per-call-sort     8.542   8.542     42.718   117.464    117.464
m2-load16  bun      roots-1           0.502   0.502     2.485    16.668     16.668
m2-load16  bun      roots-2           0.077   0.077     2.527    15.147     15.147
m2-load16  bun      roots-4           0.468   0.468     2.620    16.142     16.142
m2-load16  bun      roots-4-unused    0.248   0.248     1.574    5.466      5.466
m2-load16  node     counter           0.132   0.132     2.241    7.884      7.884
m2-load16  node     nothing           0.110   0.110     0.960    4.282      4.282
m2-load16  node     object-1          0.407   0.407     9.021    47.373     47.373
m2-load16  node     object-2          0.448   0.448     9.296    49.630     49.630
m2-load16  node     object-4          0.744   0.744     10.230   62.523     62.523
m2-load16  node     object-8          2.963   2.963     12.873   49.150     49.150
m2-load16  node     per-call-nothing  0.021   0.021     0.685    6.428      6.428
m2-load16  node     per-call-sort     16.101  16.101    86.296   334.053    334.053
m2-load16  node     roots-1           0.573   0.573     3.270    10.120     10.120
m2-load16  node     roots-2           0.254   0.254     3.289    8.954      8.954
m2-load16  node     roots-4           0.812   0.812     3.249    12.717     12.717
m2-load16  node     roots-4-unused    0.094   0.094     1.013    3.406      3.406
runner     bun      counter           0.515   0.515     0.911    1.409      1.409
runner     bun      nothing           0.463   0.463     1.066    1.958      1.958
runner     bun      object-1          0.840   0.840     1.326    1.497      1.497
runner     bun      object-2          0.974   0.974     1.339    2.081      2.081
runner     bun      object-4          0.752   0.752     1.484    2.453      2.453
runner     bun      object-8          0.765   0.765     1.892    2.727      2.727
runner     bun      per-call-nothing  0.582   0.582     1.036    1.210      1.210
runner     bun      per-call-sort     18.437  18.437    48.496   65.693     65.693
runner     bun      roots-1           0.808   0.808     1.145    1.440      1.440
runner     bun      roots-2           0.757   0.757     1.152    1.372      1.372
runner     bun      roots-4           0.468   0.468     2.331    2.717      2.717
runner     bun      roots-4-unused    1.115   1.115     1.817    2.720      2.720
runner     node     counter           1.932   1.932     3.615    4.214      4.214
runner     node     nothing           0.630   0.630     0.929    1.037      1.037
runner     node     object-1          3.515   3.515     13.053   25.851     25.851
runner     node     object-2          4.987   4.987     13.694   30.228     30.228
runner     node     object-4          8.820   8.820     14.908   26.150     26.150
runner     node     object-8          11.681  11.681    20.328   26.154     26.154
runner     node     per-call-nothing  0.367   0.367     1.004    1.134      1.134
runner     node     per-call-sort     35.482  35.482    59.865   67.104     67.104
runner     node     roots-1           0.437   0.437     4.078    4.466      4.466
runner     node     roots-2           3.009   3.009     4.102    4.557      4.557
runner     node     roots-4           2.491   2.491     4.082    4.433      4.433
runner     node     roots-4-unused    0.695   0.695     0.945    1.030      1.030

Medians over processes in ns, and d = (body median - empty median) / larger sample SD
dir        runtime  body              body ns  empty ns  lowest d  highest d
m2-light   bun      counter           2.2      1.3       1.07      12.74
m2-light   bun      nothing           1.3      1.3       -0.37     2.86
m2-light   bun      object-1          3.1      1.3       0.17      0.30
m2-light   bun      object-2          3.1      1.3       0.23      0.31
m2-light   bun      object-4          3.5      1.3       0.24      0.28
m2-light   bun      object-8          4.4      1.3       0.18      0.28
m2-light   bun      per-call-nothing  30.6     30.7      -0.85     2.30
m2-light   bun      per-call-sort     1220.3   30.7      1.74      13.02
m2-light   bun      roots-1           4.9      1.3       2.87      17.17
m2-light   bun      roots-2           4.9      1.3       1.77      21.70
m2-light   bun      roots-4           4.9      1.3       1.97      28.15
m2-light   bun      roots-4-unused    2.7      1.3       1.36      18.98
m2-light   node     counter           0.9      0.4       0.27      16.73
m2-light   node     nothing           0.4      0.4       -2.09     1.20
m2-light   node     object-1          3.2      0.4       1.18      2.45
m2-light   node     object-2          3.3      0.4       0.72      2.12
m2-light   node     object-4          3.5      0.4       1.30      1.85
m2-light   node     object-8          4.2      0.4       1.14      1.56
m2-light   node     per-call-nothing  20.8     20.5      -1.46     2.12
m2-light   node     per-call-sort     2385.5   20.5      3.07      5.00
m2-light   node     roots-1           1.5      0.4       3.04      25.90
m2-light   node     roots-2           1.5      0.4       2.08      30.07
m2-light   node     roots-4           1.5      0.4       1.63      17.44
m2-light   node     roots-4-unused    0.4      0.4       -0.33     2.25
m2-load16  bun      counter           2.3      3.4       -0.06     0.03
m2-load16  bun      nothing           1.4      3.4       -0.15     0.00
m2-load16  bun      object-1          7.6      3.4       0.00      0.13
m2-load16  bun      object-2          7.6      3.4       0.00      0.17
m2-load16  bun      object-4          9.1      3.4       0.00      0.20
m2-load16  bun      object-8          13.3     3.4       0.00      0.26
m2-load16  bun      per-call-nothing  49.1     48.8      -3.68     1.36
m2-load16  bun      per-call-sort     1317.0   48.8      0.01      1.10
m2-load16  bun      roots-1           5.2      3.4       0.00      0.05
m2-load16  bun      roots-2           5.2      3.4       0.00      0.08
m2-load16  bun      roots-4           5.2      3.4       0.00      0.05
m2-load16  bun      roots-4-unused    2.9      3.4       -0.02     0.04
m2-load16  node     counter           0.9      0.8       0.00      0.03
m2-load16  node     nothing           0.4      0.8       -0.07     0.00
m2-load16  node     object-1          3.5      0.8       0.01      0.15
m2-load16  node     object-2          3.5      0.8       0.00      0.22
m2-load16  node     object-4          3.7      0.8       0.00      0.20
m2-load16  node     object-8          4.4      0.8       0.01      0.19
m2-load16  node     per-call-nothing  22.3     53.2      -3.20     0.17
m2-load16  node     per-call-sort     2565.6   52.2      0.00      0.09
m2-load16  node     roots-1           1.6      0.8       0.00      0.04
m2-load16  node     roots-2           1.6      0.8       0.00      0.04
m2-load16  node     roots-4           1.6      0.8       0.00      0.05
m2-load16  node     roots-4-unused    0.5      0.8       -0.05     0.01
runner     bun      counter           3.1      3.4       -1.58     1.57
runner     bun      nothing           3.6      3.4       -0.27     2.14
runner     bun      object-1          3.8      3.4       -0.16     0.25
runner     bun      object-2          3.8      3.4       -0.16     0.36
runner     bun      object-4          4.1      3.4       -0.00     0.30
runner     bun      object-8          4.7      3.4       0.04      0.27
runner     bun      per-call-nothing  31.8     31.1      -0.33     1.44
runner     bun      per-call-sort     1499.8   31.1      0.72      11.51
runner     bun      roots-1           3.9      3.4       0.11      3.52
runner     bun      roots-2           3.9      3.4       -0.13     2.86
runner     bun      roots-4           7.4      3.4       0.07      7.82
runner     bun      roots-4-unused    6.3      3.4       0.36      7.40
runner     node     counter           0.9      0.2       0.72      12.29
runner     node     nothing           0.2      0.2       -1.23     0.34
runner     node     object-1          3.1      0.2       0.50      4.74
runner     node     object-2          3.2      0.2       0.70      4.43
runner     node     object-4          3.4      0.2       0.60      2.40
runner     node     object-8          4.6      0.2       0.81      2.00
runner     node     per-call-nothing  36.8     35.2      -0.74     1.85
runner     node     per-call-sort     2163.0   35.1      0.99      11.25
runner     node     roots-1           1.1      0.2       0.07      15.05
runner     node     roots-2           1.1      0.2       0.81      13.81
runner     node     roots-4           1.1      0.2       0.43      14.70
runner     node     roots-4-unused    0.2      0.2       -0.75     0.61
```

<!-- /docs -->

The confirmation's counts at the decision's threshold:

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-confirmation-confirmation.txt"
  lang="text"
-->

```text
Counts at the decision's threshold: removed side at or above it, placing body under it
kind               dir        runtime  body              count  processes  k   counts  verdict
shared-state node  m2-light   node     nothing           0      310        10  18      confirms
shared-state node  m2-light   node     object-2          0      310        10  18      confirms
shared-state node  m2-load16  node     nothing           0      310        10  18      confirms
shared-state node  m2-load16  node     object-2          0      310        10  18      confirms
shared-state node  runner     node     nothing           0      310        10  18      confirms
shared-state node  runner     node     object-2          0      310        10  18      confirms
per-call           m2-light   bun      per-call-nothing  0      310        10  18      confirms
per-call           m2-light   bun      per-call-sort     0      310        10  18      confirms
per-call           m2-light   node     per-call-nothing  0      310        10  18      confirms
per-call           m2-light   node     per-call-sort     0      310        10  18      confirms
per-call           m2-load16  bun      per-call-nothing  0      310        10  18      confirms
per-call           m2-load16  bun      per-call-sort     0      310        10  18      confirms
per-call           m2-load16  node     per-call-nothing  0      310        10  18      confirms
per-call           m2-load16  node     per-call-sort     0      310        10  18      confirms
per-call           runner     bun      per-call-nothing  0      310        10  18      confirms
per-call           runner     bun      per-call-sort     0      310        10  18      confirms
per-call           runner     node     per-call-nothing  0      310        10  18      confirms
per-call           runner     node     per-call-sort     0      310        10  18      confirms

Kinds the decision gave no threshold: both placements
decision  shared-state bun  pure body  m2-light  bun  2 of 310 removed
decision  shared-state bun  pure body  m2-load16  bun  not removed here
decision  shared-state bun  pure body  runner  bun  14 of 310 removed
decision  shared-state bun  ratio  N  1.247
decision  shared-state bun  ratio  L  object-2  0.780  does not qualify
decision  shared-state bun  difference  N  2.865
decision  shared-state bun  difference  L  object-2  -0.159  does not qualify
decision  shared-state bun  outcome  nothing separates
other  shared-state bun  pure body  m2-light  bun  1 of 310 removed
other  shared-state bun  pure body  m2-load16  bun  not removed here
other  shared-state bun  pure body  runner  bun  19 of 310 removed
other  shared-state bun  ratio  N  4.344
other  shared-state bun  ratio  L  object-2  0.822  does not qualify
other  shared-state bun  difference  N  3.536
other  shared-state bun  difference  L  object-2  -0.136  does not qualify
other  shared-state bun  outcome  nothing separates
```

<!-- /docs -->

The counts of the run with both warmups in place, on the two M2 Max cells. Its own placement would
keep 1.42 on medians for Bun's shared-state cases. The decision set's does not, since `object-2`
read as low as 0.780 there, so those cases stay on means:

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-warmup-confirmation-confirmation.txt"
  lang="text"
-->

```text
Counts at the decision's threshold: removed side at or above it, placing body under it
kind               dir        runtime  body              count  processes  k   counts  verdict
shared-state node  m2-light   node     nothing           0      310        10  12      confirms
shared-state node  m2-light   node     object-2          0      310        10  12      confirms
shared-state node  m2-load16  node     nothing           0      310        10  12      confirms
shared-state node  m2-load16  node     object-2          0      310        10  12      confirms
per-call           m2-light   bun      per-call-nothing  0      310        10  12      confirms
per-call           m2-light   bun      per-call-sort     0      310        10  12      confirms
per-call           m2-light   node     per-call-nothing  0      310        10  12      confirms
per-call           m2-light   node     per-call-sort     0      310        10  12      confirms
per-call           m2-load16  bun      per-call-nothing  0      310        10  12      confirms
per-call           m2-load16  bun      per-call-sort     0      310        10  12      confirms
per-call           m2-load16  node     per-call-nothing  0      310        10  12      confirms
per-call           m2-load16  node     per-call-sort     0      310        10  12      confirms

Kinds the decision gave no threshold: both placements
decision  shared-state bun  pure body  m2-light  bun  2 of 310 removed
decision  shared-state bun  pure body  m2-load16  bun  not removed here
decision  shared-state bun  pure body  runner  bun  14 of 310 removed
decision  shared-state bun  ratio  N  1.247
decision  shared-state bun  ratio  L  object-2  0.780  does not qualify
decision  shared-state bun  difference  N  2.865
decision  shared-state bun  difference  L  object-2  -0.159  does not qualify
decision  shared-state bun  outcome  nothing separates
other  shared-state bun  pure body  m2-light  bun  not removed here
other  shared-state bun  pure body  m2-load16  bun  not removed here
other  shared-state bun  ratio  N  1.245
other  shared-state bun  ratio  L  object-2  2.195  qualifies
other  shared-state bun  difference  N  1.999
other  shared-state bun  difference  L  object-2  0.017  does not qualify
other  shared-state bun  outcome  keeps 1.42
other  shared-state bun  m2-light  bun  counter  passes
other  shared-state bun  m2-light  bun  object-1  passes
other  shared-state bun  m2-light  bun  object-4  passes
other  shared-state bun  m2-light  bun  object-8  passes
other  shared-state bun  m2-light  bun  roots-1  passes
other  shared-state bun  m2-light  bun  roots-2  passes
other  shared-state bun  m2-light  bun  roots-4  passes
other  shared-state bun  m2-load16  bun  counter  fails
other  shared-state bun  m2-load16  bun  object-1  passes
other  shared-state bun  m2-load16  bun  object-4  passes
other  shared-state bun  m2-load16  bun  object-8  passes
other  shared-state bun  m2-load16  bun  roots-1  passes
other  shared-state bun  m2-load16  bun  roots-2  fails
other  shared-state bun  m2-load16  bun  roots-4  passes
```

<!-- /docs -->

Chromium's decision set's placement per kind, on the same statistics:

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-chromium-placement.txt"
  lang="text"
-->

```text
Placement per kind: the pure body's cells, N and L per statistic, the outcome, each body at it
shared-state chromium  pure body  143-m2-light  chromium  removed
shared-state chromium  pure body  143-m2-load16  chromium  removed
shared-state chromium  pure body  143-runner  chromium  removed
shared-state chromium  pure body  160-m2-light  chromium  removed
shared-state chromium  pure body  160-m2-load16  chromium  removed
shared-state chromium  pure body  160-runner  chromium  removed
shared-state chromium  ratio  N  1.086
shared-state chromium  ratio  L  object-2  8.378  qualifies
shared-state chromium  difference  N  6.366
shared-state chromium  difference  L  object-2  3.006  does not qualify
shared-state chromium  outcome  keeps 1.42
shared-state chromium  143-m2-light  chromium  counter  passes
shared-state chromium  143-m2-light  chromium  object-1  passes
shared-state chromium  143-m2-light  chromium  object-4  passes
shared-state chromium  143-m2-light  chromium  object-8  passes
shared-state chromium  143-m2-light  chromium  roots-1  passes
shared-state chromium  143-m2-light  chromium  roots-2  passes
shared-state chromium  143-m2-light  chromium  roots-4  passes
shared-state chromium  143-m2-load16  chromium  counter  passes
shared-state chromium  143-m2-load16  chromium  object-1  passes
shared-state chromium  143-m2-load16  chromium  object-4  passes
shared-state chromium  143-m2-load16  chromium  object-8  passes
shared-state chromium  143-m2-load16  chromium  roots-1  passes
shared-state chromium  143-m2-load16  chromium  roots-2  passes
shared-state chromium  143-m2-load16  chromium  roots-4  passes
shared-state chromium  143-runner  chromium  counter  passes
shared-state chromium  143-runner  chromium  object-1  passes
shared-state chromium  143-runner  chromium  object-4  passes
shared-state chromium  143-runner  chromium  object-8  passes
shared-state chromium  143-runner  chromium  roots-1  passes
shared-state chromium  143-runner  chromium  roots-2  passes
shared-state chromium  143-runner  chromium  roots-4  passes
shared-state chromium  160-m2-light  chromium  counter  passes
shared-state chromium  160-m2-light  chromium  object-1  passes
shared-state chromium  160-m2-light  chromium  object-4  passes
shared-state chromium  160-m2-light  chromium  object-8  passes
shared-state chromium  160-m2-light  chromium  roots-1  passes
shared-state chromium  160-m2-light  chromium  roots-2  passes
shared-state chromium  160-m2-light  chromium  roots-4  passes
shared-state chromium  160-m2-load16  chromium  counter  passes
shared-state chromium  160-m2-load16  chromium  object-1  passes
shared-state chromium  160-m2-load16  chromium  object-4  passes
shared-state chromium  160-m2-load16  chromium  object-8  passes
shared-state chromium  160-m2-load16  chromium  roots-1  passes
shared-state chromium  160-m2-load16  chromium  roots-2  passes
shared-state chromium  160-m2-load16  chromium  roots-4  passes
shared-state chromium  160-runner  chromium  counter  passes
shared-state chromium  160-runner  chromium  object-1  passes
shared-state chromium  160-runner  chromium  object-4  passes
shared-state chromium  160-runner  chromium  object-8  passes
shared-state chromium  160-runner  chromium  roots-1  passes
shared-state chromium  160-runner  chromium  roots-2  passes
shared-state chromium  160-runner  chromium  roots-4  passes
per-call  ratio  N  1.118
per-call  ratio  L  per-call-sort  20.769  qualifies
per-call  outcome  keeps 1.42
```

<!-- /docs -->

Each body's ratios per cell in Chromium:

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-chromium-cells.txt"
  lang="text"
-->

```text
Ratio of medians, measured median / empty median per process; bounds at 95 %
dir            runtime   body              n    failed  lowest  p1 bound  median  p99 bound  highest
143-m2-light   chromium  counter           310  0       1.914   1.914     2.126   2.149      2.149
143-m2-light   chromium  nothing           310  0       0.882   0.882     0.999   1.086      1.086
143-m2-light   chromium  object-1          310  0       8.097   8.097     9.081   9.428      9.428
143-m2-light   chromium  object-2          310  0       8.446   8.446     9.264   9.461      9.461
143-m2-light   chromium  object-4          310  0       8.955   8.955     9.952   10.252     10.252
143-m2-light   chromium  object-8          310  0       10.633  10.633    11.987  12.769     12.769
143-m2-light   chromium  per-call-nothing  310  0       0.978   0.978     1.023   1.073      1.073
143-m2-light   chromium  per-call-sort     310  0       28.042  28.042    29.851  33.050     33.050
143-m2-light   chromium  roots-1           310  0       3.334   3.334     3.719   3.759      3.759
143-m2-light   chromium  roots-2           310  0       3.314   3.314     3.717   3.750      3.750
143-m2-light   chromium  roots-4           310  0       3.317   3.317     3.719   3.760      3.760
143-m2-light   chromium  roots-4-unused    310  0       0.925   0.925     1.071   1.082      1.082
143-m2-load16  chromium  counter           310  0       1.994   1.994     2.132   2.147      2.147
143-m2-load16  chromium  nothing           310  0       0.933   0.933     0.998   1.013      1.013
143-m2-load16  chromium  object-1          310  0       8.162   8.162     9.079   35.890     35.890
143-m2-load16  chromium  object-2          310  0       8.378   8.378     9.229   9.751      9.751
143-m2-load16  chromium  object-4          310  0       9.152   9.152     9.815   10.349     10.349
143-m2-load16  chromium  object-8          310  0       10.723  10.723    11.687  12.830     12.830
143-m2-load16  chromium  per-call-nothing  310  0       0.963   0.963     1.039   1.118      1.118
143-m2-load16  chromium  per-call-sort     310  0       28.716  28.716    29.892  31.449     31.449
143-m2-load16  chromium  roots-1           310  0       3.487   3.487     3.726   3.758      3.758
143-m2-load16  chromium  roots-2           310  0       3.461   3.461     3.726   3.756      3.756
143-m2-load16  chromium  roots-4           310  0       3.485   3.485     3.726   3.760      3.760
143-m2-load16  chromium  roots-4-unused    310  0       0.995   0.995     1.074   1.084      1.084
143-runner     chromium  counter           310  0       2.505   2.505     3.001   26.609     26.609
143-runner     chromium  nothing           310  0       0.933   0.933     1.000   1.061      1.061
143-runner     chromium  object-1          310  0       14.827  14.827    16.060  30.502     30.502
143-runner     chromium  object-2          310  0       13.707  13.707    16.462  24.076     24.076
143-runner     chromium  object-4          310  0       14.093  14.093    17.722  24.963     24.963
143-runner     chromium  object-8          310  0       18.707  18.707    21.636  28.469     28.469
143-runner     chromium  per-call-nothing  310  0       0.724   0.724     0.999   1.117      1.117
143-runner     chromium  per-call-sort     310  0       21.562  21.562    23.828  25.742     25.742
143-runner     chromium  roots-1           310  0       4.138   4.138     4.517   5.116      5.116
143-runner     chromium  roots-2           310  0       3.739   3.739     4.495   4.834      4.834
143-runner     chromium  roots-4           310  0       4.150   4.150     4.501   4.860      4.860
143-runner     chromium  roots-4-unused    310  0       0.929   0.929     1.000   1.062      1.062
160-m2-light   chromium  counter           310  0       1.927   1.927     2.129   2.151      2.151
160-m2-light   chromium  nothing           310  0       0.903   0.903     0.995   1.066      1.066
160-m2-light   chromium  object-1          310  0       8.636   8.636     9.645   9.987      9.987
160-m2-light   chromium  object-2          310  0       8.782   8.782     9.968   10.196     10.196
160-m2-light   chromium  object-4          310  0       9.309   9.309     10.627  10.974     10.974
160-m2-light   chromium  object-8          310  0       10.686  10.686    11.805  12.392     12.392
160-m2-light   chromium  per-call-nothing  310  0       0.960   0.960     1.017   1.084      1.084
160-m2-light   chromium  per-call-sort     310  0       24.524  24.524    25.860  27.021     27.021
160-m2-light   chromium  roots-1           310  0       3.362   3.362     3.720   3.755      3.755
160-m2-light   chromium  roots-2           310  0       3.467   3.467     3.720   3.830      3.830
160-m2-light   chromium  roots-4           310  0       3.338   3.338     3.720   3.926      3.926
160-m2-light   chromium  roots-4-unused    310  0       0.894   0.894     0.997   1.072      1.072
160-m2-load16  chromium  counter           310  0       1.986   1.986     2.134   2.147      2.147
160-m2-load16  chromium  nothing           310  0       0.929   0.929     0.994   1.001      1.001
160-m2-load16  chromium  object-1          310  0       8.597   8.597     9.247   9.509      9.509
160-m2-load16  chromium  object-2          310  0       8.801   8.801     9.515   9.889      9.889
160-m2-load16  chromium  object-4          310  0       9.268   9.268     10.057  10.386     10.386
160-m2-load16  chromium  object-8          310  0       10.145  10.145    10.980  11.596     11.596
160-m2-load16  chromium  per-call-nothing  310  0       0.971   0.971     1.023   1.097      1.097
160-m2-load16  chromium  per-call-sort     310  0       24.791  24.791    25.924  27.043     27.043
160-m2-load16  chromium  roots-1           310  0       3.479   3.479     3.728   3.753      3.753
160-m2-load16  chromium  roots-2           310  0       3.461   3.461     3.725   3.755      3.755
160-m2-load16  chromium  roots-4           310  0       3.474   3.474     3.724   3.756      3.756
160-m2-load16  chromium  roots-4-unused    310  0       0.933   0.933     1.000   1.077      1.077
160-runner     chromium  counter           310  0       2.582   2.582     3.025   4.563      4.563
160-runner     chromium  nothing           310  0       0.794   0.794     1.000   1.043      1.043
160-runner     chromium  object-1          310  0       13.141  13.141    16.042  24.950     24.950
160-runner     chromium  object-2          310  0       12.980  12.980    16.949  23.874     23.874
160-runner     chromium  object-4          310  0       15.842  15.842    17.445  41.297     41.297
160-runner     chromium  object-8          310  0       15.309  15.309    19.472  27.163     27.163
160-runner     chromium  per-call-nothing  310  0       0.910   0.910     1.005   1.087      1.087
160-runner     chromium  per-call-sort     310  0       20.769  20.769    22.361  36.118     36.118
160-runner     chromium  roots-1           310  0       3.366   3.366     4.500   4.858      4.858
160-runner     chromium  roots-2           310  0       3.860   3.860     4.507   24.747     24.747
160-runner     chromium  roots-4           310  0       3.745   3.745     4.498   4.883      4.883
160-runner     chromium  roots-4-unused    310  0       0.944   0.944     1.000   1.027      1.027

Ratio of means, measured mean / empty mean per process; bounds at 95 %
dir            runtime   body              lowest  p1 bound  median  p99 bound  highest
143-m2-light   chromium  counter           2.751   2.751     2.938   3.017      3.017
143-m2-light   chromium  nothing           0.907   0.907     1.002   1.068      1.068
143-m2-light   chromium  object-1          8.201   8.201     8.912   9.223      9.223
143-m2-light   chromium  object-2          8.493   8.493     9.077   9.348      9.348
143-m2-light   chromium  object-4          9.027   9.027     9.746   10.031     10.031
143-m2-light   chromium  object-8          10.734  10.734    11.735  12.489     12.489
143-m2-light   chromium  per-call-nothing  0.977   0.977     1.023   1.090      1.090
143-m2-light   chromium  per-call-sort     27.900  27.900    29.836  32.793     32.793
143-m2-light   chromium  roots-1           3.352   3.352     3.646   3.737      3.737
143-m2-light   chromium  roots-2           3.317   3.317     3.642   3.756      3.756
143-m2-light   chromium  roots-4           3.335   3.335     3.646   3.738      3.738
143-m2-light   chromium  roots-4-unused    0.938   0.938     1.026   1.057      1.057
143-m2-load16  chromium  counter           2.632   2.632     2.740   2.802      2.802
143-m2-load16  chromium  nothing           0.963   0.963     0.996   1.035      1.035
143-m2-load16  chromium  object-1          8.245   8.245     8.920   35.215     35.215
143-m2-load16  chromium  object-2          8.536   8.536     9.065   9.584      9.584
143-m2-load16  chromium  object-4          9.046   9.046     9.624   10.182     10.182
143-m2-load16  chromium  object-8          10.844  10.844    11.482  12.553     12.553
143-m2-load16  chromium  per-call-nothing  0.976   0.976     1.040   1.114      1.114
143-m2-load16  chromium  per-call-sort     28.624  28.624    29.935  31.514     31.514
143-m2-load16  chromium  roots-1           3.504   3.504     3.642   3.728      3.728
143-m2-load16  chromium  roots-2           3.462   3.462     3.641   3.723      3.723
143-m2-load16  chromium  roots-4           3.559   3.559     3.644   3.721      3.721
143-m2-load16  chromium  roots-4-unused    0.986   0.986     1.024   1.072      1.072
143-runner     chromium  counter           4.331   4.331     5.606   26.489     26.489
143-runner     chromium  nothing           0.870   0.870     1.003   1.070      1.070
143-runner     chromium  object-1          14.030  14.030    16.117  30.325     30.325
143-runner     chromium  object-2          12.732  12.732    16.537  24.137     24.137
143-runner     chromium  object-4          13.729  13.729    17.712  24.887     24.887
143-runner     chromium  object-8          17.583  17.583    21.667  28.736     28.736
143-runner     chromium  per-call-nothing  0.750   0.750     1.002   1.100      1.100
143-runner     chromium  per-call-sort     19.882  19.882    23.920  25.986     25.986
143-runner     chromium  roots-1           3.944   3.944     4.550   5.111      5.111
143-runner     chromium  roots-2           3.579   3.579     4.508   4.937      4.937
143-runner     chromium  roots-4           3.656   3.656     4.512   4.960      4.960
143-runner     chromium  roots-4-unused    0.921   0.921     1.003   1.075      1.075
160-m2-light   chromium  counter           2.268   2.268     2.434   2.474      2.474
160-m2-light   chromium  nothing           0.931   0.931     0.995   1.037      1.037
160-m2-light   chromium  object-1          8.782   8.782     9.492   9.902      9.902
160-m2-light   chromium  object-2          8.771   8.771     9.809   10.127     10.127
160-m2-light   chromium  object-4          9.517   9.517     10.468  10.776     10.776
160-m2-light   chromium  object-8          10.785  10.785    11.629  12.179     12.179
160-m2-light   chromium  per-call-nothing  0.963   0.963     1.017   1.073      1.073
160-m2-light   chromium  per-call-sort     24.484  24.484    25.881  27.082     27.082
160-m2-light   chromium  roots-1           3.396   3.396     3.670   3.727      3.727
160-m2-light   chromium  roots-2           3.500   3.500     3.669   3.731      3.731
160-m2-light   chromium  roots-4           3.375   3.375     3.670   3.810      3.810
160-m2-light   chromium  roots-4-unused    0.926   0.926     1.001   1.060      1.060
160-m2-load16  chromium  counter           2.242   2.242     2.368   2.397      2.397
160-m2-load16  chromium  nothing           0.939   0.939     0.990   1.004      1.004
160-m2-load16  chromium  object-1          8.665   8.665     9.156   9.417      9.417
160-m2-load16  chromium  object-2          8.943   8.943     9.419   9.808      9.808
160-m2-load16  chromium  object-4          9.435   9.435     9.953   10.298     10.298
160-m2-load16  chromium  object-8          10.358  10.358    10.859  11.506     11.506
160-m2-load16  chromium  per-call-nothing  0.972   0.972     1.023   1.099      1.099
160-m2-load16  chromium  per-call-sort     24.519  24.519    25.947  27.071     27.071
160-m2-load16  chromium  roots-1           3.491   3.491     3.671   3.713      3.713
160-m2-load16  chromium  roots-2           3.511   3.511     3.669   3.715      3.715
160-m2-load16  chromium  roots-4           3.491   3.491     3.670   3.713      3.713
160-m2-load16  chromium  roots-4-unused    0.955   0.955     0.999   1.058      1.058
160-runner     chromium  counter           2.750   2.750     3.577   4.638      4.638
160-runner     chromium  nothing           0.763   0.763     1.003   1.060      1.060
160-runner     chromium  object-1          12.640  12.640    16.169  22.610     22.610
160-runner     chromium  object-2          11.759  11.759    17.098  22.490     22.490
160-runner     chromium  object-4          14.529  14.529    17.647  41.350     41.350
160-runner     chromium  object-8          14.719  14.719    19.799  27.102     27.102
160-runner     chromium  per-call-nothing  0.818   0.818     1.005   1.102      1.102
160-runner     chromium  per-call-sort     19.060  19.060    22.418  36.479     36.479
160-runner     chromium  roots-1           3.154   3.154     4.511   4.876      4.876
160-runner     chromium  roots-2           3.502   3.502     4.515   24.785     24.785
160-runner     chromium  roots-4           3.581   3.581     4.513   4.906      4.906
160-runner     chromium  roots-4-unused    0.762   0.762     1.003   1.061      1.061

Medians over processes in ns, and d = (body median - empty median) / larger sample SD
dir            runtime   body              body ns  empty ns  lowest d  highest d
143-m2-light   chromium  counter           0.9      0.4       0.25      0.29
143-m2-light   chromium  nothing           0.4      0.4       -1.80     1.65
143-m2-light   chromium  object-1          3.7      0.4       24.31     58.62
143-m2-light   chromium  object-2          3.8      0.4       30.58     64.15
143-m2-light   chromium  object-4          4.0      0.4       30.28     75.29
143-m2-light   chromium  object-8          4.9      0.4       26.36     71.52
143-m2-light   chromium  per-call-nothing  93.6     91.3      -0.39     1.44
143-m2-light   chromium  per-call-sort     2716.0   91.3      16.61     23.29
143-m2-light   chromium  roots-1           1.5      0.4       17.66     58.02
143-m2-light   chromium  roots-2           1.5      0.4       20.91     53.87
143-m2-light   chromium  roots-4           1.5      0.4       19.21     58.40
143-m2-light   chromium  roots-4-unused    0.4      0.4       -1.71     2.20
143-m2-load16  chromium  counter           0.9      0.4       0.30      0.33
143-m2-load16  chromium  nothing           0.4      0.4       -2.18     0.31
143-m2-load16  chromium  object-1          3.9      0.4       20.09     116.69
143-m2-load16  chromium  object-2          4.0      0.4       21.44     67.56
143-m2-load16  chromium  object-4          4.2      0.4       22.94     72.53
143-m2-load16  chromium  object-8          5.0      0.4       23.98     89.78
143-m2-load16  chromium  per-call-nothing  101.0    97.2      -0.53     1.91
143-m2-load16  chromium  per-call-sort     2898.6   97.0      18.31     24.20
143-m2-load16  chromium  roots-1           1.6      0.4       67.14     147.16
143-m2-load16  chromium  roots-2           1.6      0.4       56.39     209.56
143-m2-load16  chromium  roots-4           1.6      0.4       60.78     129.21
143-m2-load16  chromium  roots-4-unused    0.5      0.4       -0.15     3.27
143-runner     chromium  counter           0.7      0.2       0.25      221.06
143-runner     chromium  nothing           0.2      0.2       -4.29     6.37
143-runner     chromium  object-1          3.6      0.2       3.42      72.28
143-runner     chromium  object-2          3.7      0.2       3.01      62.52
143-runner     chromium  object-4          4.0      0.2       4.12      81.48
143-runner     chromium  object-8          4.9      0.2       2.70      64.79
143-runner     chromium  per-call-nothing  99.4     99.4      -2.43     1.66
143-runner     chromium  per-call-sort     2364.5   99.5      3.53      22.56
143-runner     chromium  roots-1           1.0      0.2       4.84      197.57
143-runner     chromium  roots-2           1.0      0.2       3.36      184.85
143-runner     chromium  roots-4           1.0      0.2       2.85      185.18
143-runner     chromium  roots-4-unused    0.2      0.2       -3.77     3.00
160-m2-light   chromium  counter           0.9      0.4       1.51      1.79
160-m2-light   chromium  nothing           0.4      0.4       -1.74     1.16
160-m2-light   chromium  object-1          3.9      0.4       27.36     55.95
160-m2-light   chromium  object-2          4.0      0.4       28.92     59.47
160-m2-light   chromium  object-4          4.3      0.4       16.39     56.83
160-m2-light   chromium  object-8          4.8      0.4       20.23     62.62
160-m2-light   chromium  per-call-nothing  96.1     94.2      -0.70     1.44
160-m2-light   chromium  per-call-sort     2438.9   94.3      15.05     23.01
160-m2-light   chromium  roots-1           1.5      0.4       17.53     72.26
160-m2-light   chromium  roots-2           1.5      0.4       15.51     72.37
160-m2-light   chromium  roots-4           1.5      0.4       18.69     65.90
160-m2-light   chromium  roots-4-unused    0.4      0.4       -2.02     2.07
160-m2-load16  chromium  counter           0.9      0.4       1.63      1.90
160-m2-load16  chromium  nothing           0.4      0.4       -6.99     0.04
160-m2-load16  chromium  object-1          4.0      0.4       24.59     54.84
160-m2-load16  chromium  object-2          4.1      0.4       11.72     53.74
160-m2-load16  chromium  object-4          4.3      0.4       5.21      51.66
160-m2-load16  chromium  object-8          4.7      0.4       24.06     49.10
160-m2-load16  chromium  per-call-nothing  100.7    98.4      -0.42     1.51
160-m2-load16  chromium  per-call-sort     2544.6   98.3      18.45     23.45
160-m2-load16  chromium  roots-1           1.6      0.4       71.03     146.24
160-m2-load16  chromium  roots-2           1.6      0.4       70.36     124.94
160-m2-load16  chromium  roots-4           1.6      0.4       62.36     191.36
160-m2-load16  chromium  roots-4-unused    0.4      0.4       -2.73     2.39
160-runner     chromium  counter           0.7      0.2       1.85      78.96
160-runner     chromium  nothing           0.2      0.2       -7.29     2.37
160-runner     chromium  object-1          3.8      0.2       4.02      60.70
160-runner     chromium  object-2          4.1      0.2       4.07      52.90
160-runner     chromium  object-4          4.2      0.2       2.76      47.94
160-runner     chromium  object-8          4.7      0.2       2.85      41.96
160-runner     chromium  per-call-nothing  104.4    104.0     -1.49     1.12
160-runner     chromium  per-call-sort     2324.6   104.2     3.62      30.21
160-runner     chromium  roots-1           1.1      0.2       3.71      131.94
160-runner     chromium  roots-2           1.1      0.2       4.27      124.40
160-runner     chromium  roots-4           1.1      0.2       4.56      128.38
160-runner     chromium  roots-4-unused    0.2      0.2       -4.13     2.83
```

<!-- /docs -->

Chromium's confirmation counts at the decision's thresholds:

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-chromium-confirmation-confirmation.txt"
  lang="text"
-->

```text
Counts at the decision's threshold: removed side at or above it, placing body under it
kind                   dir            runtime   body              count  processes  k   counts  verdict
shared-state chromium  143-m2-light   chromium  nothing           0      310        10  30      confirms
shared-state chromium  143-m2-light   chromium  roots-4-unused    0      310        10  30      confirms
shared-state chromium  143-m2-light   chromium  object-2          0      310        10  30      confirms
shared-state chromium  143-m2-load16  chromium  nothing           0      310        10  30      confirms
shared-state chromium  143-m2-load16  chromium  roots-4-unused    0      310        10  30      confirms
shared-state chromium  143-m2-load16  chromium  object-2          0      310        10  30      confirms
shared-state chromium  143-runner     chromium  nothing           0      310        10  30      confirms
shared-state chromium  143-runner     chromium  roots-4-unused    0      310        10  30      confirms
shared-state chromium  143-runner     chromium  object-2          0      310        10  30      confirms
shared-state chromium  160-m2-light   chromium  nothing           0      310        10  30      confirms
shared-state chromium  160-m2-light   chromium  roots-4-unused    0      310        10  30      confirms
shared-state chromium  160-m2-light   chromium  object-2          0      310        10  30      confirms
shared-state chromium  160-m2-load16  chromium  nothing           0      310        10  30      confirms
shared-state chromium  160-m2-load16  chromium  roots-4-unused    0      310        10  30      confirms
shared-state chromium  160-m2-load16  chromium  object-2          0      310        10  30      confirms
shared-state chromium  160-runner     chromium  nothing           0      310        10  30      confirms
shared-state chromium  160-runner     chromium  roots-4-unused    0      310        10  30      confirms
shared-state chromium  160-runner     chromium  object-2          0      310        10  30      confirms
per-call               143-m2-light   chromium  per-call-nothing  0      310        10  30      confirms
per-call               143-m2-light   chromium  per-call-sort     0      310        10  30      confirms
per-call               143-m2-load16  chromium  per-call-nothing  0      310        10  30      confirms
per-call               143-m2-load16  chromium  per-call-sort     0      310        10  30      confirms
per-call               143-runner     chromium  per-call-nothing  0      310        10  30      confirms
per-call               143-runner     chromium  per-call-sort     0      310        10  30      confirms
per-call               160-m2-light   chromium  per-call-nothing  0      310        10  30      confirms
per-call               160-m2-light   chromium  per-call-sort     0      310        10  30      confirms
per-call               160-m2-load16  chromium  per-call-nothing  0      310        10  30      confirms
per-call               160-m2-load16  chromium  per-call-sort     0      310        10  30      confirms
per-call               160-runner     chromium  per-call-nothing  0      310        10  30      confirms
per-call               160-runner     chromium  per-call-sort     0      310        10  30      confirms
```

<!-- /docs -->

Each body's ratios per cell in Chromium's confirmation:

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-chromium-confirmation-cells.txt"
  lang="text"
-->

```text
Ratio of medians, measured median / empty median per process; bounds at 95 %
dir            runtime   body              n    failed  lowest  p1 bound  median  p99 bound  highest
143-m2-light   chromium  counter           310  0       1.903   1.903     2.127   2.151      2.151
143-m2-light   chromium  nothing           310  0       0.898   0.898     0.998   1.070      1.070
143-m2-light   chromium  object-1          310  0       8.093   8.093     9.144   9.432      9.432
143-m2-light   chromium  object-2          310  0       8.310   8.310     9.310   9.464      9.464
143-m2-light   chromium  object-4          310  0       8.886   8.886     10.028  10.195     10.195
143-m2-light   chromium  object-8          310  0       10.806  10.806    12.090  12.758     12.758
143-m2-light   chromium  per-call-nothing  310  0       0.959   0.959     1.002   1.074      1.074
143-m2-light   chromium  per-call-sort     310  0       28.291  28.291    29.625  30.923     30.923
143-m2-light   chromium  roots-1           310  0       3.246   3.246     3.721   3.759      3.759
143-m2-light   chromium  roots-2           310  0       3.345   3.345     3.721   3.890      3.890
143-m2-light   chromium  roots-4           310  0       3.328   3.328     3.723   3.753      3.753
143-m2-light   chromium  roots-4-unused    310  0       0.961   0.961     1.072   1.082      1.082
143-m2-load16  chromium  counter           310  0       1.983   1.983     2.132   2.148      2.148
143-m2-load16  chromium  nothing           310  0       0.930   0.930     0.998   1.057      1.057
143-m2-load16  chromium  object-1          310  0       8.338   8.338     8.938   9.435      9.435
143-m2-load16  chromium  object-2          310  0       8.174   8.174     9.134   9.778      9.778
143-m2-load16  chromium  object-4          310  0       8.718   8.718     9.704   10.270     10.270
143-m2-load16  chromium  object-8          310  0       10.472  10.472    11.646  12.677     12.677
143-m2-load16  chromium  per-call-nothing  310  0       0.977   0.977     1.034   1.120      1.120
143-m2-load16  chromium  per-call-sort     310  0       28.575  28.575    29.771  31.589     31.589
143-m2-load16  chromium  roots-1           310  0       3.476   3.476     3.726   3.763      3.763
143-m2-load16  chromium  roots-2           310  0       3.466   3.466     3.727   3.751      3.751
143-m2-load16  chromium  roots-4           310  0       3.470   3.470     3.726   3.758      3.758
143-m2-load16  chromium  roots-4-unused    310  0       0.953   0.953     1.074   1.081      1.081
143-runner     chromium  counter           310  0       2.745   2.745     3.003   25.840     25.840
143-runner     chromium  nothing           310  0       0.933   0.933     1.000   1.061      1.061
143-runner     chromium  object-1          310  0       14.819  14.819    15.962  25.214     25.214
143-runner     chromium  object-2          310  0       14.874  14.874    16.410  24.016     24.016
143-runner     chromium  object-4          310  0       15.866  15.866    17.694  43.354     43.354
143-runner     chromium  object-8          310  0       19.720  19.720    21.579  43.015     43.015
143-runner     chromium  per-call-nothing  310  0       0.939   0.939     1.065   1.210      1.210
143-runner     chromium  per-call-sort     310  0       21.444  21.444    23.566  24.996     24.996
143-runner     chromium  roots-1           310  0       3.837   3.837     4.534   5.037      5.037
143-runner     chromium  roots-2           310  0       4.058   4.058     4.500   4.922      4.922
143-runner     chromium  roots-4           310  0       4.229   4.229     4.502   5.009      5.009
143-runner     chromium  roots-4-unused    310  0       0.909   0.909     1.000   1.073      1.073
160-m2-light   chromium  counter           310  0       1.904   1.904     2.134   2.151      2.151
160-m2-light   chromium  nothing           310  0       0.892   0.892     0.995   1.059      1.059
160-m2-light   chromium  object-1          310  0       8.585   8.585     9.674   10.005     10.005
160-m2-light   chromium  object-2          310  0       8.856   8.856     9.992   10.305     10.305
160-m2-light   chromium  object-4          310  0       9.277   9.277     10.671  10.985     10.985
160-m2-light   chromium  object-8          310  0       10.626  10.626    11.834  12.382     12.382
160-m2-light   chromium  per-call-nothing  310  0       0.946   0.946     1.005   1.098      1.098
160-m2-light   chromium  per-call-sort     310  0       23.495  23.495    25.649  27.024     27.024
160-m2-light   chromium  roots-1           310  0       3.336   3.336     3.723   3.762      3.762
160-m2-light   chromium  roots-2           310  0       3.319   3.319     3.726   3.751      3.751
160-m2-light   chromium  roots-4           310  0       3.275   3.275     3.728   3.757      3.757
160-m2-light   chromium  roots-4-unused    310  0       0.891   0.891     0.999   1.081      1.081
160-m2-load16  chromium  counter           310  0       1.983   1.983     2.133   2.147      2.147
160-m2-load16  chromium  nothing           310  0       0.924   0.924     0.995   1.059      1.059
160-m2-load16  chromium  object-1          310  0       8.613   8.613     9.253   9.579      9.579
160-m2-load16  chromium  object-2          310  0       8.846   8.846     9.515   9.850      9.850
160-m2-load16  chromium  object-4          310  0       9.378   9.378     10.073  10.392     10.392
160-m2-load16  chromium  object-8          310  0       9.989   9.989     10.981  11.488     11.488
160-m2-load16  chromium  per-call-nothing  310  0       0.964   0.964     1.022   1.091      1.091
160-m2-load16  chromium  per-call-sort     310  0       24.429  24.429    25.891  28.346     28.346
160-m2-load16  chromium  roots-1           310  0       3.468   3.468     3.729   3.761      3.761
160-m2-load16  chromium  roots-2           310  0       3.479   3.479     3.728   3.755      3.755
160-m2-load16  chromium  roots-4           310  0       3.452   3.452     3.728   3.778      3.778
160-m2-load16  chromium  roots-4-unused    310  0       0.935   0.935     1.001   1.073      1.073
160-runner     chromium  counter           310  0       2.791   2.791     3.021   3.238      3.238
160-runner     chromium  nothing           310  0       0.953   0.953     1.000   1.050      1.050
160-runner     chromium  object-1          310  0       15.679  15.679    16.199  38.380     38.380
160-runner     chromium  object-2          310  0       15.020  15.020    17.105  37.512     37.512
160-runner     chromium  object-4          310  0       15.609  15.609    17.721  36.062     36.062
160-runner     chromium  object-8          310  0       18.604  18.604    19.933  46.829     46.829
160-runner     chromium  per-call-nothing  310  0       0.732   0.732     1.003   1.063      1.063
160-runner     chromium  per-call-sort     310  0       20.620  20.620    22.456  23.933     23.933
160-runner     chromium  roots-1           310  0       4.014   4.014     4.498   24.523     24.523
160-runner     chromium  roots-2           310  0       4.275   4.275     4.499   24.474     24.474
160-runner     chromium  roots-4           310  0       4.249   4.249     4.497   4.766      4.766
160-runner     chromium  roots-4-unused    310  0       0.881   0.881     1.000   1.036      1.036

Ratio of means, measured mean / empty mean per process; bounds at 95 %
dir            runtime   body              lowest  p1 bound  median  p99 bound  highest
143-m2-light   chromium  counter           2.694   2.694     2.952   3.038      3.038
143-m2-light   chromium  nothing           0.925   0.925     0.999   1.065      1.065
143-m2-light   chromium  object-1          8.218   8.218     8.949   9.283      9.283
143-m2-light   chromium  object-2          8.522   8.522     9.123   9.381      9.381
143-m2-light   chromium  object-4          8.983   8.983     9.805   10.125     10.125
143-m2-light   chromium  object-8          10.907  10.907    11.809  12.512     12.512
143-m2-light   chromium  per-call-nothing  0.958   0.958     1.003   1.070      1.070
143-m2-light   chromium  per-call-sort     28.563  28.563    29.622  30.954     30.954
143-m2-light   chromium  roots-1           3.296   3.296     3.645   3.730      3.730
143-m2-light   chromium  roots-2           3.383   3.383     3.647   3.782      3.782
143-m2-light   chromium  roots-4           3.391   3.391     3.642   3.734      3.734
143-m2-light   chromium  roots-4-unused    0.948   0.948     1.025   1.054      1.054
143-m2-load16  chromium  counter           2.595   2.595     2.739   2.804      2.804
143-m2-load16  chromium  nothing           0.964   0.964     0.996   1.032      1.032
143-m2-load16  chromium  object-1          8.382   8.382     8.783   9.321      9.321
143-m2-load16  chromium  object-2          8.391   8.391     8.955   9.551      9.551
143-m2-load16  chromium  object-4          8.946   8.946     9.498   10.094     10.094
143-m2-load16  chromium  object-8          10.675  10.675    11.400  12.340     12.340
143-m2-load16  chromium  per-call-nothing  0.983   0.983     1.033   1.117      1.117
143-m2-load16  chromium  per-call-sort     28.575  28.575    29.811  31.493     31.493
143-m2-load16  chromium  roots-1           3.506   3.506     3.643   3.728      3.728
143-m2-load16  chromium  roots-2           3.492   3.492     3.644   3.721      3.721
143-m2-load16  chromium  roots-4           3.520   3.520     3.645   3.719      3.719
143-m2-load16  chromium  roots-4-unused    0.988   0.988     1.025   1.048      1.048
143-runner     chromium  counter           4.748   4.748     5.636   25.982     25.982
143-runner     chromium  nothing           0.918   0.918     1.002   1.071      1.071
143-runner     chromium  object-1          14.543  14.543    16.031  25.150     25.150
143-runner     chromium  object-2          15.282  15.282    16.453  23.532     23.532
143-runner     chromium  object-4          14.811  14.811    17.715  42.587     42.587
143-runner     chromium  object-8          18.199  18.199    21.578  43.085     43.085
143-runner     chromium  per-call-nothing  0.939   0.939     1.067   1.216      1.216
143-runner     chromium  per-call-sort     20.234  20.234    23.569  25.200     25.200
143-runner     chromium  roots-1           3.571   3.571     4.569   4.988      4.988
143-runner     chromium  roots-2           3.781   3.781     4.506   4.920      4.920
143-runner     chromium  roots-4           4.201   4.201     4.508   5.154      5.154
143-runner     chromium  roots-4-unused    0.928   0.928     1.001   1.079      1.079
160-m2-light   chromium  counter           2.246   2.246     2.443   2.487      2.487
160-m2-light   chromium  nothing           0.929   0.929     0.994   1.047      1.047
160-m2-light   chromium  object-1          8.703   8.703     9.551   9.875      9.875
160-m2-light   chromium  object-2          9.031   9.031     9.842   10.212     10.212
160-m2-light   chromium  object-4          9.562   9.562     10.535  10.845     10.845
160-m2-light   chromium  object-8          10.607  10.607    11.678  12.152     12.152
160-m2-light   chromium  per-call-nothing  0.960   0.960     1.006   1.099      1.099
160-m2-light   chromium  per-call-sort     23.518  23.518    25.707  26.882     26.882
160-m2-light   chromium  roots-1           3.395   3.395     3.676   3.749      3.749
160-m2-light   chromium  roots-2           3.384   3.384     3.677   3.755      3.755
160-m2-light   chromium  roots-4           3.330   3.330     3.681   3.739      3.739
160-m2-light   chromium  roots-4-unused    0.902   0.902     1.001   1.066      1.066
160-m2-load16  chromium  counter           2.273   2.273     2.367   2.395      2.395
160-m2-load16  chromium  nothing           0.947   0.947     0.990   1.029      1.029
160-m2-load16  chromium  object-1          8.691   8.691     9.158   9.491      9.491
160-m2-load16  chromium  object-2          8.939   8.939     9.418   9.769      9.769
160-m2-load16  chromium  object-4          9.417   9.417     9.975   10.296     10.296
160-m2-load16  chromium  object-8          10.054  10.054    10.869  11.399     11.399
160-m2-load16  chromium  per-call-nothing  0.970   0.970     1.022   1.083      1.083
160-m2-load16  chromium  per-call-sort     24.493  24.493    25.916  28.297     28.297
160-m2-load16  chromium  roots-1           3.482   3.482     3.676   3.727      3.727
160-m2-load16  chromium  roots-2           3.517   3.517     3.674   3.717      3.717
160-m2-load16  chromium  roots-4           3.512   3.512     3.675   3.734      3.734
160-m2-load16  chromium  roots-4-unused    0.954   0.954     0.999   1.034      1.034
160-runner     chromium  counter           3.070   3.070     3.646   3.783      3.783
160-runner     chromium  nothing           0.948   0.948     1.000   1.050      1.050
160-runner     chromium  object-1          15.511  15.511    16.281  38.409     38.409
160-runner     chromium  object-2          13.750  13.750    17.179  37.508     37.508
160-runner     chromium  object-4          15.227  15.227    17.809  36.126     36.126
160-runner     chromium  object-8          18.643  18.643    20.035  46.743     46.743
160-runner     chromium  per-call-nothing  0.781   0.781     1.004   1.072      1.072
160-runner     chromium  per-call-sort     18.916  18.916    22.503  24.119     24.119
160-runner     chromium  roots-1           3.775   3.775     4.497   24.378     24.378
160-runner     chromium  roots-2           4.284   4.284     4.497   24.487     24.487
160-runner     chromium  roots-4           3.848   3.848     4.498   4.760      4.760
160-runner     chromium  roots-4-unused    0.886   0.886     1.000   1.036      1.036

Medians over processes in ns, and d = (body median - empty median) / larger sample SD
dir            runtime   body              body ns  empty ns  lowest d  highest d
143-m2-light   chromium  counter           0.9      0.4       0.25      0.29
143-m2-light   chromium  nothing           0.4      0.4       -2.20     1.65
143-m2-light   chromium  object-1          3.7      0.4       29.69     59.89
143-m2-light   chromium  object-2          3.8      0.4       29.23     64.07
143-m2-light   chromium  object-4          4.1      0.4       29.65     69.96
143-m2-light   chromium  object-8          4.9      0.4       21.23     77.15
143-m2-light   chromium  per-call-nothing  93.5     93.4      -0.86     1.11
143-m2-light   chromium  per-call-sort     2765.4   93.4      18.92     23.71
143-m2-light   chromium  roots-1           1.5      0.4       14.99     75.80
143-m2-light   chromium  roots-2           1.5      0.4       16.68     75.42
143-m2-light   chromium  roots-4           1.5      0.4       15.93     78.56
143-m2-light   chromium  roots-4-unused    0.4      0.4       -0.84     2.18
143-m2-load16  chromium  counter           0.9      0.4       0.30      0.33
143-m2-load16  chromium  nothing           0.4      0.4       -2.16     1.42
143-m2-load16  chromium  object-1          3.9      0.4       23.02     67.00
143-m2-load16  chromium  object-2          3.9      0.4       24.61     65.25
143-m2-load16  chromium  object-4          4.2      0.4       22.24     66.84
143-m2-load16  chromium  object-8          5.0      0.4       21.60     80.35
143-m2-load16  chromium  per-call-nothing  100.1    96.8      -0.38     2.26
143-m2-load16  chromium  per-call-sort     2882.2   96.9      19.38     24.60
143-m2-load16  chromium  roots-1           1.6      0.4       29.00     151.88
143-m2-load16  chromium  roots-2           1.6      0.4       69.07     153.56
143-m2-load16  chromium  roots-4           1.6      0.4       68.19     126.78
143-m2-load16  chromium  roots-4-unused    0.5      0.4       -1.28     2.58
143-runner     chromium  counter           0.7      0.2       0.26      732.85
143-runner     chromium  nothing           0.2      0.2       -9.50     2.35
143-runner     chromium  object-1          3.6      0.2       5.40      103.96
143-runner     chromium  object-2          3.7      0.2       4.35      77.03
143-runner     chromium  object-4          4.0      0.2       4.83      78.77
143-runner     chromium  object-8          4.9      0.2       3.72      100.27
143-runner     chromium  per-call-nothing  107.1    100.5     -1.00     2.55
143-runner     chromium  per-call-sort     2357.7   100.4     6.13      23.12
143-runner     chromium  roots-1           1.1      0.2       6.36      227.14
143-runner     chromium  roots-2           1.0      0.2       5.72      242.57
143-runner     chromium  roots-4           1.0      0.2       2.50      241.17
143-runner     chromium  roots-4-unused    0.2      0.2       -6.71     2.76
160-m2-light   chromium  counter           0.9      0.4       1.45      1.77
160-m2-light   chromium  nothing           0.4      0.4       -1.95     1.54
160-m2-light   chromium  object-1          3.9      0.4       22.36     56.72
160-m2-light   chromium  object-2          4.0      0.4       22.82     59.64
160-m2-light   chromium  object-4          4.3      0.4       25.31     57.18
160-m2-light   chromium  object-8          4.8      0.4       21.46     60.60
160-m2-light   chromium  per-call-nothing  95.8     95.2      -0.92     1.84
160-m2-light   chromium  per-call-sort     2440.7   95.1      14.63     23.64
160-m2-light   chromium  roots-1           1.5      0.4       16.68     77.26
160-m2-light   chromium  roots-2           1.5      0.4       18.55     83.54
160-m2-light   chromium  roots-4           1.5      0.4       25.86     74.69
160-m2-light   chromium  roots-4-unused    0.4      0.4       -3.83     2.74
160-m2-load16  chromium  counter           0.9      0.4       1.63      1.90
160-m2-load16  chromium  nothing           0.4      0.4       -2.69     1.65
160-m2-load16  chromium  object-1          4.0      0.4       23.47     58.40
160-m2-load16  chromium  object-2          4.1      0.4       25.65     53.62
160-m2-load16  chromium  object-4          4.3      0.4       17.96     52.43
160-m2-load16  chromium  object-8          4.7      0.4       26.66     50.27
160-m2-load16  chromium  per-call-nothing  100.7    98.4      -0.60     1.52
160-m2-load16  chromium  per-call-sort     2544.2   98.3      17.52     23.23
160-m2-load16  chromium  roots-1           1.6      0.4       65.35     213.48
160-m2-load16  chromium  roots-2           1.6      0.4       71.91     122.13
160-m2-load16  chromium  roots-4           1.6      0.4       69.96     124.79
160-m2-load16  chromium  roots-4-unused    0.4      0.4       -2.70     1.96
160-runner     chromium  counter           0.7      0.2       2.12      3.09
160-runner     chromium  nothing           0.2      0.2       -3.90     1.61
160-runner     chromium  object-1          3.6      0.2       3.56      73.93
160-runner     chromium  object-2          3.8      0.2       3.58      71.97
160-runner     chromium  object-4          3.9      0.2       3.70      54.42
160-runner     chromium  object-8          4.4      0.2       3.50      47.80
160-runner     chromium  per-call-nothing  96.9     96.8      -1.84     0.99
160-runner     chromium  per-call-sort     2164.5   96.6      3.99      22.66
160-runner     chromium  roots-1           1.0      0.2       7.59      318.64
160-runner     chromium  roots-2           1.0      0.2       6.83      299.67
160-runner     chromium  roots-4           1.0      0.2       7.09      170.61
160-runner     chromium  roots-4-unused    0.2      0.2       -7.10     2.08
```

<!-- /docs -->

Each body's processes that failed in `optimized-away` on the runner:

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-bench-runner-checks.txt"
  lang="text"
-->

```text
repset's checks.ratioToEmptyBody, and processes failed in optimized-away
runtime  body              lowest  median  optimized-away  share high 95%
bun      counter           n/a     n/a     59 of 59        100.0 %
bun      nothing           n/a     n/a     59 of 59        100.0 %
bun      object-1          1.427   1.787   57 of 59        99.4 %
bun      object-2          n/a     n/a     59 of 59        100.0 %
bun      object-4          1.428   1.505   2 of 59         10.3 %
bun      object-8          1.804   1.889   0 of 59         5.0 %
bun      per-call-nothing  n/a     n/a     59 of 59        100.0 %
bun      per-call-sort     45.834  47.884  0 of 59         5.0 %
bun      roots-1           n/a     n/a     59 of 59        100.0 %
bun      roots-2           1.469   1.469   58 of 59        99.9 %
bun      roots-4           2.104   2.403   2 of 59         10.3 %
bun      roots-4-unused    1.575   1.833   1 of 59         7.8 %
node     counter           2.730   3.561   0 of 59         5.0 %
node     nothing           n/a     n/a     59 of 59        100.0 %
node     object-1          11.010  12.774  0 of 59         5.0 %
node     object-2          12.006  13.355  0 of 59         5.0 %
node     object-4          12.765  14.701  0 of 59         5.0 %
node     object-8          17.196  20.035  0 of 59         5.0 %
node     per-call-nothing  n/a     n/a     59 of 59        100.0 %
node     per-call-sort     50.263  62.056  0 of 59         5.0 %
node     roots-1           2.698   4.052   0 of 59         5.0 %
node     roots-2           3.595   4.071   0 of 59         5.0 %
node     roots-4           3.176   4.032   0 of 59         5.0 %
node     roots-4-unused    n/a     n/a     59 of 59        100.0 %
```

<!-- /docs -->

And on the M2 Max:

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-bench-m2-checks.txt"
  lang="text"
-->

```text
repset's checks.ratioToEmptyBody, and processes failed in optimized-away
runtime  body              lowest  median   optimized-away  share high 95%
bun      counter           1.672   1.745    0 of 59         5.0 %
bun      nothing           n/a     n/a      59 of 59        100.0 %
bun      object-1          2.770   3.162    0 of 59         5.0 %
bun      object-2          3.000   3.162    0 of 59         5.0 %
bun      object-4          3.565   3.754    0 of 59         5.0 %
bun      object-8          4.723   5.249    0 of 59         5.0 %
bun      per-call-nothing  n/a     n/a      59 of 59        100.0 %
bun      per-call-sort     36.905  39.858   0 of 59         5.0 %
bun      roots-1           3.192   3.883    0 of 59         5.0 %
bun      roots-2           3.672   3.886    0 of 59         5.0 %
bun      roots-4           3.423   3.883    0 of 59         5.0 %
bun      roots-4-unused    1.987   2.149    0 of 59         5.0 %
node     counter           2.015   2.090    0 of 59         5.0 %
node     nothing           n/a     n/a      59 of 59        100.0 %
node     object-1          7.984   8.302    0 of 59         5.0 %
node     object-2          8.262   8.587    0 of 59         5.0 %
node     object-4          8.939   9.538    0 of 59         5.0 %
node     object-8          11.409  11.792   0 of 59         5.0 %
node     per-call-nothing  n/a     n/a      59 of 59        100.0 %
node     per-call-sort     79.095  115.537  0 of 59         5.0 %
node     roots-1           3.414   3.660    0 of 59         5.0 %
node     roots-2           3.365   3.658    0 of 59         5.0 %
node     roots-4           2.538   3.653    0 of 59         5.0 %
node     roots-4-unused    n/a     n/a      59 of 59        100.0 %
```

<!-- /docs -->

WebKit's decision set's placement per kind, on the same statistics:

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-webkit-placement.txt"
  lang="text"
-->

```text
Placement per kind: the pure body's cells, N and L per statistic, the outcome, each body at it
shared-state webkit  pure body  m2-light  webkit  removed
shared-state webkit  pure body  m2-load16  webkit  removed
shared-state webkit  pure body  runner  webkit  removed
shared-state webkit  ratio  N  2.585
shared-state webkit  ratio  L  object-2  18.186  qualifies
shared-state webkit  difference  N  77.036
shared-state webkit  difference  L  object-2  2.025  does not qualify
shared-state webkit  outcome  threshold 6.86
shared-state webkit  m2-light  webkit  counter  fails
shared-state webkit  m2-light  webkit  object-1  passes
shared-state webkit  m2-light  webkit  object-4  passes
shared-state webkit  m2-light  webkit  object-8  passes
shared-state webkit  m2-light  webkit  roots-1  passes
shared-state webkit  m2-light  webkit  roots-2  passes
shared-state webkit  m2-light  webkit  roots-4  passes
shared-state webkit  m2-load16  webkit  counter  fails
shared-state webkit  m2-load16  webkit  object-1  passes
shared-state webkit  m2-load16  webkit  object-4  passes
shared-state webkit  m2-load16  webkit  object-8  passes
shared-state webkit  m2-load16  webkit  roots-1  passes
shared-state webkit  m2-load16  webkit  roots-2  passes
shared-state webkit  m2-load16  webkit  roots-4  passes
shared-state webkit  runner  webkit  counter  fails
shared-state webkit  runner  webkit  object-1  passes
shared-state webkit  runner  webkit  object-4  passes
shared-state webkit  runner  webkit  object-8  passes
shared-state webkit  runner  webkit  roots-1  passes
shared-state webkit  runner  webkit  roots-2  passes
shared-state webkit  runner  webkit  roots-4  passes
per-call  ratio  N  1.141
per-call  ratio  L  per-call-sort  28.175  qualifies
per-call  outcome  keeps 1.42
```

<!-- /docs -->

Each body's ratios per cell in WebKit:

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-webkit-cells.txt"
  lang="text"
-->

```text
Ratio of medians, measured median / empty median per process; bounds at 95 %
dir        runtime  body              n    failed  lowest  p1 bound  median  p99 bound  highest
m2-light   webkit   counter           310  0       4.051   4.051     4.202   4.315      4.315
m2-light   webkit   nothing           310  0       0.952   0.952     0.999   1.012      1.012
m2-light   webkit   object-1          310  0       18.238  18.238    19.143  19.411     19.411
m2-light   webkit   object-2          310  0       18.186  18.186    19.147  19.495     19.495
m2-light   webkit   object-4          310  0       23.504  23.504    24.579  25.120     25.120
m2-light   webkit   object-8          310  0       34.657  34.657    36.165  36.934     36.934
m2-light   webkit   per-call-nothing  310  0       0.913   0.913     1.042   1.123      1.123
m2-light   webkit   per-call-sort     310  0       34.169  34.169    40.079  41.904     41.904
m2-light   webkit   roots-1           310  0       12.503  12.503    12.992  13.098     13.098
m2-light   webkit   roots-2           310  0       12.739  12.739    12.991  13.471     13.471
m2-light   webkit   roots-4           310  0       33.607  33.607    33.984  35.226     35.226
m2-light   webkit   roots-4-unused    310  0       1.970   1.970     1.998   2.016      2.016
m2-load16  webkit   counter           310  0       4.173   4.173     4.193   4.209      4.209
m2-load16  webkit   nothing           310  0       0.996   0.996     1.000   1.005      1.005
m2-load16  webkit   object-1          310  0       18.543  18.543    22.618  23.489     23.489
m2-load16  webkit   object-2          310  1       18.537  18.537    22.610  23.369     23.369
m2-load16  webkit   object-4          310  0       23.611  23.611    27.062  30.031     30.031
m2-load16  webkit   object-8          310  0       34.351  34.351    35.388  45.417     45.417
m2-load16  webkit   per-call-nothing  310  0       0.882   0.882     1.030   1.104      1.104
m2-load16  webkit   per-call-sort     310  0       33.826  33.826    39.837  42.469     42.469
m2-load16  webkit   roots-1           310  0       12.938  12.938    12.996  13.056     13.056
m2-load16  webkit   roots-2           310  0       12.938  12.938    13.000  13.059     13.059
m2-load16  webkit   roots-4           310  0       33.858  33.858    34.003  34.153     34.153
m2-load16  webkit   roots-4-unused    310  0       1.991   1.991     2.000   2.010      2.010
runner     webkit   counter           310  0       2.646   2.646     3.090   13.096     13.096
runner     webkit   nothing           310  0       0.831   0.831     1.003   1.083      1.083
runner     webkit   object-1          310  0       23.721  23.721    34.131  41.886     41.886
runner     webkit   object-2          310  0       27.007  27.007    34.345  40.986     40.986
runner     webkit   object-4          310  0       38.867  38.867    50.448  62.059     62.059
runner     webkit   object-8          310  0       67.148  67.148    84.160  104.101    104.101
runner     webkit   per-call-nothing  310  0       0.947   0.947     1.018   1.141      1.141
runner     webkit   per-call-sort     310  0       28.175  28.175    29.812  41.921     41.921
runner     webkit   roots-1           310  0       10.989  10.989    13.139  14.289     14.289
runner     webkit   roots-2           310  0       11.152  11.152    13.133  14.220     14.220
runner     webkit   roots-4           310  0       31.859  31.859    38.389  40.793     40.793
runner     webkit   roots-4-unused    310  0       2.008   2.008     2.357   2.585      2.585

Ratio of means, measured mean / empty mean per process; bounds at 95 %
dir        runtime  body              lowest  p1 bound  median  p99 bound  highest
m2-light   webkit   counter           4.097   4.097     4.225   4.319      4.319
m2-light   webkit   nothing           0.962   0.962     1.013   1.028      1.028
m2-light   webkit   object-1          18.425  18.425    19.300  19.576     19.576
m2-light   webkit   object-2          18.048  18.048    19.314  19.563     19.563
m2-light   webkit   object-4          23.695  23.695    24.712  25.088     25.088
m2-light   webkit   object-8          34.777  34.777    36.222  36.918     36.918
m2-light   webkit   per-call-nothing  0.918   0.918     1.044   1.132      1.132
m2-light   webkit   per-call-sort     34.257  34.257    40.110  42.187     42.187
m2-light   webkit   roots-1           12.677  12.677    13.122  13.386     13.386
m2-light   webkit   roots-2           12.768  12.768    13.111  13.459     13.459
m2-light   webkit   roots-4           33.311  33.311    34.190  34.866     34.866
m2-light   webkit   roots-4-unused    1.975   1.975     2.018   2.055      2.055
m2-load16  webkit   counter           4.183   4.183     4.203   4.234      4.234
m2-load16  webkit   nothing           1.002   1.002     1.008   1.012      1.012
m2-load16  webkit   object-1          19.015  19.015    22.650  25.084     25.084
m2-load16  webkit   object-2          19.561  19.561    22.514  24.733     24.733
m2-load16  webkit   object-4          24.398  24.398    27.956  32.053     32.053
m2-load16  webkit   object-8          35.464  35.464    40.741  46.151     46.151
m2-load16  webkit   per-call-nothing  0.886   0.886     1.032   1.102      1.102
m2-load16  webkit   per-call-sort     33.695  33.695    39.891  42.498     42.498
m2-load16  webkit   roots-1           13.038  13.038    13.054  13.157     13.157
m2-load16  webkit   roots-2           13.034  13.034    13.047  13.085     13.085
m2-load16  webkit   roots-4           33.902  33.902    34.004  34.160     34.160
m2-load16  webkit   roots-4-unused    1.993   1.993     2.008   2.023      2.023
runner     webkit   counter           4.740   4.740     5.691   13.213     13.213
runner     webkit   nothing           0.864   0.864     1.012   1.090      1.090
runner     webkit   object-1          23.483  23.483    33.824  46.957     46.957
runner     webkit   object-2          25.603  25.603    34.911  45.519     45.519
runner     webkit   object-4          37.133  37.133    49.851  66.831     66.831
runner     webkit   object-8          62.211  62.211    83.997  108.381    108.381
runner     webkit   per-call-nothing  0.881   0.881     1.022   1.174      1.174
runner     webkit   per-call-sort     26.498  26.498    29.945  42.087     42.087
runner     webkit   roots-1           10.192  10.192    13.227  14.293     14.293
runner     webkit   roots-2           10.586  10.586    13.232  14.911     14.911
runner     webkit   roots-4           30.901  30.901    38.665  42.682     42.682
runner     webkit   roots-4-unused    1.838   1.838     2.377   2.584      2.584

Medians over processes in ns, and d = (body median - empty median) / larger sample SD
dir        runtime  body              body ns  empty ns  lowest d  highest d
m2-light   webkit   counter           0.6      0.1       11.60     52.22
m2-light   webkit   nothing           0.1      0.1       -0.55     0.14
m2-light   webkit   object-1          2.7      0.1       16.91     42.98
m2-light   webkit   object-2          2.7      0.1       15.69     39.33
m2-light   webkit   object-4          3.5      0.1       14.73     43.05
m2-light   webkit   object-8          5.2      0.1       17.64     33.32
m2-light   webkit   per-call-nothing  33.3     31.9      -1.63     1.96
m2-light   webkit   per-call-sort     1257.8   31.4      23.83     54.09
m2-light   webkit   roots-1           1.9      0.1       8.16      15.43
m2-light   webkit   roots-2           1.9      0.1       9.20      19.53
m2-light   webkit   roots-4           4.9      0.1       22.94     102.06
m2-light   webkit   roots-4-unused    0.3      0.1       4.67      9.00
m2-load16  webkit   counter           0.6      0.2       10.94     73.87
m2-load16  webkit   nothing           0.2      0.2       -0.05     0.06
m2-load16  webkit   object-1          3.5      0.2       2.89      9.94
m2-load16  webkit   object-2          3.5      0.2       3.00      7.46
m2-load16  webkit   object-4          4.1      0.2       3.02      9.73
m2-load16  webkit   object-8          5.4      0.2       2.62      11.14
m2-load16  webkit   per-call-nothing  35.1     34.0      -2.23     1.72
m2-load16  webkit   per-call-sort     1331.7   33.4      10.73     54.62
m2-load16  webkit   roots-1           2.0      0.2       6.63      22.96
m2-load16  webkit   roots-2           2.0      0.2       9.42      17.25
m2-load16  webkit   roots-4           5.2      0.2       12.62     823.02
m2-load16  webkit   roots-4-unused    0.3      0.2       2.80      9.00
runner     webkit   counter           0.3      0.1       0.38      356.73
runner     webkit   nothing           0.1      0.1       -1.65     0.98
runner     webkit   object-1          3.4      0.1       1.69      56.93
runner     webkit   object-2          3.4      0.1       2.03      49.96
runner     webkit   object-4          5.0      0.1       2.56      52.75
runner     webkit   object-8          8.3      0.1       2.38      52.67
runner     webkit   per-call-nothing  47.5     46.8      -0.63     1.17
runner     webkit   per-call-sort     1393.1   46.7      2.62      46.54
runner     webkit   roots-1           1.3      0.1       3.13      115.15
runner     webkit   roots-2           1.3      0.1       3.15      112.92
runner     webkit   roots-4           3.8      0.1       3.63      110.19
runner     webkit   roots-4-unused    0.2      0.1       2.00      77.04
```

<!-- /docs -->

WebKit's confirmation counts at the decision's thresholds:

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-webkit-confirmation-confirmation.txt"
  lang="text"
-->

```text
Counts at the decision's threshold: removed side at or above it, placing body under it
kind                 dir        runtime  body              count  processes  k   counts  verdict
shared-state webkit  m2-light   webkit   nothing           0      310        10  15      confirms
shared-state webkit  m2-light   webkit   roots-4-unused    0      310        10  15      confirms
shared-state webkit  m2-light   webkit   object-2          0      310        10  15      confirms
shared-state webkit  m2-load16  webkit   nothing           0      310        10  15      confirms
shared-state webkit  m2-load16  webkit   roots-4-unused    0      310        10  15      confirms
shared-state webkit  m2-load16  webkit   object-2          0      310        10  15      confirms
shared-state webkit  runner     webkit   nothing           0      310        10  15      confirms
shared-state webkit  runner     webkit   roots-4-unused    0      310        10  15      confirms
shared-state webkit  runner     webkit   object-2          0      310        10  15      confirms
per-call             m2-light   webkit   per-call-nothing  0      310        10  15      confirms
per-call             m2-light   webkit   per-call-sort     0      310        10  15      confirms
per-call             m2-load16  webkit   per-call-nothing  0      310        10  15      confirms
per-call             m2-load16  webkit   per-call-sort     0      310        10  15      confirms
per-call             runner     webkit   per-call-nothing  0      310        10  15      confirms
per-call             runner     webkit   per-call-sort     0      310        10  15      confirms
```

<!-- /docs -->

Each body's ratios per cell in WebKit's confirmation:

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-webkit-confirmation-cells.txt"
  lang="text"
-->

```text
Ratio of medians, measured median / empty median per process; bounds at 95 %
dir        runtime  body              n    failed  lowest  p1 bound  median  p99 bound  highest
m2-light   webkit   counter           310  0       4.087   4.087     4.195   4.373      4.373
m2-light   webkit   nothing           310  0       0.958   0.958     0.998   1.044      1.044
m2-light   webkit   object-1          310  0       18.484  18.484    19.168  19.933     19.933
m2-light   webkit   object-2          310  0       17.510  17.510    19.188  19.905     19.905
m2-light   webkit   object-4          310  0       23.307  23.307    24.645  25.467     25.467
m2-light   webkit   object-8          310  0       34.259  34.259    36.326  37.208     37.208
m2-light   webkit   per-call-nothing  310  0       0.924   0.924     1.055   1.161      1.161
m2-light   webkit   per-call-sort     310  0       35.897  35.897    40.507  42.490     42.490
m2-light   webkit   roots-1           310  0       12.228  12.228    12.982  13.575     13.575
m2-light   webkit   roots-2           310  0       11.989  11.989    12.978  13.471     13.471
m2-light   webkit   roots-4           310  0       32.515  32.515    33.948  35.871     35.871
m2-light   webkit   roots-4-unused    310  0       1.882   1.882     1.997   2.187      2.187
m2-load16  webkit   counter           310  0       4.176   4.176     4.191   4.209      4.209
m2-load16  webkit   nothing           310  0       0.996   0.996     1.000   1.005      1.005
m2-load16  webkit   object-1          310  1       18.512  18.512    22.554  23.545     23.545
m2-load16  webkit   object-2          310  0       18.510  18.510    22.580  23.542     23.542
m2-load16  webkit   object-4          310  1       23.430  23.430    25.302  30.200     30.200
m2-load16  webkit   object-8          310  0       34.029  34.029    35.320  45.348     45.348
m2-load16  webkit   per-call-nothing  310  0       0.918   0.918     1.028   1.106      1.106
m2-load16  webkit   per-call-sort     310  0       35.823  35.823    39.718  42.140     42.140
m2-load16  webkit   roots-1           310  0       12.940  12.940    12.999  13.058     13.058
m2-load16  webkit   roots-2           310  0       12.943  12.943    12.998  13.064     13.064
m2-load16  webkit   roots-4           310  0       33.829  33.829    34.006  34.155     34.155
m2-load16  webkit   roots-4-unused    310  0       1.991   1.991     2.000   2.009      2.009
runner     webkit   counter           310  0       2.597   2.597     3.066   13.068     13.068
runner     webkit   nothing           310  0       0.854   0.854     1.005   1.058      1.058
runner     webkit   object-1          310  0       26.645  26.645    32.277  38.032     38.032
runner     webkit   object-2          310  0       26.979  26.979    32.935  38.711     38.711
runner     webkit   object-4          310  0       38.511  38.511    47.836  56.551     56.551
runner     webkit   object-8          310  1       58.798  58.798    78.861  94.521     94.521
runner     webkit   per-call-nothing  310  0       0.981   0.981     1.016   1.100      1.100
runner     webkit   per-call-sort     310  0       27.259  27.259    29.561  45.216     45.216
runner     webkit   roots-1           310  0       11.144  11.144    13.138  13.724     13.724
runner     webkit   roots-2           310  0       11.110  11.110    13.123  13.752     13.752
runner     webkit   roots-4           310  0       32.509  32.509    38.255  40.607     40.607
runner     webkit   roots-4-unused    310  0       2.000   2.000     2.321   2.451      2.451

Ratio of means, measured mean / empty mean per process; bounds at 95 %
dir        runtime  body              lowest  p1 bound  median  p99 bound  highest
m2-light   webkit   counter           4.082   4.082     4.207   4.379      4.379
m2-light   webkit   nothing           0.953   0.953     1.008   1.048      1.048
m2-light   webkit   object-1          18.688  18.688    19.316  20.061     20.061
m2-light   webkit   object-2          17.980  17.980    19.313  20.052     20.052
m2-light   webkit   object-4          23.527  23.527    24.765  25.638     25.638
m2-light   webkit   object-8          34.074  34.074    36.288  37.250     37.250
m2-light   webkit   per-call-nothing  0.930   0.930     1.053   1.170      1.170
m2-light   webkit   per-call-sort     35.988  35.988    40.558  42.116     42.116
m2-light   webkit   roots-1           12.547  12.547    13.054  13.730     13.730
m2-light   webkit   roots-2           12.202  12.202    13.042  13.472     13.472
m2-light   webkit   roots-4           32.369  32.369    33.980  35.324     35.324
m2-light   webkit   roots-4-unused    1.926   1.926     2.009   2.211      2.211
m2-load16  webkit   counter           4.169   4.169     4.203   4.226      4.226
m2-load16  webkit   nothing           1.004   1.004     1.008   1.015      1.015
m2-load16  webkit   object-1          18.979  18.979    22.246  25.438     25.438
m2-load16  webkit   object-2          19.154  19.154    22.179  25.237     25.237
m2-load16  webkit   object-4          23.821  23.821    27.527  31.305     31.305
m2-load16  webkit   object-8          35.071  35.071    39.765  45.524     45.524
m2-load16  webkit   per-call-nothing  0.915   0.915     1.029   1.113      1.113
m2-load16  webkit   per-call-sort     35.845  35.845    39.750  42.052     42.052
m2-load16  webkit   roots-1           13.023  13.023    13.054  13.121     13.121
m2-load16  webkit   roots-2           5.515   5.515     13.048  13.406     13.406
m2-load16  webkit   roots-4           33.769  33.769    34.004  34.261     34.261
m2-load16  webkit   roots-4-unused    1.987   1.987     2.008   2.019      2.019
runner     webkit   counter           1.795   1.795     5.945   13.676     13.676
runner     webkit   nothing           0.864   0.864     1.011   1.082      1.082
runner     webkit   object-1          26.931  26.931    32.362  39.195     39.195
runner     webkit   object-2          27.231  27.231    32.877  38.926     38.926
runner     webkit   object-4          34.268  34.268    47.534  56.076     56.076
runner     webkit   object-8          59.394  59.394    78.954  94.506     94.506
runner     webkit   per-call-nothing  0.952   0.952     1.019   1.126      1.126
runner     webkit   per-call-sort     27.419  27.419    29.592  45.048     45.048
runner     webkit   roots-1           10.688  10.688    13.239  14.094     14.094
runner     webkit   roots-2           11.304  11.304    13.215  14.127     14.127
runner     webkit   roots-4           32.871  32.871    38.419  41.185     41.185
runner     webkit   roots-4-unused    2.013   2.013     2.329   2.578      2.578

Medians over processes in ns, and d = (body median - empty median) / larger sample SD
dir        runtime  body              body ns  empty ns  lowest d  highest d
m2-light   webkit   counter           0.6      0.1       11.85     58.26
m2-light   webkit   nothing           0.1      0.1       -0.50     0.49
m2-light   webkit   object-1          2.8      0.1       17.59     40.89
m2-light   webkit   object-2          2.8      0.1       18.55     39.75
m2-light   webkit   object-4          3.6      0.1       9.40      42.44
m2-light   webkit   object-8          5.2      0.1       18.95     35.09
m2-light   webkit   per-call-nothing  33.8     31.9      -1.28     2.98
m2-light   webkit   per-call-sort     1284.6   31.7      17.84     51.48
m2-light   webkit   roots-1           1.9      0.1       8.38      81.94
m2-light   webkit   roots-2           1.9      0.1       8.70      55.20
m2-light   webkit   roots-4           4.9      0.1       15.57     167.68
m2-light   webkit   roots-4-unused    0.3      0.1       4.34      42.58
m2-load16  webkit   counter           0.6      0.2       8.22      76.67
m2-load16  webkit   nothing           0.2      0.2       -0.05     0.05
m2-load16  webkit   object-1          3.5      0.2       2.96      10.74
m2-load16  webkit   object-2          3.5      0.2       2.99      8.42
m2-load16  webkit   object-4          3.9      0.2       2.74      14.16
m2-load16  webkit   object-8          5.4      0.2       2.87      14.98
m2-load16  webkit   per-call-nothing  35.0     34.0      -1.45     1.79
m2-load16  webkit   per-call-sort     1327.6   33.4      18.39     57.28
m2-load16  webkit   roots-1           2.0      0.2       7.73      22.86
m2-load16  webkit   roots-2           2.0      0.2       2.06      27.09
m2-load16  webkit   roots-4           5.2      0.2       8.12      768.08
m2-load16  webkit   roots-4-unused    0.3      0.2       4.60      9.08
runner     webkit   counter           0.3      0.1       0.40      261.81
runner     webkit   nothing           0.1      0.1       -2.13     1.29
runner     webkit   object-1          3.1      0.1       2.87      45.73
runner     webkit   object-2          3.1      0.1       2.95      49.55
runner     webkit   object-4          4.5      0.1       3.45      43.25
runner     webkit   object-8          7.5      0.1       3.10      49.72
runner     webkit   per-call-nothing  45.3     44.5      -0.33     0.94
runner     webkit   per-call-sort     1311.8   44.4      3.56      49.72
runner     webkit   roots-1           1.2      0.1       5.26      23.62
runner     webkit   roots-2           1.2      0.1       3.99      75.33
runner     webkit   roots-4           3.6      0.1       5.32      38.58
runner     webkit   roots-4-unused    0.2      0.1       2.15      38.96
```

<!-- /docs -->

How many processes each rule fails at one call per sample on Node and Bun. `means fail` counts the
ratio of means under 1.42. `medians fail` counts repset's rule, and `limit` is its limit for the
body's kind. `mean 0` and `median 0` count the processes whose empty body reads 0 ns:

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-fixed-count-rules.txt"
  lang="text"
-->

```text
Processes repset would fail at one call: means under 1.42; medians, empty a step or more, under limit
dir        runtime  body              n    means fail  mean 0  limit  medians fail  median 0
m2-light   bun      counter           310  310         0       1.42   310           0
m2-light   bun      microsecond       310  0           0       1.42   0             0
m2-light   bun      nothing           310  310         0       1.42   310           0
m2-light   bun      object-1          310  310         0       1.42   310           0
m2-light   bun      object-2          310  310         0       1.42   310           0
m2-light   bun      object-4          310  310         0       1.42   310           0
m2-light   bun      object-8          310  310         0       1.42   310           0
m2-light   bun      per-call-nothing  310  310         0       1.51   310           0
m2-light   bun      per-call-sort     310  0           0       1.51   0             0
m2-light   bun      roots-1           310  310         0       1.42   310           0
m2-light   bun      roots-2           310  310         0       1.42   310           0
m2-light   bun      roots-4           310  310         0       1.42   310           0
m2-light   bun      roots-4-unused    310  310         0       1.42   310           0
m2-light   node     counter           310  310         0       1.42   310           69
m2-light   node     microsecond       310  0           0       1.42   0             72
m2-light   node     nothing           310  308         0       1.42   310           63
m2-light   node     object-1          310  305         0       1.42   310           65
m2-light   node     object-2          310  306         0       1.42   310           81
m2-light   node     object-4          310  304         0       1.42   310           82
m2-light   node     object-8          310  300         0       1.42   310           77
m2-light   node     per-call-nothing  310  301         0       1.51   310           86
m2-light   node     per-call-sort     310  0           0       1.51   0             66
m2-light   node     roots-1           310  310         0       1.42   310           59
m2-light   node     roots-2           310  309         0       1.42   310           79
m2-light   node     roots-4           310  310         0       1.42   310           56
m2-light   node     roots-4-unused    310  308         0       1.42   310           73
m2-load16  bun      counter           310  305         0       1.42   310           0
m2-load16  bun      microsecond       310  0           0       1.42   0             0
m2-load16  bun      nothing           310  302         0       1.42   310           0
m2-load16  bun      object-1          310  295         0       1.42   310           0
m2-load16  bun      object-2          310  297         0       1.42   310           0
m2-load16  bun      object-4          310  289         0       1.42   310           0
m2-load16  bun      object-8          310  297         0       1.42   310           0
m2-load16  bun      per-call-nothing  310  302         0       1.51   310           0
m2-load16  bun      per-call-sort     310  0           0       1.51   0             0
m2-load16  bun      roots-1           310  302         0       1.42   310           0
m2-load16  bun      roots-2           310  301         0       1.42   310           0
m2-load16  bun      roots-4           310  299         0       1.42   310           0
m2-load16  bun      roots-4-unused    310  304         0       1.42   310           0
m2-load16  node     counter           310  297         0       1.42   310           2
m2-load16  node     microsecond       310  0           0       1.42   0             2
m2-load16  node     nothing           310  303         0       1.42   310           3
m2-load16  node     object-1          310  294         0       1.42   310           2
m2-load16  node     object-2          310  296         0       1.42   310           4
m2-load16  node     object-4          310  292         0       1.42   310           5
m2-load16  node     object-8          310  289         0       1.42   310           5
m2-load16  node     per-call-nothing  310  284         0       1.51   310           5
m2-load16  node     per-call-sort     310  0           0       1.51   0             6
m2-load16  node     roots-1           310  296         0       1.42   310           6
m2-load16  node     roots-2           310  299         0       1.42   310           6
m2-load16  node     roots-4           310  298         0       1.42   310           6
m2-load16  node     roots-4-unused    310  303         0       1.42   310           2
runner     bun      counter           310  310         0       1.42   310           0
runner     bun      microsecond       310  0           0       1.42   0             0
runner     bun      nothing           310  310         0       1.42   310           0
runner     bun      object-1          310  310         0       1.42   310           0
runner     bun      object-2          310  310         0       1.42   310           0
runner     bun      object-4          310  310         0       1.42   310           0
runner     bun      object-8          310  310         0       1.42   310           0
runner     bun      per-call-nothing  310  310         0       1.51   310           0
runner     bun      per-call-sort     310  0           0       1.51   0             0
runner     bun      roots-1           310  310         0       1.42   310           0
runner     bun      roots-2           310  310         0       1.42   310           0
runner     bun      roots-4           310  310         0       1.42   310           0
runner     bun      roots-4-unused    310  310         0       1.42   310           0
runner     node     counter           310  310         0       1.42   310           0
runner     node     microsecond       310  1           0       1.42   0             0
runner     node     nothing           310  310         0       1.42   310           0
runner     node     object-1          310  310         0       1.42   310           0
runner     node     object-2          310  310         0       1.42   310           0
runner     node     object-4          310  310         0       1.42   310           0
runner     node     object-8          310  310         0       1.42   310           0
runner     node     per-call-nothing  310  310         0       1.51   310           0
runner     node     per-call-sort     310  0           0       1.51   0             0
runner     node     roots-1           310  310         0       1.42   310           0
runner     node     roots-2           310  310         0       1.42   310           0
runner     node     roots-4           310  310         0       1.42   310           0
runner     node     roots-4-unused    310  310         0       1.42   310           0
```

<!-- /docs -->

Each body's ratios per cell at one call per sample. An `inf` has an empty body whose median read 0
ns, which repset counts as one clock step:

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-fixed-count-cells.txt"
  lang="text"
-->

```text
Ratio of medians, measured median / empty median per process; bounds at 95 %
dir        runtime  body              n    failed  lowest  p1 bound  median  p99 bound  highest
m2-light   bun      counter           310  0       0.976   0.976     1.000   1.024      1.024
m2-light   bun      microsecond       310  0       29.762  29.762    30.488  32.120     32.120
m2-light   bun      nothing           310  0       0.976   0.976     0.988   1.024      1.024
m2-light   bun      object-1          310  0       1.000   1.000     1.012   1.024      1.024
m2-light   bun      object-2          310  0       0.988   0.988     1.012   1.024      1.024
m2-light   bun      object-4          310  0       1.000   1.000     1.012   1.024      1.024
m2-light   bun      object-8          310  0       1.000   1.000     1.012   1.024      1.024
m2-light   bun      per-call-nothing  310  0       0.976   0.976     1.000   1.024      1.024
m2-light   bun      per-call-sort     310  0       29.762  29.762    30.488  31.488     31.488
m2-light   bun      roots-1           310  0       0.976   0.976     1.000   1.024      1.024
m2-light   bun      roots-2           310  0       0.976   0.976     1.000   1.024      1.024
m2-light   bun      roots-4           310  0       0.976   0.976     1.000   1.024      1.024
m2-light   bun      roots-4-unused    310  0       0.976   0.976     1.000   1.024      1.024
m2-light   node     counter           310  0       0.976   0.976     1.000   inf        inf
m2-light   node     microsecond       310  0       22.366  22.366    23.366  inf        inf
m2-light   node     nothing           310  0       0.976   0.976     1.000   inf        inf
m2-light   node     object-1          310  0       0.976   0.976     1.000   inf        inf
m2-light   node     object-2          310  0       0.976   0.976     1.000   inf        inf
m2-light   node     object-4          310  0       0.976   0.976     1.000   inf        inf
m2-light   node     object-8          310  0       0.976   0.976     1.000   inf        inf
m2-light   node     per-call-nothing  310  0       0.000   0.000     1.000   inf        inf
m2-light   node     per-call-sort     310  0       57.548  57.548    59.951  inf        inf
m2-light   node     roots-1           310  0       0.976   0.976     1.000   inf        inf
m2-light   node     roots-2           310  0       0.976   0.976     1.000   inf        inf
m2-light   node     roots-4           310  0       0.976   0.976     1.000   inf        inf
m2-light   node     roots-4-unused    310  0       0.976   0.976     1.000   inf        inf
m2-load16  bun      counter           310  0       0.506   0.506     1.000   1.024      1.024
m2-load16  bun      microsecond       310  0       16.060  16.060    31.738  32.738     32.738
m2-load16  bun      nothing           310  0       0.506   0.506     1.000   1.012      1.012
m2-load16  bun      object-1          310  0       0.506   0.506     1.000   1.024      1.024
m2-load16  bun      object-2          310  0       0.506   0.506     1.000   1.024      1.024
m2-load16  bun      object-4          310  0       0.506   0.506     1.000   1.024      1.024
m2-load16  bun      object-8          310  0       0.506   0.506     1.000   1.024      1.024
m2-load16  bun      per-call-nothing  310  0       0.506   0.506     1.000   1.024      1.024
m2-load16  bun      per-call-sort     310  0       16.060  16.060    31.738  32.512     32.512
m2-load16  bun      roots-1           310  0       0.506   0.506     1.000   1.024      1.024
m2-load16  bun      roots-2           310  0       0.506   0.506     1.000   1.024      1.024
m2-load16  bun      roots-4           310  0       0.506   0.506     1.000   1.024      1.024
m2-load16  bun      roots-4-unused    310  0       0.506   0.506     1.000   1.024      1.024
m2-load16  node     counter           310  0       0.494   0.494     0.976   inf        inf
m2-load16  node     microsecond       310  0       12.048  12.048    23.810  inf        inf
m2-load16  node     nothing           310  0       0.494   0.494     0.976   inf        inf
m2-load16  node     object-1          310  0       0.494   0.494     0.976   inf        inf
m2-load16  node     object-2          310  0       0.494   0.494     0.976   inf        inf
m2-load16  node     object-4          310  0       0.494   0.494     0.976   inf        inf
m2-load16  node     object-8          310  0       0.494   0.494     0.976   inf        inf
m2-load16  node     per-call-nothing  310  0       0.494   0.494     0.976   inf        inf
m2-load16  node     per-call-sort     310  0       30.627  30.627    61.500  inf        inf
m2-load16  node     roots-1           310  0       0.494   0.494     0.976   inf        inf
m2-load16  node     roots-2           310  0       0.494   0.494     0.976   inf        inf
m2-load16  node     roots-4           310  0       0.494   0.494     0.976   inf        inf
m2-load16  node     roots-4-unused    310  0       0.494   0.494     0.976   inf        inf
runner     bun      counter           310  0       0.750   0.750     1.000   1.000      1.000
runner     bun      microsecond       310  0       31.550  31.550    42.400  51.767     51.767
runner     bun      nothing           310  0       0.750   0.750     1.000   1.000      1.000
runner     bun      object-1          310  0       0.750   0.750     1.000   1.000      1.000
runner     bun      object-2          310  0       0.750   0.750     1.000   1.000      1.000
runner     bun      object-4          310  0       0.750   0.750     1.000   1.000      1.000
runner     bun      object-8          310  0       0.750   0.750     1.000   1.000      1.000
runner     bun      per-call-nothing  310  0       0.750   0.750     1.000   1.033      1.033
runner     bun      per-call-sort     310  0       34.800  34.800    46.767  60.433     60.433
runner     bun      roots-1           310  0       0.750   0.750     1.000   1.000      1.000
runner     bun      roots-2           310  0       0.750   0.750     1.000   1.000      1.000
runner     bun      roots-4           310  0       0.750   0.750     1.000   1.000      1.000
runner     bun      roots-4-unused    310  0       0.750   0.750     1.000   1.000      1.000
runner     node     counter           310  0       0.500   0.500     0.750   1.000      1.000
runner     node     microsecond       310  0       12.517  12.517    18.025  19.275     19.275
runner     node     nothing           310  0       0.500   0.500     0.750   1.000      1.000
runner     node     object-1          310  0       0.667   0.667     1.000   1.000      1.000
runner     node     object-2          310  0       0.667   0.667     1.000   1.000      1.000
runner     node     object-4          310  0       0.667   0.667     1.000   1.000      1.000
runner     node     object-8          310  0       0.667   0.667     1.000   1.000      1.000
runner     node     per-call-nothing  310  0       0.600   0.600     0.800   1.025      1.025
runner     node     per-call-sort     310  0       35.217  35.217    51.075  54.825     54.825
runner     node     roots-1           310  0       0.500   0.500     0.750   1.000      1.000
runner     node     roots-2           310  0       0.600   0.600     0.750   1.000      1.000
runner     node     roots-4           310  0       0.500   0.500     0.750   1.000      1.000
runner     node     roots-4-unused    310  0       0.500   0.500     0.750   1.000      1.000

Ratio of means, measured mean / empty mean per process; bounds at 95 %
dir        runtime  body              lowest  p1 bound  median  p99 bound  highest
m2-light   bun      counter           0.336   0.336     0.973   1.211      1.211
m2-light   bun      microsecond       14.422  14.422    40.024  54.378     54.378
m2-light   bun      nothing           0.331   0.331     0.960   1.153      1.153
m2-light   bun      object-1          0.345   0.345     1.032   1.181      1.181
m2-light   bun      object-2          0.186   0.186     1.033   1.174      1.174
m2-light   bun      object-4          0.335   0.335     1.039   1.192      1.192
m2-light   bun      object-8          0.385   0.385     1.066   1.260      1.260
m2-light   bun      per-call-nothing  0.226   0.226     0.997   1.165      1.165
m2-light   bun      per-call-sort     7.988   7.988     40.639  50.316     50.316
m2-light   bun      roots-1           0.277   0.277     0.992   1.349      1.349
m2-light   bun      roots-2           0.343   0.343     0.987   1.367      1.367
m2-light   bun      roots-4           0.287   0.287     0.995   1.279      1.279
m2-light   bun      roots-4-unused    0.403   0.403     0.992   1.413      1.413
m2-light   node     counter           0.161   0.161     0.830   1.389      1.389
m2-light   node     microsecond       23.875  23.875    38.636  66.050     66.050
m2-light   node     nothing           0.167   0.167     0.827   1.576      1.576
m2-light   node     object-1          0.200   0.200     0.856   1.784      1.784
m2-light   node     object-2          0.489   0.489     0.920   1.446      1.446
m2-light   node     object-4          0.748   0.748     0.973   1.476      1.476
m2-light   node     object-8          0.295   0.295     0.967   1.910      1.910
m2-light   node     per-call-nothing  0.405   0.405     0.818   1.967      1.967
m2-light   node     per-call-sort     59.847  59.847    86.519  189.929    189.929
m2-light   node     roots-1           0.175   0.175     0.820   1.337      1.337
m2-light   node     roots-2           0.171   0.171     0.843   1.591      1.591
m2-light   node     roots-4           0.166   0.166     0.841   1.325      1.325
m2-light   node     roots-4-unused    0.213   0.213     0.830   1.663      1.663
m2-load16  bun      counter           0.228   0.228     0.870   1.768      1.768
m2-load16  bun      microsecond       2.025   2.025     41.457  86.182     86.182
m2-load16  bun      nothing           0.249   0.249     0.856   1.887      1.887
m2-load16  bun      object-1          0.664   0.664     0.915   2.063      2.063
m2-load16  bun      object-2          0.590   0.590     0.893   2.019      2.019
m2-load16  bun      object-4          0.622   0.622     0.914   2.142      2.142
m2-load16  bun      object-8          0.552   0.552     0.994   2.216      2.216
m2-load16  bun      per-call-nothing  0.173   0.173     0.821   4.652      4.652
m2-load16  bun      per-call-sort     13.021  13.021    35.352  75.598     75.598
m2-load16  bun      roots-1           0.600   0.600     0.881   1.787      1.787
m2-load16  bun      roots-2           0.641   0.641     0.870   1.852      1.852
m2-load16  bun      roots-4           0.594   0.594     0.907   1.897      1.897
m2-load16  bun      roots-4-unused    0.232   0.232     0.884   1.808      1.808
m2-load16  node     counter           0.132   0.132     0.616   2.192      2.192
m2-load16  node     microsecond       12.624  12.624    27.422  88.760     88.760
m2-load16  node     nothing           0.047   0.047     0.594   1.996      1.996
m2-load16  node     object-1          0.301   0.301     0.792   3.473      3.473
m2-load16  node     object-2          0.071   0.071     0.781   2.401      2.401
m2-load16  node     object-4          0.323   0.323     0.801   2.748      2.748
m2-load16  node     object-8          0.174   0.174     0.840   2.384      2.384
m2-load16  node     per-call-nothing  0.217   0.217     0.522   6.472      6.472
m2-load16  node     per-call-sort     3.219   3.219     79.345  376.156    376.156
m2-load16  node     roots-1           0.093   0.093     0.608   2.094      2.094
m2-load16  node     roots-2           0.122   0.122     0.609   3.600      3.600
m2-load16  node     roots-4           0.010   0.010     0.632   2.609      2.609
m2-load16  node     roots-4-unused    0.136   0.136     0.540   2.415      2.415
runner     bun      counter           0.122   0.122     0.869   0.944      0.944
runner     bun      microsecond       5.510   5.510     38.299  43.226     43.226
runner     bun      nothing           0.752   0.752     0.854   0.912      0.912
runner     bun      object-1          0.723   0.723     0.865   0.975      0.975
runner     bun      object-2          0.698   0.698     0.870   0.943      0.943
runner     bun      object-4          0.737   0.737     0.888   0.993      0.993
runner     bun      object-8          0.120   0.120     0.917   1.019      1.019
runner     bun      per-call-nothing  0.428   0.428     0.873   1.131      1.131
runner     bun      per-call-sort     37.437  37.437    41.649  52.159     52.159
runner     bun      roots-1           0.119   0.119     0.874   0.932      0.932
runner     bun      roots-2           0.115   0.115     0.883   0.984      0.984
runner     bun      roots-4           0.436   0.436     0.898   0.954      0.954
runner     bun      roots-4-unused    0.120   0.120     0.884   0.955      0.955
runner     node     counter           0.239   0.239     0.755   0.866      0.866
runner     node     microsecond       1.054   1.054     17.356  20.938     20.938
runner     node     nothing           0.134   0.134     0.748   0.959      0.959
runner     node     object-1          0.448   0.448     0.814   0.938      0.938
runner     node     object-2          0.155   0.155     0.812   0.970      0.970
runner     node     object-4          0.136   0.136     0.824   0.949      0.949
runner     node     object-8          0.119   0.119     0.843   1.014      1.014
runner     node     per-call-nothing  0.125   0.125     0.818   1.070      1.070
runner     node     per-call-sort     2.012   2.012     47.253  55.646     55.646
runner     node     roots-1           0.134   0.134     0.756   0.973      0.973
runner     node     roots-2           0.235   0.235     0.761   0.919      0.919
runner     node     roots-4           0.131   0.131     0.766   0.974      0.974
runner     node     roots-4-unused    0.258   0.258     0.753   0.838      0.838

Medians over processes in ns, and d = (body median - empty median) / larger sample SD
dir        runtime  body              body ns  empty ns  lowest d  highest d
m2-light   bun      counter           41.0     41.5      -0.04     0.03
m2-light   bun      microsecond       1250.0   41.5      0.69      13.78
m2-light   bun      nothing           41.0     41.5      -0.04     0.03
m2-light   bun      object-1          42.0     41.5      0.00      0.02
m2-light   bun      object-2          42.0     41.5      -0.01     0.02
m2-light   bun      object-4          42.0     41.5      0.00      0.01
m2-light   bun      object-8          42.0     41.5      0.00      0.01
m2-light   bun      per-call-nothing  41.0     41.5      -0.05     0.05
m2-light   bun      per-call-sort     1250.0   41.0      0.97      15.51
m2-light   bun      roots-1           41.0     41.2      -0.04     0.03
m2-light   bun      roots-2           41.0     41.5      -0.04     0.03
m2-light   bun      roots-4           41.0     41.5      -0.04     0.05
m2-light   bun      roots-4-unused    41.0     41.2      -0.04     0.04
m2-light   node     counter           41.0     41.0      -0.04     1.60
m2-light   node     microsecond       958.0    41.0      0.30      0.92
m2-light   node     nothing           41.0     41.0      -0.03     1.52
m2-light   node     object-1          41.0     41.0      -0.01     0.30
m2-light   node     object-2          41.0     41.0      -0.01     0.27
m2-light   node     object-4          41.0     41.0      -0.01     0.23
m2-light   node     object-8          41.0     41.0      -0.00     0.18
m2-light   node     per-call-nothing  41.0     41.0      -1.59     1.85
m2-light   node     per-call-sort     2458.0   41.0      1.52      9.79
m2-light   node     roots-1           41.0     41.0      -0.04     1.42
m2-light   node     roots-2           41.0     41.0      -0.04     1.49
m2-light   node     roots-4           41.0     41.0      -0.04     1.51
m2-light   node     roots-4-unused    41.0     41.0      -0.04     1.68
m2-load16  bun      counter           42.0     42.0      -0.01     0.00
m2-load16  bun      microsecond       1333.0   42.0      0.01      0.02
m2-load16  bun      nothing           42.0     42.0      -0.00     0.00
m2-load16  bun      object-1          42.0     42.0      -0.00     0.00
m2-load16  bun      object-2          42.0     42.0      -0.01     0.00
m2-load16  bun      object-4          42.0     42.0      -0.01     0.00
m2-load16  bun      object-8          42.0     42.0      -0.00     0.00
m2-load16  bun      per-call-nothing  42.0     42.0      -1.97     0.01
m2-load16  bun      per-call-sort     1333.0   42.0      0.01      1.38
m2-load16  bun      roots-1           42.0     42.0      -0.01     0.00
m2-load16  bun      roots-2           42.0     42.0      -0.00     0.00
m2-load16  bun      roots-4           42.0     42.0      -0.01     0.00
m2-load16  bun      roots-4-unused    42.0     42.0      -0.01     0.00
m2-load16  node     counter           41.0     42.0      -0.01     0.00
m2-load16  node     microsecond       1000.0   42.0      0.01      0.02
m2-load16  node     nothing           41.0     42.0      -0.01     0.00
m2-load16  node     object-1          41.0     42.0      -0.00     0.00
m2-load16  node     object-2          41.0     42.0      -0.00     0.00
m2-load16  node     object-4          41.0     42.0      -0.00     0.00
m2-load16  node     object-8          41.0     42.0      -0.00     0.00
m2-load16  node     per-call-nothing  41.0     42.0      -1.16     1.35
m2-load16  node     per-call-sort     2583.0   42.0      0.01      0.04
m2-load16  node     roots-1           41.0     42.0      -0.01     0.01
m2-load16  node     roots-2           41.0     42.0      -0.01     0.01
m2-load16  node     roots-4           41.0     42.0      -0.01     0.01
m2-load16  node     roots-4-unused    41.0     42.0      -0.01     0.00
runner     bun      counter           30.0     30.0      -0.31     0.00
runner     bun      microsecond       1292.0   30.0      0.55      5.42
runner     bun      nothing           30.0     30.0      -0.31     0.00
runner     bun      object-1          30.0     30.0      -0.10     0.00
runner     bun      object-2          30.0     30.0      -0.09     0.00
runner     bun      object-4          30.0     30.0      -0.07     0.00
runner     bun      object-8          30.0     30.0      -0.06     0.00
runner     bun      per-call-nothing  30.0     30.0      -1.56     0.01
runner     bun      per-call-sort     1422.0   30.0      0.51      5.68
runner     bun      roots-1           30.0     30.0      -0.31     0.00
runner     bun      roots-2           30.0     30.0      -0.30     0.00
runner     bun      roots-4           30.0     30.0      -0.31     0.00
runner     bun      roots-4-unused    30.0     30.0      -0.32     0.00
runner     node     counter           30.0     40.0      -0.57     -0.00
runner     node     microsecond       721.5    40.0      0.12      0.65
runner     node     nothing           30.0     40.0      -0.58     0.00
runner     node     object-1          40.0     40.0      -0.10     0.00
runner     node     object-2          40.0     40.0      -0.11     0.00
runner     node     object-4          40.0     40.0      -0.09     0.00
runner     node     object-8          40.0     40.0      -0.08     0.00
runner     node     per-call-nothing  40.0     40.0      -0.69     0.04
runner     node     per-call-sort     2053.0   40.0      0.26      5.48
runner     node     roots-1           30.0     40.0      -0.55     -0.00
runner     node     roots-2           30.0     40.0      -0.57     -0.00
runner     node     roots-4           30.0     40.0      -0.74     0.00
runner     node     roots-4-unused    30.0     40.0      -0.68     -0.00
```

<!-- /docs -->

</details>

### 12. The body runs first, and the empty run has loops of its own

repset times the body before anything else runs through the timing loops, and forces no collection
before the body's first state is built. The empty body runs after the body, in loops of its own that
have the same shape as the body's.

**Why.** On Node, running another function through the timing loops first changes how the engine
compiles the body. So does a collection before the body's setup. `timing-loop-variants.ts` ran 100
rounds, lightly loaded, with one fresh process per order. On Node, the body that walks objects read
+3.26 % slower when the empty function ran through the loops first, with an interval of +2.46 % to
+4.23 %. A collection before the body's setup read it +3.46 % slower, +2.84 % to +4.05 %. The
[loop warmup](#5-a-shared-state-case-warms-up-for-at-least-250-ms-and-16-samples) ran in every order
and did not undo either effect. Slow processes were too few to separate the orders: 5 of 100 and 2
of 100, against 0 of 100 in repset's order. On Bun the same orders moved it by +0.20 % and −0.21 %.
The 1 µs square-root loop read +0.00 % on both runtimes. The intervals are at the joint level 1 −
0.05/8.

For the same reason, a timing loop that has already run the body reads the empty body slow, so the
empty run cannot share it. Over 12 rounds, that empty body read +802.42 % and +802.80 % above
repset's own empty run on Node, 3.62 ns against 0.40 ns per call. On Bun it read +32.30 % and +34.47
% above. All 12 of its processes read slow, on both runtimes and after both bodies. On Bun, repset's
own empty run also read slow in 9 of 12 processes after the square-root body, so there the ratio,
not the slow count, separates the two.

**Tried instead.** Running the empty body first, and a collection before the body's setup: the
measurements above.

**Revisit when** the timing loops or the empty run change shape.

**Evidence.** The figures in this record come from
`node --import tsx scripts/design/timing/timing-loop-variants.ts` on `timing-loop-variants-order`
and `timing-loop-variants-empty`:

<details>
<summary>Tables for record 12</summary>

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-order-estimates.txt"
  lang="text"
-->

```text
# estimates over repset: ratio over the paired rounds, interval at joint level 1 − 0.05/8
body          runtime  variant           ratio    low      high
square-roots  bun      collection-first  +0.00 %  +0.00 %  +0.00 %
square-roots  bun      empty-first       +0.00 %  +0.00 %  +0.00 %
walk-objects  bun      collection-first  -0.21 %  -0.42 %  -0.00 %
walk-objects  bun      empty-first       +0.20 %  -0.01 %  +0.21 %
square-roots  node     collection-first  +0.00 %  +0.00 %  +0.00 %
square-roots  node     empty-first       +0.00 %  -0.00 %  +0.00 %
walk-objects  node     collection-first  +3.46 %  +2.84 %  +4.05 %
walk-objects  node     empty-first       +3.26 %  +2.46 %  +4.23 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-order-processes.txt"
  lang="text"
-->

```text
# processes: median in ns per call; slow: over 10 % above the body and runtime's fastest
body          runtime  variant           processes  median   slow
square-roots  bun      collection-first  100        1255.86  0
square-roots  bun      empty-first       100        1255.86  0
square-roots  bun      repset            100        1255.86  0
walk-objects  bun      collection-first  100        5041.50  0
walk-objects  bun      empty-first       100        5062.50  0
walk-objects  bun      repset            100        5042.00  0
square-roots  node     collection-first  100        986.11   0
square-roots  node     empty-first       100        986.11   0
square-roots  node     repset            100        986.11   0
walk-objects  node     collection-first  100        3736.00  2
walk-objects  node     empty-first       100        3722.33  5
walk-objects  node     repset            100        3611.00  0
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-order-slow-counts.txt"
  lang="text"
-->

```text
# slow counts against repset: Fisher's p, power at 0.05/8, rounds for 80 % power
body          runtime  variant           slow      repset    p       power  rounds
square-roots  bun      collection-first  0 of 100  0 of 100  1.00    0.000  >200
square-roots  bun      empty-first       0 of 100  0 of 100  1.00    0.000  >200
walk-objects  bun      collection-first  0 of 100  0 of 100  1.00    0.000  >200
walk-objects  bun      empty-first       0 of 100  0 of 100  1.00    0.000  >200
square-roots  node     collection-first  0 of 100  0 of 100  1.00    0.000  >200
square-roots  node     empty-first       0 of 100  0 of 100  1.00    0.000  >200
walk-objects  node     collection-first  2 of 100  0 of 100  0.497   0.000  >200
walk-objects  node     empty-first       5 of 100  0 of 100  0.0594  0.063  >200
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-empty-estimates.txt"
  lang="text"
-->

```text
# estimates over repset: ratio over the paired rounds, interval at joint level 1 − 0.05/4
body          runtime  variant     ratio      low        high
square-roots  bun      after-body  +32.30 %   +25.43 %   +42.06 %
walk-objects  bun      after-body  +34.47 %   +31.14 %   +36.13 %
square-roots  node     after-body  +802.42 %  +798.33 %  +804.84 %
walk-objects  node     after-body  +802.80 %  +799.38 %  +811.53 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-empty-processes.txt"
  lang="text"
-->

```text
# processes: median in ns per call; slow: over 10 % above the body and runtime's fastest
body          runtime  variant     processes  median  slow
square-roots  bun      after-body  12         1.69    12
square-roots  bun      repset      12         1.29    9
walk-objects  bun      after-body  12         1.59    12
walk-objects  bun      repset      12         1.18    0
square-roots  node     after-body  12         3.62    12
square-roots  node     repset      12         0.40    0
walk-objects  node     after-body  12         3.62    12
walk-objects  node     repset      12         0.40    0
```

<!-- /docs -->

</details>

## The per-call lifecycle

### 13. Per-call never batches

For a per-call case, each call gets its own pair of clock reads, and a sample sums those spans.

**Why.** No setup or teardown lands inside a span. Building several states before one pair of clock
reads read 1 to 10 % higher than summed spans, and up to 89 % higher with thousands of states built
ahead. Summed spans stay unbiased in the mean even under a coarse clock.

**Tried instead.** Batching calls over states built ahead of the clock reads.

**Revisit when** per-call bodies under 1 µs become common.

### 14. Per-call warmup and timing run on wall time

A per-call case warms up until 1000 samples and 500 ms of wall time have both passed. A case whose
samples are long stops sooner, once it has run 3000 ms and 16 samples. Its timing budget counts wall
time, every `setup` and `teardown` call included.

**Why.** A per-call body builds a fresh state every call, so a budget in wall time bounds what a
case costs. Against fixed counts, it moved no median and cut the per-call set's time by a fifth to a
quarter.

The 500 ms floor is there because 1000 samples of 200 clock steps can pass in about 10 ms, before an
optimizer has had time to finish. At the default `minTime` of 1000 ms, it changed nothing on the two
bodies measured. `timing-loop-variants.ts` ran 100 rounds on each runtime, lightly loaded, with a
sort of 200 numbers and edits to a 100-entry map. Stopping at 1000 samples moved no body by more
than 0.01 %, by the
[Hodges–Lehmann ratio](contests.md#6-the-effect-a-hodgeslehmann-ratio-with-an-exact-interval) over
the paired rounds, and no interval reached past 0.24 % either way.

At a short `minTime`, the floor makes a run agree with a long one. A copy of the map body ran on Bun
in 14 pairs of processes, with and without the floor, on an M2 Max that was not quiet. At a
`minTime` of 50 ms it read 788 ns without the floor and 862 ns with it, and the reading without it
was the lower in all 14 pairs. At 1000 ms the two read 860 ns and 863 ns. No report set holds those
readings. The floor costs a case at most half a second.

In WebKit, every per-call warmup stops on the 3000 ms limit. A sample there spans 200 clock steps of
20 µs, 4 ms, so 3000 ms held only 363 to 716 samples on the bodies tried. A process takes about 5.5
s for a per-call case, against about 2.4 s for a shared-state one.

**Tried instead.** No floor, which read a Bun body 788 ns instead of 862 ns at a `minTime` of 50 ms.
Fixed counts. A tighter budget, which moved the shortest per-call body by 7 to 8 %.

**Revisit when** per-call bodies far outside 1 to 5 µs become common.

**Evidence.** The floor's figures at a `minTime` of 1000 ms over 100 rounds come from
`node --import tsx scripts/design/timing/timing-loop-variants.ts` on
`timing-loop-variants-per-call-warmup`:

<details>
<summary>Tables for record 14</summary>

`repset` keeps the 500 ms floor, and `samples-only` stops at 1000 samples.

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-per-call-warmup-processes.txt"
  lang="text"
-->

```text
# processes: median in ns per call; slow: over 10 % above the body and runtime's fastest
body          runtime  variant       processes  median    slow
map-edits     bun      repset        100        763.92    0
map-edits     bun      samples-only  100        763.92    0
sort-numbers  bun      repset        100        5771.00   0
sort-numbers  bun      samples-only  100        5771.00   0
map-edits     node     repset        100        1493.00   0
map-edits     node     samples-only  100        1486.33   0
sort-numbers  node     repset        100        11125.00  0
sort-numbers  node     samples-only  100        11125.00  0
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-per-call-warmup-estimates.txt"
  lang="text"
-->

```text
# estimates over repset: ratio over the paired rounds, interval at joint level 1 − 0.05/4
body          runtime  variant       ratio    low      high
map-edits     bun      samples-only  +0.00 %  -0.02 %  +0.22 %
sort-numbers  bun      samples-only  +0.01 %  +0.00 %  +0.18 %
map-edits     node     samples-only  -0.01 %  -0.24 %  +0.23 %
sort-numbers  node     samples-only  -0.00 %  -0.19 %  +0.18 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-per-call-warmup-slow-counts.txt"
  lang="text"
-->

```text
# slow counts against repset: Fisher's p, power at 0.05/4, rounds for 80 % power
body          runtime  variant       slow      repset    p     power  rounds
map-edits     bun      samples-only  0 of 100  0 of 100  1.00  0.000  >200
sort-numbers  bun      samples-only  0 of 100  0 of 100  1.00  0.000  >200
map-edits     node     samples-only  0 of 100  0 of 100  1.00  0.000  >200
sort-numbers  node     samples-only  0 of 100  0 of 100  1.00  0.000  >200
```

<!-- /docs -->

</details>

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

In Chromium and WebKit, repset launches a fresh browser, with one page, for each case, runtime and
repetition, for the same reason. In Chromium, a fresh page server, browser and page took 160 to 181
ms to start.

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

In a browser there is no file descriptor 3. The parent calls `page.evaluate`, which imports the page
entry, runs the request and returns the result as JSON. The page entry catches a module that fails
to load and returns a `load` failure at once, so nothing waits for a load timeout. What the page
logs reaches the parent through Playwright's console events and never mixes with the result.

**Tried instead.** Node's inter-process communication (IPC) channel. It lost a 1 MB result whenever
the child exited before the send called back.

**Revisit when** Node or Bun changes how a child's extra pipes behave at exit, or Playwright changes
how `page.evaluate` returns a value.

### 19. Every child runs with `--expose-gc`

repset starts every child process with `--expose-gc`, and Chromium with the same flag for its V8.
WebKit has no such flag, so there the parent process exposes the collector to the page, as
[record 9](#9-a-forced-collection-before-every-timing-attempt-with-one-state-alive) says. A child
that measures fails when it finds no collector (`exposedGc`, `src/measure/measure.ts:528`). A child
that runs a case once, without timing it, needs none (`runOnce`, `src/answer.ts:154`).

**Why.**
[The collection before timing](#9-a-forced-collection-before-every-timing-attempt-with-one-state-alive)
needs a collector. A child without one fails in phase `child` rather than skip the collection and
read a different heap ([vision principle 8, Diagnose loudly](../../VISION.md#principles)).

**Revisit when** a runtime exposes a collector another way.

### 20. Under Bun, the child loads as few modules as it can

A child process loads only what measuring needs: the measuring code, the `bench` function, the code
that talks to the parent, a few generic helpers and Node built-ins. A benchmark file that imports
`bench` from the package entry also loads the entry itself, which imports only the `bench` function
at run time (`src/index.ts:9`). The code that reads config files stays out of the child.

**Why.** Under Bun, loaded module code moves timed calls even when it never runs, in either
direction. No report set holds that measurement, so its size is on the list of figures
[not yet measured](README.md#not-yet-measured).

**Revisit when** a sweep sizes the effect of an ordinary benchmark file's imports.

### 21. Collections are counted only on Node

On Node, repset counts the `gc` performance entries that fall inside the timing window, and waits
two timer turns for Node to deliver them. It counts young-generation collections, a scavenge or V8's
minor mark-sweep, and full mark-compacts. Incremental-marking steps and weak-callback processing are
parts of a collection, not collections of their own, so it leaves them out
(`src/measure/collections.ts:8-22,94-97`). Under Bun, it counts none.

In Chromium and WebKit, it counts none either, and `time.gc` is `null`.

**Why.** The count tells a body that allocated from one that did not. Bun lists no `gc` entry type,
and a page delivers no `gc` performance entries, so repset starts no observer there and reports no
collections.

**Revisit when** Bun or a browser delivers `gc` entries.

### 22. Top-level `await` is allowed

The child awaits the benchmark file's import, so top-level `await` finishes before cases register.

**Why.** A WebAssembly module's setup needs it. `top-level-await.ts` compared a bench file that
awaits a timer at top level with the same file without it, over 100 rounds on the M2 Max, lightly
loaded. At the joint level of 99.2 %, the waiting file moved no reading by 1 % on five of the six
bodies and runtimes. Node's `each` read −0.23 % to +0.91 %. The 100 µs loop read −0.02 % to +0.00 %
on Node and −0.15 % to +0.32 % on Bun. Bun's `each` and `inlined` read +0.00 %. On Node's `inlined`
the interval ran −0.00 % to +1.69 %, so a shift under 1.69 % is not ruled out there. Of that body's
processes, 16 of 100 waiting ones read slow and 5 of 100 plain ones; the script tests no difference
between those counts. repset does not warn about top-level `await`, and Node's `inlined` keeps the
item on the list of figures [not yet measured](README.md#not-yet-measured).

**Evidence.** The figures in this record come from
`node --import tsx scripts/design/timing/top-level-await.ts` on `top-level-await`:

<details>
<summary>Tables for record 22</summary>

<!-- docs CODE
  src="../../scripts/design/tables/top-level-await-top-level-await-estimates.txt"
  lang="text"
-->

```text
# estimates: waiting over plain, ratio over the paired rounds, interval at the joint level
body          runtime  ratio    low      high     level   p       slower
each          node     +0.22 %  -0.23 %  +0.91 %  99.2 %  0.408   51 of 100
each          bun      +0.00 %  +0.00 %  +0.00 %  99.2 %  0.0796  20 of 100
inlined       node     +0.47 %  -0.00 %  +1.69 %  99.2 %  0.0158  48 of 100
inlined       bun      +0.00 %  +0.00 %  +0.00 %  99.2 %  0.0625  5 of 100
square-roots  node     -0.00 %  -0.02 %  +0.00 %  99.2 %  0.185   42 of 100
square-roots  bun      +0.01 %  -0.15 %  +0.32 %  99.2 %  0.510   44 of 100
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/top-level-await-top-level-await-processes.txt"
  lang="text"
-->

```text
# processes: median in ns per call; slow: over 10 % above the body and runtime's fastest
body          runtime  variant  processes  median     slow
each          node     plain    100        929.10     6
each          node     waiting  100        929.10     7
each          bun      plain    100        904.20     0
each          bun      waiting  100        904.20     0
inlined       node     plain    100        883.30     5
inlined       node     waiting  100        883.40     16
inlined       bun      plain    100        904.20     0
inlined       bun      waiting  100        904.20     0
square-roots  node     plain    100        92584.00   0
square-roots  node     waiting  100        92584.00   0
square-roots  bun      plain    100        148833.00  0
square-roots  bun      waiting  100        148833.00  0
```

<!-- /docs -->

</details>

## The checks that keep the readings honest

### 23. Three timing checks in continuous integration

repset's continuous integration (CI) runs three timing checks: the timing gate, the timing accuracy
check and the memory-timing check.

**Why.** Each answers a different question.

- **The timing gate** asks whether a change moved repset's readings. Through gymrat, it times the
  base revision's repset and the change's on the same runner, alternating their processes. Runner
  noise hits both sides alike, so the gate needs no margin. It fails only when the same metric
  regresses in two compares in a row. It gates 15 time metrics: five on Node, four on Bun, and the
  three calibrated ones in each browser. In Chromium it times the newest milestone whose exact build
  both revisions list. It times WebKit when both revisions run it and pin the same playwright-core,
  which decides the build; otherwise it leaves WebKit out and says so. On unchanged code, no run of
  five 12-run calibrations confirmed a regression.
- **The timing accuracy check** asks whether repset's readings are right at all. It times two 1 µs
  bodies through repset and through a baseline loop at repset's counts, and judges them strictly. A
  shared runner's noise can tip it either way, so CI reports it without failing. Run it alone on a
  quiet machine before a release.
- **The memory-timing check** asks whether measuring memory moves a body's timing. It fails when the
  timing differs significantly, in the same direction, in both rounds. It runs on Node and in
  Chromium, the runtimes that read memory.

In a browser, the gate and the accuracy check time bodies only at a calibrated count. A page's clock
steps by 5 µs in Chromium and 20 µs in WebKit, so at one call per sample a 1 µs body reads a median
of 0 ns. So a one-call metric could never move. The first two calibrations that timed Chromium drew
six CPU models. A Chromium metric's median detectable change was 0.6 to 6.0 % per CPU, and the worst
single compare could detect 9.0 %. One first compare read a false regression on Chromium's
`inlined8`; the second compare cleared it.

Two more calibrations timed WebKit as well, on six CPU models. A WebKit metric's median detectable
change was 0.6 to 2.7 % per CPU on five of them. On the sixth, an Intel Xeon 6973P-C that one run
drew, it was 0.7 to 8.3 %, and 8.3 % was the worst single compare. One first compare read a false
regression on WebKit's `inlined`, of 0.7 %, and on Chromium's, of 4.3 %; the second compare cleared
both.

One run of the first of these two gave no verdict, because a WebKit page never loaded. The headers
that isolate the page make WebKit move it to another process. When that move comes before the first
process has reported its request, WebKit can cancel the load and start no other. The page server now
sends the page only once that request is reported. Ten Linux containers ran side by side, five with
that wait and five without. Without it, the move came first on 21 of 10 657 pages, and 5 of those
never loaded. With it, the move came first on none of 10 710. All 12 runs of the second calibration,
with the wait, passed at their first compare.

The gate times no `inlined8` on Bun. In 2 runs of the first calibration that timed Chromium, once on
the head build and once on the base, repset's optimized-away check failed Bun's `inlined8`. It read
7.2 to 7.6 ns per call against an empty body of 6.0 to 8.3 ns on an AMD EPYC 9V45. A failed case
leaves the gate with no verdict, so the required job went red on unchanged code. On Bun nothing
separates so short a body from the empty one (record 11). The gate leaves it out there and keeps it
on Node and in the browsers.

In Chromium, the accuracy check's first run on CI, on an AMD EPYC 7763, passed `each` and failed
`inlined`. On `each`, repset read 2.65 % above the baseline loop, with p = 0.15. On `inlined`, it
read 11.9 % below the baseline in the first round (p = 0.0005). It read 11.0 % below in the
confirmation round (p = 0.0015): about 1970 ns against about 2210 to 2235 ns. The memory-timing
check passed all four bodies in Chromium on the same run.

That gap came from the baseline loop, not from repset. The baseline then ran both its loops in one
call. V8 compiled that call's timed loop through Maglev's on-stack replacement (OSR) and inlined the
body into it. In a standalone page, disabling either Maglev inlining or Maglev OSR brought the
baseline to repset's reading. repset times each sample through one call of its sample function,
which runs its loop in Turbofan code. In a page, the baseline now does the same through a sample
function of its own, called once per sample. Under Node and Bun the baseline keeps both loops
inline.

On the M2 Max, in Chromium 160 (160.0.8195.19, from playwright-core 1.66.0), six rounds rotated
three readings of `inlined` at repset's counts, at one-minute loads of 1.6 to 1.8. repset read 1145
to 1155 ns. The baseline with both loops in one call read 1485 to 1495 ns, and the per-sample
baseline 1145 to 1156 ns. With the per-sample baseline, the accuracy check passed all 10 scenarios
on the M2 Max, at one-minute loads of 2.6 to 4.9. On Chromium's `inlined`, repset read 1148.2 ns
against the baseline's 1147.5 ns, with p = 0.46.

In WebKit, a collection answers later than it is asked for, and the body of a case cannot wait for
it. So WebKit's baseline is no case. The page's module warms the body, waits for the collection to
answer, and times the samples while the page loads, through a sample function called once per
sample. On the M2 Max, in WebKit 27.2, the accuracy check passed both WebKit bodies. It did so in a
run of all 12 scenarios that passed, at a one-minute load of 2.5 before it and 1.9 after. On `each`,
repset read 892.2 ns against the baseline's 893.1 ns, with p = 0.13. On `inlined`, both read 892.5
ns, with p = 0.92.

**Tried instead.**

- A baseline loop at its own counts. It read 31 to 37 ns off until it took repset's counts.
- A fixed tolerance on Node's accuracy check, ruled out without a trial. On Node, a fifth of
  processes on a 1 µs body run up to 1.7 times slow in a plain loop too, so a fixed tolerance would
  fail identical code.
- A margin on the accuracy check in CI. It followed whichever runner the job drew. The gate replaced
  it.

**Revisit when** Node, Bun or playwright-core is bumped, the gated bodies, scenarios or sample count
change, or the gate fails a change that cannot affect timing: rerun the gate's calibration workflow.
Run the accuracy check again when a Node or Bun bump changes how its engine compiles the two loop
shapes: when the baseline's inline loops and a per-sample function read apart there, give that
runtime's baseline the per-sample shape too.

## The browser page

### 24. A page loads each module unbundled

In a browser, repset's page server sends the benchmark file and each module it imports as they are,
one file per module. It strips TypeScript types with `node:module`'s `stripTypeScriptTypes`, finds
the imports with `es-module-lexer`, and resolves them with `import-meta-resolve` under the
`browser`, `import` and `default` conditions (`src/browser/page-server.ts`). A module it cannot
serve that way, such as CommonJS or a `node:` built-in, fails the case in phase `load`, naming the
file.

The server cannot resolve a dynamic import whose specifier the code computes, as `import(name)`
does, before the page runs it. So it wraps that specifier in a small function, which the page calls
each time the import runs (`src/browser/dynamic-imports.ts`). The function passes three kinds of
specifier on as they are: a relative path, a URL the browser loads itself, and a path the server
gave, such as the `pathname` of a module's URL. It asks the server to resolve any other string or
`URL`, once for each specifier in each importing module. The request is synchronous, so the import
also works in a function that is not `async`. A computed import never lets the page read another
directory.

The two browsers differ in one import: WebKit refuses a CSS file, whatever the import's attributes.
Its error names neither the file nor the module that imported it. So the page server refuses the CSS
file itself in WebKit, with a message that names both.

**Why.** The page then runs the code the file holds, as Node does. A bundler rewrites it: esbuild's
`keepNames` wraps every named function, which slows bodies that create functions, as tsx's does on
Node. repset's page server follows the one in pmndrs/labs (0.14.0, `src/browser-server.ts`). The
labs server bundled with esbuild first, then dropped it for that reason in its pull request #49.
Served unbundled, the page read values in line with Node's. A binary search read 10.2 to 10.4 ns per
call against 10.8 ns on Node. A loop that concatenates strings read 2549 to 2630 ns against 2552 ns.

The wrapper adds work to every run of a computed import. In ten alternating pairs, a body that runs
one computed relative import, of a module already loaded, read a median of 3142 ns without the
wrapper and 3160 ns with it in Chromium, and 3089 ns and 3142 ns in WebKit. The median gap within a
pair was 13 ns in Chromium and 49 ns in WebKit. Single pairs differed by -79 to 71 ns in Chromium
and by -86 to 134 ns in WebKit, so these runs put the cost under about 5 % of such an import without
resolving it further. A body with no computed import runs the code the file holds.

**Tried instead.** Bundling with esbuild, ruled out without a trial of repset's own, on the
pmndrs/labs measurement.

**Revisit when** benchmark files need CommonJS packages, or Node's type stripping changes what it
accepts.

## What this means for a reading

- **On Node, `p99`, the 99th-percentile sample, includes a body's slow first samples.** Some bodies
  run up to 1.8 times slower for their first 1024 samples. The median ignores them, but dropping
  them lowered `p99` by up to 18 %. Those figures predate the
  [loop warmup](#5-a-shared-state-case-warms-up-for-at-least-250-ms-and-16-samples), which now runs
  some of those samples before timing starts. repset keeps the rest because no fixed cut fits every
  body.
- **An allocating body's mean can depend on its process's history.** A process can time a case twice
  (see [timing again](#6-a-timing-attempt-that-falls-short-is-timed-again)). What a second attempt
  does to an allocating body's mean is [not yet measured](README.md#not-yet-measured). Compare
  allocating bodies by their medians, or compare means only at the same `timingAttemptCount`.
- **On Node, a body that walks thousands of objects depends on what its process ran first.** One
  such body read 8 % higher after its process loaded more modules, in repset and a plain loop alike.
  Compare such readings only with the same repset version on the same runtime.
- **Under Bun, a benchmark file's imports can move its readings** (see
  [module loading](#20-under-bun-the-child-loads-as-few-modules-as-it-can)). Keep benchmark files to
  the imports their cases need.
