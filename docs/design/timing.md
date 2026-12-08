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

### 3. The clock step is probed once, when timing starts

Each measuring process probes the clock step once, when timing starts: after the benchmark file's
import and before warmup (`src/measure/measure.ts:228`). It reads the clock through a discarded pass
of 2000 changes, then takes the smallest change across a second pass. The rules on a sample's length
are multiples of that clock step.

**Why.** repset never assumes a clock. No report set holds the probe's readings, so how often it
reads the true clock step is on the list of figures [not yet measured](README.md#not-yet-measured).

**Tried instead.** Probing again when the result looks too coarse. A clock step read too coarse
raises only the calls per sample, so each sample spans more true clock steps than the rule asks.

**Revisit when** the probe changes, or a report set records the clock step each process reads.

### 4. A sample spans at least 200 clock steps

repset grows the calls per sample until one sample spans at least 200 clock steps, counted to the
nearest whole step.

**Why.** At 200 clock steps, one clock step is at most 0.5 % of a sample.
[gymrat](https://github.com/jeffzi/gymrat) is the comparison tool repset's timing gate runs on. It
flags a reading under 200 clock steps as quantized, and 0.5 % is the floor of its noise band. For a
shared-state case at a calibrated count, the rule holds for the median sample of a kept attempt (see
[timing again](#6-a-timing-attempt-that-falls-short-is-timed-again)). repset rounds a span to the
nearest whole clock step before it compares (`resolutionsIn`, `src/measure/sampler.ts:162-164`), so
a median of 199.6 steps counts as 200. A per-call case at a calibrated count reaches the rule only
through warmup, and repset never checks it again. A fixed count runs as the user set it, so its
samples span 200 clock steps only when the count is large enough.

The A/A sets show where calibration lands. In `aa-m2-light-1`, on the lightly loaded M2 Max, the
median process's median sample spanned 204.3 to 354.7 clock steps, for every body that ran more than
one call per sample. On the runner, in `aa-runner`, it spanned 205.3 to 432.1. There one process of
Bun's 50 ns body read 199.6 steps, which rounds to 200. Bun's per-call body read as low as 143.7:
warmup settled its count, and nothing checked it again.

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
count by 100 and tries again (`calibratedCount`, `src/measure/sampler.ts:190-204`). The next sample
that reads a clock change scales the count straight to 200 steps, rounded up, and a count never
shrinks. `timing-loop-variants.ts` ran the factors 10, 100 and 1000 on two bodies sized for Node's
clock step, 12 rounds each. On Node, they took 0.065 and 0.360 clock steps per call; on Bun, 0.367
and 1.121, so Bun ran no body far under one step. In no process did warmup read a sample with no
clock change, so the factor never acted, and the settled calls per sample matched across factors.
The factor of 100 stays on the list of figures [not yet measured](README.md#not-yet-measured).

**Tried instead.** 100 clock steps, the rule in use before repset. On the sweep's 50 ns case, a
sample of about 100 steps read up to 0.93 % above one of about 800, past the 0.5 % floor of gymrat's
noise band.

The figures in this record come from `uv run scripts/design/timing/calibration.py` on
`aa-m2-light-1` and `aa-runner`, `node --import tsx scripts/design/contests/count.ts` on the
`count-sweep-*` sets, and `node --import tsx scripts/design/timing/timing-loop-variants.ts` on
`timing-loop-variants-growth`. The [reports README](../../scripts/design/reports/README.md) lists
each set's machine, commit and load.

Calibration, lightly loaded and on the runner:

<!-- docs CODE
  src="../../scripts/design/tables/calibration-aa-m2-light-1-calibration.txt"
  lang="text"
-->

```text
Calibration: calls per sample, median sample's span in clock steps, warmup, timing
runtime  body               n    calls  span   lowest  warmup    max     ms    count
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
runtime  body               n    calls  span   lowest  warmup    max     ms    count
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
# start 2026-12-06T08:05:52.275Z: repset 704a247, tree clean, dist current
# arguments: --runtime node --case shared-state-50ns --counts 22,43,86,172,344,688 --rounds 12
#   --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# round 1, try 1: quiet at 1.62, start load 1.62, end load 1.52
# round 2, try 1: quiet at 1.52, start load 1.52, end load 1.48
# round 3, try 1: quiet at 1.48, start load 1.48, end load 1.64
# round 4, try 1: quiet at 1.64, start load 1.64, end load 1.63
# round 5, try 1: quiet at 1.63, start load 1.63, end load 1.53
# round 6, try 1: quiet at 1.53, start load 1.53, end load 1.52
# round 7, try 1: quiet at 1.52, start load 1.52, end load 1.52
# round 8, try 1: quiet at 1.52, start load 1.52, end load 1.51
# round 9, try 1: quiet at 1.51, start load 1.51, end load 1.43
# round 10, try 1: quiet at 1.43, start load 1.43, end load 1.69
# round 11, try 1: quiet at 1.69, start load 1.69, end load 1.58
# round 12, try 1: quiet at 1.58, start load 1.58, end load 1.56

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
# start 2026-12-06T08:05:52.275Z: repset 704a247, tree clean, dist current
# arguments: --runtime node --case shared-state-50ns --counts 22,43,86,172,344,688 --rounds 12
#   --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# round 1, try 1: quiet at 1.62, start load 1.62, end load 1.52
# round 2, try 1: quiet at 1.52, start load 1.52, end load 1.48
# round 3, try 1: quiet at 1.48, start load 1.48, end load 1.64
# round 4, try 1: quiet at 1.64, start load 1.64, end load 1.63
# round 5, try 1: quiet at 1.63, start load 1.63, end load 1.53
# round 6, try 1: quiet at 1.53, start load 1.53, end load 1.52
# round 7, try 1: quiet at 1.52, start load 1.52, end load 1.52
# round 8, try 1: quiet at 1.52, start load 1.52, end load 1.51
# round 9, try 1: quiet at 1.51, start load 1.51, end load 1.43
# round 10, try 1: quiet at 1.43, start load 1.43, end load 1.69
# round 11, try 1: quiet at 1.69, start load 1.69, end load 1.58
# round 12, try 1: quiet at 1.58, start load 1.58, end load 1.56

# each count over 688: Hodges–Lehmann ratio, exact interval, signed-rank p
count  ratio to 688      low     high   level         p
   22       +4.44 %  +4.37 %  +4.50 %  99.0 %  0.000488
   43       +0.93 %  +0.86 %  +0.99 %  99.0 %  0.000488
   86       +0.93 %  +0.86 %  +0.99 %  99.0 %  0.000488
  172       +0.43 %  +0.19 %  +0.49 %  99.0 %  0.000977
  344       +0.19 %  +0.12 %  +0.31 %  99.0 %  0.000488
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-sweep-bun-shared-state-50ns-counts.txt"
  lang="text"
-->

```text
# start 2026-12-06T08:10:02.906Z: repset 704a247, tree clean, dist current
# arguments: --runtime bun --case shared-state-50ns --counts 9,18,37,73,146,292 --rounds 12
#   --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# round 1, try 1: quiet at 1.75, start load 1.75, end load 1.64
# round 2, try 1: quiet at 1.64, start load 1.64, end load 1.54
# round 3, try 1: quiet at 1.54, start load 1.54, end load 1.62
# round 4, try 1: quiet at 1.62, start load 1.62, end load 1.60
# round 5, try 1: quiet at 1.60, start load 1.60, end load 1.59
# round 6, try 1: quiet at 1.59, start load 1.59, end load 1.50
# round 7, try 1: quiet at 1.50, start load 1.50, end load 1.50
# round 8, try 1: quiet at 1.50, start load 1.50, end load 1.57
# round 9, try 1: quiet at 1.57, start load 1.57, end load 1.64
# round 10, try 1: quiet at 1.64, start load 1.64, end load 1.70
# round 11, try 1: quiet at 1.70, start load 1.70, end load 1.81
# round 12, try 1: quiet at 1.81, start load 1.81, end load 1.68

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
# start 2026-12-06T08:10:02.906Z: repset 704a247, tree clean, dist current
# arguments: --runtime bun --case shared-state-50ns --counts 9,18,37,73,146,292 --rounds 12
#   --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# round 1, try 1: quiet at 1.75, start load 1.75, end load 1.64
# round 2, try 1: quiet at 1.64, start load 1.64, end load 1.54
# round 3, try 1: quiet at 1.54, start load 1.54, end load 1.62
# round 4, try 1: quiet at 1.62, start load 1.62, end load 1.60
# round 5, try 1: quiet at 1.60, start load 1.60, end load 1.59
# round 6, try 1: quiet at 1.59, start load 1.59, end load 1.50
# round 7, try 1: quiet at 1.50, start load 1.50, end load 1.50
# round 8, try 1: quiet at 1.50, start load 1.50, end load 1.57
# round 9, try 1: quiet at 1.57, start load 1.57, end load 1.64
# round 10, try 1: quiet at 1.64, start load 1.64, end load 1.70
# round 11, try 1: quiet at 1.70, start load 1.70, end load 1.81
# round 12, try 1: quiet at 1.81, start load 1.81, end load 1.68

# each count over 292: Hodges–Lehmann ratio, exact interval, signed-rank p
count  ratio to 292      low      high   level         p
    9       +4.24 %  +2.25 %   +4.24 %  99.0 %  0.000488
   18       +1.28 %  +0.29 %   +2.27 %  99.0 %  0.000488
   37       +0.49 %  +0.42 %  +10.25 %  99.0 %  0.000488
   73       +0.37 %  +0.31 %   +0.37 %  99.0 %  0.000488
  146       +0.12 %  +0.00 %   +0.12 %  99.0 %   0.00146
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-sweep-node-shared-state-1us-counts.txt"
  lang="text"
-->

```text
# start 2026-12-06T08:07:57.598Z: repset 704a247, tree clean, dist current
# arguments: --runtime node --case shared-state-1us --counts 1,2,5,9,18,36 --rounds 12 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# round 1, try 1: quiet at 1.56, start load 1.56, end load 1.55
# round 2, try 1: quiet at 1.55, start load 1.55, end load 1.57
# round 3, try 1: quiet at 1.57, start load 1.57, end load 1.72
# round 4, try 1: quiet at 1.72, start load 1.72, end load 1.85
# round 5, try 1: quiet at 1.85, start load 1.85, end load 1.80
# round 6, try 1: quiet at 1.80, start load 1.80, end load 1.76
# round 7, try 1: quiet at 1.76, start load 1.76, end load 1.94
# round 8, try 1: quiet at 1.94, start load 1.94, end load 1.80
# round 9, try 1: quiet at 1.80, start load 1.80, end load 1.67
# round 10, try 1: quiet at 1.67, start load 1.67, end load 1.73
# round 11, try 1: quiet at 1.73, start load 1.73, end load 1.62
# round 12, try 1: quiet at 1.62, start load 1.62, end load 1.75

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
# start 2026-12-06T08:07:57.598Z: repset 704a247, tree clean, dist current
# arguments: --runtime node --case shared-state-1us --counts 1,2,5,9,18,36 --rounds 12 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# round 1, try 1: quiet at 1.56, start load 1.56, end load 1.55
# round 2, try 1: quiet at 1.55, start load 1.55, end load 1.57
# round 3, try 1: quiet at 1.57, start load 1.57, end load 1.72
# round 4, try 1: quiet at 1.72, start load 1.72, end load 1.85
# round 5, try 1: quiet at 1.85, start load 1.85, end load 1.80
# round 6, try 1: quiet at 1.80, start load 1.80, end load 1.76
# round 7, try 1: quiet at 1.76, start load 1.76, end load 1.94
# round 8, try 1: quiet at 1.94, start load 1.94, end load 1.80
# round 9, try 1: quiet at 1.80, start load 1.80, end load 1.67
# round 10, try 1: quiet at 1.67, start load 1.67, end load 1.73
# round 11, try 1: quiet at 1.73, start load 1.73, end load 1.62
# round 12, try 1: quiet at 1.62, start load 1.62, end load 1.75

# each count over 36: Hodges–Lehmann ratio, exact interval, signed-rank p
count  ratio to 36      low     high   level         p
    1      +0.26 %  +0.08 %  +2.43 %  99.0 %  0.000488
    2      +0.14 %  +0.08 %  +0.26 %  99.0 %  0.000488
    5      +0.16 %  +0.07 %  +0.56 %  99.0 %  0.000488
    9      +0.12 %  +0.06 %  +0.24 %  99.0 %   0.00244
   18      +0.06 %  -0.12 %  +0.24 %  99.0 %     0.146
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-sweep-bun-shared-state-1us-counts.txt"
  lang="text"
-->

```text
# start 2026-12-06T08:11:58.490Z: repset 704a247, tree clean, dist current
# arguments: --runtime bun --case shared-state-1us --counts 1,2,4,7,14,28 --rounds 12 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# round 1, try 1: quiet at 1.68, start load 1.68, end load 1.58
# round 2, try 1: quiet at 1.58, start load 1.58, end load 1.64
# round 3, try 1: quiet at 1.64, start load 1.64, end load 1.78
# round 4, try 1: quiet at 1.78, start load 1.78, end load 2.12
# round 5, try 1: quiet at 1.70, start load 1.70, end load 1.59
# round 6, try 1: quiet at 1.59, start load 1.59, end load 1.50
# round 7, try 1: quiet at 1.50, start load 1.50, end load 1.42
# round 8, try 1: quiet at 1.42, start load 1.42, end load 1.51
# round 9, try 1: quiet at 1.51, start load 1.51, end load 1.43
# round 10, try 1: quiet at 1.43, start load 1.43, end load 1.52
# round 11, try 1: quiet at 1.52, start load 1.52, end load 1.56
# round 12, try 1: quiet at 1.56, start load 1.56, end load 1.54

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
# start 2026-12-06T08:11:58.490Z: repset 704a247, tree clean, dist current
# arguments: --runtime bun --case shared-state-1us --counts 1,2,4,7,14,28 --rounds 12 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# round 1, try 1: quiet at 1.68, start load 1.68, end load 1.58
# round 2, try 1: quiet at 1.58, start load 1.58, end load 1.64
# round 3, try 1: quiet at 1.64, start load 1.64, end load 1.78
# round 4, try 1: quiet at 1.78, start load 1.78, end load 2.12
# round 5, try 1: quiet at 1.70, start load 1.70, end load 1.59
# round 6, try 1: quiet at 1.59, start load 1.59, end load 1.50
# round 7, try 1: quiet at 1.50, start load 1.50, end load 1.42
# round 8, try 1: quiet at 1.42, start load 1.42, end load 1.51
# round 9, try 1: quiet at 1.51, start load 1.51, end load 1.43
# round 10, try 1: quiet at 1.43, start load 1.43, end load 1.52
# round 11, try 1: quiet at 1.52, start load 1.52, end load 1.56
# round 12, try 1: quiet at 1.56, start load 1.56, end load 1.54

# each count over 28: Hodges–Lehmann ratio, exact interval, signed-rank p
count  ratio to 28      low     high   level         p
    1      +0.00 %  +0.00 %  +1.40 %  99.0 %    0.0151
    2      +0.00 %  +0.00 %  +0.82 %  99.0 %  0.000488
    4      +0.00 %  -1.26 %  +1.40 %  99.0 %    0.0781
    7      +0.00 %  +0.00 %  +1.40 %  99.0 %  0.000488
   14      +0.00 %  +0.00 %  +0.18 %  99.0 %  0.000488
```

<!-- /docs -->

The growth factor:

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-growth-steps.txt"
  lang="text"
-->

```text
# start 2026-12-06T08:19:16.649Z: repset 704a247, tree clean, dist current
# arguments: --measure growth --rounds 12 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# measure growth: variants 10, 100, 1000
# runtimes node,bun: bodies under-step, part-step
# bench scripts/design/timing/timing-loop-variants.bench.ts
# round 1, try 1: quiet at 1.58, start load 1.58, end load 1.68
# round 2, try 1: quiet at 1.68, start load 1.68, end load 1.83
# round 3, try 1: quiet at 1.83, start load 1.83, end load 1.95
# round 4, try 1: quiet at 1.95, start load 1.95, end load 1.73
# round 5, try 1: quiet at 1.73, start load 1.73, end load 2.03
# round 6, try 1: quiet at 1.73, start load 1.73, end load 1.65
# round 7, try 1: quiet at 1.65, start load 1.65, end load 1.75
# round 8, try 1: quiet at 1.75, start load 1.75, end load 1.58
# round 9, try 1: quiet at 1.58, start load 1.58, end load 1.98
# round 10, try 1: quiet at 1.98, start load 1.98, end load 1.92
# round 11, try 1: quiet at 1.92, start load 1.92, end load 1.78
# round 12, try 1: quiet at 1.78, start load 1.78, end load 1.68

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
# start 2026-12-06T08:19:16.649Z: repset 704a247, tree clean, dist current
# arguments: --measure growth --rounds 12 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# measure growth: variants 10, 100, 1000
# runtimes node,bun: bodies under-step, part-step
# bench scripts/design/timing/timing-loop-variants.bench.ts
# round 1, try 1: quiet at 1.58, start load 1.58, end load 1.68
# round 2, try 1: quiet at 1.68, start load 1.68, end load 1.83
# round 3, try 1: quiet at 1.83, start load 1.83, end load 1.95
# round 4, try 1: quiet at 1.95, start load 1.95, end load 1.73
# round 5, try 1: quiet at 1.73, start load 1.73, end load 2.03
# round 6, try 1: quiet at 1.73, start load 1.73, end load 1.65
# round 7, try 1: quiet at 1.65, start load 1.65, end load 1.75
# round 8, try 1: quiet at 1.75, start load 1.75, end load 1.58
# round 9, try 1: quiet at 1.58, start load 1.58, end load 1.98
# round 10, try 1: quiet at 1.98, start load 1.98, end load 1.92
# round 11, try 1: quiet at 1.92, start load 1.92, end load 1.78
# round 12, try 1: quiet at 1.78, start load 1.78, end load 1.68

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
clock steps during timing. repset checks each attempt after it ends, outside the timing loop. An
attempt whose median sample spans under 200 clock steps is discarded. So is one that filled its
buffer before both `minTime` and `minSampleCount` had passed; an attempt that fills it later is kept
(`isKept`, `src/measure/sampler.ts:443-451`). The count grows from that attempt's shortest sample,
and repset collects and times again. A third short attempt fails the case in phase `calibration`. So
does a count that would pass a cap set by the shortest body repset can time, 0.1 ns per call.

A second attempt adds one more attempt's time to the process. What it does to the median, and to the
mean of a body that allocates, is on the list of figures
[not yet measured](README.md#not-yet-measured).

In the A/A sets, every Node process of `aa-each` and `aa-inlined` discarded its first attempt in
`aa-m2-light-1`: 200 of 200 each. On the runner, 185 and 187 of 200 did. Elsewhere few did: on the
runner, 10 of 200 in Bun's 50 ns body, 2 in Bun's `aa-each` and 1 in Node's 50 ns body, and none in
the other bodies of either set.

The figures in this record come from `node --import tsx scripts/design/contests/analyze-aa.ts` on
`aa-m2-light-1` and `aa-runner`, its `timer` table's `retried` column:

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-light-1-timer.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 1949697419, joint level 1 − 0.05/14
# report 1: failed results 0

# timer
report  cell                    a median    equal  distinct  resolution  floor    gap      retried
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
# report 1, aa-01.json.gz: seed 2127748179, joint level 1 − 0.05/14
# report 1: failed results 2
# report 1: bun aa-allocating: a contender failed

# timer
report  cell                    a median    equal  distinct  resolution  floor    gap      retried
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

The sink does not save a small pure body whose state never changes. In the
[decision set](#11-a-body-under-142-or-151-times-the-empty-body-fails), Node reduced the pure body
(`roots-4-unused`) to the empty loop in every process on the M2 Max lightly loaded and on the
runner, and in 251 of 310 under 16 busy workers on the M2 Max. Bun did so in 2 of 310 on the M2 Max
lightly loaded and in 14 of 310 on the runner, and not at all under load. A process that reads like
the empty loop fails the empty-body check.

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
generation, spread over many pages. A minor collection first compacts the state, so the full one
moves it as a block. The timing accuracy check's baseline loop collects the same way.

Measured, the order made no difference. `timing-loop-variants.ts` ran 100 rounds on Node, lightly
loaded, each with one process per variant. A body that walks a few thousand objects built in `setup`
read +0.00 % after a full collection alone against repset's minor then full, with an interval of
−0.19 % to +0.38 %. The 1 µs square-root loop read +0.00 %, −0.00 % to +0.00 %. No process of either
variant read slow: 0 of 100 each. The minor collection stays because it costs nothing measured and
keeps repset collecting as the baseline loop does.

**Tried instead.** A full collection alone, as v0.1.0 and v0.2.0 did: the measurement above.

The figures in this record come from
`node --import tsx scripts/design/timing/timing-loop-variants.ts` on
`timing-loop-variants-collection`:

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-collection-estimates.txt"
  lang="text"
-->

```text
# start 2026-12-06T09:41:35.237Z: repset 704a247, tree clean, dist current
# arguments: --measure collection --rounds 100 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# measure collection: variants repset, full-only
# runtimes node: bodies walk-objects, square-roots
# bench scripts/design/timing/timing-loop-variants.bench.ts
# round 1, try 1: quiet at 1.54, start load 1.54, end load 1.49
# round 2, try 1: quiet at 1.49, start load 1.49, end load 1.61
# round 3, try 1: quiet at 1.61, start load 1.61, end load 1.57
# round 4, try 1: quiet at 1.57, start load 1.57, end load 1.76
# round 5, try 1: quiet at 1.76, start load 1.76, end load 1.86
# round 6, try 1: quiet at 1.86, start load 1.86, end load 1.87
# round 7, try 1: quiet at 1.87, start load 1.87, end load 2.04
# round 8, try 1: quiet at 1.93, start load 1.93, end load 1.93
# round 9, try 1: quiet at 1.93, start load 1.93, end load 1.79
# round 10, try 1: quiet at 1.79, start load 1.79, end load 1.73
# round 11, try 1: quiet at 1.73, start load 1.73, end load 1.67
# round 12, try 1: quiet at 1.67, start load 1.67, end load 1.85
# round 13, try 1: quiet at 1.85, start load 1.85, end load 1.79
# round 14, try 1: quiet at 1.79, start load 1.79, end load 1.72
# round 15, try 1: quiet at 1.72, start load 1.72, end load 1.66
# round 16, try 1: quiet at 1.66, start load 1.66, end load 1.69
# round 17, try 1: quiet at 1.69, start load 1.69, end load 1.64
# round 18, try 1: quiet at 1.64, start load 1.64, end load 1.82
# round 19, try 1: quiet at 1.82, start load 1.82, end load 1.76
# round 20, try 1: quiet at 1.76, start load 1.76, end load 1.70
# round 21, try 1: quiet at 1.70, start load 1.70, end load 1.88
# round 22, try 1: quiet at 1.88, start load 1.88, end load 2.05
# round 23, try 1: quiet at 1.99, start load 1.99, end load 1.99
# round 24, try 1: quiet at 1.99, start load 1.99, end load 4.35
# round 24, try 2: quiet at 1.98, start load 1.98, end load 2.22
# round 25, try 1: quiet at 1.67, start load 1.67, end load 1.64
# round 26, try 1: quiet at 1.64, start load 1.64, end load 1.99
# round 27, try 1: quiet at 1.99, start load 1.99, end load 1.91
# round 28, try 1: quiet at 1.91, start load 1.91, end load 4.48
# round 28, try 2: quiet at 1.87, start load 1.87, end load 2.04
# round 29, try 1: quiet at 1.69, start load 1.69, end load 1.71
# round 30, try 1: quiet at 1.71, start load 1.71, end load 1.81
# round 31, try 1: quiet at 1.81, start load 1.81, end load 1.75
# round 32, try 1: quiet at 1.75, start load 1.75, end load 1.69
# round 33, try 1: quiet at 1.69, start load 1.69, end load 1.71
# round 34, try 1: quiet at 1.71, start load 1.71, end load 1.82
# round 35, try 1: quiet at 1.82, start load 1.82, end load 1.99
# round 36, try 1: quiet at 1.99, start load 1.99, end load 2.15
# round 37, try 1: quiet at 1.66, start load 1.66, end load 1.84
# round 38, try 1: quiet at 1.84, start load 1.84, end load 1.94
# round 39, try 1: quiet at 1.94, start load 1.94, end load 2.18
# round 40, try 1: quiet at 1.98, start load 1.98, end load 1.90
# round 41, try 1: quiet at 1.90, start load 1.90, end load 1.83
# round 42, try 1: quiet at 1.83, start load 1.83, end load 1.76
# round 43, try 1: quiet at 1.76, start load 1.76, end load 1.78
# round 44, try 1: quiet at 1.78, start load 1.78, end load 1.72
# round 45, try 1: quiet at 1.72, start load 1.72, end load 1.74
# round 46, try 1: quiet at 1.74, start load 1.74, end load 1.76
# round 47, try 1: quiet at 1.76, start load 1.76, end load 2.02
# round 48, try 1: quiet at 1.76, start load 1.76, end load 1.86
# round 49, try 1: quiet at 1.86, start load 1.86, end load 1.87
# round 50, try 1: quiet at 1.87, start load 1.87, end load 1.80
# round 51, try 1: quiet at 1.80, start load 1.80, end load 1.90
# round 52, try 1: quiet at 1.90, start load 1.90, end load 1.82
# round 53, try 1: quiet at 1.82, start load 1.82, end load 1.76
# round 54, try 1: quiet at 1.76, start load 1.76, end load 1.64
# round 55, try 1: quiet at 1.64, start load 1.64, end load 1.59
# round 56, try 1: quiet at 1.59, start load 1.59, end load 1.54
# round 57, try 1: quiet at 1.54, start load 1.54, end load 1.50
# round 58, try 1: quiet at 1.50, start load 1.50, end load 1.46
# round 59, try 1: quiet at 1.46, start load 1.46, end load 1.42
# round 60, try 1: quiet at 1.42, start load 1.42, end load 1.63
# round 61, try 1: quiet at 1.63, start load 1.63, end load 1.66
# round 62, try 1: quiet at 1.66, start load 1.66, end load 1.68
# round 63, try 1: quiet at 1.68, start load 1.68, end load 1.79
# round 64, try 1: quiet at 1.79, start load 1.79, end load 1.89
# round 65, try 1: quiet at 1.89, start load 1.89, end load 1.89
# round 66, try 1: quiet at 1.89, start load 1.89, end load 1.82
# round 67, try 1: quiet at 1.82, start load 1.82, end load 1.76
# round 68, try 1: quiet at 1.76, start load 1.76, end load 1.87
# round 69, try 1: quiet at 1.87, start load 1.87, end load 1.80
# round 70, try 1: quiet at 1.80, start load 1.80, end load 1.97
# round 71, try 1: quiet at 1.97, start load 1.97, end load 2.06
# round 72, try 1: quiet at 1.65, start load 1.65, end load 1.60
# round 73, try 1: quiet at 1.60, start load 1.60, end load 1.87
# round 74, try 1: quiet at 1.87, start load 1.87, end load 1.80
# round 75, try 1: quiet at 1.80, start load 1.80, end load 1.89
# round 76, try 1: quiet at 1.89, start load 1.89, end load 1.82
# round 77, try 1: quiet at 1.82, start load 1.82, end load 1.76
# round 78, try 1: quiet at 1.76, start load 1.76, end load 1.78
# round 79, try 1: quiet at 1.78, start load 1.78, end load 1.95
# round 80, try 1: quiet at 1.95, start load 1.95, end load 2.04
# round 81, try 1: quiet at 1.70, start load 1.70, end load 1.64
# round 82, try 1: quiet at 1.64, start load 1.64, end load 1.77
# round 83, try 1: quiet at 1.77, start load 1.77, end load 1.79
# round 84, try 1: quiet at 1.79, start load 1.79, end load 1.81
# round 85, try 1: quiet at 1.81, start load 1.81, end load 1.74
# round 86, try 1: quiet at 1.74, start load 1.74, end load 1.68
# round 87, try 1: quiet at 1.68, start load 1.68, end load 1.87
# round 88, try 1: quiet at 1.87, start load 1.87, end load 1.96
# round 89, try 1: quiet at 1.96, start load 1.96, end load 1.96
# round 90, try 1: quiet at 1.96, start load 1.96, end load 1.96
# round 91, try 1: quiet at 1.96, start load 1.96, end load 1.89
# round 92, try 1: quiet at 1.89, start load 1.89, end load 2.14
# round 93, try 1: quiet at 1.85, start load 1.85, end load 2.03
# round 94, try 1: quiet at 1.71, start load 1.71, end load 1.65
# round 95, try 1: quiet at 1.65, start load 1.65, end load 1.68
# round 96, try 1: quiet at 1.68, start load 1.68, end load 1.70
# round 97, try 1: quiet at 1.70, start load 1.70, end load 1.67
# round 98, try 1: quiet at 1.67, start load 1.67, end load 1.61
# round 99, try 1: quiet at 1.61, start load 1.61, end load 1.64
# round 100, try 1: quiet at 1.64, start load 1.64, end load 1.67

# estimates over repset: ratio over the paired rounds, interval at joint level 1 − 0.05/2
body          runtime  variant    ratio    low      high
square-roots  node     full-only  +0.00 %  -0.00 %  +0.00 %
walk-objects  node     full-only  +0.00 %  -0.19 %  +0.38 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-collection-processes.txt"
  lang="text"
-->

```text
# start 2026-12-06T09:41:35.237Z: repset 704a247, tree clean, dist current
# arguments: --measure collection --rounds 100 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# measure collection: variants repset, full-only
# runtimes node: bodies walk-objects, square-roots
# bench scripts/design/timing/timing-loop-variants.bench.ts
# round 1, try 1: quiet at 1.54, start load 1.54, end load 1.49
# round 2, try 1: quiet at 1.49, start load 1.49, end load 1.61
# round 3, try 1: quiet at 1.61, start load 1.61, end load 1.57
# round 4, try 1: quiet at 1.57, start load 1.57, end load 1.76
# round 5, try 1: quiet at 1.76, start load 1.76, end load 1.86
# round 6, try 1: quiet at 1.86, start load 1.86, end load 1.87
# round 7, try 1: quiet at 1.87, start load 1.87, end load 2.04
# round 8, try 1: quiet at 1.93, start load 1.93, end load 1.93
# round 9, try 1: quiet at 1.93, start load 1.93, end load 1.79
# round 10, try 1: quiet at 1.79, start load 1.79, end load 1.73
# round 11, try 1: quiet at 1.73, start load 1.73, end load 1.67
# round 12, try 1: quiet at 1.67, start load 1.67, end load 1.85
# round 13, try 1: quiet at 1.85, start load 1.85, end load 1.79
# round 14, try 1: quiet at 1.79, start load 1.79, end load 1.72
# round 15, try 1: quiet at 1.72, start load 1.72, end load 1.66
# round 16, try 1: quiet at 1.66, start load 1.66, end load 1.69
# round 17, try 1: quiet at 1.69, start load 1.69, end load 1.64
# round 18, try 1: quiet at 1.64, start load 1.64, end load 1.82
# round 19, try 1: quiet at 1.82, start load 1.82, end load 1.76
# round 20, try 1: quiet at 1.76, start load 1.76, end load 1.70
# round 21, try 1: quiet at 1.70, start load 1.70, end load 1.88
# round 22, try 1: quiet at 1.88, start load 1.88, end load 2.05
# round 23, try 1: quiet at 1.99, start load 1.99, end load 1.99
# round 24, try 1: quiet at 1.99, start load 1.99, end load 4.35
# round 24, try 2: quiet at 1.98, start load 1.98, end load 2.22
# round 25, try 1: quiet at 1.67, start load 1.67, end load 1.64
# round 26, try 1: quiet at 1.64, start load 1.64, end load 1.99
# round 27, try 1: quiet at 1.99, start load 1.99, end load 1.91
# round 28, try 1: quiet at 1.91, start load 1.91, end load 4.48
# round 28, try 2: quiet at 1.87, start load 1.87, end load 2.04
# round 29, try 1: quiet at 1.69, start load 1.69, end load 1.71
# round 30, try 1: quiet at 1.71, start load 1.71, end load 1.81
# round 31, try 1: quiet at 1.81, start load 1.81, end load 1.75
# round 32, try 1: quiet at 1.75, start load 1.75, end load 1.69
# round 33, try 1: quiet at 1.69, start load 1.69, end load 1.71
# round 34, try 1: quiet at 1.71, start load 1.71, end load 1.82
# round 35, try 1: quiet at 1.82, start load 1.82, end load 1.99
# round 36, try 1: quiet at 1.99, start load 1.99, end load 2.15
# round 37, try 1: quiet at 1.66, start load 1.66, end load 1.84
# round 38, try 1: quiet at 1.84, start load 1.84, end load 1.94
# round 39, try 1: quiet at 1.94, start load 1.94, end load 2.18
# round 40, try 1: quiet at 1.98, start load 1.98, end load 1.90
# round 41, try 1: quiet at 1.90, start load 1.90, end load 1.83
# round 42, try 1: quiet at 1.83, start load 1.83, end load 1.76
# round 43, try 1: quiet at 1.76, start load 1.76, end load 1.78
# round 44, try 1: quiet at 1.78, start load 1.78, end load 1.72
# round 45, try 1: quiet at 1.72, start load 1.72, end load 1.74
# round 46, try 1: quiet at 1.74, start load 1.74, end load 1.76
# round 47, try 1: quiet at 1.76, start load 1.76, end load 2.02
# round 48, try 1: quiet at 1.76, start load 1.76, end load 1.86
# round 49, try 1: quiet at 1.86, start load 1.86, end load 1.87
# round 50, try 1: quiet at 1.87, start load 1.87, end load 1.80
# round 51, try 1: quiet at 1.80, start load 1.80, end load 1.90
# round 52, try 1: quiet at 1.90, start load 1.90, end load 1.82
# round 53, try 1: quiet at 1.82, start load 1.82, end load 1.76
# round 54, try 1: quiet at 1.76, start load 1.76, end load 1.64
# round 55, try 1: quiet at 1.64, start load 1.64, end load 1.59
# round 56, try 1: quiet at 1.59, start load 1.59, end load 1.54
# round 57, try 1: quiet at 1.54, start load 1.54, end load 1.50
# round 58, try 1: quiet at 1.50, start load 1.50, end load 1.46
# round 59, try 1: quiet at 1.46, start load 1.46, end load 1.42
# round 60, try 1: quiet at 1.42, start load 1.42, end load 1.63
# round 61, try 1: quiet at 1.63, start load 1.63, end load 1.66
# round 62, try 1: quiet at 1.66, start load 1.66, end load 1.68
# round 63, try 1: quiet at 1.68, start load 1.68, end load 1.79
# round 64, try 1: quiet at 1.79, start load 1.79, end load 1.89
# round 65, try 1: quiet at 1.89, start load 1.89, end load 1.89
# round 66, try 1: quiet at 1.89, start load 1.89, end load 1.82
# round 67, try 1: quiet at 1.82, start load 1.82, end load 1.76
# round 68, try 1: quiet at 1.76, start load 1.76, end load 1.87
# round 69, try 1: quiet at 1.87, start load 1.87, end load 1.80
# round 70, try 1: quiet at 1.80, start load 1.80, end load 1.97
# round 71, try 1: quiet at 1.97, start load 1.97, end load 2.06
# round 72, try 1: quiet at 1.65, start load 1.65, end load 1.60
# round 73, try 1: quiet at 1.60, start load 1.60, end load 1.87
# round 74, try 1: quiet at 1.87, start load 1.87, end load 1.80
# round 75, try 1: quiet at 1.80, start load 1.80, end load 1.89
# round 76, try 1: quiet at 1.89, start load 1.89, end load 1.82
# round 77, try 1: quiet at 1.82, start load 1.82, end load 1.76
# round 78, try 1: quiet at 1.76, start load 1.76, end load 1.78
# round 79, try 1: quiet at 1.78, start load 1.78, end load 1.95
# round 80, try 1: quiet at 1.95, start load 1.95, end load 2.04
# round 81, try 1: quiet at 1.70, start load 1.70, end load 1.64
# round 82, try 1: quiet at 1.64, start load 1.64, end load 1.77
# round 83, try 1: quiet at 1.77, start load 1.77, end load 1.79
# round 84, try 1: quiet at 1.79, start load 1.79, end load 1.81
# round 85, try 1: quiet at 1.81, start load 1.81, end load 1.74
# round 86, try 1: quiet at 1.74, start load 1.74, end load 1.68
# round 87, try 1: quiet at 1.68, start load 1.68, end load 1.87
# round 88, try 1: quiet at 1.87, start load 1.87, end load 1.96
# round 89, try 1: quiet at 1.96, start load 1.96, end load 1.96
# round 90, try 1: quiet at 1.96, start load 1.96, end load 1.96
# round 91, try 1: quiet at 1.96, start load 1.96, end load 1.89
# round 92, try 1: quiet at 1.89, start load 1.89, end load 2.14
# round 93, try 1: quiet at 1.85, start load 1.85, end load 2.03
# round 94, try 1: quiet at 1.71, start load 1.71, end load 1.65
# round 95, try 1: quiet at 1.65, start load 1.65, end load 1.68
# round 96, try 1: quiet at 1.68, start load 1.68, end load 1.70
# round 97, try 1: quiet at 1.70, start load 1.70, end load 1.67
# round 98, try 1: quiet at 1.67, start load 1.67, end load 1.61
# round 99, try 1: quiet at 1.61, start load 1.61, end load 1.64
# round 100, try 1: quiet at 1.64, start load 1.64, end load 1.67

# processes: median in ns per call; slow: over 10 % above the body and runtime's fastest
body          runtime  variant    processes  median   slow
square-roots  node     full-only  100        958.33   0
square-roots  node     repset     100        958.33   0
walk-objects  node     full-only  100        3514.00  0
walk-objects  node     repset     100        3513.67  0
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-collection-slow-counts.txt"
  lang="text"
-->

```text
# start 2026-12-06T09:41:35.237Z: repset 704a247, tree clean, dist current
# arguments: --measure collection --rounds 100 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# measure collection: variants repset, full-only
# runtimes node: bodies walk-objects, square-roots
# bench scripts/design/timing/timing-loop-variants.bench.ts
# round 1, try 1: quiet at 1.54, start load 1.54, end load 1.49
# round 2, try 1: quiet at 1.49, start load 1.49, end load 1.61
# round 3, try 1: quiet at 1.61, start load 1.61, end load 1.57
# round 4, try 1: quiet at 1.57, start load 1.57, end load 1.76
# round 5, try 1: quiet at 1.76, start load 1.76, end load 1.86
# round 6, try 1: quiet at 1.86, start load 1.86, end load 1.87
# round 7, try 1: quiet at 1.87, start load 1.87, end load 2.04
# round 8, try 1: quiet at 1.93, start load 1.93, end load 1.93
# round 9, try 1: quiet at 1.93, start load 1.93, end load 1.79
# round 10, try 1: quiet at 1.79, start load 1.79, end load 1.73
# round 11, try 1: quiet at 1.73, start load 1.73, end load 1.67
# round 12, try 1: quiet at 1.67, start load 1.67, end load 1.85
# round 13, try 1: quiet at 1.85, start load 1.85, end load 1.79
# round 14, try 1: quiet at 1.79, start load 1.79, end load 1.72
# round 15, try 1: quiet at 1.72, start load 1.72, end load 1.66
# round 16, try 1: quiet at 1.66, start load 1.66, end load 1.69
# round 17, try 1: quiet at 1.69, start load 1.69, end load 1.64
# round 18, try 1: quiet at 1.64, start load 1.64, end load 1.82
# round 19, try 1: quiet at 1.82, start load 1.82, end load 1.76
# round 20, try 1: quiet at 1.76, start load 1.76, end load 1.70
# round 21, try 1: quiet at 1.70, start load 1.70, end load 1.88
# round 22, try 1: quiet at 1.88, start load 1.88, end load 2.05
# round 23, try 1: quiet at 1.99, start load 1.99, end load 1.99
# round 24, try 1: quiet at 1.99, start load 1.99, end load 4.35
# round 24, try 2: quiet at 1.98, start load 1.98, end load 2.22
# round 25, try 1: quiet at 1.67, start load 1.67, end load 1.64
# round 26, try 1: quiet at 1.64, start load 1.64, end load 1.99
# round 27, try 1: quiet at 1.99, start load 1.99, end load 1.91
# round 28, try 1: quiet at 1.91, start load 1.91, end load 4.48
# round 28, try 2: quiet at 1.87, start load 1.87, end load 2.04
# round 29, try 1: quiet at 1.69, start load 1.69, end load 1.71
# round 30, try 1: quiet at 1.71, start load 1.71, end load 1.81
# round 31, try 1: quiet at 1.81, start load 1.81, end load 1.75
# round 32, try 1: quiet at 1.75, start load 1.75, end load 1.69
# round 33, try 1: quiet at 1.69, start load 1.69, end load 1.71
# round 34, try 1: quiet at 1.71, start load 1.71, end load 1.82
# round 35, try 1: quiet at 1.82, start load 1.82, end load 1.99
# round 36, try 1: quiet at 1.99, start load 1.99, end load 2.15
# round 37, try 1: quiet at 1.66, start load 1.66, end load 1.84
# round 38, try 1: quiet at 1.84, start load 1.84, end load 1.94
# round 39, try 1: quiet at 1.94, start load 1.94, end load 2.18
# round 40, try 1: quiet at 1.98, start load 1.98, end load 1.90
# round 41, try 1: quiet at 1.90, start load 1.90, end load 1.83
# round 42, try 1: quiet at 1.83, start load 1.83, end load 1.76
# round 43, try 1: quiet at 1.76, start load 1.76, end load 1.78
# round 44, try 1: quiet at 1.78, start load 1.78, end load 1.72
# round 45, try 1: quiet at 1.72, start load 1.72, end load 1.74
# round 46, try 1: quiet at 1.74, start load 1.74, end load 1.76
# round 47, try 1: quiet at 1.76, start load 1.76, end load 2.02
# round 48, try 1: quiet at 1.76, start load 1.76, end load 1.86
# round 49, try 1: quiet at 1.86, start load 1.86, end load 1.87
# round 50, try 1: quiet at 1.87, start load 1.87, end load 1.80
# round 51, try 1: quiet at 1.80, start load 1.80, end load 1.90
# round 52, try 1: quiet at 1.90, start load 1.90, end load 1.82
# round 53, try 1: quiet at 1.82, start load 1.82, end load 1.76
# round 54, try 1: quiet at 1.76, start load 1.76, end load 1.64
# round 55, try 1: quiet at 1.64, start load 1.64, end load 1.59
# round 56, try 1: quiet at 1.59, start load 1.59, end load 1.54
# round 57, try 1: quiet at 1.54, start load 1.54, end load 1.50
# round 58, try 1: quiet at 1.50, start load 1.50, end load 1.46
# round 59, try 1: quiet at 1.46, start load 1.46, end load 1.42
# round 60, try 1: quiet at 1.42, start load 1.42, end load 1.63
# round 61, try 1: quiet at 1.63, start load 1.63, end load 1.66
# round 62, try 1: quiet at 1.66, start load 1.66, end load 1.68
# round 63, try 1: quiet at 1.68, start load 1.68, end load 1.79
# round 64, try 1: quiet at 1.79, start load 1.79, end load 1.89
# round 65, try 1: quiet at 1.89, start load 1.89, end load 1.89
# round 66, try 1: quiet at 1.89, start load 1.89, end load 1.82
# round 67, try 1: quiet at 1.82, start load 1.82, end load 1.76
# round 68, try 1: quiet at 1.76, start load 1.76, end load 1.87
# round 69, try 1: quiet at 1.87, start load 1.87, end load 1.80
# round 70, try 1: quiet at 1.80, start load 1.80, end load 1.97
# round 71, try 1: quiet at 1.97, start load 1.97, end load 2.06
# round 72, try 1: quiet at 1.65, start load 1.65, end load 1.60
# round 73, try 1: quiet at 1.60, start load 1.60, end load 1.87
# round 74, try 1: quiet at 1.87, start load 1.87, end load 1.80
# round 75, try 1: quiet at 1.80, start load 1.80, end load 1.89
# round 76, try 1: quiet at 1.89, start load 1.89, end load 1.82
# round 77, try 1: quiet at 1.82, start load 1.82, end load 1.76
# round 78, try 1: quiet at 1.76, start load 1.76, end load 1.78
# round 79, try 1: quiet at 1.78, start load 1.78, end load 1.95
# round 80, try 1: quiet at 1.95, start load 1.95, end load 2.04
# round 81, try 1: quiet at 1.70, start load 1.70, end load 1.64
# round 82, try 1: quiet at 1.64, start load 1.64, end load 1.77
# round 83, try 1: quiet at 1.77, start load 1.77, end load 1.79
# round 84, try 1: quiet at 1.79, start load 1.79, end load 1.81
# round 85, try 1: quiet at 1.81, start load 1.81, end load 1.74
# round 86, try 1: quiet at 1.74, start load 1.74, end load 1.68
# round 87, try 1: quiet at 1.68, start load 1.68, end load 1.87
# round 88, try 1: quiet at 1.87, start load 1.87, end load 1.96
# round 89, try 1: quiet at 1.96, start load 1.96, end load 1.96
# round 90, try 1: quiet at 1.96, start load 1.96, end load 1.96
# round 91, try 1: quiet at 1.96, start load 1.96, end load 1.89
# round 92, try 1: quiet at 1.89, start load 1.89, end load 2.14
# round 93, try 1: quiet at 1.85, start load 1.85, end load 2.03
# round 94, try 1: quiet at 1.71, start load 1.71, end load 1.65
# round 95, try 1: quiet at 1.65, start load 1.65, end load 1.68
# round 96, try 1: quiet at 1.68, start load 1.68, end load 1.70
# round 97, try 1: quiet at 1.70, start load 1.70, end load 1.67
# round 98, try 1: quiet at 1.67, start load 1.67, end load 1.61
# round 99, try 1: quiet at 1.61, start load 1.61, end load 1.64
# round 100, try 1: quiet at 1.64, start load 1.64, end load 1.67

# slow counts against repset: Fisher's p, power at 0.05/2, rounds for 80 % power
body          runtime  variant    slow      repset    p     power  rounds
square-roots  node     full-only  0 of 100  0 of 100  1.00  0.000  200
walk-objects  node     full-only  0 of 100  0 of 100  1.00  0.000  200
```

<!-- /docs -->

**Revisit when** a Node major changes promotion: run `timing-loop-variants.ts --measure collection`
again.

## The empty-body check

### 11. A body under 1.42 or 1.51 times the empty body fails

A case that reads too close to the empty body of its lifecycle fails in phase `optimized-away`:

- A per-call case whose calls per sample were calibrated fails when its median per call is under
  1.51 times the empty body's median.
- Every other process fails when its mean per call is under 1.42 times the empty body's mean: a
  shared-state case, and any case at a fixed calls-per-sample count.

`checks.ratioToEmptyBody` is the ratio the process was judged by: of medians for a calibrated
per-call case, of means otherwise.

**Why.** A body the engine optimized away reads like the loop around it. After timing the body,
repset times an empty body in the same lifecycle, over 64 samples, and compares the two. A reading
of nothing is not a reading, so repset fails rather than warns
([vision principle 8, Diagnose loudly](../../VISION.md#principles)).

The per-call threshold was placed from the
[decision set](../../scripts/design/reports/empty-body-ratio-decision/README.md): 310 processes per
runtime and body on the M2 Max lightly loaded, on the M2 Max under 16 busy workers, and on an AMD
EPYC 9V45 runner. In no cell does the empty per-call body, read against itself, pass 1.502 at the 95
% upper bound of the 99th percentile of the ratio of medians. The sorting body (`per-call-sort`)
never reads under 26.098 at the 95 % lower bound of its 1st percentile, and so clears 1.51 in every
cell. 1.51 is the lowest two-decimal value above the removed side's bound: no per-call body was
measured between 1.502 and 26.098, so the threshold sits at the removed side's bound rather than
midway.

For shared-state cases nothing separates. On Bun on the runner, the 2-field allocation (`object-2`)
reads as low as 0.780 times the empty body's median, under the 1.247 the empty body reaches against
itself. The difference of the two medians over the larger standard deviation does not separate them
either. A body costing about a nanosecond above the loop cannot be told from one the engine removed,
so shared-state cases keep the ratio of means at 1.42, from
[pmndrs/labs](https://github.com/pmndrs/labs), a JavaScript benchmark library. The 2-field
allocation fails it on Bun on the EPYC 9V45. A process at a fixed count keeps it too: at one call
per sample the empty body reads one clock step, so there the check only catches bodies under about
1.4 clock steps.

<!-- docs CODE
  src="../../scripts/design/tables/empty_body_ratio-empty-body-ratio-decision-placement.txt"
  lang="text"
-->

```text
Placement per kind: the pure body's cells, N and L per statistic, the outcome, each body at it
shared-state  pure body  m2-light  bun  2 of 310 removed
shared-state  pure body  m2-light  node  removed
shared-state  pure body  m2-load16  bun  not removed here
shared-state  pure body  m2-load16  node  251 of 310 removed
shared-state  pure body  runner  bun  14 of 310 removed
shared-state  pure body  runner  node  removed
shared-state  ratio  N  1.247
shared-state  ratio  L  object-2  0.780  does not qualify
shared-state  difference  N  2.865
shared-state  difference  L  object-2  -0.159  does not qualify
shared-state  outcome  nothing separates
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

**Tried instead.** A check that only warns. The ratio of means at 1.42 for per-call cases too.

**Revisit when** Node or Bun is bumped, or a runner reports a CPU model the decision set did not
measure: rerun the empty-body probe and read the placement again.

### 12. The body runs first, and the empty run has loops of its own

repset times the body before anything else runs through the timing loops, and forces no collection
before the body's first state is built. The empty body runs after the body, in loops of its own that
have the same shape as the body's.

**Why.** On Node, running another function through the timing loops first changes how the engine
compiles the body. So does a collection before the body's setup. `timing-loop-variants.ts` ran 100
rounds, lightly loaded, with one fresh process per order. On Node, the body that walks objects read
+3.94 % slower when the empty function ran through the loops first, with an interval of +2.77 % to
+5.29 %. Of its 100 processes, 15 read slow, against 0 of 100 in repset's order, at p 3.46e-5. A
collection before the body's setup read it +2.93 % slower, +2.14 % to +3.76 %, with 4 slow processes
against 0 at p 0.121. On Bun the same orders read it +0.64 % and +0.42 % slower. The 1 µs
square-root loop read +0.00 % on both runtimes. The intervals are at the joint level 1 − 0.05/8.

For the same reason, a timing loop that has already run the body reads the empty body slow, so the
empty run cannot share it. Over 12 rounds, that empty body read +803.19 % and +805.79 % above
repset's own empty run on Node, 3.63 ns against 0.40 ns per call. On Bun it read +39.80 % and +36.21
% above. All 12 of its processes read slow, on both runtimes and after both bodies.

**Tried instead.** Running the empty body first, and a collection before the body's setup: the
measurements above.

The figures in this record come from
`node --import tsx scripts/design/timing/timing-loop-variants.ts` on `timing-loop-variants-order`
and `timing-loop-variants-empty`:

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-order-estimates.txt"
  lang="text"
-->

```text
# start 2026-12-06T08:22:55.213Z: repset 704a247, tree clean, dist current
# arguments: --measure order --rounds 100 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# measure order: variants repset, empty-first, collection-first
# runtimes node,bun: bodies walk-objects, square-roots
# bench scripts/design/timing/timing-loop-variants.bench.ts
# round 1, try 1: quiet at 1.68, start load 1.68, end load 2.22
# round 2, try 1: quiet at 1.82, start load 1.82, end load 1.64
# round 3, try 1: quiet at 1.64, start load 1.64, end load 1.58
# round 4, try 1: quiet at 1.58, start load 1.58, end load 1.75
# round 5, try 1: quiet at 1.75, start load 1.75, end load 1.73
# round 6, try 1: quiet at 1.73, start load 1.73, end load 1.92
# round 7, try 1: quiet at 1.92, start load 1.92, end load 1.85
# round 8, try 1: quiet at 1.85, start load 1.85, end load 1.82
# round 9, try 1: quiet at 1.82, start load 1.82, end load 1.86
# round 10, try 1: quiet at 1.86, start load 1.86, end load 1.75
# round 11, try 1: quiet at 1.75, start load 1.75, end load 2.03
# round 12, try 1: quiet at 1.49, start load 1.49, end load 1.38
# round 13, try 1: quiet at 1.38, start load 1.38, end load 1.41
# round 14, try 1: quiet at 1.41, start load 1.41, end load 1.52
# round 15, try 1: quiet at 1.52, start load 1.52, end load 1.63
# round 16, try 1: quiet at 1.63, start load 1.63, end load 1.86
# round 17, try 1: quiet at 1.86, start load 1.86, end load 1.97
# round 18, try 1: quiet at 1.97, start load 1.97, end load 1.75
# round 19, try 1: quiet at 1.75, start load 1.75, end load 1.96
# round 20, try 1: quiet at 1.96, start load 1.96, end load 2.39
# round 21, try 1: quiet at 1.63, start load 1.63, end load 1.49
# round 22, try 1: quiet at 1.49, start load 1.49, end load 1.38
# round 23, try 1: quiet at 1.38, start load 1.38, end load 1.27
# round 24, try 1: quiet at 1.27, start load 1.27, end load 1.44
# round 25, try 1: quiet at 1.44, start load 1.44, end load 1.65
# round 26, try 1: quiet at 1.65, start load 1.65, end load 1.60
# round 27, try 1: quiet at 1.60, start load 1.60, end load 1.53
# round 28, try 1: quiet at 1.53, start load 1.53, end load 1.56
# round 29, try 1: quiet at 1.56, start load 1.56, end load 1.46
# round 30, try 1: quiet at 1.46, start load 1.46, end load 1.44
# round 31, try 1: quiet at 1.44, start load 1.44, end load 1.65
# round 32, try 1: quiet at 1.65, start load 1.65, end load 1.69
# round 33, try 1: quiet at 1.69, start load 1.69, end load 1.54
# round 34, try 1: quiet at 1.54, start load 1.54, end load 2.29
# round 35, try 1: quiet at 1.77, start load 1.77, end load 1.75
# round 36, try 1: quiet at 1.75, start load 1.75, end load 1.88
# round 37, try 1: quiet at 1.88, start load 1.88, end load 1.82
# round 38, try 1: quiet at 1.82, start load 1.82, end load 1.58
# round 39, try 1: quiet at 1.58, start load 1.58, end load 1.53
# round 40, try 1: quiet at 1.53, start load 1.53, end load 1.57
# round 41, try 1: quiet at 1.57, start load 1.57, end load 1.41
# round 42, try 1: quiet at 1.41, start load 1.41, end load 1.62
# round 43, try 1: quiet at 1.62, start load 1.62, end load 1.49
# round 44, try 1: quiet at 1.49, start load 1.49, end load 1.57
# round 45, try 1: quiet at 1.57, start load 1.57, end load 1.37
# round 46, try 1: quiet at 1.37, start load 1.37, end load 1.45
# round 47, try 1: quiet at 1.45, start load 1.45, end load 1.32
# round 48, try 1: quiet at 1.32, start load 1.32, end load 1.40
# round 49, try 1: quiet at 1.40, start load 1.40, end load 1.53
# round 50, try 1: quiet at 1.53, start load 1.53, end load 1.58
# round 51, try 1: quiet at 1.58, start load 1.58, end load 1.66
# round 52, try 1: quiet at 1.66, start load 1.66, end load 1.73
# round 53, try 1: quiet at 1.73, start load 1.73, end load 1.74
# round 54, try 1: quiet at 1.74, start load 1.74, end load 1.77
# round 55, try 1: quiet at 1.77, start load 1.77, end load 1.67
# round 56, try 1: quiet at 1.67, start load 1.67, end load 1.75
# round 57, try 1: quiet at 1.75, start load 1.75, end load 1.66
# round 58, try 1: quiet at 1.66, start load 1.66, end load 1.66
# round 59, try 1: quiet at 1.66, start load 1.66, end load 1.47
# round 60, try 1: quiet at 1.47, start load 1.47, end load 1.44
# round 61, try 1: quiet at 1.44, start load 1.44, end load 1.55
# round 62, try 1: quiet at 1.55, start load 1.55, end load 1.53
# round 63, try 1: quiet at 1.53, start load 1.53, end load 1.57
# round 64, try 1: quiet at 1.57, start load 1.57, end load 1.59
# round 65, try 1: quiet at 1.59, start load 1.59, end load 1.81
# round 66, try 1: quiet at 1.81, start load 1.81, end load 1.99
# round 67, try 1: quiet at 1.99, start load 1.99, end load 2.07
# round 68, try 1: quiet at 1.91, start load 1.91, end load 1.86
# round 69, try 1: quiet at 1.86, start load 1.86, end load 2.09
# round 70, try 1: quiet at 1.89, start load 1.89, end load 2.25
# round 71, try 1: quiet at 1.80, start load 1.80, end load 1.62
# round 72, try 1: quiet at 1.62, start load 1.62, end load 1.51
# round 73, try 1: quiet at 1.51, start load 1.51, end load 1.60
# round 74, try 1: quiet at 1.60, start load 1.60, end load 1.46
# round 75, try 1: quiet at 1.46, start load 1.46, end load 1.40
# round 76, try 1: quiet at 1.40, start load 1.40, end load 1.38
# round 77, try 1: quiet at 1.38, start load 1.38, end load 1.57
# round 78, try 1: quiet at 1.57, start load 1.57, end load 1.66
# round 79, try 1: quiet at 1.66, start load 1.66, end load 1.52
# round 80, try 1: quiet at 1.52, start load 1.52, end load 1.48
# round 81, try 1: quiet at 1.48, start load 1.48, end load 1.54
# round 82, try 1: quiet at 1.54, start load 1.54, end load 1.70
# round 83, try 1: quiet at 1.70, start load 1.70, end load 1.82
# round 84, try 1: quiet at 1.82, start load 1.82, end load 2.04
# round 85, try 1: quiet at 1.85, start load 1.85, end load 1.96
# round 86, try 1: quiet at 1.96, start load 1.96, end load 1.83
# round 87, try 1: quiet at 1.83, start load 1.83, end load 1.72
# round 88, try 1: quiet at 1.72, start load 1.72, end load 2.26
# round 89, try 1: quiet at 1.77, start load 1.77, end load 2.92
# round 90, try 1: quiet at 1.95, start load 1.95, end load 1.82
# round 91, try 1: quiet at 1.82, start load 1.82, end load 2.36
# round 92, try 1: quiet at 1.74, start load 1.74, end load 1.72
# round 93, try 1: quiet at 1.72, start load 1.72, end load 1.82
# round 94, try 1: quiet at 1.82, start load 1.82, end load 1.70
# round 95, try 1: quiet at 1.70, start load 1.70, end load 1.69
# round 96, try 1: quiet at 1.69, start load 1.69, end load 1.64
# round 97, try 1: quiet at 1.64, start load 1.64, end load 1.96
# round 98, try 1: quiet at 1.96, start load 1.96, end load 1.97
# round 99, try 1: quiet at 1.97, start load 1.97, end load 1.70
# round 100, try 1: quiet at 1.70, start load 1.70, end load 1.61

# estimates over repset: ratio over the paired rounds, interval at joint level 1 − 0.05/8
body          runtime  variant           ratio    low      high
square-roots  bun      collection-first  +0.00 %  -0.00 %  +0.00 %
square-roots  bun      empty-first       +0.00 %  +0.00 %  +0.00 %
walk-objects  bun      collection-first  +0.42 %  +0.21 %  +0.43 %
walk-objects  bun      empty-first       +0.64 %  +0.42 %  +0.85 %
square-roots  node     collection-first  +0.00 %  +0.00 %  +0.00 %
square-roots  node     empty-first       +0.00 %  -0.00 %  +0.00 %
walk-objects  node     collection-first  +2.93 %  +2.14 %  +3.76 %
walk-objects  node     empty-first       +3.94 %  +2.77 %  +5.29 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-order-processes.txt"
  lang="text"
-->

```text
# start 2026-12-06T08:22:55.213Z: repset 704a247, tree clean, dist current
# arguments: --measure order --rounds 100 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# measure order: variants repset, empty-first, collection-first
# runtimes node,bun: bodies walk-objects, square-roots
# bench scripts/design/timing/timing-loop-variants.bench.ts
# round 1, try 1: quiet at 1.68, start load 1.68, end load 2.22
# round 2, try 1: quiet at 1.82, start load 1.82, end load 1.64
# round 3, try 1: quiet at 1.64, start load 1.64, end load 1.58
# round 4, try 1: quiet at 1.58, start load 1.58, end load 1.75
# round 5, try 1: quiet at 1.75, start load 1.75, end load 1.73
# round 6, try 1: quiet at 1.73, start load 1.73, end load 1.92
# round 7, try 1: quiet at 1.92, start load 1.92, end load 1.85
# round 8, try 1: quiet at 1.85, start load 1.85, end load 1.82
# round 9, try 1: quiet at 1.82, start load 1.82, end load 1.86
# round 10, try 1: quiet at 1.86, start load 1.86, end load 1.75
# round 11, try 1: quiet at 1.75, start load 1.75, end load 2.03
# round 12, try 1: quiet at 1.49, start load 1.49, end load 1.38
# round 13, try 1: quiet at 1.38, start load 1.38, end load 1.41
# round 14, try 1: quiet at 1.41, start load 1.41, end load 1.52
# round 15, try 1: quiet at 1.52, start load 1.52, end load 1.63
# round 16, try 1: quiet at 1.63, start load 1.63, end load 1.86
# round 17, try 1: quiet at 1.86, start load 1.86, end load 1.97
# round 18, try 1: quiet at 1.97, start load 1.97, end load 1.75
# round 19, try 1: quiet at 1.75, start load 1.75, end load 1.96
# round 20, try 1: quiet at 1.96, start load 1.96, end load 2.39
# round 21, try 1: quiet at 1.63, start load 1.63, end load 1.49
# round 22, try 1: quiet at 1.49, start load 1.49, end load 1.38
# round 23, try 1: quiet at 1.38, start load 1.38, end load 1.27
# round 24, try 1: quiet at 1.27, start load 1.27, end load 1.44
# round 25, try 1: quiet at 1.44, start load 1.44, end load 1.65
# round 26, try 1: quiet at 1.65, start load 1.65, end load 1.60
# round 27, try 1: quiet at 1.60, start load 1.60, end load 1.53
# round 28, try 1: quiet at 1.53, start load 1.53, end load 1.56
# round 29, try 1: quiet at 1.56, start load 1.56, end load 1.46
# round 30, try 1: quiet at 1.46, start load 1.46, end load 1.44
# round 31, try 1: quiet at 1.44, start load 1.44, end load 1.65
# round 32, try 1: quiet at 1.65, start load 1.65, end load 1.69
# round 33, try 1: quiet at 1.69, start load 1.69, end load 1.54
# round 34, try 1: quiet at 1.54, start load 1.54, end load 2.29
# round 35, try 1: quiet at 1.77, start load 1.77, end load 1.75
# round 36, try 1: quiet at 1.75, start load 1.75, end load 1.88
# round 37, try 1: quiet at 1.88, start load 1.88, end load 1.82
# round 38, try 1: quiet at 1.82, start load 1.82, end load 1.58
# round 39, try 1: quiet at 1.58, start load 1.58, end load 1.53
# round 40, try 1: quiet at 1.53, start load 1.53, end load 1.57
# round 41, try 1: quiet at 1.57, start load 1.57, end load 1.41
# round 42, try 1: quiet at 1.41, start load 1.41, end load 1.62
# round 43, try 1: quiet at 1.62, start load 1.62, end load 1.49
# round 44, try 1: quiet at 1.49, start load 1.49, end load 1.57
# round 45, try 1: quiet at 1.57, start load 1.57, end load 1.37
# round 46, try 1: quiet at 1.37, start load 1.37, end load 1.45
# round 47, try 1: quiet at 1.45, start load 1.45, end load 1.32
# round 48, try 1: quiet at 1.32, start load 1.32, end load 1.40
# round 49, try 1: quiet at 1.40, start load 1.40, end load 1.53
# round 50, try 1: quiet at 1.53, start load 1.53, end load 1.58
# round 51, try 1: quiet at 1.58, start load 1.58, end load 1.66
# round 52, try 1: quiet at 1.66, start load 1.66, end load 1.73
# round 53, try 1: quiet at 1.73, start load 1.73, end load 1.74
# round 54, try 1: quiet at 1.74, start load 1.74, end load 1.77
# round 55, try 1: quiet at 1.77, start load 1.77, end load 1.67
# round 56, try 1: quiet at 1.67, start load 1.67, end load 1.75
# round 57, try 1: quiet at 1.75, start load 1.75, end load 1.66
# round 58, try 1: quiet at 1.66, start load 1.66, end load 1.66
# round 59, try 1: quiet at 1.66, start load 1.66, end load 1.47
# round 60, try 1: quiet at 1.47, start load 1.47, end load 1.44
# round 61, try 1: quiet at 1.44, start load 1.44, end load 1.55
# round 62, try 1: quiet at 1.55, start load 1.55, end load 1.53
# round 63, try 1: quiet at 1.53, start load 1.53, end load 1.57
# round 64, try 1: quiet at 1.57, start load 1.57, end load 1.59
# round 65, try 1: quiet at 1.59, start load 1.59, end load 1.81
# round 66, try 1: quiet at 1.81, start load 1.81, end load 1.99
# round 67, try 1: quiet at 1.99, start load 1.99, end load 2.07
# round 68, try 1: quiet at 1.91, start load 1.91, end load 1.86
# round 69, try 1: quiet at 1.86, start load 1.86, end load 2.09
# round 70, try 1: quiet at 1.89, start load 1.89, end load 2.25
# round 71, try 1: quiet at 1.80, start load 1.80, end load 1.62
# round 72, try 1: quiet at 1.62, start load 1.62, end load 1.51
# round 73, try 1: quiet at 1.51, start load 1.51, end load 1.60
# round 74, try 1: quiet at 1.60, start load 1.60, end load 1.46
# round 75, try 1: quiet at 1.46, start load 1.46, end load 1.40
# round 76, try 1: quiet at 1.40, start load 1.40, end load 1.38
# round 77, try 1: quiet at 1.38, start load 1.38, end load 1.57
# round 78, try 1: quiet at 1.57, start load 1.57, end load 1.66
# round 79, try 1: quiet at 1.66, start load 1.66, end load 1.52
# round 80, try 1: quiet at 1.52, start load 1.52, end load 1.48
# round 81, try 1: quiet at 1.48, start load 1.48, end load 1.54
# round 82, try 1: quiet at 1.54, start load 1.54, end load 1.70
# round 83, try 1: quiet at 1.70, start load 1.70, end load 1.82
# round 84, try 1: quiet at 1.82, start load 1.82, end load 2.04
# round 85, try 1: quiet at 1.85, start load 1.85, end load 1.96
# round 86, try 1: quiet at 1.96, start load 1.96, end load 1.83
# round 87, try 1: quiet at 1.83, start load 1.83, end load 1.72
# round 88, try 1: quiet at 1.72, start load 1.72, end load 2.26
# round 89, try 1: quiet at 1.77, start load 1.77, end load 2.92
# round 90, try 1: quiet at 1.95, start load 1.95, end load 1.82
# round 91, try 1: quiet at 1.82, start load 1.82, end load 2.36
# round 92, try 1: quiet at 1.74, start load 1.74, end load 1.72
# round 93, try 1: quiet at 1.72, start load 1.72, end load 1.82
# round 94, try 1: quiet at 1.82, start load 1.82, end load 1.70
# round 95, try 1: quiet at 1.70, start load 1.70, end load 1.69
# round 96, try 1: quiet at 1.69, start load 1.69, end load 1.64
# round 97, try 1: quiet at 1.64, start load 1.64, end load 1.96
# round 98, try 1: quiet at 1.96, start load 1.96, end load 1.97
# round 99, try 1: quiet at 1.97, start load 1.97, end load 1.70
# round 100, try 1: quiet at 1.70, start load 1.70, end load 1.61

# processes: median in ns per call; slow: over 10 % above the body and runtime's fastest
body          runtime  variant           processes  median   slow
square-roots  bun      collection-first  100        1255.86  0
square-roots  bun      empty-first       100        1255.86  0
square-roots  bun      repset            100        1255.86  0
walk-objects  bun      collection-first  100        4875.00  0
walk-objects  bun      empty-first       100        4896.00  0
walk-objects  bun      repset            100        4854.50  0
square-roots  node     collection-first  100        958.33   0
square-roots  node     empty-first       100        958.33   0
square-roots  node     repset            100        958.33   0
walk-objects  node     collection-first  100        3645.83  4
walk-objects  node     empty-first       100        3639.00  15
walk-objects  node     repset            100        3513.67  0
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-order-slow-counts.txt"
  lang="text"
-->

```text
# start 2026-12-06T08:22:55.213Z: repset 704a247, tree clean, dist current
# arguments: --measure order --rounds 100 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# measure order: variants repset, empty-first, collection-first
# runtimes node,bun: bodies walk-objects, square-roots
# bench scripts/design/timing/timing-loop-variants.bench.ts
# round 1, try 1: quiet at 1.68, start load 1.68, end load 2.22
# round 2, try 1: quiet at 1.82, start load 1.82, end load 1.64
# round 3, try 1: quiet at 1.64, start load 1.64, end load 1.58
# round 4, try 1: quiet at 1.58, start load 1.58, end load 1.75
# round 5, try 1: quiet at 1.75, start load 1.75, end load 1.73
# round 6, try 1: quiet at 1.73, start load 1.73, end load 1.92
# round 7, try 1: quiet at 1.92, start load 1.92, end load 1.85
# round 8, try 1: quiet at 1.85, start load 1.85, end load 1.82
# round 9, try 1: quiet at 1.82, start load 1.82, end load 1.86
# round 10, try 1: quiet at 1.86, start load 1.86, end load 1.75
# round 11, try 1: quiet at 1.75, start load 1.75, end load 2.03
# round 12, try 1: quiet at 1.49, start load 1.49, end load 1.38
# round 13, try 1: quiet at 1.38, start load 1.38, end load 1.41
# round 14, try 1: quiet at 1.41, start load 1.41, end load 1.52
# round 15, try 1: quiet at 1.52, start load 1.52, end load 1.63
# round 16, try 1: quiet at 1.63, start load 1.63, end load 1.86
# round 17, try 1: quiet at 1.86, start load 1.86, end load 1.97
# round 18, try 1: quiet at 1.97, start load 1.97, end load 1.75
# round 19, try 1: quiet at 1.75, start load 1.75, end load 1.96
# round 20, try 1: quiet at 1.96, start load 1.96, end load 2.39
# round 21, try 1: quiet at 1.63, start load 1.63, end load 1.49
# round 22, try 1: quiet at 1.49, start load 1.49, end load 1.38
# round 23, try 1: quiet at 1.38, start load 1.38, end load 1.27
# round 24, try 1: quiet at 1.27, start load 1.27, end load 1.44
# round 25, try 1: quiet at 1.44, start load 1.44, end load 1.65
# round 26, try 1: quiet at 1.65, start load 1.65, end load 1.60
# round 27, try 1: quiet at 1.60, start load 1.60, end load 1.53
# round 28, try 1: quiet at 1.53, start load 1.53, end load 1.56
# round 29, try 1: quiet at 1.56, start load 1.56, end load 1.46
# round 30, try 1: quiet at 1.46, start load 1.46, end load 1.44
# round 31, try 1: quiet at 1.44, start load 1.44, end load 1.65
# round 32, try 1: quiet at 1.65, start load 1.65, end load 1.69
# round 33, try 1: quiet at 1.69, start load 1.69, end load 1.54
# round 34, try 1: quiet at 1.54, start load 1.54, end load 2.29
# round 35, try 1: quiet at 1.77, start load 1.77, end load 1.75
# round 36, try 1: quiet at 1.75, start load 1.75, end load 1.88
# round 37, try 1: quiet at 1.88, start load 1.88, end load 1.82
# round 38, try 1: quiet at 1.82, start load 1.82, end load 1.58
# round 39, try 1: quiet at 1.58, start load 1.58, end load 1.53
# round 40, try 1: quiet at 1.53, start load 1.53, end load 1.57
# round 41, try 1: quiet at 1.57, start load 1.57, end load 1.41
# round 42, try 1: quiet at 1.41, start load 1.41, end load 1.62
# round 43, try 1: quiet at 1.62, start load 1.62, end load 1.49
# round 44, try 1: quiet at 1.49, start load 1.49, end load 1.57
# round 45, try 1: quiet at 1.57, start load 1.57, end load 1.37
# round 46, try 1: quiet at 1.37, start load 1.37, end load 1.45
# round 47, try 1: quiet at 1.45, start load 1.45, end load 1.32
# round 48, try 1: quiet at 1.32, start load 1.32, end load 1.40
# round 49, try 1: quiet at 1.40, start load 1.40, end load 1.53
# round 50, try 1: quiet at 1.53, start load 1.53, end load 1.58
# round 51, try 1: quiet at 1.58, start load 1.58, end load 1.66
# round 52, try 1: quiet at 1.66, start load 1.66, end load 1.73
# round 53, try 1: quiet at 1.73, start load 1.73, end load 1.74
# round 54, try 1: quiet at 1.74, start load 1.74, end load 1.77
# round 55, try 1: quiet at 1.77, start load 1.77, end load 1.67
# round 56, try 1: quiet at 1.67, start load 1.67, end load 1.75
# round 57, try 1: quiet at 1.75, start load 1.75, end load 1.66
# round 58, try 1: quiet at 1.66, start load 1.66, end load 1.66
# round 59, try 1: quiet at 1.66, start load 1.66, end load 1.47
# round 60, try 1: quiet at 1.47, start load 1.47, end load 1.44
# round 61, try 1: quiet at 1.44, start load 1.44, end load 1.55
# round 62, try 1: quiet at 1.55, start load 1.55, end load 1.53
# round 63, try 1: quiet at 1.53, start load 1.53, end load 1.57
# round 64, try 1: quiet at 1.57, start load 1.57, end load 1.59
# round 65, try 1: quiet at 1.59, start load 1.59, end load 1.81
# round 66, try 1: quiet at 1.81, start load 1.81, end load 1.99
# round 67, try 1: quiet at 1.99, start load 1.99, end load 2.07
# round 68, try 1: quiet at 1.91, start load 1.91, end load 1.86
# round 69, try 1: quiet at 1.86, start load 1.86, end load 2.09
# round 70, try 1: quiet at 1.89, start load 1.89, end load 2.25
# round 71, try 1: quiet at 1.80, start load 1.80, end load 1.62
# round 72, try 1: quiet at 1.62, start load 1.62, end load 1.51
# round 73, try 1: quiet at 1.51, start load 1.51, end load 1.60
# round 74, try 1: quiet at 1.60, start load 1.60, end load 1.46
# round 75, try 1: quiet at 1.46, start load 1.46, end load 1.40
# round 76, try 1: quiet at 1.40, start load 1.40, end load 1.38
# round 77, try 1: quiet at 1.38, start load 1.38, end load 1.57
# round 78, try 1: quiet at 1.57, start load 1.57, end load 1.66
# round 79, try 1: quiet at 1.66, start load 1.66, end load 1.52
# round 80, try 1: quiet at 1.52, start load 1.52, end load 1.48
# round 81, try 1: quiet at 1.48, start load 1.48, end load 1.54
# round 82, try 1: quiet at 1.54, start load 1.54, end load 1.70
# round 83, try 1: quiet at 1.70, start load 1.70, end load 1.82
# round 84, try 1: quiet at 1.82, start load 1.82, end load 2.04
# round 85, try 1: quiet at 1.85, start load 1.85, end load 1.96
# round 86, try 1: quiet at 1.96, start load 1.96, end load 1.83
# round 87, try 1: quiet at 1.83, start load 1.83, end load 1.72
# round 88, try 1: quiet at 1.72, start load 1.72, end load 2.26
# round 89, try 1: quiet at 1.77, start load 1.77, end load 2.92
# round 90, try 1: quiet at 1.95, start load 1.95, end load 1.82
# round 91, try 1: quiet at 1.82, start load 1.82, end load 2.36
# round 92, try 1: quiet at 1.74, start load 1.74, end load 1.72
# round 93, try 1: quiet at 1.72, start load 1.72, end load 1.82
# round 94, try 1: quiet at 1.82, start load 1.82, end load 1.70
# round 95, try 1: quiet at 1.70, start load 1.70, end load 1.69
# round 96, try 1: quiet at 1.69, start load 1.69, end load 1.64
# round 97, try 1: quiet at 1.64, start load 1.64, end load 1.96
# round 98, try 1: quiet at 1.96, start load 1.96, end load 1.97
# round 99, try 1: quiet at 1.97, start load 1.97, end load 1.70
# round 100, try 1: quiet at 1.70, start load 1.70, end load 1.61

# slow counts against repset: Fisher's p, power at 0.05/8, rounds for 80 % power
body          runtime  variant           slow       repset    p        power  rounds
square-roots  bun      collection-first  0 of 100   0 of 100  1.00     0.000  200
square-roots  bun      empty-first       0 of 100   0 of 100  1.00     0.000  200
walk-objects  bun      collection-first  0 of 100   0 of 100  1.00     0.000  200
walk-objects  bun      empty-first       0 of 100   0 of 100  1.00     0.000  200
square-roots  node     collection-first  0 of 100   0 of 100  1.00     0.000  200
square-roots  node     empty-first       0 of 100   0 of 100  1.00     0.000  200
walk-objects  node     collection-first  4 of 100   0 of 100  0.121    0.019  200
walk-objects  node     empty-first       15 of 100  0 of 100  3.46e-5  0.973  75
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-empty-estimates.txt"
  lang="text"
-->

```text
# start 2026-12-06T08:14:58.713Z: repset 704a247, tree clean, dist current
# arguments: --measure empty --rounds 12 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# measure empty: variants repset, after-body
# runtimes node,bun: bodies walk-objects, square-roots
# bench scripts/design/timing/timing-loop-variants.bench.ts
# round 1, try 1: quiet at 1.55, start load 1.55, end load 1.53
# round 2, try 1: quiet at 1.53, start load 1.53, end load 1.94
# round 3, try 1: quiet at 1.94, start load 1.94, end load 1.88
# round 4, try 1: quiet at 1.88, start load 1.88, end load 1.75
# round 5, try 1: quiet at 1.75, start load 1.75, end load 1.69
# round 6, try 1: quiet at 1.69, start load 1.69, end load 1.92
# round 7, try 1: quiet at 1.92, start load 1.92, end load 2.08
# round 8, try 1: quiet at 1.77, start load 1.77, end load 1.75
# round 9, try 1: quiet at 1.75, start load 1.75, end load 1.65
# round 10, try 1: quiet at 1.65, start load 1.65, end load 1.74
# round 11, try 1: quiet at 1.74, start load 1.74, end load 2.03
# round 12, try 1: quiet at 1.81, start load 1.81, end load 1.58

# estimates over repset: ratio over the paired rounds, interval at joint level 1 − 0.05/4
body          runtime  variant     ratio      low        high
square-roots  bun      after-body  +39.80 %   +35.02 %   +42.22 %
walk-objects  bun      after-body  +36.21 %   +34.39 %   +37.97 %
square-roots  node     after-body  +803.19 %  +793.08 %  +812.26 %
walk-objects  node     after-body  +805.79 %  +794.52 %  +807.96 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/timing-loop-variants-timing-loop-variants-empty-processes.txt"
  lang="text"
-->

```text
# start 2026-12-06T08:14:58.713Z: repset 704a247, tree clean, dist current
# arguments: --measure empty --rounds 12 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# measure empty: variants repset, after-body
# runtimes node,bun: bodies walk-objects, square-roots
# bench scripts/design/timing/timing-loop-variants.bench.ts
# round 1, try 1: quiet at 1.55, start load 1.55, end load 1.53
# round 2, try 1: quiet at 1.53, start load 1.53, end load 1.94
# round 3, try 1: quiet at 1.94, start load 1.94, end load 1.88
# round 4, try 1: quiet at 1.88, start load 1.88, end load 1.75
# round 5, try 1: quiet at 1.75, start load 1.75, end load 1.69
# round 6, try 1: quiet at 1.69, start load 1.69, end load 1.92
# round 7, try 1: quiet at 1.92, start load 1.92, end load 2.08
# round 8, try 1: quiet at 1.77, start load 1.77, end load 1.75
# round 9, try 1: quiet at 1.75, start load 1.75, end load 1.65
# round 10, try 1: quiet at 1.65, start load 1.65, end load 1.74
# round 11, try 1: quiet at 1.74, start load 1.74, end load 2.03
# round 12, try 1: quiet at 1.81, start load 1.81, end load 1.58

# processes: median in ns per call; slow: over 10 % above the body and runtime's fastest
body          runtime  variant     processes  median  slow
square-roots  bun      after-body  12         1.76    12
square-roots  bun      repset      12         1.25    1
walk-objects  bun      after-body  12         1.58    12
walk-objects  bun      repset      12         1.15    0
square-roots  node     after-body  12         3.63    12
square-roots  node     repset      12         0.40    0
walk-objects  node     after-body  12         3.63    12
walk-objects  node     repset      12         0.40    0
```

<!-- /docs -->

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

repset starts every child process with `--expose-gc`. A child that measures fails when it finds no
collector (`exposedGc`, `src/measure/measure.ts:385`). A child that runs a case once, without timing
it, needs none (`runOnce`, `src/child.ts:120`).

**Why.**
[The collection before timing](#9-a-forced-collection-before-every-timing-attempt-with-one-state-alive)
needs a collector. A child without one fails in phase `child` rather than skip the collection and
read a different heap ([vision principle 8, Diagnose loudly](../../VISION.md#principles)).

**Revisit when** a runtime exposes a collector another way.

### 20. Under Bun, the child loads as few modules as it can

A child process loads only what measuring needs: the measuring code, the `bench` function, the code
that talks to the parent, a few generic helpers and Node built-ins. A benchmark file that imports
`bench` from the package entry also loads `options.js`, since the entry exports its `defineConfig`
(`src/index.ts:2`). `options.js` imports `node:fs`, `node:path` and `node:url`.

**Why.** Under Bun, loaded module code moves timed calls even when it never runs, in either
direction. No report set holds that measurement, so its size is on the list of figures
[not yet measured](README.md#not-yet-measured).

**Revisit when** a sweep sizes the effect of an ordinary benchmark file's imports.

### 21. Collections are counted only on Node

On Node, repset counts the `gc` performance entries that fall inside the timing window, and waits
two timer turns for Node to deliver them. It counts young-generation collections, a scavenge or V8's
minor mark-sweep, and full mark-compacts. Incremental-marking steps and weak-callback processing are
parts of a collection, not collections of their own, so it leaves them out
(`src/measure/collections.ts:7-20,99-102`). Under Bun, it counts none.

**Why.** The count tells a body that allocated from one that did not. Bun lists no `gc` entry type,
so repset starts no observer there and reports no collections.

**Revisit when** Bun delivers `gc` entries.

### 22. Top-level `await` is allowed

The child awaits the benchmark file's import, so top-level `await` finishes before cases register.

**Why.** A WebAssembly module's setup needs it. `top-level-await.ts` compared a bench file that
awaits a timer at top level with the same file without it, over 100 rounds on the M2 Max, lightly
loaded. At the joint level of 99.2 %, the waiting file moved no reading by 1 % on five of the six
bodies and runtimes: Node's `each` read −0.23 % to +0.91 %, the 100 µs loop −0.02 % to +0.00 % on
Node and −0.15 % to +0.32 % on Bun, and Bun's `each` and `inlined` +0.00 %. On Node's `inlined` the
interval ran −0.00 % to +1.69 %, so a shift under 1.69 % is not ruled out there. Of that body's
processes, 16 of 100 waiting ones read slow and 5 of 100 plain ones; the script tests no difference
between those counts. repset does not warn about top-level `await`, and Node's `inlined` keeps the
item on the list of figures [not yet measured](README.md#not-yet-measured).

The figures in this record come from `node --import tsx scripts/design/timing/top-level-await.ts` on
`top-level-await`:

<!-- docs CODE
  src="../../scripts/design/tables/top-level-await-top-level-await-estimates.txt"
  lang="text"
-->

```text
# start 2026-12-06T08:58:16.923Z: repset 704a247, tree clean, dist current
# arguments: --rounds 100 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# runtimes node,bun: bodies each, inlined, square-roots
# plain scripts/design/timing/without-top-level-await.bench.ts
# waiting scripts/design/timing/with-top-level-await.bench.ts
# round 1, try 1: quiet at 1.61, start load 1.61, end load 1.51
# round 2, try 1: quiet at 1.51, start load 1.51, end load 1.87
# round 3, try 1: quiet at 1.87, start load 1.87, end load 2.07
# round 4, try 1: quiet at 1.72, start load 1.72, end load 2.07
# round 5, try 1: quiet at 1.80, start load 1.80, end load 1.67
# round 6, try 1: quiet at 1.67, start load 1.67, end load 1.48
# round 7, try 1: quiet at 1.48, start load 1.48, end load 1.41
# round 8, try 1: quiet at 1.41, start load 1.41, end load 1.55
# round 9, try 1: quiet at 1.55, start load 1.55, end load 1.65
# round 10, try 1: quiet at 1.65, start load 1.65, end load 1.47
# round 11, try 1: quiet at 1.47, start load 1.47, end load 1.79
# round 12, try 1: quiet at 1.79, start load 1.79, end load 1.92
# round 13, try 1: quiet at 1.92, start load 1.92, end load 1.78
# round 14, try 1: quiet at 1.78, start load 1.78, end load 1.63
# round 15, try 1: quiet at 1.63, start load 1.63, end load 1.82
# round 16, try 1: quiet at 1.82, start load 1.82, end load 2.05
# round 17, try 1: quiet at 1.79, start load 1.79, end load 1.71
# round 18, try 1: quiet at 1.71, start load 1.71, end load 1.85
# round 19, try 1: quiet at 1.85, start load 1.85, end load 1.76
# round 20, try 1: quiet at 1.76, start load 1.76, end load 1.57
# round 21, try 1: quiet at 1.57, start load 1.57, end load 1.61
# round 22, try 1: quiet at 1.61, start load 1.61, end load 1.63
# round 23, try 1: quiet at 1.63, start load 1.63, end load 1.71
# round 24, try 1: quiet at 1.71, start load 1.71, end load 1.72
# round 25, try 1: quiet at 1.72, start load 1.72, end load 2.03
# round 26, try 1: quiet at 1.59, start load 1.59, end load 1.49
# round 27, try 1: quiet at 1.49, start load 1.49, end load 1.39
# round 28, try 1: quiet at 1.39, start load 1.39, end load 1.49
# round 29, try 1: quiet at 1.49, start load 1.49, end load 1.42
# round 30, try 1: quiet at 1.42, start load 1.42, end load 1.56
# round 31, try 1: quiet at 1.56, start load 1.56, end load 1.37
# round 32, try 1: quiet at 1.37, start load 1.37, end load 1.34
# round 33, try 1: quiet at 1.34, start load 1.34, end load 1.44
# round 34, try 1: quiet at 1.44, start load 1.44, end load 1.59
# round 35, try 1: quiet at 1.59, start load 1.59, end load 1.42
# round 36, try 1: quiet at 1.42, start load 1.42, end load 1.46
# round 37, try 1: quiet at 1.46, start load 1.46, end load 1.33
# round 38, try 1: quiet at 1.33, start load 1.33, end load 1.80
# round 39, try 1: quiet at 1.80, start load 1.80, end load 1.73
# round 40, try 1: quiet at 1.73, start load 1.73, end load 1.75
# round 41, try 1: quiet at 1.75, start load 1.75, end load 1.89
# round 42, try 1: quiet at 1.89, start load 1.89, end load 2.81
# round 43, try 1: quiet at 1.91, start load 1.91, end load 1.81
# round 44, try 1: quiet at 1.81, start load 1.81, end load 1.80
# round 45, try 1: quiet at 1.80, start load 1.80, end load 1.81
# round 46, try 1: quiet at 1.81, start load 1.81, end load 1.89
# round 47, try 1: quiet at 1.89, start load 1.89, end load 2.21
# round 48, try 1: quiet at 1.73, start load 1.73, end load 1.74
# round 49, try 1: quiet at 1.74, start load 1.74, end load 2.03
# round 50, try 1: quiet at 1.97, start load 1.97, end load 1.99
# round 51, try 1: quiet at 1.99, start load 1.99, end load 1.78
# round 52, try 1: quiet at 1.78, start load 1.78, end load 1.65
# round 53, try 1: quiet at 1.65, start load 1.65, end load 2.19
# round 54, try 1: quiet at 1.92, start load 1.92, end load 1.86
# round 55, try 1: quiet at 1.86, start load 1.86, end load 1.92
# round 56, try 1: quiet at 1.92, start load 1.92, end load 1.60
# round 57, try 1: quiet at 1.60, start load 1.60, end load 1.51
# round 58, try 1: quiet at 1.51, start load 1.51, end load 1.51
# round 59, try 1: quiet at 1.51, start load 1.51, end load 1.56
# round 60, try 1: quiet at 1.56, start load 1.56, end load 1.58
# round 61, try 1: quiet at 1.58, start load 1.58, end load 1.49
# round 62, try 1: quiet at 1.49, start load 1.49, end load 1.85
# round 63, try 1: quiet at 1.85, start load 1.85, end load 1.68
# round 64, try 1: quiet at 1.68, start load 1.68, end load 1.55
# round 65, try 1: quiet at 1.55, start load 1.55, end load 1.53
# round 66, try 1: quiet at 1.53, start load 1.53, end load 1.51
# round 67, try 1: quiet at 1.51, start load 1.51, end load 1.60
# round 68, try 1: quiet at 1.60, start load 1.60, end load 1.71
# round 69, try 1: quiet at 1.71, start load 1.71, end load 1.57
# round 70, try 1: quiet at 1.57, start load 1.57, end load 1.87
# round 71, try 1: quiet at 1.87, start load 1.87, end load 1.75
# round 72, try 1: quiet at 1.75, start load 1.75, end load 1.75
# round 73, try 1: quiet at 1.75, start load 1.75, end load 1.61
# round 74, try 1: quiet at 1.61, start load 1.61, end load 1.80
# round 75, try 1: quiet at 1.80, start load 1.80, end load 1.84
# round 76, try 1: quiet at 1.84, start load 1.84, end load 2.11
# round 77, try 1: quiet at 1.98, start load 1.98, end load 1.83
# round 78, try 1: quiet at 1.83, start load 1.83, end load 2.02
# round 79, try 1: quiet at 1.56, start load 1.56, end load 1.48
# round 80, try 1: quiet at 1.48, start load 1.48, end load 1.42
# round 81, try 1: quiet at 1.42, start load 1.42, end load 1.40
# round 82, try 1: quiet at 1.40, start load 1.40, end load 1.42
# round 83, try 1: quiet at 1.42, start load 1.42, end load 1.75
# round 84, try 1: quiet at 1.75, start load 1.75, end load 1.95
# round 85, try 1: quiet at 1.95, start load 1.95, end load 1.94
# round 86, try 1: quiet at 1.94, start load 1.94, end load 1.68
# round 87, try 1: quiet at 1.68, start load 1.68, end load 1.81
# round 88, try 1: quiet at 1.81, start load 1.81, end load 1.59
# round 89, try 1: quiet at 1.59, start load 1.59, end load 1.86
# round 90, try 1: quiet at 1.86, start load 1.86, end load 1.69
# round 91, try 1: quiet at 1.69, start load 1.69, end load 1.56
# round 92, try 1: quiet at 1.56, start load 1.56, end load 1.56
# round 93, try 1: quiet at 1.56, start load 1.56, end load 1.60
# round 94, try 1: quiet at 1.60, start load 1.60, end load 1.57
# round 95, try 1: quiet at 1.57, start load 1.57, end load 1.59
# round 96, try 1: quiet at 1.59, start load 1.59, end load 1.49
# round 97, try 1: quiet at 1.49, start load 1.49, end load 1.69
# round 98, try 1: quiet at 1.69, start load 1.69, end load 1.94
# round 99, try 1: quiet at 1.94, start load 1.94, end load 1.75
# round 100, try 1: quiet at 1.75, start load 1.75, end load 1.54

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
# start 2026-12-06T08:58:16.923Z: repset 704a247, tree clean, dist current
# arguments: --rounds 100 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# runtimes node,bun: bodies each, inlined, square-roots
# plain scripts/design/timing/without-top-level-await.bench.ts
# waiting scripts/design/timing/with-top-level-await.bench.ts
# round 1, try 1: quiet at 1.61, start load 1.61, end load 1.51
# round 2, try 1: quiet at 1.51, start load 1.51, end load 1.87
# round 3, try 1: quiet at 1.87, start load 1.87, end load 2.07
# round 4, try 1: quiet at 1.72, start load 1.72, end load 2.07
# round 5, try 1: quiet at 1.80, start load 1.80, end load 1.67
# round 6, try 1: quiet at 1.67, start load 1.67, end load 1.48
# round 7, try 1: quiet at 1.48, start load 1.48, end load 1.41
# round 8, try 1: quiet at 1.41, start load 1.41, end load 1.55
# round 9, try 1: quiet at 1.55, start load 1.55, end load 1.65
# round 10, try 1: quiet at 1.65, start load 1.65, end load 1.47
# round 11, try 1: quiet at 1.47, start load 1.47, end load 1.79
# round 12, try 1: quiet at 1.79, start load 1.79, end load 1.92
# round 13, try 1: quiet at 1.92, start load 1.92, end load 1.78
# round 14, try 1: quiet at 1.78, start load 1.78, end load 1.63
# round 15, try 1: quiet at 1.63, start load 1.63, end load 1.82
# round 16, try 1: quiet at 1.82, start load 1.82, end load 2.05
# round 17, try 1: quiet at 1.79, start load 1.79, end load 1.71
# round 18, try 1: quiet at 1.71, start load 1.71, end load 1.85
# round 19, try 1: quiet at 1.85, start load 1.85, end load 1.76
# round 20, try 1: quiet at 1.76, start load 1.76, end load 1.57
# round 21, try 1: quiet at 1.57, start load 1.57, end load 1.61
# round 22, try 1: quiet at 1.61, start load 1.61, end load 1.63
# round 23, try 1: quiet at 1.63, start load 1.63, end load 1.71
# round 24, try 1: quiet at 1.71, start load 1.71, end load 1.72
# round 25, try 1: quiet at 1.72, start load 1.72, end load 2.03
# round 26, try 1: quiet at 1.59, start load 1.59, end load 1.49
# round 27, try 1: quiet at 1.49, start load 1.49, end load 1.39
# round 28, try 1: quiet at 1.39, start load 1.39, end load 1.49
# round 29, try 1: quiet at 1.49, start load 1.49, end load 1.42
# round 30, try 1: quiet at 1.42, start load 1.42, end load 1.56
# round 31, try 1: quiet at 1.56, start load 1.56, end load 1.37
# round 32, try 1: quiet at 1.37, start load 1.37, end load 1.34
# round 33, try 1: quiet at 1.34, start load 1.34, end load 1.44
# round 34, try 1: quiet at 1.44, start load 1.44, end load 1.59
# round 35, try 1: quiet at 1.59, start load 1.59, end load 1.42
# round 36, try 1: quiet at 1.42, start load 1.42, end load 1.46
# round 37, try 1: quiet at 1.46, start load 1.46, end load 1.33
# round 38, try 1: quiet at 1.33, start load 1.33, end load 1.80
# round 39, try 1: quiet at 1.80, start load 1.80, end load 1.73
# round 40, try 1: quiet at 1.73, start load 1.73, end load 1.75
# round 41, try 1: quiet at 1.75, start load 1.75, end load 1.89
# round 42, try 1: quiet at 1.89, start load 1.89, end load 2.81
# round 43, try 1: quiet at 1.91, start load 1.91, end load 1.81
# round 44, try 1: quiet at 1.81, start load 1.81, end load 1.80
# round 45, try 1: quiet at 1.80, start load 1.80, end load 1.81
# round 46, try 1: quiet at 1.81, start load 1.81, end load 1.89
# round 47, try 1: quiet at 1.89, start load 1.89, end load 2.21
# round 48, try 1: quiet at 1.73, start load 1.73, end load 1.74
# round 49, try 1: quiet at 1.74, start load 1.74, end load 2.03
# round 50, try 1: quiet at 1.97, start load 1.97, end load 1.99
# round 51, try 1: quiet at 1.99, start load 1.99, end load 1.78
# round 52, try 1: quiet at 1.78, start load 1.78, end load 1.65
# round 53, try 1: quiet at 1.65, start load 1.65, end load 2.19
# round 54, try 1: quiet at 1.92, start load 1.92, end load 1.86
# round 55, try 1: quiet at 1.86, start load 1.86, end load 1.92
# round 56, try 1: quiet at 1.92, start load 1.92, end load 1.60
# round 57, try 1: quiet at 1.60, start load 1.60, end load 1.51
# round 58, try 1: quiet at 1.51, start load 1.51, end load 1.51
# round 59, try 1: quiet at 1.51, start load 1.51, end load 1.56
# round 60, try 1: quiet at 1.56, start load 1.56, end load 1.58
# round 61, try 1: quiet at 1.58, start load 1.58, end load 1.49
# round 62, try 1: quiet at 1.49, start load 1.49, end load 1.85
# round 63, try 1: quiet at 1.85, start load 1.85, end load 1.68
# round 64, try 1: quiet at 1.68, start load 1.68, end load 1.55
# round 65, try 1: quiet at 1.55, start load 1.55, end load 1.53
# round 66, try 1: quiet at 1.53, start load 1.53, end load 1.51
# round 67, try 1: quiet at 1.51, start load 1.51, end load 1.60
# round 68, try 1: quiet at 1.60, start load 1.60, end load 1.71
# round 69, try 1: quiet at 1.71, start load 1.71, end load 1.57
# round 70, try 1: quiet at 1.57, start load 1.57, end load 1.87
# round 71, try 1: quiet at 1.87, start load 1.87, end load 1.75
# round 72, try 1: quiet at 1.75, start load 1.75, end load 1.75
# round 73, try 1: quiet at 1.75, start load 1.75, end load 1.61
# round 74, try 1: quiet at 1.61, start load 1.61, end load 1.80
# round 75, try 1: quiet at 1.80, start load 1.80, end load 1.84
# round 76, try 1: quiet at 1.84, start load 1.84, end load 2.11
# round 77, try 1: quiet at 1.98, start load 1.98, end load 1.83
# round 78, try 1: quiet at 1.83, start load 1.83, end load 2.02
# round 79, try 1: quiet at 1.56, start load 1.56, end load 1.48
# round 80, try 1: quiet at 1.48, start load 1.48, end load 1.42
# round 81, try 1: quiet at 1.42, start load 1.42, end load 1.40
# round 82, try 1: quiet at 1.40, start load 1.40, end load 1.42
# round 83, try 1: quiet at 1.42, start load 1.42, end load 1.75
# round 84, try 1: quiet at 1.75, start load 1.75, end load 1.95
# round 85, try 1: quiet at 1.95, start load 1.95, end load 1.94
# round 86, try 1: quiet at 1.94, start load 1.94, end load 1.68
# round 87, try 1: quiet at 1.68, start load 1.68, end load 1.81
# round 88, try 1: quiet at 1.81, start load 1.81, end load 1.59
# round 89, try 1: quiet at 1.59, start load 1.59, end load 1.86
# round 90, try 1: quiet at 1.86, start load 1.86, end load 1.69
# round 91, try 1: quiet at 1.69, start load 1.69, end load 1.56
# round 92, try 1: quiet at 1.56, start load 1.56, end load 1.56
# round 93, try 1: quiet at 1.56, start load 1.56, end load 1.60
# round 94, try 1: quiet at 1.60, start load 1.60, end load 1.57
# round 95, try 1: quiet at 1.57, start load 1.57, end load 1.59
# round 96, try 1: quiet at 1.59, start load 1.59, end load 1.49
# round 97, try 1: quiet at 1.49, start load 1.49, end load 1.69
# round 98, try 1: quiet at 1.69, start load 1.69, end load 1.94
# round 99, try 1: quiet at 1.94, start load 1.94, end load 1.75
# round 100, try 1: quiet at 1.75, start load 1.75, end load 1.54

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
