# repset

repset times synchronous JavaScript and TypeScript functions on Node and Bun.

- [What repset is](#what-repset-is)
- [Install](#install)
- [Write a benchmark](#write-a-benchmark)
- [Run the benchmarks](#run-the-benchmarks)
- [Read a timing, or fix a failed case](#read-a-timing-or-fix-a-failed-case)
- [Measure memory](#measure-memory)
- [Compare functions in a contest](#compare-functions-in-a-contest)
- [Configure a project](#configure-a-project)
- [Read the JSON report](#read-the-json-report)
- [Learn more](#learn-more)
- [License](#license)

## What repset is

You write a benchmark file that calls `bench()`, and repset times each case in a fresh process of
its own on each runtime you name. It prints a table and can write a JSON (JavaScript Object
Notation) report.

repset keeps its own code out of the timed loop, so the numbers measure your function rather than
the harness around it. That choice sets its limits:

- It times synchronous functions only. `bench()` rejects an `async` function.
- Each case runs in its own process, so one case cannot slow the next. A run with many cases takes
  longer than an in-process tool.
- It gives no verdict between two revisions of your code. It reports each run's numbers; a
  comparison tool such as [gymrat](https://github.com/jeffzi/gymrat) compares reports. Between
  functions in one file, a [contest](#compare-functions-in-a-contest) gives the verdict.

## Install

repset needs Node 26. Bun is optional, as a second runtime to time the same cases on. Node cases run
on the Node that runs repset, and Bun cases on the first `bun` on your `PATH`.

The oldest supported versions are Node 26.0 and Bun 1.4. repset does not start on an older version.
It does not run cases on an older version, or on a newer major such as Node 27 or Bun 2.

```sh
npm install --save-dev repset
```

## Write a benchmark

By default, a benchmark file is any file named `*.bench.ts`, `.mts`, `.js` or `.mjs`. Its top-level
code calls `bench()` once per benchmark: a plain case, or a contest of several.

### Time a function

Pass a name and the function to time. Return the result of the work: repset consumes what the
function returns, which keeps the engine from deleting work whose result nothing uses.

The name is the case's id, which the table shows and `--filter` matches. It is one or more segments
separated by `/`, each made of ASCII letters, digits, `_`, `-` and `.`. No two cases in a run may
share an id.

<!-- docs CODE
  src="./docs/snippets/sort.bench.ts"
  header="// benchmarks/sort.bench.ts"
-->

```ts
// benchmarks/sort.bench.ts
import { bench } from "repset";

const SIZE = 1000;
// Prime, so the stride visits every value once.
const STRIDE = 7919;
const shuffled = Array.from({ length: SIZE }, (_, index) => (index * STRIDE) % SIZE);

bench("sort/copy", () => shuffled.toSorted((a, b) => a - b));
```

<!-- /docs -->

### Share one state across calls with `setup`

When the function needs data built first, pass an object: `setup` builds the state off the clock,
and `fn` receives it. To time a case, a process runs `setup` once, and every timed call of `fn`
reuses its state. Pass `teardown` to release the state off the clock once timing ends.

A run that [measures memory](#measure-memory) or retained bytes beside time runs `setup` again on
Node, after timing. `teardown` releases each state.

Shared state fits a function that leaves its state as it found it, such as a search or a read. It
also fits one that changes its state while its cost stays the same from call to call, such as a
simulation step. The thousandth call must cost what the tenth did.

<!-- docs CODE
  src="./docs/snippets/search.bench.ts"
  header="// benchmarks/search.bench.ts"
-->

```ts
// benchmarks/search.bench.ts
import { bench } from "repset";

function binarySearch(values: readonly number[], target: number): number {
  let low = 0;
  let high = values.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const value = values[middle] ?? 0;
    if (value === target) return middle;
    if (value < target) low = middle + 1;
    else high = middle - 1;
  }
  return -1;
}

bench("search/binary", {
  setup: () => Array.from({ length: 10_000 }, (_, index) => index * 2),
  fn: (values) => binarySearch(values, 4242),
});
```

<!-- /docs -->

### Give every call a fresh state with `setupPerCall`

A function that changes its state, such as an in-place sort, would measure something else on its
second call. Set `setupPerCall: true` and every call gets a state of its own: repset runs `setup`,
times `fn` alone, then runs `teardown`, if you give one, after every call. `teardown` receives the
state and runs off the clock, such as to return an object to a pool.

<!-- docs CODE
  src="./docs/snippets/sort-in-place.bench.ts"
  header="// benchmarks/sort-in-place.bench.ts"
-->

```ts
// benchmarks/sort-in-place.bench.ts
import { bench } from "repset";

const SIZE = 1000;
// Prime, so the stride visits every value once.
const STRIDE = 7919;

bench("sort/in-place", {
  setup: () => Array.from({ length: SIZE }, (_, index) => (index * STRIDE) % SIZE),
  fn: (values) => values.sort((a, b) => a - b),
  setupPerCall: true,
});
```

<!-- /docs -->

## Run the benchmarks

`npx repset` runs every benchmark file under the current directory, skipping `node_modules`, on
Node. A config file changes which files and runtimes it uses (see
[Configure a project](#configure-a-project)).

```sh
npx repset
```

repset prints a table with one section per runtime, headed by the runtime's version and the
machine's processor. Each row gives a case's median time per call, its `p25` and `p75`, each with
its own unit, and the number of samples. A quarter of the samples took less than `p25` and a quarter
took more than `p75`, so half of them lie between the two:

```text
node 26.15.0 · Apple M2 Max
──────────────┬─────────┬─────────┬─────────┬─────────
case          │  median │     p25 │     p75 │ samples
──────────────┼─────────┼─────────┼─────────┼─────────
search/binary │ 10.8 ns │ 10.8 ns │ 10.8 ns │  115120
sort/in-place │ 77.4 µs │ 77.1 µs │ 81.3 µs │    9290
sort/copy     │ 75.0 µs │ 74.7 µs │ 78.4 µs │   12896

To rank functions, put them in a single bench call: bench("name", { fn: { a, b } })
```

repset measures each plain case once, in its own process. Another process of the same code can read
several percent apart, so a small gap between two rows proves nothing. To rank functions, put them
in [a contest](#compare-functions-in-a-contest), which repeats each one in fresh processes. A
verdict between two revisions of your code takes a comparison tool.

Common options:

| Command                               | Purpose                                                 |
| ------------------------------------- | ------------------------------------------------------- |
| `npx repset benchmarks/sort.bench.ts` | Run only the cases in that file                         |
| `npx repset --filter '^sort/'`        | Run the cases whose id starts with `sort/`              |
| `npx repset --runtime node,bun`       | Run every case on Node, then on Bun                     |
| `npx repset --measure time,memory`    | Measure each case's time and memory                     |
| `npx repset -o report.json`           | Also write the JSON report to `report.json`             |
| `npx repset --once`                   | Run every case once, without timing, to check it works  |
| `npx repset -d`                       | Print each failed case's stack and its process's output |

repset's exit code tells a script how the run ended:

| Code  | Meaning                                                                                                                              |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `0`   | Every case ran without failing                                                                                                       |
| `1`   | A case failed, repset could not finish writing its output, or repset crashed                                                         |
| `2`   | No case ran: a wrong option, config or file, a missing runtime, an unsupported Node or Bun version, or a report file it cannot write |
| `129` | `SIGHUP` stopped the run                                                                                                             |
| `130` | `SIGINT` stopped the run, as Ctrl+C does                                                                                             |
| `141` | The reader of stdout or stderr closed it before the run ended                                                                        |
| `143` | `SIGTERM` stopped the run                                                                                                            |

Under Bun, repset keeps the engine from inlining `fn`, so every call is a real call that costs about
1 to 2 ns. Node has no such cost, so comparing a short body across the two runtimes is skewed
against Bun by that much.

Node runs TypeScript files by stripping their types, but it does not map an import of `./foo.js` to
`foo.ts`. Import TypeScript files with their real extension, `./foo.ts`, or compile your benchmarks
and run repset on the output. Bun needs neither.

Avoid [tsx](https://github.com/privatenumber/tsx) as the `--node-import` module. It wraps every
named function in a helper call, so code that creates functions while it is timed reads far too
slow: one such benchmark read 20,500 ns with tsx and 380 ns without it.

## Read a timing, or fix a failed case

When a process starts, repset probes the timer's resolution, the smallest change the clock can show.
It then grows the calls per sample until a sample spans at least 200 times that resolution, so the
timer's resolution is at most 0.5 % of a typical sample. This is calibration. A `setupPerCall` case
is calibrated during warmup only, so its timed samples can span less. To fix the calls per sample of
a whole run instead, set the `REPSET_CALLS_PER_SAMPLE` environment variable to a whole number of 1
or more.

### When a case fails

A case can fail before it gives a reading. Two failures have a fix in how you write the body:

- **`failed in optimized-away`.** The body took little more time than an empty function, so the
  engine most likely removed its work. Without `setupPerCall`, return the body's result. With
  `setupPerCall`, repset discards what the body returns, so make the work depend on the state it
  receives, or write to that state. A body that costs only about a nanosecond, such as an increment
  or a small allocation, can fail even though its work ran. Give it more work per call.
- **`failed in calibration`.** repset could not settle the calls per sample. Either the body kept
  getting faster through three timing attempts, or the calls per sample passed the cap set for the
  shortest body repset can time. Give the body more work per call.

To detect removed work, repset divides the body's time per call by an empty function's. The case
fails in `optimized-away` when that ratio is under a limit:

| Case                                        | Compared by | Limit |
| ------------------------------------------- | ----------- | ----- |
| With `setupPerCall`, calibrated             | Medians     | 1.51  |
| Without `setupPerCall`, calibrated, on Node | Medians     | 1.42  |
| Any other                                   | Means       | 1.42  |

### Compare readings

Some readings need care when you compare them:

- **On Node, `p99`, the 99th-percentile sample, includes a body's slow first samples.** The table
  does not show it; [the JSON report](#read-the-json-report) holds it at
  `measurements[].time.stats.p99`. Compare cases by their median.
- **On Node, the readings of a body that walks thousands of objects depend on which modules its
  process loaded.** repset's own code can change those between versions, so compare such readings
  only with the same repset version on the same runtime.
- **The mean of a body that allocates can depend on how many timing attempts its process took.**
  repset sometimes discards a timing attempt and times again, and
  `measurements[].time.sampling.timingAttemptCount` records how many attempts a process took. The
  table does not show the mean; [the JSON report](#read-the-json-report) holds it at
  `measurements[].time.stats.mean`. Compare such bodies by their median, or compare means only
  between results with the same `timingAttemptCount`.
- **Under Bun, a benchmark file's imports can move its readings**, even when their code never runs.
  Keep each benchmark file to the imports its cases need.

[How repset times a case](https://github.com/jeffzi/repset/blob/main/docs/design/timing.md) explains
the reasons for these rules and names the figures repset has not measured yet.

## Measure memory

`--measure time,memory` adds a `memory` column at the end of the table: the heap bytes one call of
`fn` allocates. The default is `--measure time`.

```sh
npx repset --measure time,memory
```

```text
node 26.15.0 · Apple M2 Max
──────────────┬─────────┬─────────┬─────────┬─────────┬─────────
case          │  median │     p25 │     p75 │ samples │  memory
──────────────┼─────────┼─────────┼─────────┼─────────┼─────────
search/binary │ 10.8 ns │ 10.8 ns │ 10.8 ns │  111430 │     0 B
sort/in-place │ 77.3 µs │ 77.1 µs │ 81.0 µs │    9296 │ 17.4 kB
sort/copy     │ 75.1 µs │ 74.9 µs │ 78.8 µs │   12874 │ 25.4 kB

To rank functions, put them in a single bench call: bench("name", { fn: { a, b } })
```

`--measure time,memory,retained` also adds a `retained` column: the bytes each further call of `fn`
leaves alive.

- repset reads memory on Node only. Bun's tables have neither column.
- A body that allocates nothing reads 0. repset reports the bytes and never judges them against a
  budget.
- `--measure memory` skips timing, so it runs faster. repset then reads each body before V8, Node's
  JavaScript engine, has optimized it, and can read more or fewer bytes than after timing.

[Measuring memory](https://github.com/jeffzi/repset/blob/main/docs/memory.md) says what each column
counts, how exact it is, what it costs, and how it works with `setupPerCall` and contests.

## Compare functions in a contest

To find which of several functions is faster, pass `fn` a record instead of a function. Each entry
is a contender, whose case id is the benchmark's name, a `/` and the contender's key: `concat/loop`
and `concat/join`. A key is one segment of a name, so it holds no `/`. The contenders share `setup`,
`teardown` and `setupPerCall`, so they time the same work on the same state.

<!-- docs CODE
  src="./docs/snippets/concat.bench.ts"
  header="// benchmarks/concat.bench.ts"
-->

```ts
// benchmarks/concat.bench.ts
import { bench } from "repset";

/** `count` short words, the same in every process, as each process runs `setup` on its own. */
function words(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `word${String(index % 100)}`);
}

bench("concat", {
  setup: () => words(1000),
  fn: {
    loop: (list) => {
      let text = "";
      for (const word of list) text += word;
      return text;
    },
    join: (list) => list.join(""),
  },
});
```

<!-- /docs -->

One process per contender cannot order them: two processes of the same code can read several percent
apart. So repset runs a contest in repetitions. Each repetition starts one fresh process per
contender, in an order drawn at random from a seed the report records. Then repset tests every pair
of contenders over the repetitions, with an exact
[signed-rank test](https://en.wikipedia.org/wiki/Wilcoxon_signed-rank_test) and
[Holm's correction](https://en.wikipedia.org/wiki/Holm%E2%80%93Bonferroni_method) across the
contest's pairs. Holm's correction raises the bar each pair must clear, so testing many pairs does
not add false verdicts:

```text
node 26.15.0 · Apple M2 Max

concat · 7 repetitions
──────────┬──────┬────────────┬─────────
contender │ rank │ ratio      │  median
──────────┼──────┼────────────┼─────────
loop      │    1 │ 1.00×      │ 2.55 µs
join      │    2 │ 3.31× ±1 % │ 8.46 µs
```

- **Rank** is 1 plus the number of contenders proven faster. Two contenders are tied when the
  repetitions did not tell them apart, or when their gap is within 1.25 times the timer's resolution
  per call. Tied contenders usually share a rank. With three or more contenders, a tied pair can
  hold different ranks, when one of the two is proven slower than more of the others. When the
  repetitions leave pairs tied, a line under the contest's table names those pairs and suggests
  twice as many repetitions: `npx repset --contest-repetition-count 14`. Pairs whose gap is too
  small for the timer get no such suggestion, since more repetitions do not help.
- **Ratio** is how many times longer each contender takes than the first row, estimated from the
  paired repetitions, so it can differ from the ratio of the two medians. `±N %` is the ratio's 95 %
  confidence interval: the distance to its farther bound, as a percentage of the ratio, rounded up.
  The JSON report holds both bounds for every pair. With more than two contenders the level rises to
  cover every pair, so each interval widens.
- **Repetitions** default to the fewest at which one repetition may disagree and repset can still
  judge the pair: 7 for two contenders, 8 for three, 12 for eight. `--contest-repetition-count` sets
  another count. A run that does not measure `time` runs each contest once and ignores that count.
- **`not judged`** replaces the verdict when a contest has too few repetitions: under 6 for two
  contenders, 7 for three or 11 for eight. It also does when fewer than two contenders finished, or
  when a contender that finished has a process whose median is 0, which leaves no ratio to compare.

Each repetition starts one process per contender, and each process takes as long as one plain case.
Judging's cost grows with the cube of the repetitions: about 0.1 seconds per pair at 200
repetitions, and about 7 seconds at 800.

Each process runs `setup` on its own, so `setup` must build the same state every time: random data
needs a fixed seed.

repset judges only contests. Two plain cases under one prefix, such as `sort/copy` and
`sort/in-place`, each run once with no verdict between them. When a run times two or more plain
cases, the table ends in a line that shows how to rank functions with a contest.

## Configure a project

repset reads `repset.config.ts` (or `.mts`, `.js`, `.mjs`) from the directory it starts in, or the
file `--config` names. The file default-exports its options through `defineConfig`:

```ts
// repset.config.ts
import { defineConfig } from "repset";

export default defineConfig({
  // Globs are relative to this file.
  include: ["benchmarks/*.bench.ts"],
  runtimes: ["node", "bun"],
});
```

| Option                   | Flag                         | Type                                   | What it sets                                                                                                                           | Default                          |
| ------------------------ | ---------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `include`                | file arguments               | `string[]`                             | Globs for benchmark files, relative to the config file; file arguments are relative to the working directory                           | `["**/*.bench.{ts,mts,js,mjs}"]` |
| `runtimes`               | `--runtime`                  | `("node" \| "bun")[]`                  | Runtimes to run on, in this order                                                                                                      | `["node"]`                       |
| `minTime`                | `--min-time`                 | number, 0 or more                      | The fewest milliseconds to time each case for                                                                                          | `1000`                           |
| `minSampleCount`         | `--min-sample-count`         | integer, 1 or more                     | The fewest samples to take of each case                                                                                                | `64`                             |
| `contestRepetitionCount` | `--contest-repetition-count` | integer, 1 or more                     | Repetitions each contest runs; ignored without `time`                                                                                  | by contest size                  |
| `timeout`                | `--timeout`                  | integer, 1 to 2147483647               | Milliseconds one process may run before its case fails                                                                                 | `600000`                         |
| `nodeImport`             | `--node-import`              | `string`                               | Module Node loads first; a `./` or `../` path is relative to the config file, or to the working directory for the flag. Bun ignores it | none                             |
| `measure`                | `--measure`                  | `("time" \| "memory" \| "retained")[]` | What to measure of each case: any of `time`, `memory` and `retained`                                                                   | `["time"]`                       |
| `debug`                  | `-d`, `--debug`              | `boolean`                              | Print each failed case's stack and its process's output, and keep each measurement's `gc` in the report                                | `false`                          |

At a count fixed by `REPSET_CALLS_PER_SAMPLE`, a case can stop before `minTime`, when its sample
buffer fills.

A flag on the command line overrides the file: `npx repset --runtime node` runs Node alone.

## Read the JSON report

`-o report.json` writes the JSON report to `report.json`. `-o -` writes it to stdout and the table
to stderr. The report holds the readings behind the table, and more:

- `results[]` has one entry per case and runtime. Its `status` is `"ok"` or `"failed"`, and its
  `time.median` is in nanoseconds per call.
- `results[].measurements[]` has one entry per process, with its full statistics.
- `contests[]` has one entry per contest and runtime, with each contender's `rank` and `ratio` and a
  verdict per pair, with the ratio's confidence interval as two bounds.

A run that does not measure `time` measures nothing on Bun, so `results` and `contests` hold no Bun
entry. Bun must still be installed when `runtimes` lists it.

Every key is always present, with `null` where a value does not apply, so a script checks `schema`
rather than each key. The keys changed after 0.3.0 while `schema` stayed `1`, so also check
`repset`, the version that wrote the report, when you read older reports.

The [JSON report reference](https://github.com/jeffzi/repset/blob/main/docs/json-report.md)
describes every key.

## Learn more

- `npx repset --help` lists every option.
- [examples/](https://github.com/jeffzi/repset/tree/main/examples) shows a benchmark file for each
  common scenario: comparing implementations, scaling with input size, mutating the input and
  returning objects to a pool with `teardown`.
- [Measuring memory](https://github.com/jeffzi/repset/blob/main/docs/memory.md) and the
  [JSON report reference](https://github.com/jeffzi/repset/blob/main/docs/json-report.md) hold the
  details this page leaves out.
- [VISION.md](https://github.com/jeffzi/repset/blob/main/VISION.md) says what repset is for and what
  it will not do.
- [docs/design/](https://github.com/jeffzi/repset/tree/main/docs/design) explains why repset times,
  judges contests and reads memory the way it does, and what was tried instead.

## License

MIT. See [LICENSE](https://github.com/jeffzi/repset/blob/main/LICENSE).
