# Contests

How repset tells two or more functions apart, its contenders, and why. This document groups the
records by topic: why a contest repeats and how it orders contenders, how it judges a pair, and how
many repetitions it runs.

Each record says what the code does and why. Where they apply, it also says what was tried instead
and when the choice should be measured again.

## Scheduling

### 1. Repetitions of fresh processes, one per contender, back to back

The repetition loop in `src/schedule.ts` starts one process per contender per repetition, and runs a
repetition's processes back to back. `contestOf` in `src/judge.ts` judges the repetitions.

**Why.** One process per contender cannot order two contenders. Two processes of identical code read
up to 19 % apart on Node and 25 % on Bun. How noisy a benchmark is also varies 30 to 50 times from
one benchmark to the next, and its body's size does not predict it. Repeating in fresh processes
lets a test see through that noise. Running a repetition's processes back to back helps further:
they share the machine's state. Pairing them never cost anything, and in two of three sweeps it cut
the variance the test has to see through by about half or more.

**Tried instead.**

- **A rank from one run, called past a noise floor per engine.** A floor high enough to keep false
  ranks rare on noisy benchmarks misses most real 10 % gaps on quiet ones. A floor low enough to
  find those gaps ranks identical code half the time on noisy benchmarks.
- **Verdicts in a comparison tool such as gymrat.** Its unit is a revision, and it has no way to
  compare two contenders of one revision. Only repset starts the processes and knows which cases
  contend.

**Revisit when** a runtime's process-to-process spread drops under the gaps users care about.

### 2. A random order per repetition, from a recorded seed

`seeded` and `shuffled` in `src/schedule.ts` draw each repetition's order from a seeded generator,
and the report records the seed.

**Why.** A random order makes each paired difference symmetric about zero when the contenders are
equal, whatever effect a process's position has. That makes the signed-rank test exact. A random
order also works at any repetition count. The position effects measured stayed within about half a
percent.

**Tried instead.**

- **A fixed order.** The test is then valid only if position has no effect.
- **A Williams order**, which balances positions only over whole cycles of orders. For an odd number
  of contenders, a cycle takes twice as many repetitions as there are contenders, so the count
  cannot be chosen freely.

**Revisit when** a sweep finds a position effect larger than a percent.

## Judging

### 3. The statistic: the log ratio of two processes' medians

`logRatios` in `src/judge.ts` takes, per repetition, `ln(median_b / median_a)` of the two
contenders' medians per call.

**Why.** The process is the unit: its samples are not independent repeats of the contender. The
noise is multiplicative, since a slow repetition slows both contenders by a factor. The log ratio
does not move with that factor.

**Tried instead.** Raw differences of the medians, which give slow repetitions more weight. A
process's samples as repeats.

**Revisit when** a body's noise turns out to add rather than multiply.

### 4. An exact signed-rank test

`signedRankP` in `src/judge.ts` runs a two-sided signed-rank test on each pair. It counts the null
distribution over every sign pattern, with no random draw. The counts are exact up to about 53
repetitions; past that, the distribution is built from probabilities that round.

**Why.** One slow process moves the statistic by at most its rank. That matters because slow
processes are common: on Node, the slowest of one sweep's processes read 29 % slow. In simulation,
at 7 repetitions and a 3 % spread, the test found a 5 % gap 91 % of the time and called identical
code 4 % of the time.

**Tried instead.**

- **A sign test.** It ignores magnitudes and finds much less. At 8 repetitions and a 6 % spread, it
  found 25 % of 5 % gaps, where the signed rank found 57 %.
- **A paired t-test, or a sign-flip test on the mean.** One slow process dominates the mean.
- **A bootstrap.** At a handful of repetitions its interval is too narrow to trust.
- **A Bayesian signed-rank test.** It has no guaranteed error rate.

Exactness costs time as repetitions grow: judging one pair takes about 0.1 s at 200 repetitions and
7 s at 800.

**Revisit when** contests routinely run hundreds of repetitions.

### 5. Holm over every pair of a contest

`holm` in `src/judge.ts` corrects the p values of every pair of a contest, at `ALPHA` (0.05) in
`src/schedule.ts`.

**Why.** A user acts on each "A is faster than B" on its own, so one false claim is the error that
costs them. Holm's correction holds that error at 5 % per contest, whichever contenders really
differ, and assumes nothing about how the tests depend on each other. Each contest is its own
question, so repset does not correct across contests.

In simulation with 4 contenders, Holm over every pair made a false claim 4 % of the time and found
94 % of real gaps. Without a correction it made one 18 % of the time.

**Tried instead.**

- **Dividing 0.05 by the number of pairs.** Holm rejects everything this does, and sometimes more.
- **Step-up corrections stronger than Holm's.** They need tests that depend positively. Pairs that
  share a contender depend negatively: `ln(B/A)` and `ln(C/B)` share B with opposite signs.
- **A false-discovery-rate correction.** It allows false rank claims, and with a few pairs it adds
  little power.
- **Testing only neighbors after sorting.** It found 45 % of real gaps, and it never tests first
  against last, so its ranks rest on claims no test made.
- **A Friedman test with rank-based follow-up tests.** Each pair's result depends on which other
  contenders are in the contest.

**Revisit when** contests with many contenders become common and lose power to the correction.

### 6. The effect: a Hodges–Lehmann ratio with an exact interval

`hodgesLehmann`, `ratioOf` and `signedRankInterval` in `src/judge.ts`.

**Why.** The ratio a contest shows, such as `1.08×`, is the Hodges–Lehmann estimate of the paired
log ratio. It is the estimate the signed-rank test is built on, so the ratio and the verdict cannot
point opposite ways. Its interval is set at `1 − 0.05 / pairs`, so a contest's intervals hold
together at 95 %. An ordinary 95 % interval on a tied pair could exclude 1, and read as a gap the
contest did not prove.

**Tried instead.** The median of the per-repetition ratios. On past sweeps it pointed against the
test in 14 of 248 cells.

**Revisit when** the report gains a statistic other than each process's median.

### 7. A pair within 1.25 timer steps per call is tied

`RESOLUTIONS`, `resolutionPerCall` and `tieOf` in `src/judge.ts`.

**Why.** A gap the timer cannot resolve is not a gap the contest proved, however small its p. A pair
is tied on the timer when its ratio sits within 1.25 times the larger of the two contenders'
`time.resolution`, over the smaller of their medians. `time.resolution` is the coarsest timer step
per call among a contender's measurements. The report's `tie` says why a pair has no verdict:
`timer` for this floor, `repetitions` when the test did not pass.

An A/A contest pits two copies of one function against each other. In one such contest of a loop on
Bun, the test found a 0.05 % gap. The floor, 0.6 % there, kept it from a false verdict.

**Tried instead.** No floor. The 1.25 factor is gymrat's.

**Revisit when** a runtime's timer resolution changes.

## How many repetitions

### 8. The default: the fewest repetitions that survive one dissent

`repetitionsOf` in `src/schedule.ts` runs, by default, the smallest count n with
`4 / 2^n ≤ 0.05 / pairs`.

**Why.** At that count, a pair can still pass the strictest Holm step with one repetition
disagreeing. That gives 7 repetitions for two contenders, 8 for three and 12 for eight. A slow
process is a normal event, so one must not veto a real gap. The default is the fewest a verdict
needs, not the count that settles noisy benchmarks. When the test leaves a pair tied, the table
suggests twice as many repetitions, through `--contest-repetition-count`. A pair tied on the timer
gets no such suggestion, since more repetitions do not help.

Three measurements back it. Contests of two identical contenders ran 100 repetitions on a quiet
machine, a shared continuous integration (CI) runner and a machine under heavy load. None got a
verdict, though on the quiet machine the timer floor was what kept one tied. Read in windows of 7
repetitions, the test passed at most 5 times in 84. Contenders built 2, 5 and 15 % apart got the
right verdict in 18 to 20 of 20 contests at 7 repetitions, and never the wrong one.

**Tried instead.**

- **6 repetitions for two contenders.** At 6, the test can only reject when all six agree. The
  seventh lifts its power on a 5 % gap from 79 % to 91 %.
- **12 repetitions,** gymrat's default, which is that tool's convention rather than a power
  calculation.

**Revisit when** contests run mostly on noisy machines, or a false verdict shows up at the default.

### 9. Each process settles its own count

The measuring request in `src/run.ts` carries no calls-per-sample count across repetitions. A count
fixed with `REPSET_CALLS_PER_SAMPLE` is the exception: every process runs it, and the verdict then
holds only at that count.

**Why.** A verdict must replicate everything that is not the contender, and the count a process
settles moves its reading: one body read 14 % slower at 2 calls per sample than at 4. A count frozen
in the first repetition would carry that one draw through every repetition and hide it from the
test.

**Tried instead.** A count frozen from the first repetition.

**Revisit when** a runtime's readings stop depending on the calls per sample.

Each process also keeps the full timing budget (see
[timing](timing.md#17-each-process-keeps-the-full-budget)).
