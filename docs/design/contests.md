# Contests

How repset tells two or more functions apart, and why. Those functions are a contest's contenders.
This document groups the records by topic:

- [Scheduling](#scheduling), why a contest repeats and how it orders contenders
- [Judging](#judging), how it judges a pair
- [How many repetitions](#how-many-repetitions) it runs

Each record states a decision and why repset made it. Some records also name what was tried instead,
and some say when to measure the choice again. Terms such as sweep, p value, null distribution,
family error rate, clock step, A/A contest and spread are defined in the
[glossary](README.md#glossary).

## Scheduling

### 1. Repetitions of fresh processes, one per contender, back to back

A contest runs in repetitions. Each repetition starts one fresh process per contender and runs those
processes back to back. The contest then judges the repetitions together.

**Why.** One process per contender cannot order two contenders. On a lightly loaded machine, two
processes of identical code read up to 42 % apart on Node and 10 % on Bun; under heavy load, Bun's
reached 185 %. How noisy a benchmark is also varies about 20 times from one benchmark to the next on
that machine. Its body's size does not predict it. Over seven bodies, the rank correlation between
size and noise was −0.11 on Node and +0.41 on Bun, and it changed sign from one run to the next.
Repeating in fresh processes lets a test see through that noise.

Running a repetition's processes back to back helps further: they share the machine's state. For 3
of 14 bodies on the lightly loaded machine, and 4 of 13 on a continuous integration (CI) runner,
pairing cut the variance the test has to see through by half or more. Where it did not help, the
variance rose by at most 15 %, within the sampling error of 100 repetitions.

**Tried instead.**

- **A rank from one run, called past a noise floor per runtime.** No floor works for both quiet and
  noisy benchmarks. A floor of 14.2 % still ranks identical code 11 to 13 % of the time at an 8.9 %
  spread. It finds only 7 to 11 % of real 10 % gaps at a 3 % spread. A floor of 5 % finds 94 to 95 %
  of those gaps, but ranks identical code 45 to 60 % of the time at the 8.9 % spread. Each range
  spans the normal and contaminated models of [record 4](#4-an-exact-signed-rank-test)'s simulation.
  The normal model draws each process's log median from a normal distribution. The contaminated
  model also has 5 % of processes read 5 standard deviations of the normal part slow.
- **Verdicts in a comparison tool such as gymrat.** Its unit is a revision, and it has no way to
  compare two contenders of one revision. Only repset starts the processes and knows which cases
  contend.

The figures in this record come from `uv run scripts/design/contests/noise.py` and `pairing.py`, run
on each A/A report of [record 8](#8-the-default-the-fewest-repetitions-that-survive-one-dissent)
alone, and from `simulate.py` at its defaults.

**Revisit when** a runtime's process-to-process spread drops under the gaps users care about.

### 2. A random order per repetition, from a recorded seed

Each repetition runs its contenders in a random order, drawn from a seeded generator. The report
records the seed.

**Why.** A random order makes each paired difference symmetric about zero when the contenders are
equal, whatever effect a process's position has. That makes the signed-rank test exact. A random
order also works at any repetition count. Over the four A/A runs of
[record 8](#8-the-default-the-fewest-repetitions-that-survive-one-dissent), the process that ran
second read on average 0.2 % faster than the first on Node and 0.3 % faster on Bun, and no body's 95
% interval for its position effect excluded zero.

**Tried instead.**

- **A fixed order.** The test is then valid only if position has no effect.
- **A Williams order**, which balances positions only over whole cycles of orders. For an odd number
  of contenders, a cycle takes twice as many repetitions as there are contenders, so the count
  cannot be chosen freely.

The figures in this record come from `uv run scripts/design/contests/order.py`, run on the four A/A
reports together.

**Revisit when** a sweep finds a position effect larger than a percent.

## Judging

### 3. The statistic: the log ratio of two processes' medians

For each pair of contenders a and b, each repetition yields one number: `ln(median_b / median_a)`,
the log ratio of the two processes' medians per call.

**Why.** The process is the unit: its samples are not independent repeats of the contender. The
noise is multiplicative, since a slow repetition slows both contenders by a factor. The log ratio
does not move with that factor.

**Tried instead.** Raw differences of the medians, which give slow repetitions more weight. A
process's samples as repeats.

**Revisit when** a body's noise turns out to add rather than multiply.

### 4. An exact signed-rank test

Each pair gets a two-sided signed-rank test over its repetitions' log ratios. The test counts the
null distribution over every sign pattern, with no random draw. The counts are exact up to about 53
repetitions; past that, the distribution is built from probabilities that round.

**Why.** One slow process moves the statistic by at most its rank. That matters because slow
processes are common: in the lightly loaded A/A run, Node's slowest process read 42 % slower than
the median of its contender's processes.

The power figures in this document come from a simulation, seeded with 7, that runs 2000 contests
per figure. It draws each process's log median from a normal distribution scaled so that a
repetition's log ratio has a stated standard deviation, its spread. Noise that both processes of a
repetition share cancels in their log ratio, so the model leaves it out. Beside this normal model it
reports a contaminated one, in which 5 % of processes read 5 standard deviations of the normal part
slow. Both values are provisional: they are on the list of figures
[not yet measured](README.md#not-yet-measured). At 7 repetitions and a 3 % spread, the test found a
5 % gap 93 % of the time under the normal model and 89 % under the contaminated one. It called
identical code 4 % and 5 % of the time.

**Tried instead.**

- **A sign test.** It ignores magnitudes and finds much less. In the same simulation, at 8
  repetitions and a 6 % spread, it found 15 % of 5 % gaps under the normal model and 25 % under the
  contaminated one, where the signed rank found 45 % and 54 %.
- **A paired t-test, or a sign-flip test on the mean.** Both test the mean of the log ratios. One
  slow process dominates the mean.
- **A bootstrap**, which resamples the repetitions to estimate the interval. At a handful of
  repetitions its interval is too narrow to trust.
- **A Bayesian signed-rank test**, which returns the probability that one contender is faster in
  place of a p value. It has no guaranteed error rate.

Exactness costs time as repetitions grow: on the M2 Max, judging one pair took 0.09 s at 200
repetitions and 7.3 s at 800, the median of 5 runs each at a one-minute load of 1.2.

The figures in this record come from `uv run scripts/design/contests/noise.py` on the lightly loaded
A/A report, and from `node --import tsx scripts/design/contests/judge-cost.ts` and
`uv run scripts/design/contests/simulate.py`, both at their defaults.

**Revisit when** contests routinely run hundreds of repetitions.

### 5. Holm over every pair of a contest

repset corrects the p values of every pair of a contest with Holm's method, at a family error rate
of 0.05.

**Why.** A user acts on each "A is faster than B" on its own, so one false claim is the error that
costs them. Holm's correction holds that error at 5 % per contest, whichever contenders really
differ, and assumes nothing about how the tests depend on each other. Each contest is its own
question, so repset does not correct across contests.

The simulation of [record 4](#4-an-exact-signed-rank-test) ran 4 contenders at 8 repetitions and a 3
% spread. There, Holm over every pair made a false claim 5.2 % of the time under the normal model
and 4.2 % under the contaminated one. Both sit within the half a point of sampling error that 2000
contests leave. It found 96 % and 93 % of real gaps. Without a correction, a false claim came 19.9 %
and 18.0 % of the time.

**Tried instead.**

- **Dividing 0.05 by the number of pairs.** Holm rejects everything this does, and sometimes more.
- **Step-up corrections stronger than Holm's**, which start from the largest p value and stop at the
  first one under its threshold. They hold their error rate only when the tests depend positively,
  rising and falling together. Pairs that share a contender depend negatively: `ln(B/A)` and
  `ln(C/B)` share B with opposite signs.
- **A false-discovery-rate correction**, which bounds the expected share of false claims among the
  claims made. It allows false rank claims, and with a few pairs it adds little power.
- **Testing only neighbors after sorting.** It found 46 % of real gaps under the normal model and 43
  % under the contaminated one, and it never tests first against last, so its ranks rest on claims
  no test made.
- **A Friedman test with rank-based follow-up tests**, which ranks the contenders within each
  repetition and compares those ranks. Each pair's result depends on which other contenders are in
  the contest.

The simulated figures in this record come from `uv run scripts/design/contests/simulate.py` at its
defaults: seed 7, 2000 contests per figure, and the normal and contaminated models of record 4.

**Revisit when** contests with many contenders become common and lose power to the correction.

### 6. The effect: a Hodges–Lehmann ratio with an exact interval

The ratio a contest shows for a pair, such as `1.08×`, is e raised to the Hodges–Lehmann estimate of
its log ratio, with an exact interval at the level `1 − 0.05 / pairs`.

**Why.** The Hodges–Lehmann estimate is the median of the averages of every two repetitions' log
ratios, each repetition paired with itself included. It is the estimate the signed-rank test is
built on, so the ratio and the verdict cannot point opposite ways. The interval holds every ratio
the signed-rank test at that level would not reject. Setting it at `1 − 0.05 / pairs` makes a
contest's intervals cover together at 95 %. An ordinary 95 % interval on a tied pair could exclude
1, and read as a gap the contest did not prove.

With three or more contenders, a pair can be proven while its interval still contains 1×. The
verdict steps down through Holm's thresholds: `0.05 / pairs` for the smallest p, then
`0.05 / (pairs − 1)` for the next, and so on. Every interval keeps the fixed level
`1 − 0.05 / pairs`, so that the contest's intervals cover together at 95 %. For example, with 3
contenders at 8 repetitions, a pair with p = 6 / 256 ≈ 0.023 is proven at Holm's second step, under
0.025. Its interval at `1 − 0.05 / 3` still spans 1×. With two contenders the two levels coincide,
so the levels cannot set the verdict and the interval apart. The
[timer floor](#7-a-pair-within-125-clock-steps-per-call-is-tied) still can: it withholds the verdict
of a pair whose interval excludes 1×.

**Tried instead.** The median of the per-repetition ratios. Read in windows of 7 repetitions over
the four A/A runs of [record 8](#8-the-default-the-fewest-repetitions-that-survive-one-dissent), it
pointed against the test in 44 of 770 windows. Over that record's 20 runs of contenders built apart,
it pointed against the test in none of 120.

The figures in this record come from `uv run scripts/design/contests/estimate.py`, run on each A/A
report alone and on the 20 gap reports together.

**Revisit when** the report gains a statistic other than each process's median.

### A worked example: one proven pair

The contest in `examples/compare.bench.ts` removes duplicates from 2000 words three ways. One run on
Node at the default 8 repetitions proved all three pairs. This is the pair `set` against
`object-keys`, with `set` as a and `object-keys` as b. Each row is one repetition: its two
processes' medians per call, the log ratio `ln(median_b / median_a)`, and that log ratio's signed
rank.

| Repetition | `set` median (ns) | `object-keys` median (ns) | Log ratio | Signed rank |
| ---------- | ----------------: | ------------------------: | --------: | ----------: |
| 1          |             19667 |                     26667 |    0.3045 |          +6 |
| 2          |             19583 |                     26500 |    0.3025 |          +4 |
| 3          |             20042 |                     25916 |    0.2570 |          +1 |
| 4          |             19166 |                     26292 |    0.3161 |          +8 |
| 5          |             19000 |                     25667 |    0.3008 |          +3 |
| 6          |             19583 |                     26334 |    0.2962 |          +2 |
| 7          |             19459 |                     26375 |    0.3041 |          +5 |
| 8          |             19125 |                     26084 |    0.3103 |          +7 |

The ranks order the log ratios by size, smallest first. Every log ratio is positive, so every rank
keeps a plus sign, and the positive ranks sum to 36, the most 8 ranks can reach.

The exact p counts sign patterns. Of the 2⁸ = 256 ways to sign 8 ranks, two are this extreme: all
plus and all minus. The two-sided p is 2 / 256 ≈ 0.0078.

Holm's correction multiplies the smallest p of the contest by its 3 pairs. The other two pairs also
had p = 2 / 256, so each pair's adjusted p is 3 × 2 / 256 ≈ 0.023. That is under 0.05, so the pair
is proven: `set` is faster.

The Hodges–Lehmann estimate takes the median of the 36 averages of every two log ratios, each
repetition paired with itself included. That median is 0.3029, so the ratio is e^0.3029 ≈ 1.354×.
The interval holds every ratio the test at 1 − 0.05 / 3 would not reject. Here it runs from the
second-smallest to the second-largest of the 36 averages: 1.319× to 1.368×.

### 7. A pair within 1.25 clock steps per call is tied

A pair the test proves is still tied on the timer when its ratio sits within 1.25 clock steps per
call of 1×.

**Why.** A gap the clock cannot resolve is not a gap the contest proved, however small its p. A pair
is tied on the timer when its ratio sits within 1.25 times the larger of the two contenders'
`time.resolution`, over the smaller of their medians. `time.resolution` is the report's coarsest
clock step per call among a contender's measurements. The report's `tie` says why a pair has no
verdict: `timer` for this floor, `repetitions` when the test did not pass.

An A/A contest pits two copies of one function against each other. In two of the A/A contests of
[record 8](#8-the-default-the-fewest-repetitions-that-survive-one-dissent), both on Bun, the test
passed and the floor kept the pair tied. In the first, a loop under heavy load, the test passed at p
0.0025 on a gap under 0.001 %, against a floor of 0.62 %. In the second, a 100 µs body on the
lightly loaded machine, it passed at p 0.039 on a gap of 0.023 %, against a floor of 0.034 %.

`floor.bench.ts` builds such a pair on purpose: one contender runs the same loop over 2 more values
in 500. Run once at 20 repetitions on Node, at a one-minute load of 1.9, its contest proved a 0.22 %
gap at p 0.00003, under a floor of 0.54 %, and the report tied it on the timer.

**Tried instead.** No floor. The 1.25 factor is gymrat's.

The figures in this record come from `node --import tsx scripts/design/contests/analyze-aa.ts`, run
on the A/A reports and on the `floor.bench.ts` report, which `run.ts` made with
`--runtime node --contest-repetition-count 20`.

**Revisit when** a runtime's clock step changes.

## How many repetitions

### 8. The default: the fewest repetitions that survive one dissent

By default, a contest runs the smallest count n of repetitions with `4 / 2ⁿ ≤ 0.05 / pairs`.

**Why.** At that count, a pair can still pass the strictest Holm step with one repetition
disagreeing. The bound comes from counting sign patterns. Say one repetition disagrees, at the
smallest rank. On each side, two sign patterns out of 2ⁿ are at least as extreme: all repetitions
agreeing, and only the smallest rank dissenting. So the smallest two-sided p one dissent allows is 4
/ 2ⁿ. Holm's strictest step is 0.05 / pairs, and the default count is the smallest n where 4 / 2ⁿ
passes it.

That gives 7 repetitions for two contenders, 8 for three and 12 for eight. A slow process is a
normal event, so one must not veto a real gap. The default is the fewest a verdict needs, not the
count that settles noisy benchmarks. When the test leaves a pair tied, the table suggests twice as
many repetitions, through `--contest-repetition-count`. A pair tied on the timer gets no such
suggestion, since more repetitions do not help.

Three measurements back it:

- **Identical contenders, 100 repetitions.** `aa.bench.ts` holds seven bodies, each a contest of two
  identical contenders, run on Node and Bun. It ran four times. One run was on the M2 Max lightly
  loaded (a one-minute load of 1.8 at the start and 3.1 at the end). Two were under 8 and under 16
  busy worker processes (a load of up to 53). One was on a GitHub-hosted runner with an AMD EPYC
  9V45. On the runner, repset rejected Bun's allocating body as too little work to time, which left
  55 contests. None got a verdict. In two, the timer floor, not the test, kept the pair tied (see
  [record 7](#7-a-pair-within-125-clock-steps-per-call-is-tied)).
- **The same runs, in windows of 7 repetitions.** The test passed in 7, 3, 4 and 8 windows of the
  196, 196, 196 and 182 each run held.
- **Contenders built 2, 5 and 15 % apart.** `gaps.bench.ts` ran 20 times on Node and Bun at 7
  repetitions, at one-minute loads from 1.4 to 13.4. Its contests got the right verdict in 18 to 20
  of 20 runs, and never the wrong one.

**Tried instead.**

- **6 repetitions for two contenders.** At 6, the test can only reject when all six agree. In the
  simulation of [record 4](#4-an-exact-signed-rank-test), at a 3 % spread, the seventh lifts its
  power on a 5 % gap from 74 % to 93 % under the normal model. Under the contaminated model it lifts
  it to 89 %.
- **12 repetitions,** gymrat's default, which is that tool's convention rather than a power
  calculation.

The figures in this record come from `node --import tsx scripts/design/contests/analyze-aa.ts` on
the A/A reports, `analyze-gaps.ts` on the 20 gap reports, and
`uv run scripts/design/contests/simulate.py` at its defaults: seed 7, 2000 contests per figure, and
the normal and contaminated models of record 4. Each report came from
`node --import tsx scripts/design/contests/run.ts`, which records the machine, the runtimes, the
repset commit and the load beside it. The A/A runs used
`--runtime node,bun --contest-repetition-count 100`, two of them with `--load 8` and `--load 16`.
The gap runs used `--runs 20 --runtime node,bun`.

**Revisit when** contests run mostly on noisy machines, or a false verdict shows up at the default.

### 9. Each process settles its own calls per sample

No calls-per-sample count carries across repetitions: each process settles its own. A count fixed
with the `REPSET_CALLS_PER_SAMPLE` environment variable is the exception: every process runs it, and
the verdict then holds only at that count.

**Why.** A verdict must replicate everything that is not the contender. The count a process settles
can move its reading, and a count frozen in the first repetition would carry that one draw through
every repetition and hide it from the test.

An earlier, unrecorded measurement had one body reading 14 % slower at 2 calls per sample than at 4.
A rerun on the `setup-per-call` body on Node, 12 pairs of processes at a one-minute load of 1.4 to
2.0: 4 calls per sample read 0.40 % slower than 2, at p 0.37. The rerun did not reproduce the 14 %.

**Tried instead.** A count frozen from the first repetition.

The figures in this record come from `node --import tsx scripts/design/contests/count.ts` at its
defaults.

**Revisit when** a runtime's readings stop depending on the calls per sample.

Each process also keeps the full timing budget (see
[each process keeps the full budget](timing.md#17-each-process-keeps-the-full-budget)).
