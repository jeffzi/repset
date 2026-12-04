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
