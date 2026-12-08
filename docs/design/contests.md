# Contests

How repset tells two or more functions apart, and why. Those functions are a contest's contenders.
This document groups the records by topic:

- [Scheduling](#scheduling), why a contest repeats and how it orders contenders
- [Judging](#judging), how it judges a pair
- [How many repetitions](#how-many-repetitions) it runs

Each record states a decision and why repset made it. Some records also name what was tried instead,
and some say when to measure the choice again. Terms such as body, cell, sweep, p value, null
distribution, family error rate, clock step, A/A contest, window of repetitions and spread are
defined in the [glossary](README.md#glossary).

The measured figures come from the report sets under `scripts/design/reports/`, listed with their
machine, commit and load in [their README](../../scripts/design/reports/README.md). Each record
names the scripts that read them and embeds the tables those scripts print, which
`task design-tables` writes to `scripts/design/tables/`. Five A/A sets recur: `aa-m2-light-1` and
`aa-m2-light-2` ran on the M2 Max lightly loaded, `aa-m2-load8` and `aa-m2-load16` under 8 and under
16 busy workers, and `aa-runner` on a GitHub-hosted runner with an AMD EPYC 9V45. Each holds one run
of `aa.bench.ts`: seven bodies, each a contest of two identical contenders, on Node and on Bun, at
100 repetitions.

## Scheduling

### 1. Repetitions of fresh processes, one per contender, back to back

A contest runs in repetitions. Each repetition starts one fresh process per contender and runs those
processes back to back. The contest then judges the repetitions together.

**Why.** One process per contender cannot order two contenders. Two processes of identical code read
up to 46.9 % apart on Node and 10.9 % on Bun in `aa-m2-light-1`, and up to 59.7 % and 10.0 % in
`aa-m2-light-2`. Under 8 busy workers, Bun's reached 223.3 %. On the runner, Node's reached 29.4 %
and Bun's 37.1 %.

How noisy a body is also varies from one body to the next. In the two lightly loaded runs, the
noisiest body's spread was 110 and 65 times the quietest's on Node, and 23 and 108 times on Bun.

Seven bodies cannot show whether a body's size predicts its noise. Over seven bodies, a rank
correlation must pass 0.786 to differ from zero at 0.05; over the runner's six Bun bodies, 0.886.
Across the five runs, the rank correlation between size and spread read −0.32, −0.29, −0.43, −0.11
and −0.21 on Node. On Bun it read +0.31, +0.52, −0.04, −0.18 and +0.77. None differs from zero, and
Bun's changes sign from run to run. Repeating in fresh processes lets a test see through the noise,
whatever drives it.

Running a repetition's processes back to back lets them share the machine's state, which cancels in
their log ratio. `pairing.py` divides the variance of the paired log ratio by the variance it would
have if the two processes were unrelated. A ratio of 0.5 means pairing halved the variance:

- `aa-m2-light-1`: 1 cell of 14 at 0.5 or under, Node's `aa-setup-per-call` at 0.12.
- `aa-m2-light-2`: none; the lowest is 0.80, and the highest 1.19, from that same Node cell.
- `aa-m2-load8`: none; the lowest is 0.56.
- `aa-m2-load16`: none; the lowest is 0.71.
- `aa-runner`: 3 cells of 13, Node's `aa-50ns`, `aa-1us` and `aa-100us`, at 0.32, 0.29 and 0.35.

So pairing helps in a few cells, most of them on the runner, and does not repeat from run to run on
the M2 Max. Elsewhere the ratio stays between 0.51 and 1.19. Back to back costs nothing to arrange,
so repset keeps it for the cells where shared state does move both processes.

**Tried instead.**

- **A rank from one run, called past a noise floor per runtime.** The floor would be the 95th
  percentile of the gap between two processes of identical code. In `aa-m2-light-1` it is 1.9 % on
  Bun and 6.2 % on Node. Under busy workers Bun's reached 28.1 %, and on the runner Node's 11.7 %.
  No floor works for both quiet and noisy benchmarks. In the simulation of
  [record 4](#4-an-exact-signed-rank-test), at Bun's 1.9 % floor, one run ranks identical code 53 to
  55 % of the time at a 3 % normal spread. At Node's 6.2 %, it ranks identical code 5 to 13 % of the
  time at 3 %, and 49 to 54 % at 8.9 %. At 8.9 % it finds 69 to 71 % of real 10 % gaps, and calls
  3.5 to 8.9 % of them the wrong way. Each range spans the normal and contaminated models of
  record 4.
- **Verdicts in a comparison tool such as gymrat.** Its unit is a revision, and it has no way to
  compare two contenders of one revision. Only repset starts the processes and knows which cases
  contend.

The figures in this record come from `uv run scripts/design/contests/noise.py` and `pairing.py`, run
on each A/A set alone, and from `simulate.py` at its defaults.

Two processes of identical code, per run:

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-m2-light-1-gaps.txt"
  lang="text"
-->

```text
Record 1: two processes of identical code
runtime  pairs  largest gap  quietest body     noisiest body     noisiest/quietest
bun      700    10.9 %       aa-inlined 0.1 %  aa-100us 1.7 %    23x
node     700    46.9 %       aa-100us 0.1 %    aa-inlined 7.7 %  110x
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-m2-light-2-gaps.txt"
  lang="text"
-->

```text
Record 1: two processes of identical code
runtime  pairs  largest gap  quietest body     noisiest body      noisiest/quietest
bun      700    10.0 %       aa-inlined 0.0 %  aa-100us 1.6 %     108x
node     700    59.7 %       aa-1us 0.2 %      aa-inlined 10.1 %  65x
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-m2-load8-gaps.txt"
  lang="text"
-->

```text
Record 1: two processes of identical code
runtime  pairs  largest gap  quietest body   noisiest body         noisiest/quietest
bun      700    223.3 %      aa-each 0.0 %   aa-allocating 33.5 %  262183513067x
node     700    56.1 %       aa-100us 0.1 %  aa-inlined 10.4 %     146x
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-m2-load16-gaps.txt"
  lang="text"
-->

```text
Record 1: two processes of identical code
runtime  pairs  largest gap  quietest body  noisiest body         noisiest/quietest
bun      700    50.6 %       aa-each 0.0 %  aa-allocating 19.5 %  405x
node     700    46.1 %       aa-50ns 0.2 %  aa-each 7.0 %         39x
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-runner-gaps.txt"
  lang="text"
-->

```text
Record 1: two processes of identical code
runtime  pairs  largest gap  quietest body   noisiest body            noisiest/quietest
bun      600    37.1 %       aa-50ns 2.3 %   aa-setup-per-call 5.0 %  2x
node     700    29.4 %       aa-100us 1.1 %  aa-each 9.1 %            8x
```

<!-- /docs -->

Body size against spread, per run:

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-m2-light-1-size.txt"
  lang="text"
-->

```text
Record 1: body size against spread
runtime  bodies  size rank corr  smallest corr off zero at 0.05
bun      7       +0.31           0.786
node     7       -0.32           0.786
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-m2-light-2-size.txt"
  lang="text"
-->

```text
Record 1: body size against spread
runtime  bodies  size rank corr  smallest corr off zero at 0.05
bun      7       +0.52           0.786
node     7       -0.29           0.786
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-m2-load8-size.txt"
  lang="text"
-->

```text
Record 1: body size against spread
runtime  bodies  size rank corr  smallest corr off zero at 0.05
bun      7       -0.04           0.786
node     7       -0.43           0.786
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-m2-load16-size.txt"
  lang="text"
-->

```text
Record 1: body size against spread
runtime  bodies  size rank corr  smallest corr off zero at 0.05
bun      7       -0.18           0.786
node     7       -0.11           0.786
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-runner-size.txt"
  lang="text"
-->

```text
Record 1: body size against spread
runtime  bodies  size rank corr  smallest corr off zero at 0.05
bun      6       +0.77           0.886
node     7       -0.21           0.786
```

<!-- /docs -->

Pairing, per run:

<!-- docs CODE
  src="../../scripts/design/tables/pairing-aa-m2-light-1-variance.txt"
  lang="text"
-->

```text
Record 1: pairing a repetition's processes
runtime  body               report  repetitions  paired/unpaired variance  within-repetition corr
bun      aa-100us           1       100          1.10                      -0.10
bun      aa-100us           all     100          1.10                      -0.10
bun      aa-1us             1       100          0.96                      +0.04
bun      aa-1us             all     100          0.96                      +0.04
bun      aa-50ns            1       100          1.04                      -0.04
bun      aa-50ns            all     100          1.04                      -0.04
bun      aa-allocating      1       100          0.61                      +0.39
bun      aa-allocating      all     100          0.61                      +0.39
bun      aa-each            1       100          0.78                      +0.23
bun      aa-each            all     100          0.78                      +0.23
bun      aa-inlined         1       100          1.04                      -0.05
bun      aa-inlined         all     100          1.04                      -0.05
bun      aa-setup-per-call  1       100          0.88                      +0.12
bun      aa-setup-per-call  all     100          0.88                      +0.12
node     aa-100us           1       100          0.95                      +0.05
node     aa-100us           all     100          0.95                      +0.05
node     aa-1us             1       100          0.97                      +0.03
node     aa-1us             all     100          0.97                      +0.03
node     aa-50ns            1       100          0.80                      +0.21
node     aa-50ns            all     100          0.80                      +0.21
node     aa-allocating      1       100          0.66                      +0.34
node     aa-allocating      all     100          0.66                      +0.34
node     aa-each            1       100          1.07                      -0.07
node     aa-each            all     100          1.07                      -0.07
node     aa-inlined         1       100          1.01                      -0.01
node     aa-inlined         all     100          1.01                      -0.01
node     aa-setup-per-call  1       100          0.12                      +0.88
node     aa-setup-per-call  all     100          0.12                      +0.88
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/pairing-aa-m2-light-2-variance.txt"
  lang="text"
-->

```text
Record 1: pairing a repetition's processes
runtime  body               report  repetitions  paired/unpaired variance  within-repetition corr
bun      aa-100us           1       100          0.95                      +0.05
bun      aa-100us           all     100          0.95                      +0.05
bun      aa-1us             1       100          1.00                      -0.02
bun      aa-1us             all     100          1.00                      -0.02
bun      aa-50ns            1       100          1.03                      -0.03
bun      aa-50ns            all     100          1.03                      -0.03
bun      aa-allocating      1       100          0.86                      +0.14
bun      aa-allocating      all     100          0.86                      +0.14
bun      aa-each            1       100          1.04                      -0.04
bun      aa-each            all     100          1.04                      -0.04
bun      aa-inlined         1       100          1.00                      -0.02
bun      aa-inlined         all     100          1.00                      -0.02
bun      aa-setup-per-call  1       100          0.81                      +0.19
bun      aa-setup-per-call  all     100          0.81                      +0.19
node     aa-100us           1       100          0.96                      +0.08
node     aa-100us           all     100          0.96                      +0.08
node     aa-1us             1       100          1.05                      -0.05
node     aa-1us             all     100          1.05                      -0.05
node     aa-50ns            1       100          0.80                      +0.20
node     aa-50ns            all     100          0.80                      +0.20
node     aa-allocating      1       100          0.93                      +0.07
node     aa-allocating      all     100          0.93                      +0.07
node     aa-each            1       100          0.93                      +0.08
node     aa-each            all     100          0.93                      +0.08
node     aa-inlined         1       100          1.09                      -0.09
node     aa-inlined         all     100          1.09                      -0.09
node     aa-setup-per-call  1       100          1.19                      -0.19
node     aa-setup-per-call  all     100          1.19                      -0.19
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/pairing-aa-m2-load8-variance.txt"
  lang="text"
-->

```text
Record 1: pairing a repetition's processes
runtime  body               report  repetitions  paired/unpaired variance  within-repetition corr
bun      aa-100us           1       100          0.90                      +0.10
bun      aa-100us           all     100          0.90                      +0.10
bun      aa-1us             1       100          1.00                      +0.05
bun      aa-1us             all     100          1.00                      +0.05
bun      aa-50ns            1       100          1.00                      -0.00
bun      aa-50ns            all     100          1.00                      -0.00
bun      aa-allocating      1       100          0.59                      +0.42
bun      aa-allocating      all     100          0.59                      +0.42
bun      aa-each            1       100          1.00                      -0.00
bun      aa-each            all     100          1.00                      -0.00
bun      aa-inlined         1       100          1.00                      +0.01
bun      aa-inlined         all     100          1.00                      +0.01
bun      aa-setup-per-call  1       100          0.96                      +0.04
bun      aa-setup-per-call  all     100          0.96                      +0.04
node     aa-100us           1       100          1.16                      -0.16
node     aa-100us           all     100          1.16                      -0.16
node     aa-1us             1       100          0.56                      +0.43
node     aa-1us             all     100          0.56                      +0.43
node     aa-50ns            1       100          0.76                      +0.24
node     aa-50ns            all     100          0.76                      +0.24
node     aa-allocating      1       100          0.82                      +0.17
node     aa-allocating      all     100          0.82                      +0.17
node     aa-each            1       100          1.15                      -0.16
node     aa-each            all     100          1.15                      -0.16
node     aa-inlined         1       100          1.04                      -0.04
node     aa-inlined         all     100          1.04                      -0.04
node     aa-setup-per-call  1       100          0.93                      +0.07
node     aa-setup-per-call  all     100          0.93                      +0.07
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/pairing-aa-m2-load16-variance.txt"
  lang="text"
-->

```text
Record 1: pairing a repetition's processes
runtime  body               report  repetitions  paired/unpaired variance  within-repetition corr
bun      aa-100us           1       100          0.92                      +0.08
bun      aa-100us           all     100          0.92                      +0.08
bun      aa-1us             1       100          1.03                      -0.03
bun      aa-1us             all     100          1.03                      -0.03
bun      aa-50ns            1       100          1.00                      -0.00
bun      aa-50ns            all     100          1.00                      -0.00
bun      aa-allocating      1       100          0.71                      +0.29
bun      aa-allocating      all     100          0.71                      +0.29
bun      aa-each            1       100          1.02                      -0.02
bun      aa-each            all     100          1.02                      -0.02
bun      aa-inlined         1       100          1.00                      +0.03
bun      aa-inlined         all     100          1.00                      +0.03
bun      aa-setup-per-call  1       100          0.86                      +0.14
bun      aa-setup-per-call  all     100          0.86                      +0.14
node     aa-100us           1       100          0.91                      +0.09
node     aa-100us           all     100          0.91                      +0.09
node     aa-1us             1       100          1.12                      -0.12
node     aa-1us             all     100          1.12                      -0.12
node     aa-50ns            1       100          1.03                      -0.03
node     aa-50ns            all     100          1.03                      -0.03
node     aa-allocating      1       100          0.91                      +0.09
node     aa-allocating      all     100          0.91                      +0.09
node     aa-each            1       100          1.05                      -0.06
node     aa-each            all     100          1.05                      -0.06
node     aa-inlined         1       100          1.00                      +0.00
node     aa-inlined         all     100          1.00                      +0.00
node     aa-setup-per-call  1       100          0.84                      +0.17
node     aa-setup-per-call  all     100          0.84                      +0.17
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/pairing-aa-runner-variance.txt"
  lang="text"
-->

```text
Record 1: pairing a repetition's processes
runtime  body               report  repetitions  paired/unpaired variance  within-repetition corr
bun      aa-100us           1       100          0.85                      +0.17
bun      aa-100us           all     100          0.85                      +0.17
bun      aa-1us             1       100          0.90                      +0.11
bun      aa-1us             all     100          0.90                      +0.11
bun      aa-50ns            1       100          0.51                      +0.49
bun      aa-50ns            all     100          0.51                      +0.49
bun      aa-each            1       100          0.96                      +0.04
bun      aa-each            all     100          0.96                      +0.04
bun      aa-inlined         1       100          0.88                      +0.12
bun      aa-inlined         all     100          0.88                      +0.12
bun      aa-setup-per-call  1       100          0.82                      +0.18
bun      aa-setup-per-call  all     100          0.82                      +0.18
node     aa-100us           1       100          0.35                      +0.65
node     aa-100us           all     100          0.35                      +0.65
node     aa-1us             1       100          0.29                      +0.71
node     aa-1us             all     100          0.29                      +0.71
node     aa-50ns            1       100          0.32                      +0.68
node     aa-50ns            all     100          0.32                      +0.68
node     aa-allocating      1       100          1.03                      -0.03
node     aa-allocating      all     100          1.03                      -0.03
node     aa-each            1       100          1.06                      -0.06
node     aa-each            all     100          1.06                      -0.06
node     aa-inlined         1       100          0.95                      +0.04
node     aa-inlined         all     100          0.95                      +0.04
node     aa-setup-per-call  1       100          0.64                      +0.36
node     aa-setup-per-call  all     100          0.64                      +0.36
```

<!-- /docs -->

The one-run floor, per run, and the simulated rank from one run:

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-m2-light-1-floor.txt"
  lang="text"
-->

```text
Record 1: one-run floor
runtime  p95 of one pair's gap
bun      1.9 %
node     6.2 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-m2-light-2-floor.txt"
  lang="text"
-->

```text
Record 1: one-run floor
runtime  p95 of one pair's gap
bun      1.9 %
node     7.8 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-m2-load8-floor.txt"
  lang="text"
-->

```text
Record 1: one-run floor
runtime  p95 of one pair's gap
bun      28.1 %
node     9.5 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-m2-load16-floor.txt"
  lang="text"
-->

```text
Record 1: one-run floor
runtime  p95 of one pair's gap
bun      25.1 %
node     6.0 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-runner-floor.txt"
  lang="text"
-->

```text
Record 1: one-run floor
runtime  p95 of one pair's gap
bun      6.4 %
node     11.7 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/simulate-seed-7-1.txt"
  lang="text"
-->

```text
Record 1: a rank from one run, called past a floor
model         floor  normal spread  total spread  gap   called  wrong way
normal        1.9 %  3.0 %          3.0 %         0 %   53 %    n/a
contaminated  1.9 %  3.0 %          4.4 %         0 %   55 %    n/a
normal        1.9 %  3.0 %          3.0 %         10 %  100 %   0.0 %
contaminated  1.9 %  3.0 %          4.4 %         10 %  97 %    1.9 %
normal        1.9 %  8.9 %          8.9 %         0 %   83 %    n/a
contaminated  1.9 %  8.9 %          13.2 %        0 %   84 %    n/a
normal        1.9 %  8.9 %          8.9 %         10 %  90 %    9.0 %
contaminated  1.9 %  8.9 %          13.2 %        10 %  92 %    13.3 %
normal        6.2 %  3.0 %          3.0 %         0 %   5 %     n/a
contaminated  6.2 %  3.0 %          4.4 %         0 %   13 %    n/a
normal        6.2 %  3.0 %          3.0 %         10 %  87 %    0.0 %
contaminated  6.2 %  3.0 %          4.4 %         10 %  84 %    0.3 %
normal        6.2 %  8.9 %          8.9 %         0 %   49 %    n/a
contaminated  6.2 %  8.9 %          13.2 %        0 %   54 %    n/a
normal        6.2 %  8.9 %          8.9 %         10 %  69 %    3.5 %
contaminated  6.2 %  8.9 %          13.2 %        10 %  71 %    8.9 %
```

<!-- /docs -->

**Revisit when** a runtime's process-to-process spread drops under the gaps users care about.

### 2. A random order per repetition, from a recorded seed

Each repetition runs its contenders in a random order, drawn from a seeded generator. The report
records the seed.

**Why.** A random order makes each paired difference symmetric about zero when the contenders are
equal, whatever effect a process's position has. That makes the signed-rank test exact. A random
order also works at any repetition count.

`analyze-aa.ts` reads the position effect as the Hodges–Lehmann ratio of the process that ran second
over the one that ran first. Pooled over each run's cells on one runtime, at a level of 97.50 %:

| Set             | Load                  | Node                        | Bun                         |
| --------------- | --------------------- | --------------------------- | --------------------------- |
| `aa-m2-light-1` | lightly loaded        | +0.00 %, −0.01 % to +0.00 % | +0.00 %, +0.00 % to +0.00 % |
| `aa-m2-light-2` | lightly loaded        | +0.00 %, −0.00 % to +0.01 % | +0.00 %, +0.00 % to +0.00 % |
| `aa-m2-load8`   | under 8 busy workers  | +0.00 %, −0.02 % to +0.04 % | +0.00 %, +0.00 % to +0.00 % |
| `aa-m2-load16`  | under 16 busy workers | +0.03 %, −0.00 % to +0.09 % | +0.00 %, +0.00 % to +0.00 % |
| `aa-runner`     | on the runner         | −0.01 %, −0.17 % to +0.15 % | −0.12 %, −0.31 % to +0.06 % |

Every pooled interval holds zero. Per cell, at a level of 99.64 %, every interval holds zero too.
One cell's estimate passes a percent: Node's `aa-each` under 8 busy workers, at +1.05 %, with an
interval of −0.35 % to +2.60 %. That meets this record's earlier condition for revisiting, a
position effect larger than a percent. The decision stands: a random order keeps the test exact
whatever the effect is, and a fixed order would not.

**Tried instead.**

- **A fixed order.** The test is then valid only if position has no effect.
- **A Williams order**, which balances positions only over whole cycles of orders. For an odd number
  of contenders, a cycle takes twice as many repetitions as there are contenders, so the count
  cannot be chosen freely.

The figures in this record come from `node --import tsx scripts/design/contests/analyze-aa.ts`, run
on each A/A set alone; its `position` table, per run:

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-light-1-position.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 1949697419, joint level 1 − 0.05/14
# report 1: failed results 0

# position
report  cell                    second/first  low      high     level    p       slower
1       node aa-50ns            +0.00 %       -0.01 %  +0.01 %  99.64 %  0.624   30/100
1       node aa-1us             +0.00 %       -0.00 %  +0.00 %  99.64 %  0.311   28/100
1       node aa-100us           -0.00 %       -0.02 %  +0.02 %  99.64 %  0.659   41/100
1       node aa-each            +0.00 %       -0.01 %  +0.35 %  99.64 %  0.434   44/100
1       node aa-inlined         -0.23 %       -0.94 %  +0.24 %  99.64 %  0.316   43/100
1       node aa-allocating      +0.07 %       -0.17 %  +0.32 %  99.64 %  0.471   52/100
1       node aa-setup-per-call  -0.00 %       -0.23 %  +0.21 %  99.64 %  0.761   47/100
1       bun aa-50ns             +0.00 %       -0.00 %  +0.14 %  99.64 %  0.228   39/100
1       bun aa-1us              +0.00 %       +0.00 %  +0.00 %  99.64 %  0.723   19/100
1       bun aa-100us            -0.00 %       -0.92 %  +0.08 %  99.64 %  0.616   47/100
1       bun aa-each             +0.00 %       +0.00 %  +0.00 %  99.64 %  0.485   18/100
1       bun aa-inlined          +0.00 %       +0.00 %  +0.00 %  99.64 %  0.296   13/100
1       bun aa-allocating       +0.20 %       -0.07 %  +0.46 %  99.64 %  0.0339  60/100
1       bun aa-setup-per-call   +0.00 %       -0.00 %  +0.01 %  99.64 %  0.196   49/100
1       node                    +0.00 %       -0.01 %  +0.00 %  97.50 %  0.714   285/700
1       bun                     +0.00 %       +0.00 %  +0.00 %  97.50 %  0.0948  245/700
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-light-2-position.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 2634853572, joint level 1 − 0.05/14
# report 1: failed results 0

# position
report  cell                    second/first  low      high     level    p       slower
1       node aa-50ns            -0.00 %       -0.10 %  +0.06 %  99.64 %  0.649   48/100
1       node aa-1us             +0.00 %       -0.00 %  +0.00 %  99.64 %  0.448   32/100
1       node aa-100us           +0.00 %       -0.02 %  +0.02 %  99.64 %  0.260   46/100
1       node aa-each            +0.01 %       -0.22 %  +0.68 %  99.64 %  0.416   48/100
1       node aa-inlined         +0.00 %       -0.47 %  +1.14 %  99.64 %  0.773   43/100
1       node aa-allocating      +0.02 %       -0.16 %  +0.20 %  99.64 %  0.718   52/100
1       node aa-setup-per-call  -0.00 %       -0.22 %  +0.22 %  99.64 %  0.894   47/100
1       bun aa-50ns             +0.00 %       -0.05 %  +0.10 %  99.64 %  0.511   49/100
1       bun aa-1us              +0.00 %       +0.00 %  +0.00 %  99.64 %  0.183   16/100
1       bun aa-100us            -0.00 %       -0.93 %  +0.01 %  99.64 %  0.378   42/100
1       bun aa-each             +0.00 %       +0.00 %  +0.00 %  99.64 %  0.879   14/100
1       bun aa-inlined          +0.00 %       +0.00 %  +0.00 %  99.64 %  0.0625  1/100
1       bun aa-allocating       +0.00 %       -0.24 %  +0.27 %  99.64 %  0.977   49/100
1       bun aa-setup-per-call   +0.00 %       -0.01 %  +0.01 %  99.64 %  0.944   43/100
1       node                    +0.00 %       -0.00 %  +0.01 %  97.50 %  0.494   316/700
1       bun                     +0.00 %       +0.00 %  +0.00 %  97.50 %  0.813   214/700
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-load8-position.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 515429352, joint level 1 − 0.05/14
# report 1: failed results 0

# position
report  cell                    second/first  low      high      level    p       slower
1       node aa-50ns            +0.01 %       -0.02 %  +0.03 %   99.64 %  0.165   57/100
1       node aa-1us             -0.00 %       -0.04 %  +0.04 %   99.64 %  0.850   37/100
1       node aa-100us           -0.00 %       -0.02 %  +0.02 %   99.64 %  0.363   36/100
1       node aa-each            +1.05 %       -0.35 %  +2.60 %   99.64 %  0.0651  54/100
1       node aa-inlined         +0.35 %       -1.08 %  +2.22 %   99.64 %  0.402   50/100
1       node aa-allocating      -0.04 %       -0.32 %  +0.24 %   99.64 %  0.602   45/100
1       node aa-setup-per-call  -0.03 %       -0.29 %  +0.23 %   99.64 %  0.745   49/100
1       bun aa-50ns             +0.00 %       +0.00 %  +0.00 %   99.64 %  0.688   4/100
1       bun aa-1us              +0.00 %       +0.00 %  +0.00 %   99.64 %  0.362   12/100
1       bun aa-100us            -0.93 %       -8.46 %  +0.01 %   99.64 %  0.0600  39/100
1       bun aa-each             +0.00 %       +0.00 %  +0.00 %   99.64 %  1.00    3/100
1       bun aa-inlined          +0.00 %       +0.00 %  +0.00 %   99.64 %  0.162   4/100
1       bun aa-allocating       +0.18 %       -2.41 %  +14.49 %  99.64 %  0.710   50/100
1       bun aa-setup-per-call   +0.00 %       -0.01 %  +0.01 %   99.64 %  0.358   50/100
1       node                    +0.00 %       -0.02 %  +0.04 %   97.50 %  0.512   328/700
1       bun                     +0.00 %       +0.00 %  +0.00 %   97.50 %  0.531   162/700
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-load16-position.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 2379706196, joint level 1 − 0.05/14
# report 1: failed results 0

# position
report  cell                    second/first  low      high     level    p       slower
1       node aa-50ns            +0.03 %       -0.02 %  +0.09 %  99.64 %  0.0644  53/100
1       node aa-1us             -0.00 %       -0.08 %  +0.03 %  99.64 %  0.337   37/100
1       node aa-100us           +0.00 %       -0.27 %  +0.35 %  99.64 %  0.905   50/100
1       node aa-each            +0.12 %       -0.12 %  +0.60 %  99.64 %  0.222   43/100
1       node aa-inlined         +0.11 %       -0.36 %  +0.49 %  99.64 %  0.560   51/100
1       node aa-allocating      +0.09 %       -0.28 %  +0.44 %  99.64 %  0.486   56/100
1       node aa-setup-per-call  +0.00 %       -0.14 %  +0.23 %  99.64 %  0.812   49/100
1       bun aa-50ns             +0.00 %       +0.00 %  +0.00 %  99.64 %  0.663   4/100
1       bun aa-1us              +0.00 %       +0.00 %  +0.00 %  99.64 %  0.0932  12/100
1       bun aa-100us            +0.00 %       -0.94 %  +0.95 %  99.64 %  0.833   47/100
1       bun aa-each             +0.00 %       +0.00 %  +0.00 %  99.64 %  0.902   6/100
1       bun aa-inlined          +0.00 %       +0.00 %  +0.00 %  99.64 %  0.671   5/100
1       bun aa-allocating       +0.23 %       -0.61 %  +5.83 %  99.64 %  0.452   49/100
1       bun aa-setup-per-call   +0.00 %       -0.03 %  +0.08 %  99.64 %  0.818   50/100
1       node                    +0.03 %       -0.00 %  +0.09 %  97.50 %  0.0806  339/700
1       bun                     +0.00 %       +0.00 %  +0.00 %  97.50 %  0.486   173/700
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-runner-position.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 2127748179, joint level 1 − 0.05/14
# report 1: failed results 2
# report 1: bun aa-allocating: a contender failed

# position
report  cell                    second/first  low      high     level    p       slower
1       node aa-50ns            -0.06 %       -0.44 %  +0.28 %  99.64 %  0.587   49/100
1       node aa-1us             -0.02 %       -0.27 %  +0.25 %  99.64 %  0.803   49/100
1       node aa-100us           -0.03 %       -0.32 %  +0.24 %  99.64 %  0.745   51/100
1       node aa-each            -0.35 %       -2.80 %  +2.39 %  99.64 %  0.731   48/100
1       node aa-inlined         +0.41 %       -1.52 %  +2.89 %  99.64 %  0.583   48/100
1       node aa-allocating      +0.25 %       -0.14 %  +1.06 %  99.64 %  0.0541  57/100
1       node aa-setup-per-call  -0.15 %       -0.66 %  +0.39 %  99.64 %  0.424   43/100
1       bun aa-50ns             +0.18 %       -0.50 %  +0.87 %  99.64 %  0.488   53/100
1       bun aa-1us              -0.49 %       -1.23 %  +0.27 %  99.64 %  0.0577  47/100
1       bun aa-100us            -0.12 %       -0.73 %  +0.55 %  99.64 %  0.536   43/100
1       bun aa-each             -0.12 %       -1.00 %  +0.58 %  99.64 %  0.585   49/100
1       bun aa-inlined          -0.15 %       -0.43 %  +0.12 %  99.64 %  0.159   48/100
1       bun aa-setup-per-call   -0.08 %       -0.80 %  +0.73 %  99.64 %  0.744   46/100
1       node                    -0.01 %       -0.17 %  +0.15 %  97.50 %  0.915   345/700
1       bun                     -0.12 %       -0.31 %  +0.06 %  97.50 %  0.139   286/600
```

<!-- /docs -->

**Revisit when** a pooled position line of a lightly loaded A/A run lies wholly further than 1 %
from 1×.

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
processes are common. In the two lightly loaded A/A runs, Node's slowest process read 47 % and 60 %
above its contender's median, and Bun's 11 % and 10 %.

The power figures in this document come from a simulation, seeded with 7, that runs 2000 contests
per figure. It draws each process's log median from a normal distribution scaled so that a
repetition's log ratio has a stated standard deviation, its normal spread. Noise that both processes
of a repetition share cancels in their log ratio, so the model leaves it out. Beside this normal
model it reports a contaminated one. There the normal part keeps its spread, and 5 % of processes
read 5 standard deviations of the normal part slow on top of it. At a 3 % normal spread, that raises
the log ratio's total spread to 4.4 %. The share and the shift are provisional: they are on the list
of figures [not yet measured](README.md#not-yet-measured).

At 7 repetitions and a 3 % normal spread, the test found a 5 % gap 92 % of the time under the normal
model and 70 % under the contaminated one. It called identical code 4 % of the time under both.

The same comparison runs on measured noise instead of a model. `simulate.py`'s resampled table draws
each A/A cell's own log ratios with replacement, 2000 contests per cell, and adds a gap of 1 % or 5
%. It reports the signed-rank test on the first 6 draws and on all 7, and the sign test on all 7,
each with its standard error. Counting a difference between 6 and 7 as real when it passes two
standard errors:

| Set             | Gap | 7 find more | Same | 6 find more |
| --------------- | --- | ----------- | ---- | ----------- |
| `aa-m2-light-1` | 1 % | 5           | 5    | 4           |
| `aa-m2-light-1` | 5 % | 2           | 10   | 2           |
| `aa-m2-light-2` | 1 % | 5           | 8    | 1           |
| `aa-m2-light-2` | 5 % | 4           | 10   | 0           |
| `aa-m2-load8`   | 1 % | 5           | 8    | 1           |
| `aa-m2-load8`   | 5 % | 2           | 10   | 2           |
| `aa-m2-load16`  | 1 % | 5           | 7    | 2           |
| `aa-m2-load16`  | 5 % | 2           | 10   | 2           |
| `aa-runner`     | 1 % | 11          | 2    | 0           |
| `aa-runner`     | 5 % | 8           | 4    | 1           |

Six find more in cells where slow processes are many or readings are quantized. Bun's `aa-1us` and
`aa-50ns` in `aa-m2-light-1` are such cells, at both gaps, and so is Node's `aa-each` at 1 %, where
6 find 5.65 ± 0.52 points more. Seven repetitions allow one dissent only at the smallest rank. A
slow process that reads against the gap outranks every other repetition, so in such a cell the test
passes only when all repetitions agree, and seven agree less often than six. Over each set's cells,
the summary line's mean difference favors 7 in every set and at both gaps; its interval holds zero
on the M2 Max and lies wholly below zero on the runner, from −12.24 % to −2.91 % at 1 % and from
−15.90 % to −1.93 % at 5 %.

The sign test never finds more than the signed rank at 7, in any cell of the five sets.

**Tried instead.**

- **A sign test.** It ignores magnitudes and finds much less. In the simulation, at 8 repetitions
  and a 6 % normal spread, it found 17 % of 5 % gaps under the normal model and 12 % under the
  contaminated one, where the signed rank found 47 % and 33 %.
- **A paired t-test, or a sign-flip test on the mean.** Both test the mean of the log ratios. One
  slow process dominates the mean.
- **A bootstrap**, which resamples the repetitions to estimate the interval. At a handful of
  repetitions its interval is too narrow to trust.
- **A Bayesian signed-rank test**, which returns the probability that one contender is faster in
  place of a p value. It has no guaranteed error rate.

Exactness costs time as repetitions grow. On the M2 Max, lightly loaded, judging one pair took
0.0866 s at 200 repetitions and 6.8174 s at 800, the median of 5 timings each.

The figures in this record come from `uv run scripts/design/contests/noise.py` on each lightly
loaded A/A set, `simulate.py` at its defaults and on each A/A set, and
`node --import tsx scripts/design/contests/judge-cost.ts` on the `judge-cost-m2` set.

The slowest process, per lightly loaded run:

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-m2-light-1-slowest.txt"
  lang="text"
-->

```text
Record 4: slowest process
runtime  processes  slowest (log)  slowest above its median
bun      1400       10.35 %        11 %
node     1400       38.45 %        47 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-m2-light-2-slowest.txt"
  lang="text"
-->

```text
Record 4: slowest process
runtime  processes  slowest (log)  slowest above its median
bun      1400       9.50 %         10 %
node     1400       46.81 %        60 %
```

<!-- /docs -->

The simulated tests:

<!-- docs CODE
  src="../../scripts/design/tables/simulate-seed-7-4.txt"
  lang="text"
-->

```text
Record 4: rejection rates of the signed-rank and sign tests
model         normal spread  total spread  repetitions  gap  signed rank  sign
normal        3.0 %          3.0 %         7            0 %  4 %          2 %
contaminated  3.0 %          4.4 %         7            0 %  4 %          1 %
normal        3.0 %          3.0 %         7            5 %  92 %         69 %
contaminated  3.0 %          4.4 %         7            5 %  70 %         51 %
normal        6.0 %          6.0 %         8            5 %  47 %         17 %
contaminated  6.0 %          8.9 %         8            5 %  33 %         12 %
```

<!-- /docs -->

The resampled table, per run:

<!-- docs CODE
  src="../../scripts/design/tables/simulate-aa-m2-light-1-resampled.txt"
  lang="text"
-->

```text
Record 8, resampled from A/A reports: slowdowns found in 2000 contests, in % ± standard error
body               runtime  gap  rank 6         rank 7         sign 7         6 less 7
aa-100us           bun      1 %  11.70 ± 0.72   28.70 ± 1.01   8.15 ± 0.61    -17.00 ± 0.88
aa-100us           bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-1us             bun      1 %  94.40 ± 0.51   93.40 ± 0.56   93.40 ± 0.56   1.00 ± 0.22
aa-1us             bun      5 %  94.10 ± 0.53   92.90 ± 0.57   92.90 ± 0.57   1.20 ± 0.24
aa-50ns            bun      1 %  95.00 ± 0.49   94.15 ± 0.52   94.15 ± 0.52   0.85 ± 0.21
aa-50ns            bun      5 %  93.45 ± 0.55   92.70 ± 0.58   92.70 ± 0.58   0.75 ± 0.19
aa-allocating      bun      1 %  41.20 ± 1.10   65.40 ± 1.06   36.05 ± 1.07   -24.20 ± 1.00
aa-allocating      bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-each            bun      1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-each            bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-inlined         bun      1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-inlined         bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-setup-per-call  bun      1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-setup-per-call  bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-100us           node     1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-100us           node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-1us             node     1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-1us             node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-50ns            node     1 %  49.30 ± 1.12   53.40 ± 1.12   44.25 ± 1.11   -4.10 ± 0.78
aa-50ns            node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-allocating      node     1 %  55.55 ± 1.11   75.35 ± 0.96   51.05 ± 1.12   -19.80 ± 0.95
aa-allocating      node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-each            node     1 %  43.55 ± 1.11   37.90 ± 1.09   37.85 ± 1.08   5.65 ± 0.52
aa-each            node     5 %  60.05 ± 1.10   67.25 ± 1.05   54.90 ± 1.11   -7.20 ± 0.82
aa-inlined         node     1 %  23.90 ± 0.95   22.45 ± 0.93   18.30 ± 0.86   1.45 ± 0.64
aa-inlined         node     5 %  47.55 ± 1.12   59.45 ± 1.10   41.15 ± 1.10   -11.90 ± 0.92
aa-setup-per-call  node     1 %  39.90 ± 1.10   46.45 ± 1.12   33.95 ± 1.06   -6.55 ± 0.86
aa-setup-per-call  node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
gap 1 %: mean -4.48 % ± 2.44 %, 97.5 % interval -10.65 % to 1.69 %
gap 5 %: mean -1.22 % ± 0.98 %, 97.5 % interval -3.70 % to 1.25 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/simulate-aa-m2-light-2-resampled.txt"
  lang="text"
-->

```text
Record 8, resampled from A/A reports: slowdowns found in 2000 contests, in % ± standard error
body               runtime  gap  rank 6         rank 7         sign 7         6 less 7
aa-100us           bun      1 %  16.25 ± 0.83   38.80 ± 1.09   11.70 ± 0.72   -22.55 ± 0.95
aa-100us           bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-1us             bun      1 %  94.50 ± 0.51   92.95 ± 0.57   92.95 ± 0.57   1.55 ± 0.28
aa-1us             bun      5 %  94.70 ± 0.50   99.95 ± 0.05   93.70 ± 0.54   -5.25 ± 0.50
aa-50ns            bun      1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-50ns            bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-allocating      bun      1 %  26.15 ± 0.98   56.45 ± 1.11   21.05 ± 0.91   -30.30 ± 1.05
aa-allocating      bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-each            bun      1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-each            bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-inlined         bun      1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-inlined         bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-setup-per-call  bun      1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-setup-per-call  bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-100us           node     1 %  93.85 ± 0.54   99.85 ± 0.09   92.90 ± 0.57   -6.00 ± 0.53
aa-100us           node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-1us             node     1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-1us             node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-50ns            node     1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-50ns            node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-allocating      node     1 %  57.45 ± 1.11   83.80 ± 0.82   52.40 ± 1.12   -26.35 ± 1.04
aa-allocating      node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-each            node     1 %  28.75 ± 1.01   27.60 ± 1.00   24.05 ± 0.96   1.15 ± 0.60
aa-each            node     5 %  49.25 ± 1.12   61.95 ± 1.09   43.70 ± 1.11   -12.70 ± 0.93
aa-inlined         node     1 %  17.90 ± 0.86   17.90 ± 0.86   13.25 ± 0.76   0.00 ± 0.60
aa-inlined         node     5 %  40.60 ± 1.10   52.05 ± 1.12   34.90 ± 1.07   -11.45 ± 0.92
aa-setup-per-call  node     1 %  40.30 ± 1.10   47.40 ± 1.12   34.70 ± 1.06   -7.10 ± 0.83
aa-setup-per-call  node     5 %  94.15 ± 0.52   99.95 ± 0.05   93.40 ± 0.56   -5.80 ± 0.52
gap 1 %: mean -6.40 % ± 3.00 %, 97.5 % interval -14.00 % to 1.20 %
gap 5 %: mean -2.51 % ± 1.21 %, 97.5 % interval -5.57 % to 0.54 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/simulate-aa-m2-load8-resampled.txt"
  lang="text"
-->

```text
Record 8, resampled from A/A reports: slowdowns found in 2000 contests, in % ± standard error
body               runtime  gap  rank 6         rank 7         sign 7         6 less 7
aa-100us           bun      1 %  12.05 ± 0.73   22.00 ± 0.93   8.80 ± 0.63    -9.95 ± 0.77
aa-100us           bun      5 %  38.20 ± 1.09   32.90 ± 1.05   32.70 ± 1.05   5.30 ± 0.52
aa-1us             bun      1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-1us             bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-50ns            bun      1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-50ns            bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-allocating      bun      1 %  11.15 ± 0.70   9.80 ± 0.66    7.80 ± 0.60    1.35 ± 0.48
aa-allocating      bun      5 %  14.25 ± 0.78   11.50 ± 0.71   10.10 ± 0.67   2.75 ± 0.49
aa-each            bun      1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-each            bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-inlined         bun      1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-inlined         bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-setup-per-call  bun      1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-setup-per-call  bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-100us           node     1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-100us           node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-1us             node     1 %  94.70 ± 0.50   99.95 ± 0.05   93.80 ± 0.54   -5.25 ± 0.50
aa-1us             node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-50ns            node     1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-50ns            node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-allocating      node     1 %  40.65 ± 1.10   63.30 ± 1.08   35.45 ± 1.07   -22.65 ± 1.03
aa-allocating      node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-each            node     1 %  5.70 ± 0.52    6.00 ± 0.53    3.85 ± 0.43    -0.30 ± 0.41
aa-each            node     5 %  39.15 ± 1.09   49.30 ± 1.12   33.40 ± 1.05   -10.15 ± 0.89
aa-inlined         node     1 %  6.95 ± 0.57    8.55 ± 0.63    4.50 ± 0.46    -1.60 ± 0.51
aa-inlined         node     5 %  37.55 ± 1.08   47.40 ± 1.12   32.20 ± 1.05   -9.85 ± 0.90
aa-setup-per-call  node     1 %  48.95 ± 1.12   72.25 ± 1.00   44.05 ± 1.11   -23.30 ± 1.02
aa-setup-per-call  node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
gap 1 %: mean -4.41 % ± 2.24 %, 97.5 % interval -10.09 % to 1.27 %
gap 5 %: mean -0.85 % ± 1.11 %, 97.5 % interval -3.67 % to 1.97 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/simulate-aa-m2-load16-resampled.txt"
  lang="text"
-->

```text
Record 8, resampled from A/A reports: slowdowns found in 2000 contests, in % ± standard error
body               runtime  gap  rank 6         rank 7         sign 7         6 less 7
aa-100us           bun      1 %  10.55 ± 0.69   20.85 ± 0.91   6.80 ± 0.56    -10.30 ± 0.77
aa-100us           bun      5 %  52.05 ± 1.12   46.30 ± 1.12   46.30 ± 1.12   5.75 ± 0.52
aa-1us             bun      1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-1us             bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-50ns            bun      1 %  94.35 ± 0.52   99.90 ± 0.07   93.55 ± 0.55   -5.55 ± 0.51
aa-50ns            bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-allocating      bun      1 %  12.35 ± 0.74   12.90 ± 0.75   8.55 ± 0.63    -0.55 ± 0.56
aa-allocating      bun      5 %  30.45 ± 1.03   27.60 ± 1.00   25.90 ± 0.98   2.85 ± 0.54
aa-each            bun      1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-each            bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-inlined         bun      1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-inlined         bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-setup-per-call  bun      1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-setup-per-call  bun      5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-100us           node     1 %  19.70 ± 0.89   44.50 ± 1.11   15.90 ± 0.82   -24.80 ± 1.00
aa-100us           node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-1us             node     1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-1us             node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-50ns            node     1 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-50ns            node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-allocating      node     1 %  20.55 ± 0.90   34.45 ± 1.06   15.65 ± 0.81   -13.90 ± 0.90
aa-allocating      node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-each            node     1 %  38.65 ± 1.09   37.10 ± 1.08   32.95 ± 1.05   1.55 ± 0.66
aa-each            node     5 %  57.55 ± 1.11   70.50 ± 1.02   52.70 ± 1.12   -12.95 ± 0.88
aa-inlined         node     1 %  35.25 ± 1.07   32.30 ± 1.05   29.85 ± 1.02   2.95 ± 0.59
aa-inlined         node     5 %  52.45 ± 1.12   64.30 ± 1.07   47.10 ± 1.12   -11.85 ± 0.91
aa-setup-per-call  node     1 %  89.20 ± 0.69   98.50 ± 0.27   87.25 ± 0.75   -9.30 ± 0.66
aa-setup-per-call  node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
gap 1 %: mean -4.28 % ± 2.08 %, 97.5 % interval -9.54 % to 0.99 %
gap 5 %: mean -1.16 % ± 1.35 %, 97.5 % interval -4.57 % to 2.26 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/simulate-aa-runner-resampled.txt"
  lang="text"
-->

```text
Record 8, resampled from A/A reports: slowdowns found in 2000 contests, in % ± standard error
body               runtime  gap  rank 6         rank 7         sign 7         6 less 7
aa-100us           bun      1 %  17.60 ± 0.85   25.65 ± 0.98   13.10 ± 0.75   -8.05 ± 0.80
aa-100us           bun      5 %  83.60 ± 0.83   85.60 ± 0.79   81.00 ± 0.88   -2.00 ± 0.53
aa-1us             bun      1 %  2.90 ± 0.38    6.00 ± 0.53    1.60 ± 0.28    -3.10 ± 0.48
aa-1us             bun      5 %  65.65 ± 1.06   84.00 ± 0.82   61.20 ± 1.09   -18.35 ± 0.95
aa-50ns            bun      1 %  12.95 ± 0.75   23.40 ± 0.95   9.15 ± 0.64    -10.45 ± 0.82
aa-50ns            bun      5 %  89.35 ± 0.69   99.25 ± 0.19   87.60 ± 0.74   -9.90 ± 0.67
aa-each            bun      1 %  9.55 ± 0.66    13.00 ± 0.75   6.00 ± 0.53    -3.45 ± 0.65
aa-each            bun      5 %  64.90 ± 1.07   91.40 ± 0.63   59.40 ± 1.10   -26.50 ± 0.99
aa-inlined         bun      1 %  57.35 ± 1.11   70.10 ± 1.02   51.85 ± 1.12   -12.75 ± 0.91
aa-inlined         bun      5 %  93.45 ± 0.55   92.35 ± 0.59   92.35 ± 0.59   1.10 ± 0.23
aa-setup-per-call  bun      1 %  16.50 ± 0.83   15.50 ± 0.81   11.70 ± 0.72   1.00 ± 0.61
aa-setup-per-call  bun      5 %  51.70 ± 1.12   69.50 ± 1.03   46.50 ± 1.12   -17.80 ± 0.97
aa-100us           node     1 %  28.05 ± 1.00   46.20 ± 1.12   23.05 ± 0.94   -18.15 ± 0.94
aa-100us           node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-1us             node     1 %  48.85 ± 1.12   63.45 ± 1.08   43.50 ± 1.11   -14.60 ± 0.94
aa-1us             node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-50ns            node     1 %  23.70 ± 0.95   38.25 ± 1.09   19.65 ± 0.89   -14.55 ± 0.90
aa-50ns            node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
aa-allocating      node     1 %  24.60 ± 0.96   23.60 ± 0.95   19.20 ± 0.88   1.00 ± 0.65
aa-allocating      node     5 %  33.20 ± 1.05   56.40 ± 1.11   27.45 ± 1.00   -23.20 ± 1.01
aa-each            node     1 %  5.05 ± 0.49    6.85 ± 0.56    3.15 ± 0.39    -1.80 ± 0.48
aa-each            node     5 %  23.60 ± 0.95   35.60 ± 1.07   19.15 ± 0.88   -12.00 ± 0.85
aa-inlined         node     1 %  2.25 ± 0.33    3.85 ± 0.43    1.15 ± 0.24    -1.60 ± 0.40
aa-inlined         node     5 %  17.85 ± 0.86   25.10 ± 0.97   13.35 ± 0.76   -7.25 ± 0.78
aa-setup-per-call  node     1 %  16.05 ± 0.82   28.00 ± 1.00   12.00 ± 0.73   -11.95 ± 0.84
aa-setup-per-call  node     5 %  100.00 ± 0.00  100.00 ± 0.00  100.00 ± 0.00  0.00 ± 0.00
gap 1 %: mean -7.57 % ± 1.82 %, 97.5 % interval -12.24 % to -2.91 %
gap 5 %: mean -8.92 % ± 2.73 %, 97.5 % interval -15.90 % to -1.93 %
```

<!-- /docs -->

The cost of judging:

<!-- docs CODE
  src="../../scripts/design/tables/judge-cost-judge-cost-m2-timings.txt"
  lang="text"
-->

```text
# start 2026-12-06T08:14:24.037Z: repset 704a247, tree clean, dist current
# arguments: --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# seed 7: one draw of log ratios per repetition count, judged at level 0.95
# round 1, try 1: quiet at 1.54, start load 1.54, end load 1.62
# round 2, try 1: quiet at 1.62, start load 1.62, end load 1.57
# round 3, try 1: quiet at 1.57, start load 1.57, end load 1.56
# round 4, try 1: quiet at 1.56, start load 1.56, end load 1.51
# round 5, try 1: quiet at 1.51, start load 1.51, end load 1.55

# contests record 4: judging one pair at level 0.95, median of every timing over 5 rounds
repetitions  timings  median s per pair
        200        5             0.0866
        800        5             6.8174
```

<!-- /docs -->

**Revisit when** contests routinely run hundreds of repetitions.

### 5. Holm over every pair of a contest

repset corrects the p values of every pair of a contest with Holm's method, at a family error rate
of 0.05.

**Why.** A user acts on each "A is faster than B" on its own, so one false claim is the error that
costs them. Holm's correction holds that error at 5 % per contest, whichever contenders really
differ, and assumes nothing about how the tests depend on each other. Each contest is its own
question, so repset does not correct across contests.

The simulation of [record 4](#4-an-exact-signed-rank-test) runs 4 contenders at 8 repetitions on a
grid of measured noise. Each grid point has a normal part, a share of slow processes and their
shift, in standard deviations of the normal part. The points come from the slow-shape tables of
`aa-m2-light-1` and `aa-runner`, over the cells that print no `n/a`. In each set they are the cells
with the lowest, the median and the highest robust standard deviation, and the cell with the largest
far share:

- From `aa-m2-light-1`: three cells tie at the lowest, 0.02 %, and the median falls among them. They
  are Bun's `aa-setup-per-call` (21.7 % slow, 39.4 deviations), Node's `aa-50ns` (22.6 %, 117.5) and
  Node's `aa-each` (31.3 %, 598.0), which also has the largest far share. The highest is Node's
  `aa-inlined` (0.71 %, 22.6 %, 20.3).
- From `aa-runner`: Node's `aa-1us` is the lowest (0.75 %, 3.6 %, 5.7), Node's `aa-setup-per-call`
  the median (1.72 %, 0.5 %, 4.4) and Node's `aa-each` the highest (7.93 %, 0.5 %, 4.4). Node's
  `aa-allocating` has the largest far share (0.91 %, 16.1 %, 12.4).

Each point runs under a contaminated model with those slow processes, and under a normal model with
the same normal part. Over the grid, Holm over every pair made a false claim 3.8 to 5.0 % of the
time under the normal model and 3.7 to 4.8 % under the contaminated one. At 2000 contests, a rate
near 5 % has a standard error of √(0.05 × 0.95 / 2000) ≈ 0.49 points. No figure sits above 5 %, and
the lowest sits 1.3 points under it. Without a correction, a false claim came 16.9 to 19.7 % of the
time. With contenders 1 %, 2 % and 3 % slower than the first, Holm over every pair found 2 to 100 %
of the real gaps, depending on the point; at 5 %, 10 % and 15 %, it found 31 to 100 %.

**Tried instead.**

- **Dividing 0.05 by the number of pairs.** Holm rejects everything this does, and sometimes more.
- **Step-up corrections stronger than Holm's**, which start from the largest p value and stop at the
  first one under its threshold. They hold their error rate only when the tests depend positively,
  rising and falling together. Pairs that share a contender depend negatively: `ln(B/A)` and
  `ln(C/B)` share B with opposite signs.
- **A false-discovery-rate correction**, which bounds the expected share of false claims among the
  claims made. It allows false rank claims, and with a few pairs it adds little power.
- **Testing only neighbors after sorting.** It tests 3 of a contest's 6 pairs, so it can find at
  most half of all real gaps. On the pairs it does test, it found 1 to 100 % of 1 % gaps and 15 to
  100 % of 5 % gaps. At no grid point and under neither model did it find more there than Holm over
  every pair. It never tests first against last, so its ranks rest on claims no test made.
- **A Friedman test with rank-based follow-up tests**, which ranks the contenders within each
  repetition and compares those ranks. Each pair's result depends on which other contenders are in
  the contest.

The simulated figures in this record come from `uv run scripts/design/contests/simulate.py` at its
defaults: seed 7 and 2000 contests per figure. Its docstring names the file each grid point was read
from.

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-m2-light-1-slow-shape.txt"
  lang="text"
-->

```text
Record 4: slow shape, far beyond 3 robust SD of ln(b / a)
runtime  body               reps  robust SD  far share  far dist  1-proc share  1-proc dist
bun      aa-100us           100   2.74 %     0.0 %      n/a       0.0 %         n/a
bun      aa-1us             100   n/a        n/a        n/a       n/a           n/a
bun      aa-50ns            100   n/a        n/a        n/a       n/a           n/a
bun      aa-allocating      100   0.99 %     0.0 %      n/a       0.0 %         n/a
bun      aa-each            100   n/a        n/a        n/a       n/a           n/a
bun      aa-inlined         100   n/a        n/a        n/a       n/a           n/a
bun      aa-setup-per-call  100   0.02 %     34.0 %     27.8      21.7 %        39.4
node     aa-100us           100   0.07 %     2.0 %      4.0       1.0 %         5.7
node     aa-1us             100   n/a        n/a        n/a       n/a           n/a
node     aa-50ns            100   0.02 %     35.0 %     83.1      22.6 %        117.5
node     aa-allocating      100   0.71 %     0.0 %      n/a       0.0 %         n/a
node     aa-each            100   0.02 %     43.0 %     422.9     31.3 %        598.0
node     aa-inlined         100   0.71 %     35.0 %     14.4      22.6 %        20.3
node     aa-setup-per-call  100   0.62 %     10.0 %     4.5       5.3 %         6.3
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-runner-slow-shape.txt"
  lang="text"
-->

```text
Record 4: slow shape, far beyond 3 robust SD of ln(b / a)
runtime  body               reps  robust SD  far share  far dist  1-proc share  1-proc dist
bun      aa-100us           100   1.87 %     7.0 %      6.4       3.6 %         9.1
bun      aa-1us             100   2.36 %     2.0 %      5.6       1.0 %         7.9
bun      aa-50ns            100   2.47 %     0.0 %      n/a       0.0 %         n/a
bun      aa-each            100   2.00 %     5.0 %      4.8       2.6 %         6.8
bun      aa-inlined         100   0.84 %     4.0 %      14.1      2.0 %         19.9
bun      aa-setup-per-call  100   2.01 %     14.0 %     5.7       7.6 %         8.1
node     aa-100us           100   0.77 %     3.0 %      4.7       1.5 %         6.7
node     aa-1us             100   0.75 %     7.0 %      4.1       3.6 %         5.7
node     aa-50ns            100   0.97 %     7.0 %      3.7       3.6 %         5.3
node     aa-allocating      100   0.91 %     27.0 %     8.8       16.1 %        12.4
node     aa-each            100   7.93 %     1.0 %      3.1       0.5 %         4.4
node     aa-inlined         100   6.15 %     1.0 %      3.0       0.5 %         4.3
node     aa-setup-per-call  100   1.72 %     1.0 %      3.1       0.5 %         4.4
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/simulate-seed-7-5.txt"
  lang="text"
-->

```text
Record 5: 4 contenders at 8 repetitions; point: normal part, slow share, slow shift in SDs
model         total spread  rule              false   all 1 %  tested 1 %  all 5 %  tested 5 %
point 0.02 %, 21.7 %, 39.4
contaminated  0.33 %        none              17.2 %  100 %    100 %       100 %    100 %
normal        0.02 %        none              16.9 %  100 %    100 %       100 %    100 %
contaminated  0.33 %        Holm, every pair  4.5 %   100 %    100 %       100 %    100 %
normal        0.02 %        Holm, every pair  3.8 %   100 %    100 %       100 %    100 %
contaminated  0.33 %        Holm, neighbors   1.3 %   50 %     100 %       50 %     100 %
normal        0.02 %        Holm, neighbors   1.0 %   50 %     100 %       50 %     100 %
point 0.02 %, 22.6 %, 117.5
contaminated  0.98 %        none              19.7 %  93 %     93 %        100 %    100 %
normal        0.02 %        none              18.2 %  100 %    100 %       100 %    100 %
contaminated  0.98 %        Holm, every pair  4.8 %   84 %     84 %        100 %    100 %
normal        0.02 %        Holm, every pair  4.7 %   100 %    100 %       100 %    100 %
contaminated  0.98 %        Holm, neighbors   1.8 %   34 %     68 %        50 %     100 %
normal        0.02 %        Holm, neighbors   1.5 %   50 %     100 %       50 %     100 %
point 0.02 %, 31.3 %, 598.0
contaminated  5.55 %        none              17.8 %  16 %     16 %        88 %     88 %
normal        0.02 %        none              18.4 %  100 %    100 %       100 %    100 %
contaminated  5.55 %        Holm, every pair  3.7 %   15 %     15 %        76 %     76 %
normal        0.02 %        Holm, every pair  4.9 %   100 %    100 %       100 %    100 %
contaminated  5.55 %        Holm, neighbors   1.5 %   6 %      12 %        27 %     55 %
normal        0.02 %        Holm, neighbors   1.5 %   50 %     100 %       50 %     100 %
point 0.71 %, 22.6 %, 20.3
contaminated  6.07 %        none              17.5 %  21 %     21 %        62 %     62 %
normal        0.71 %        none              17.1 %  94 %     94 %        100 %    100 %
contaminated  6.07 %        Holm, every pair  3.9 %   17 %     17 %        42 %     42 %
normal        0.71 %        Holm, every pair  4.0 %   92 %     92 %        100 %    100 %
contaminated  6.07 %        Holm, neighbors   1.8 %   8 %      17 %        13 %     26 %
normal        0.71 %        Holm, neighbors   1.1 %   42 %     85 %        50 %     100 %
point 0.75 %, 3.6 %, 5.7
contaminated  1.09 %        none              17.9 %  81 %     81 %        100 %    100 %
normal        0.75 %        none              18.1 %  92 %     92 %        100 %    100 %
contaminated  1.09 %        Holm, every pair  4.0 %   69 %     69 %        100 %    100 %
normal        0.75 %        Holm, every pair  5.0 %   89 %     89 %        100 %    100 %
contaminated  1.09 %        Holm, neighbors   1.2 %   30 %     59 %        50 %     100 %
normal        0.75 %        Holm, neighbors   0.9 %   40 %     80 %        50 %     100 %
point 1.72 %, 0.5 %, 4.4
contaminated  1.80 %        none              16.9 %  51 %     51 %        100 %    100 %
normal        1.72 %        none              17.6 %  53 %     53 %        100 %    100 %
contaminated  1.80 %        Holm, every pair  4.4 %   27 %     27 %        100 %    100 %
normal        1.72 %        Holm, every pair  4.5 %   28 %     28 %        100 %    100 %
contaminated  1.80 %        Holm, neighbors   1.5 %   6 %      13 %        50 %     100 %
normal        1.72 %        Holm, neighbors   1.1 %   7 %      14 %        50 %     100 %
point 7.93 %, 0.5 %, 4.4
contaminated  8.30 %        none              19.4 %  7 %      7 %         55 %     55 %
normal        7.93 %        none              17.5 %  6 %      6 %         56 %     56 %
contaminated  8.30 %        Holm, every pair  4.5 %   2 %      2 %         31 %     31 %
normal        7.93 %        Holm, every pair  4.5 %   2 %      2 %         31 %     31 %
contaminated  8.30 %        Holm, neighbors   1.2 %   0 %      1 %         8 %      15 %
normal        7.93 %        Holm, neighbors   1.3 %   0 %      1 %         8 %      16 %
point 0.91 %, 16.1 %, 12.4
contaminated  4.25 %        none              17.0 %  29 %     29 %        91 %     91 %
normal        0.91 %        none              19.1 %  84 %     84 %        100 %    100 %
contaminated  4.25 %        Holm, every pair  4.0 %   22 %     22 %        85 %     85 %
normal        0.91 %        Holm, every pair  4.3 %   75 %     75 %        100 %    100 %
contaminated  4.25 %        Holm, neighbors   1.6 %   9 %      19 %        36 %     72 %
normal        0.91 %        Holm, neighbors   1.0 %   29 %     58 %        50 %     100 %
```

<!-- /docs -->

**Revisit when** contests with many contenders become common and lose power to the correction.

### 6. The effect: a Hodges–Lehmann ratio with an exact interval

The ratio a contest shows for a pair, such as `1.08×`, is e raised to the Hodges–Lehmann estimate of
its log ratio, with an exact interval at the level `1 − 0.05 / pairs`.

**Why.** The Hodges–Lehmann estimate is the median of the averages of every two repetitions' log
ratios, each repetition paired with itself included. It is the estimate the signed-rank test is
built on, so the ratio and the verdict cannot point opposite ways. When no log ratio is zero, the
interval holds every ratio the signed-rank test at that level would not reject. Setting it at
`1 − 0.05 / pairs` makes a contest's intervals cover together at 95 %. An ordinary 95 % interval on
a tied pair could exclude 1, and read as a gap the contest did not prove.

Equal medians part the two. The test drops each repetition whose log ratio is zero and gives tied
log ratios their average rank. The interval keeps the zeros and uses the null distribution without
ties. Quantized readings make equal medians common, and on them a pair can pass the test while its
interval still reaches 1×.

With three or more contenders, a pair can be proven while its interval still contains 1×. The
verdict steps down through Holm's thresholds: `0.05 / pairs` for the smallest p, then
`0.05 / (pairs − 1)` for the next, and so on. Every interval keeps the fixed level
`1 − 0.05 / pairs`, so that the contest's intervals cover together at 95 %. For example, with 3
contenders at 8 repetitions, a pair with p = 6 / 256 ≈ 0.023 is proven at Holm's second step, under
0.025. Its interval at `1 − 0.05 / 3` still spans 1×. With two contenders the two levels coincide,
so the levels cannot set the verdict and the interval apart. The
[timer floor](#7-a-pair-within-125-clock-steps-per-call-is-tied) still can: it withholds the verdict
of a pair whose interval excludes 1×.

**Tried instead.** The median of the per-repetition ratios. `estimate.py` reads it in windows of 7
repetitions over the five A/A sets. It pointed against the signed-rank estimate in 10, 5, 11, 8 and
14 windows, of 196, 196, 196, 196 and 182. In the windows where the test passed, 5, 3, 2, 6 and 7 of
them, it never did. Where repset shows a verdict, the two agreed. The Hodges–Lehmann estimate stays
because it agrees with the test by construction, not only in these windows.

The figures in this record come from `uv run scripts/design/contests/estimate.py`, run on each A/A
set alone:

<!-- docs CODE
  src="../../scripts/design/tables/estimate-aa-m2-light-1-disagreement.txt"
  lang="text"
-->

```text
Record 6: the median of per-repetition ratios against the test
runtime  windows of 7  median against signed rank  test passes  against, test passes
bun      98            4                           2            0
node     98            6                           3            0
all      196           10                          5            0
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/estimate-aa-m2-light-2-disagreement.txt"
  lang="text"
-->

```text
Record 6: the median of per-repetition ratios against the test
runtime  windows of 7  median against signed rank  test passes  against, test passes
bun      98            2                           2            0
node     98            3                           1            0
all      196           5                           3            0
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/estimate-aa-m2-load8-disagreement.txt"
  lang="text"
-->

```text
Record 6: the median of per-repetition ratios against the test
runtime  windows of 7  median against signed rank  test passes  against, test passes
bun      98            2                           0            0
node     98            9                           2            0
all      196           11                          2            0
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/estimate-aa-m2-load16-disagreement.txt"
  lang="text"
-->

```text
Record 6: the median of per-repetition ratios against the test
runtime  windows of 7  median against signed rank  test passes  against, test passes
bun      98            4                           0            0
node     98            4                           6            0
all      196           8                           6            0
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/estimate-aa-runner-disagreement.txt"
  lang="text"
-->

```text
Record 6: the median of per-repetition ratios against the test
runtime  windows of 7  median against signed rank  test passes  against, test passes
bun      84            6                           2            0
node     98            8                           5            0
all      182           14                          7            0
```

<!-- /docs -->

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

An A/A contest pits two copies of one function against each other. In `aa-m2-light-1`, Node's 100 µs
body read a gap of 0.022 % against a floor of 0.055 %. Record 8's cells tables show that contest,
and six others across the five A/A sets, passed the test and were tied on the timer.

`floor.bench.ts` builds pairs whose gaps should sit at their own places among the floors at factors
1, 1.25, 1.5 and 2: under the floor at 1, between each two neighboring factors, and over the floor
at 2. `floor-m2` ran it 5 times on Node at 100 repetitions, lightly loaded, which gives 70 windows
of 7 repetitions per gap. No window, at any factor, named the wrong contender slower. With no wrong
verdict in 62 windows, the exact bound on the wrong share is 4.72 %; in 70, 4.19 %. Raising the
factor from 1 to 1.25 only withholds verdicts: from 62 to 55 windows in one gap, from 64 to 59 in
another. The measured gaps also did not land where the bench placed them. The first three read +0.66
%, +0.66 % and +0.68 %, so neighboring factors cannot be told apart on them.

So the measurement backs a floor, since every factor kept every verdict right, but not its size.

**Tried instead.** No floor. The 1.25 factor is gymrat's, and it stays on the list of figures
[not yet measured](README.md#not-yet-measured).

The figures in this record come from `node --import tsx scripts/design/contests/analyze-aa.ts` on
`aa-m2-light-1`, and `analyze-gaps.ts` on `floor-m2`:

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
  src="../../scripts/design/tables/analyze-gaps-floor-m2-floors.txt"
  lang="text"
-->

```text
# 5 runs
# run 1: scripts/design/reports/floor-m2/floor-01.json.gz
# run 2: scripts/design/reports/floor-m2/floor-02.json.gz
# run 3: scripts/design/reports/floor-m2/floor-03.json.gz
# run 4: scripts/design/reports/floor-m2/floor-04.json.gz
# run 5: scripts/design/reports/floor-m2/floor-05.json.gz

# floors
gap                     factor  windows  verdicts  wrong    bound
node floor-under-1      1×      70       62        0 of 62  4.72 %
node floor-under-1      1.25×   70       62        0 of 62  4.72 %
node floor-under-1      1.5×    70       27        0 of 27  10.50 %
node floor-under-1      2×      70       1         0 of 1   95.00 %
node floor-1-to-1.25    1×      70       62        0 of 62  4.72 %
node floor-1-to-1.25    1.25×   70       55        0 of 55  5.30 %
node floor-1-to-1.25    1.5×    70       26        0 of 26  10.88 %
node floor-1-to-1.25    2×      70       0         0 of 0   -
node floor-1.25-to-1.5  1×      70       64        0 of 64  4.57 %
node floor-1.25-to-1.5  1.25×   70       59        0 of 59  4.95 %
node floor-1.25-to-1.5  1.5×    70       34        0 of 34  8.43 %
node floor-1.25-to-1.5  2×      70       0         0 of 0   -
node floor-1.5-to-2     1×      70       70        0 of 70  4.19 %
node floor-1.5-to-2     1.25×   70       70        0 of 70  4.19 %
node floor-1.5-to-2     1.5×    70       70        0 of 70  4.19 %
node floor-1.5-to-2     2×      70       69        0 of 69  4.25 %
node floor-over-2       1×      70       70        0 of 70  4.19 %
node floor-over-2       1.25×   70       70        0 of 70  4.19 %
node floor-over-2       1.5×    70       70        0 of 70  4.19 %
node floor-over-2       2×      70       70        0 of 70  4.19 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-gaps-floor-m2-calls.txt"
  lang="text"
-->

```text
# 5 runs
# run 1: scripts/design/reports/floor-m2/floor-01.json.gz
# run 2: scripts/design/reports/floor-m2/floor-02.json.gz
# run 3: scripts/design/reports/floor-m2/floor-03.json.gz
# run 4: scripts/design/reports/floor-m2/floor-04.json.gz
# run 5: scripts/design/reports/floor-m2/floor-05.json.gz

# calls
node floor-under-1: base called faster 4/5 (80 %), slow 0, tie 1, failed 0
  slow/base: +0.66 %, interval +0.66 % to +0.66 % (95.00 %), p 4.22e-113, n 500
  per-repetition sd 0.82 %, scaled MAD 0.00 %
  6 repetitions more than 5 % from the estimate: +7.54 %, +7.39 %, +7.89 %, +7.00 %, -6.08 %,
    -6.55 %
  tie in run 1: p 3.19e-13, repetitions +0.42 %, +0.83 %, +0.49 %, +0.49 %, +0.83 %, +0.83 %,
    +0.83 %, +0.83 %, +0.83 %, +0.83 %, +0.83 %, +0.49 %, +0.83 %, +0.49 %, +0.42 %, +0.83 %,
    +0.83 %, +0.49 %, +0.83 %, +0.49 %, +0.49 %, +0.83 %, +0.83 %, +0.42 %, +0.83 %, +0.51 %,
    +7.54 %, +7.39 %, +0.01 %, +7.89 %, +0.42 %, +0.49 %, +7.00 %, +0.83 %, +3.54 %, -0.16 %,
    +0.50 %, -0.00 %, -3.13 %, +0.50 %, +0.00 %, -6.08 %, +0.00 %, +0.00 %, -0.92 %, -0.47 %,
    -1.86 %, +0.00 %, +0.01 %, +2.38 %, +0.46 %, +0.46 %, +0.00 %, +0.00 %, +0.46 %, +0.00 %,
    +0.01 %, +0.00 %, +0.00 %, +0.00 %, +0.00 %, +0.00 %, +0.00 %, +0.00 %, +0.00 %, +0.00 %,
    +0.00 %, -6.55 %, +0.83 %, +0.42 %, +0.49 %, +0.83 %, +0.85 %, +0.41 %, +0.42 %, +0.83 %,
    +0.83 %, +0.49 %, +0.83 %, +0.42 %, +0.83 %, +0.83 %, +0.83 %, +0.49 %, +0.83 %, +0.83 %,
    +0.49 %, +0.83 %, +0.83 %, +0.83 %, +0.83 %, +0.49 %, +0.49 %, +0.83 %, +0.49 %, +0.49 %,
    +0.83 %, +0.83 %, +0.49 %, +0.49 %
node floor-1-to-1.25: base called faster 5/5 (100 %), slow 0, tie 0, failed 0
  slow/base: +0.66 %, interval +0.66 % to +0.66 % (95.00 %), p 3.92e-103, n 500
  per-repetition sd 0.63 %, scaled MAD 0.02 %
  2 repetitions more than 5 % from the estimate: -6.53 %, -6.55 %
node floor-1.25-to-1.5: base called faster 5/5 (100 %), slow 0, tie 0, failed 0
  slow/base: +0.68 %, interval +0.68 % to +0.68 % (95.00 %), p 3.00e-108, n 500
  per-repetition sd 0.82 %, scaled MAD 0.00 %
  6 repetitions more than 5 % from the estimate: -6.07 %, +6.96 %, +6.95 %, -4.29 %, -6.52 %,
    -5.66 %
node floor-1.5-to-2: base called faster 5/5 (100 %), slow 0, tie 0, failed 0
  slow/base: +1.17 %, interval +1.17 % to +1.17 % (95.00 %), p 6.11e-151, n 500
  per-repetition sd 0.17 %, scaled MAD 0.00 %
  0 repetitions more than 5 % from the estimate: none
node floor-over-2: base called faster 5/5 (100 %), slow 0, tie 0, failed 0
  slow/base: +1.34 %, interval +1.34 % to +1.38 % (95.00 %), p 6.11e-151, n 500
  per-repetition sd 0.28 %, scaled MAD 0.23 %
  0 repetitions more than 5 % from the estimate: none
```

<!-- /docs -->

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

That gives 7 repetitions for two contenders, 8 for three and 12 for eight. The argument covers a
dissent at the smallest rank only: a dissenting repetition at a larger rank still blocks the test. A
slow process is a normal event, so one must not veto a real gap. The default is the fewest a verdict
needs, not the count that settles noisy benchmarks. When the test leaves a pair tied, the table
suggests twice as many repetitions, through `--contest-repetition-count`. A pair tied on the timer
gets no such suggestion, since more repetitions do not help.

Three measurements back it:

- **Identical contenders, 100 repetitions.** The five A/A sets ran `aa.bench.ts` lightly loaded
  twice, under 8 and under 16 busy workers, and on the runner. On the runner, repset rejected Bun's
  allocating body as too little work to time, which left 13 contests; the other runs held 14. No
  contest got a verdict. The timer floor, not the test, kept the pair tied in 3, 0, 1, 1 and 2 of
  them (see [record 7](#7-a-pair-within-125-clock-steps-per-call-is-tied)).
- **The same runs, in windows of 7 repetitions.** A window can pass only when it holds enough
  nonzero log ratios; quantized readings leave many at zero. Of the windows that can pass, 108, 128,
  127, 129 and 182, the test passed in 5, 3, 2, 6 and 7: 4.63 %, 2.34 %, 1.57 %, 4.65 % and 3.85 %.
  Of those passing windows, 4, 1, 2, 5 and 7 clear the timer floor at 1.25 and would show a verdict.
- **Contenders built 2, 5 and 15 % apart.** `gaps-m2` ran `gaps.bench.ts` 20 times on Node at 7
  repetitions, lightly loaded. Every gap was called right in 20 of 20 runs, and never wrong.

**Tried instead.**

- **6 repetitions for two contenders.** At 6, the test can only reject when all six agree. In the
  simulation of [record 4](#4-an-exact-signed-rank-test), at a 3 % normal spread, the seventh lifts
  its power on a 5 % gap from 71 % to 92 % under the normal model, and from 56 % to 70 % under the
  contaminated one. On measured noise, record 4's resampled tables show 6 finding more than 7 in
  some cells, where a slow process's dissent sits at the largest rank. Over each set's cells, 7 find
  more on average. 7 stays on the counting argument above, which no cell changes.
- **12 repetitions,** gymrat's default, which is that tool's convention rather than a power
  calculation.

The figures in this record come from `node --import tsx scripts/design/contests/analyze-aa.ts` on
each A/A set, `analyze-gaps.ts` on `gaps-m2`, and `uv run scripts/design/contests/simulate.py` at
its defaults. Each set came from `node --import tsx scripts/design/contests/run.ts`, which records
the machine, the runtimes, the repset commit and the load in the set's header.

The cells, per run:

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-light-1-cells.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 1949697419, joint level 1 − 0.05/14
# report 1: failed results 0

# cells
report  cell                    reps  b/a      low      high     p       1×  verdict
1       node aa-50ns            100   +0.00 %  -0.01 %  +0.01 %  0.507   in  tie repetitions
1       node aa-1us             100   +0.00 %  -0.00 %  +0.00 %  0.912   in  tie repetitions
1       node aa-100us           100   -0.02 %  -0.02 %  +0.00 %  0.0277  in  tie timer
1       node aa-each            100   +0.00 %  -0.01 %  +0.31 %  0.734   in  tie repetitions
1       node aa-inlined         100   +0.00 %  -0.47 %  +0.47 %  0.863   in  tie repetitions
1       node aa-allocating      100   -0.07 %  -0.30 %  +0.17 %  0.456   in  tie repetitions
1       node aa-setup-per-call  100   -0.19 %  -0.40 %  +0.19 %  0.197   in  tie repetitions
1       bun aa-50ns             100   +0.00 %  +0.00 %  +0.14 %  0.0320  in  tie timer
1       bun aa-1us              100   +0.00 %  +0.00 %  +0.00 %  0.0468  in  tie timer
1       bun aa-100us            100   -0.00 %  -0.92 %  +0.08 %  0.765   in  tie repetitions
1       bun aa-each             100   +0.00 %  +0.00 %  +0.00 %  0.855   in  tie repetitions
1       bun aa-inlined          100   +0.00 %  +0.00 %  +0.00 %  0.672   in  tie repetitions
1       bun aa-allocating       100   -0.02 %  -0.30 %  +0.25 %  0.780   in  tie repetitions
1       bun aa-setup-per-call   100   -0.00 %  -0.01 %  +0.00 %  0.0853  in  tie repetitions
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-light-2-cells.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 2634853572, joint level 1 − 0.05/14
# report 1: failed results 0

# cells
report  cell                    reps  b/a      low      high     p       1×  verdict
1       node aa-50ns            100   -0.03 %  -0.13 %  +0.05 %  0.168   in  tie repetitions
1       node aa-1us             100   +0.00 %  -0.00 %  +0.00 %  0.0778  in  tie repetitions
1       node aa-100us           100   +0.00 %  -0.02 %  +0.02 %  0.908   in  tie repetitions
1       node aa-each            100   +0.00 %  -0.23 %  +0.59 %  0.730   in  tie repetitions
1       node aa-inlined         100   -0.01 %  -0.93 %  +0.47 %  0.482   in  tie repetitions
1       node aa-allocating      100   +0.02 %  -0.16 %  +0.20 %  0.680   in  tie repetitions
1       node aa-setup-per-call  100   -0.20 %  -0.42 %  +0.20 %  0.0784  in  tie repetitions
1       bun aa-50ns             100   -0.00 %  -0.09 %  +0.05 %  0.522   in  tie repetitions
1       bun aa-1us              100   +0.00 %  +0.00 %  +0.00 %  0.199   in  tie repetitions
1       bun aa-100us            100   +0.00 %  -0.08 %  +0.04 %  0.973   in  tie repetitions
1       bun aa-each             100   +0.00 %  +0.00 %  +0.00 %  0.968   in  tie repetitions
1       bun aa-inlined          100   +0.00 %  +0.00 %  +0.00 %  1.00    in  tie repetitions
1       bun aa-allocating       100   -0.04 %  -0.32 %  +0.20 %  0.705   in  tie repetitions
1       bun aa-setup-per-call   100   +0.00 %  -0.01 %  +0.01 %  0.954   in  tie repetitions
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-load8-cells.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 515429352, joint level 1 − 0.05/14
# report 1: failed results 0

# cells
report  cell                    reps  b/a      low      high     p       1×  verdict
1       node aa-50ns            100   -0.01 %  -0.04 %  +0.01 %  0.155   in  tie repetitions
1       node aa-1us             100   -0.00 %  -0.06 %  +0.04 %  0.368   in  tie repetitions
1       node aa-100us           100   -0.00 %  -0.02 %  +0.02 %  0.618   in  tie repetitions
1       node aa-each            100   -0.22 %  -1.74 %  +1.30 %  0.562   in  tie repetitions
1       node aa-inlined         100   -0.04 %  -1.75 %  +1.66 %  0.882   in  tie repetitions
1       node aa-allocating      100   -0.03 %  -0.31 %  +0.25 %  0.700   in  tie repetitions
1       node aa-setup-per-call  100   +0.12 %  -0.14 %  +0.35 %  0.179   in  tie repetitions
1       bun aa-50ns             100   +0.00 %  +0.00 %  +0.00 %  0.656   in  tie repetitions
1       bun aa-1us              100   +0.00 %  +0.00 %  +0.00 %  0.0192  in  tie timer
1       bun aa-100us            100   +0.01 %  -0.93 %  +2.86 %  0.417   in  tie repetitions
1       bun aa-each             100   +0.00 %  +0.00 %  +0.00 %  0.125   in  tie repetitions
1       bun aa-inlined          100   +0.00 %  +0.00 %  +0.00 %  0.269   in  tie repetitions
1       bun aa-allocating       100   +0.31 %  -6.01 %  +9.10 %  0.416   in  tie repetitions
1       bun aa-setup-per-call   100   -0.00 %  -0.01 %  +0.01 %  0.885   in  tie repetitions
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-load16-cells.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 2379706196, joint level 1 − 0.05/14
# report 1: failed results 0

# cells
report  cell                    reps  b/a      low      high     p       1×  verdict
1       node aa-50ns            100   +0.00 %  -0.03 %  +0.06 %  0.381   in  tie repetitions
1       node aa-1us             100   +0.00 %  -0.04 %  +0.06 %  0.431   in  tie repetitions
1       node aa-100us           100   -0.02 %  -0.37 %  +0.23 %  0.717   in  tie repetitions
1       node aa-each            100   +0.12 %  -0.12 %  +0.60 %  0.242   in  tie repetitions
1       node aa-inlined         100   -0.00 %  -0.45 %  +0.52 %  0.854   in  tie repetitions
1       node aa-allocating      100   -0.14 %  -0.50 %  +0.21 %  0.264   in  tie repetitions
1       node aa-setup-per-call  100   -0.00 %  -0.22 %  +0.18 %  0.643   in  tie repetitions
1       bun aa-50ns             100   +0.00 %  +0.00 %  +0.00 %  0.556   in  tie repetitions
1       bun aa-1us              100   +0.00 %  +0.00 %  +0.00 %  0.507   in  tie repetitions
1       bun aa-100us            100   +0.03 %  -0.90 %  +1.90 %  0.106   in  tie repetitions
1       bun aa-each             100   +0.00 %  +0.00 %  +0.00 %  0.902   in  tie repetitions
1       bun aa-inlined          100   +0.00 %  +0.00 %  +0.00 %  0.0315  in  tie timer
1       bun aa-allocating       100   +0.07 %  -1.00 %  +3.98 %  0.770   in  tie repetitions
1       bun aa-setup-per-call   100   -0.00 %  -0.06 %  +0.11 %  0.999   in  tie repetitions
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-runner-cells.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 2127748179, joint level 1 − 0.05/14
# report 1: failed results 2
# report 1: bun aa-allocating: a contender failed

# cells
report  cell                    reps  b/a      low      high     p       1×  verdict
1       node aa-50ns            100   -0.04 %  -0.40 %  +0.31 %  0.736   in  tie repetitions
1       node aa-1us             100   -0.01 %  -0.26 %  +0.27 %  0.895   in  tie repetitions
1       node aa-100us           100   -0.13 %  -0.43 %  +0.13 %  0.145   in  tie repetitions
1       node aa-each            100   +1.15 %  -1.40 %  +3.96 %  0.192   in  tie repetitions
1       node aa-inlined         100   -0.57 %  -2.85 %  +1.44 %  0.379   in  tie repetitions
1       node aa-allocating      100   +0.01 %  -0.66 %  +0.38 %  0.936   in  tie repetitions
1       node aa-setup-per-call  100   +0.14 %  -0.39 %  +0.67 %  0.424   in  tie repetitions
1       bun aa-50ns             100   +0.30 %  -0.38 %  +0.97 %  0.194   in  tie repetitions
1       bun aa-1us              100   -0.53 %  -1.29 %  +0.25 %  0.0475  in  tie timer
1       bun aa-100us            100   +0.16 %  -0.46 %  +0.84 %  0.484   in  tie repetitions
1       bun aa-each             100   -0.13 %  -0.89 %  +0.61 %  0.498   in  tie repetitions
1       bun aa-inlined          100   +0.23 %  -0.06 %  +0.53 %  0.0159  in  tie timer
1       bun aa-setup-per-call   100   -0.11 %  -0.93 %  +0.63 %  0.667   in  tie repetitions
```

<!-- /docs -->

The windows of 7 repetitions, and those that clear each floor, per run:

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-light-1-windows.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 1949697419, joint level 1 − 0.05/14
# report 1: failed results 0

# windows
report  windows  passable  pass  rate
1       196      108       5     4.63 %
total   196      108       5     4.63 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-light-1-floors.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 1949697419, joint level 1 − 0.05/14
# report 1: failed results 0

# floors
report  1×  1.25×  1.5×  2×
1       4   4      4     3
total   4   4      4     3
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-light-2-windows.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 2634853572, joint level 1 − 0.05/14
# report 1: failed results 0

# windows
report  windows  passable  pass  rate
1       196      128       3     2.34 %
total   196      128       3     2.34 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-light-2-floors.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 2634853572, joint level 1 − 0.05/14
# report 1: failed results 0

# floors
report  1×  1.25×  1.5×  2×
1       2   1      1     1
total   2   1      1     1
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-load8-windows.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 515429352, joint level 1 − 0.05/14
# report 1: failed results 0

# windows
report  windows  passable  pass  rate
1       196      127       2     1.57 %
total   196      127       2     1.57 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-load8-floors.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 515429352, joint level 1 − 0.05/14
# report 1: failed results 0

# floors
report  1×  1.25×  1.5×  2×
1       2   2      2     2
total   2   2      2     2
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-load16-windows.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 2379706196, joint level 1 − 0.05/14
# report 1: failed results 0

# windows
report  windows  passable  pass  rate
1       196      129       6     4.65 %
total   196      129       6     4.65 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-m2-load16-floors.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 2379706196, joint level 1 − 0.05/14
# report 1: failed results 0

# floors
report  1×  1.25×  1.5×  2×
1       5   5      5     4
total   5   5      5     4
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-runner-windows.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 2127748179, joint level 1 − 0.05/14
# report 1: failed results 2
# report 1: bun aa-allocating: a contender failed

# windows
report  windows  passable  pass  rate
1       182      182       7     3.85 %
total   182      182       7     3.85 %
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/analyze-aa-aa-runner-floors.txt"
  lang="text"
-->

```text
# report 1, aa-01.json.gz: seed 2127748179, joint level 1 − 0.05/14
# report 1: failed results 2
# report 1: bun aa-allocating: a contender failed

# floors
report  1×  1.25×  1.5×  2×
1       7   7      6     6
total   7   7      6     6
```

<!-- /docs -->

The known gaps, and the simulated 6 and 7:

<!-- docs CODE
  src="../../scripts/design/tables/analyze-gaps-gaps-m2-calls.txt"
  lang="text"
-->

```text
# 20 runs
# run 1: scripts/design/reports/gaps-m2/gaps-01.json.gz
# run 2: scripts/design/reports/gaps-m2/gaps-02.json.gz
# run 3: scripts/design/reports/gaps-m2/gaps-03.json.gz
# run 4: scripts/design/reports/gaps-m2/gaps-04.json.gz
# run 5: scripts/design/reports/gaps-m2/gaps-05.json.gz
# run 6: scripts/design/reports/gaps-m2/gaps-06.json.gz
# run 7: scripts/design/reports/gaps-m2/gaps-07.json.gz
# run 8: scripts/design/reports/gaps-m2/gaps-08.json.gz
# run 9: scripts/design/reports/gaps-m2/gaps-09.json.gz
# run 10: scripts/design/reports/gaps-m2/gaps-10.json.gz
# run 11: scripts/design/reports/gaps-m2/gaps-11.json.gz
# run 12: scripts/design/reports/gaps-m2/gaps-12.json.gz
# run 13: scripts/design/reports/gaps-m2/gaps-13.json.gz
# run 14: scripts/design/reports/gaps-m2/gaps-14.json.gz
# run 15: scripts/design/reports/gaps-m2/gaps-15.json.gz
# run 16: scripts/design/reports/gaps-m2/gaps-16.json.gz
# run 17: scripts/design/reports/gaps-m2/gaps-17.json.gz
# run 18: scripts/design/reports/gaps-m2/gaps-18.json.gz
# run 19: scripts/design/reports/gaps-m2/gaps-19.json.gz
# run 20: scripts/design/reports/gaps-m2/gaps-20.json.gz

# calls
node gap-2: base called faster 20/20 (100 %), slow 0, tie 0, failed 0
  slow/base: +1.94 %, interval +1.94 % to +1.94 % (95.00 %), p 1.43e-42, n 140
  per-repetition sd 0.23 %, scaled MAD 0.00 %
  0 repetitions more than 5 % from the estimate: none
node gap-5: base called faster 20/20 (100 %), slow 0, tie 0, failed 0
  slow/base: +5.07 %, interval +5.07 % to +5.07 % (95.00 %), p 1.43e-42, n 140
  per-repetition sd 0.27 %, scaled MAD 0.00 %
  0 repetitions more than 5 % from the estimate: none
node gap-15: base called faster 20/20 (100 %), slow 0, tie 0, failed 0
  slow/base: +15.21 %, interval +14.95 % to +15.21 % (95.00 %), p 1.43e-42, n 140
  per-repetition sd 0.31 %, scaled MAD 0.00 %
  0 repetitions more than 5 % from the estimate: none
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/simulate-seed-7-8.txt"
  lang="text"
-->

```text
Record 8: rejection rates at the default repetition count and a smaller one
model         normal spread  total spread  repetitions  gap  signed rank  sign
normal        3.0 %          3.0 %         6            5 %  71 %         71 %
contaminated  3.0 %          4.4 %         6            5 %  56 %         56 %
normal        3.0 %          3.0 %         7            5 %  92 %         69 %
contaminated  3.0 %          4.4 %         7            5 %  70 %         51 %
```

<!-- /docs -->

**Revisit when** a resampled table's summary line reads a mean difference of 6 less 7 whose interval
lies wholly above zero, at either gap: six repetitions would then find more than seven over a set's
cells.

### 9. Each process settles its own calls per sample

No calls-per-sample count carries across repetitions: each process settles its own. A count fixed
with the `REPSET_CALLS_PER_SAMPLE` environment variable is the exception: every process runs it, and
the verdict then holds only at that count.

**Why.** A verdict must replicate everything that is not the contender, and processes settle
different counts. In `aa-m2-light-1`, the processes of Bun's allocating body settled counts from
2017 to 2040 calls per sample, and Node's `aa-each` settled 9 or 10. A count frozen in the first
repetition would carry that one draw through every repetition and hide it from the test.

The count does move a reading where a sample spans few clock steps. `count.ts` swept six fixed
counts on two shared-state cases, at 1/8 to 4 times the count each calibrates to. Against 4 times
that count, Node's 50 ns case read +4.44 % at 22 calls, 27.4 clock steps per sample, and +0.43 % at
its calibrated 172. Bun's read +4.24 % at 9 calls and +0.37 % at its calibrated 73. On the 1 µs
case, the calibrated count read within 0.24 % of 4 times it on Node. On Bun it read +0.00 %, with an
interval reaching +1.40 %, so a shift under 1.40 % is not ruled out there.

Halving a count moved a reading by less than 1 %, even below 200 clock steps. `count.ts` ran the
per-call case and the 1 µs shared-state case at 2 and at 4 calls per sample, 12 rounds each. Those
samples spanned 46.8 to 122.0 clock steps, apart from Node's per-call case at 4 calls, 232.7. At 95
%, the ratio of 2 to 4 calls lay within 1 % of 1× on each: Node's per-call case −0.65 % to +0.66 %,
Bun's +0.00 % to +0.83 %, and the 1 µs case −0.52 % to +0.54 % on Node and −0.00 % to +0.00 % on
Bun.

**Tried instead.** A count frozen from the first repetition.

The figures in this record come from `uv run scripts/design/contests/noise.py` on `aa-m2-light-1`,
and from `node --import tsx scripts/design/contests/count.ts` on the `count-sweep-*` and
`count-pair-*` sets.

Settled counts in `aa-m2-light-1`:

<!-- docs CODE
  src="../../scripts/design/tables/noise-aa-m2-light-1-settled.txt"
  lang="text"
-->

```text
Record 9: reading by settled count
runtime  body               side  calls/sample  processes  median ns  span steps  largest gap
bun      aa-100us           a     1             100        152700     3724        -
bun      aa-100us           b     1             100        152700     3724        -
bun      aa-1us             a     7             100        1256       214         -
bun      aa-1us             b     7             100        1256       214         -
bun      aa-50ns            a     72            74         116.3      204         -
bun      aa-50ns            a     73            10         115.9      206         -
bun      aa-50ns            a     74            11         116        209         -
bun      aa-50ns            b     72            83         116.3      204         -
bun      aa-50ns            b     73            6          115.9      206         -
bun      aa-50ns            b     74            9          116        209         -
bun      aa-allocating      a     2017          6          4.194      206         -
bun      aa-allocating      a     2018          5          4.212      207         -
bun      aa-allocating      a     2019          6          4.2        207         -
bun      aa-allocating      a     2020          7          4.167      205         -
bun      aa-allocating      a     2021          6          4.206      207         -
bun      aa-allocating      a     2035          6          4.177      207         -
bun      aa-allocating      a     2036          7          4.154      206         -
bun      aa-allocating      a     2037          5          4.152      206         -
bun      aa-allocating      a     2040          6          4.146      206         -
bun      aa-allocating      b     2017          5          4.235      208         -
bun      aa-allocating      b     2019          6          4.2        207         -
bun      aa-allocating      b     2022          7          4.183      206         -
bun      aa-allocating      b     2030          5          4.187      207         -
bun      aa-allocating      b     2035          7          4.156      206         -
bun      aa-each            a     9             11         930.6      204         -
bun      aa-each            a     10            89         929.2      227         -
bun      aa-each            b     9             15         930.6      204         -
bun      aa-each            b     10            85         929.2      227         -
bun      aa-inlined         a     9             5          930.6      204         -
bun      aa-inlined         a     10            95         929.2      227         -
bun      aa-inlined         b     10            97         929.2      227         -
bun      aa-setup-per-call  a     7             100        1256       214         -
bun      aa-setup-per-call  b     7             100        1256       214         -
node     aa-100us           a     1             100        92580      2258        -
node     aa-100us           b     1             100        92580      2258        -
node     aa-1us             a     9             100        958.3      210         -
node     aa-1us             b     9             100        958.3      210         -
node     aa-50ns            a     172           99         49.17      206         -
node     aa-50ns            b     172           97         49.17      206         -
node     aa-allocating      b     3105          5          4.67       354         -
node     aa-each            a     9             12         965.3      212         -
node     aa-each            a     10            84         929.1      227         -
node     aa-each            b     9             15         958.3      210         -
node     aa-each            b     10            81         929.1      227         -
node     aa-inlined         a     9             5          990.8      217         -
node     aa-inlined         a     10            93         883.3      215         -
node     aa-inlined         b     9             7          1000       220         -
node     aa-inlined         b     10            90         883.4      215         -
node     aa-setup-per-call  a     4             100        2469       241         -
node     aa-setup-per-call  b     4             100        2469       241         -
```

<!-- /docs -->

The sweep, per case and runtime:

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

Two counts, per case and runtime:

<!-- docs CODE
  src="../../scripts/design/tables/count-count-pair-node-setup-per-call-counts.txt"
  lang="text"
-->

```text
# start 2026-12-06T00:11:44.150Z: repset 704a247, tree clean, dist current
# arguments: --runtime node --case setup-per-call --rounds 12 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# round 1, try 1: quiet at 1.67, start load 1.67, end load 1.69
# round 2, try 1: quiet at 1.69, start load 1.69, end load 1.72
# round 3, try 1: quiet at 1.72, start load 1.72, end load 1.72
# round 4, try 1: quiet at 1.72, start load 1.72, end load 1.66
# round 5, try 1: quiet at 1.66, start load 1.66, end load 1.66
# round 6, try 1: quiet at 1.66, start load 1.66, end load 1.61
# round 7, try 1: quiet at 1.61, start load 1.61, end load 1.56
# round 8, try 1: quiet at 1.56, start load 1.56, end load 1.56
# round 9, try 1: quiet at 1.56, start load 1.56, end load 1.51
# round 10, try 1: quiet at 1.51, start load 1.51, end load 1.51
# round 11, try 1: quiet at 1.51, start load 1.51, end load 1.63
# round 12, try 1: quiet at 1.63, start load 1.63, end load 1.66

# each count's processes over 12 rounds
count  processes  median ns/call  log spread  distinct medians  clock steps
    2         12         2375.00      1.01 %                 6        115.9
    4         12         2385.37      0.46 %                 9        232.7
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-pair-node-setup-per-call-ratios.txt"
  lang="text"
-->

```text
# start 2026-12-06T00:11:44.150Z: repset 704a247, tree clean, dist current
# arguments: --runtime node --case setup-per-call --rounds 12 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# round 1, try 1: quiet at 1.67, start load 1.67, end load 1.69
# round 2, try 1: quiet at 1.69, start load 1.69, end load 1.72
# round 3, try 1: quiet at 1.72, start load 1.72, end load 1.72
# round 4, try 1: quiet at 1.72, start load 1.72, end load 1.66
# round 5, try 1: quiet at 1.66, start load 1.66, end load 1.66
# round 6, try 1: quiet at 1.66, start load 1.66, end load 1.61
# round 7, try 1: quiet at 1.61, start load 1.61, end load 1.56
# round 8, try 1: quiet at 1.56, start load 1.56, end load 1.56
# round 9, try 1: quiet at 1.56, start load 1.56, end load 1.51
# round 10, try 1: quiet at 1.51, start load 1.51, end load 1.51
# round 11, try 1: quiet at 1.51, start load 1.51, end load 1.63
# round 12, try 1: quiet at 1.63, start load 1.63, end load 1.66

# each count over 4: Hodges–Lehmann ratio, exact interval, signed-rank p
count  ratio to 4      low     high   level      p
    2     -0.22 %  -0.65 %  +0.66 %  95.0 %  0.465
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-pair-bun-setup-per-call-counts.txt"
  lang="text"
-->

```text
# start 2026-12-06T00:13:02.199Z: repset 704a247, tree clean, dist current
# arguments: --runtime bun --case setup-per-call --rounds 12 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# round 1, try 1: quiet at 1.87, start load 1.87, end load 1.87
# round 2, try 1: quiet at 1.87, start load 1.87, end load 1.80
# round 3, try 1: quiet at 1.80, start load 1.80, end load 1.80
# round 4, try 1: quiet at 1.80, start load 1.80, end load 1.80
# round 5, try 1: quiet at 1.80, start load 1.80, end load 1.82
# round 6, try 1: quiet at 1.82, start load 1.82, end load 1.82
# round 7, try 1: quiet at 1.82, start load 1.82, end load 1.82
# round 8, try 1: quiet at 1.82, start load 1.82, end load 1.83
# round 9, try 1: quiet at 1.83, start load 1.83, end load 1.83
# round 10, try 1: quiet at 1.83, start load 1.83, end load 1.83
# round 11, try 1: quiet at 1.83, start load 1.83, end load 1.76
# round 12, try 1: quiet at 1.76, start load 1.76, end load 1.76

# each count's processes over 12 rounds
count  processes  median ns/call  log spread  distinct medians  clock steps
    2         12         1229.00      0.49 %                 7         60.0
    4         12         1219.00      0.32 %                 7        118.9
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-pair-bun-setup-per-call-ratios.txt"
  lang="text"
-->

```text
# start 2026-12-06T00:13:02.199Z: repset 704a247, tree clean, dist current
# arguments: --runtime bun --case setup-per-call --rounds 12 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# round 1, try 1: quiet at 1.87, start load 1.87, end load 1.87
# round 2, try 1: quiet at 1.87, start load 1.87, end load 1.80
# round 3, try 1: quiet at 1.80, start load 1.80, end load 1.80
# round 4, try 1: quiet at 1.80, start load 1.80, end load 1.80
# round 5, try 1: quiet at 1.80, start load 1.80, end load 1.82
# round 6, try 1: quiet at 1.82, start load 1.82, end load 1.82
# round 7, try 1: quiet at 1.82, start load 1.82, end load 1.82
# round 8, try 1: quiet at 1.82, start load 1.82, end load 1.83
# round 9, try 1: quiet at 1.83, start load 1.83, end load 1.83
# round 10, try 1: quiet at 1.83, start load 1.83, end load 1.83
# round 11, try 1: quiet at 1.83, start load 1.83, end load 1.76
# round 12, try 1: quiet at 1.76, start load 1.76, end load 1.76

# each count over 4: Hodges–Lehmann ratio, exact interval, signed-rank p
count  ratio to 4      low     high   level       p
    2     +0.82 %  +0.00 %  +0.83 %  95.0 %  0.0337
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-pair-node-shared-state-1us-counts.txt"
  lang="text"
-->

```text
# start 2026-12-06T00:12:20.198Z: repset 704a247, tree clean, dist current
# arguments: --runtime node --case shared-state-1us --rounds 12 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# round 1, try 1: quiet at 1.66, start load 1.66, end load 1.66
# round 2, try 1: quiet at 1.66, start load 1.66, end load 1.61
# round 3, try 1: quiet at 1.61, start load 1.61, end load 1.56
# round 4, try 1: quiet at 1.56, start load 1.56, end load 1.56
# round 5, try 1: quiet at 1.56, start load 1.56, end load 1.51
# round 6, try 1: quiet at 1.51, start load 1.51, end load 1.63
# round 7, try 1: quiet at 1.63, start load 1.63, end load 1.63
# round 8, try 1: quiet at 1.63, start load 1.63, end load 1.74
# round 9, try 1: quiet at 1.74, start load 1.74, end load 1.84
# round 10, try 1: quiet at 1.84, start load 1.84, end load 1.77
# round 11, try 1: quiet at 1.77, start load 1.77, end load 1.77
# round 12, try 1: quiet at 1.77, start load 1.77, end load 1.87

# each count's processes over 12 rounds
count  processes  median ns/call  log spread  distinct medians  clock steps
    2         12          958.50      0.82 %                 3         46.8
    4         12          958.50      0.49 %                 6         93.5
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-pair-node-shared-state-1us-ratios.txt"
  lang="text"
-->

```text
# start 2026-12-06T00:12:20.198Z: repset 704a247, tree clean, dist current
# arguments: --runtime node --case shared-state-1us --rounds 12 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# round 1, try 1: quiet at 1.66, start load 1.66, end load 1.66
# round 2, try 1: quiet at 1.66, start load 1.66, end load 1.61
# round 3, try 1: quiet at 1.61, start load 1.61, end load 1.56
# round 4, try 1: quiet at 1.56, start load 1.56, end load 1.56
# round 5, try 1: quiet at 1.56, start load 1.56, end load 1.51
# round 6, try 1: quiet at 1.51, start load 1.51, end load 1.63
# round 7, try 1: quiet at 1.63, start load 1.63, end load 1.63
# round 8, try 1: quiet at 1.63, start load 1.63, end load 1.74
# round 9, try 1: quiet at 1.74, start load 1.74, end load 1.84
# round 10, try 1: quiet at 1.84, start load 1.84, end load 1.77
# round 11, try 1: quiet at 1.77, start load 1.77, end load 1.77
# round 12, try 1: quiet at 1.77, start load 1.77, end load 1.87

# each count over 4: Hodges–Lehmann ratio, exact interval, signed-rank p
count  ratio to 4      low     high   level      p
    2     +0.01 %  -0.52 %  +0.54 %  95.0 %  0.227
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-pair-bun-shared-state-1us-counts.txt"
  lang="text"
-->

```text
# start 2026-12-06T00:13:23.262Z: repset 704a247, tree clean, dist current
# arguments: --runtime bun --case shared-state-1us --rounds 12 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# round 1, try 1: quiet at 1.76, start load 1.76, end load 1.70
# round 2, try 1: quiet at 1.70, start load 1.70, end load 1.70
# round 3, try 1: quiet at 1.70, start load 1.70, end load 1.89
# round 4, try 1: quiet at 1.89, start load 1.89, end load 1.98
# round 5, try 1: quiet at 1.98, start load 1.98, end load 1.98
# round 6, try 1: quiet at 1.98, start load 1.98, end load 1.90
# round 7, try 1: quiet at 1.90, start load 1.90, end load 1.83
# round 8, try 1: quiet at 1.83, start load 1.83, end load 1.83
# round 9, try 1: quiet at 1.83, start load 1.83, end load 1.76
# round 10, try 1: quiet at 1.76, start load 1.76, end load 1.78
# round 11, try 1: quiet at 1.78, start load 1.78, end load 1.78
# round 12, try 1: quiet at 1.78, start load 1.78, end load 1.96

# each count's processes over 12 rounds
count  processes  median ns/call  log spread  distinct medians  clock steps
    2         12         1250.00      0.48 %                 3         61.0
    4         12         1250.00      0.24 %                 4        122.0
```

<!-- /docs -->

<!-- docs CODE
  src="../../scripts/design/tables/count-count-pair-bun-shared-state-1us-ratios.txt"
  lang="text"
-->

```text
# start 2026-12-06T00:13:23.262Z: repset 704a247, tree clean, dist current
# arguments: --runtime bun --case shared-state-1us --rounds 12 --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset 704a247, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 3.00 or above
# round 1, try 1: quiet at 1.76, start load 1.76, end load 1.70
# round 2, try 1: quiet at 1.70, start load 1.70, end load 1.70
# round 3, try 1: quiet at 1.70, start load 1.70, end load 1.89
# round 4, try 1: quiet at 1.89, start load 1.89, end load 1.98
# round 5, try 1: quiet at 1.98, start load 1.98, end load 1.98
# round 6, try 1: quiet at 1.98, start load 1.98, end load 1.90
# round 7, try 1: quiet at 1.90, start load 1.90, end load 1.83
# round 8, try 1: quiet at 1.83, start load 1.83, end load 1.83
# round 9, try 1: quiet at 1.83, start load 1.83, end load 1.76
# round 10, try 1: quiet at 1.76, start load 1.76, end load 1.78
# round 11, try 1: quiet at 1.78, start load 1.78, end load 1.78
# round 12, try 1: quiet at 1.78, start load 1.78, end load 1.96

# each count over 4: Hodges–Lehmann ratio, exact interval, signed-rank p
count  ratio to 4      low     high   level      p
    2     +0.00 %  -0.00 %  +0.00 %  95.0 %  0.891
```

<!-- /docs -->

**Revisit when** Node or Bun is bumped: rerun the count pairs and the count sweep, and read both
again.

Each process also keeps the full timing budget (see
[each process keeps the full budget](timing.md#17-each-process-keeps-the-full-budget)).
