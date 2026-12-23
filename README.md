# repset

repset times synchronous JavaScript and TypeScript functions on Node, Bun and Chromium.

- [What repset is](#what-repset-is)
- [Install](#install)
- [Write a benchmark](#write-a-benchmark)
- [Run the benchmarks](#run-the-benchmarks)
- [Run in Chromium](#run-in-chromium)
- [Read a timing, or fix a failed case](#read-a-timing-or-fix-a-failed-case)
- [Measure memory](#measure-memory)
- [Compare functions in a contest](#compare-functions-in-a-contest)
- [Configure a project](#configure-a-project)
- [Read the JSON report](#read-the-json-report)
- [Learn more](#learn-more)
- [License](#license)

## What repset is

You write a benchmark file that calls `bench()`. repset times each case in a fresh process of its
own, on each runtime you name: Node, Bun, or a headless Chromium page. It prints a table and can
write a JSON (JavaScript Object Notation) report.

repset keeps its own code out of the timed loop, so the numbers measure your function rather than
the harness around it. That choice sets its limits:

- It times synchronous functions only. `bench()` rejects an `async` function.
- Each case runs in its own process, so one case cannot slow the next. A run with many cases takes
  longer than an in-process tool.
- It gives no verdict between two revisions of your code. It reports each run's numbers; a
  comparison tool such as [gymrat](https://github.com/jeffzi/gymrat) compares reports. Between
  functions in one file, a [contest](#compare-functions-in-a-contest) gives the verdict.

## Install

repset needs Node 26. Bun and Chromium are optional, as other runtimes to time the same cases on.
Node cases run on the Node that runs repset, and Bun cases on the first `bun` on your `PATH`.
Chromium cases need a browser build installed first (see [Run in Chromium](#run-in-chromium)).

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
separated by `/`, each made of ASCII (American Standard Code for Information Interchange) letters,
digits, `_`, `-` and `.`. No two cases in a run may share an id.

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
Node and in Chromium, after timing. `teardown` releases each state.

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

### Write a benchmark in TypeScript

Node runs TypeScript files by stripping their types, but it does not map an import of `./foo.js` to
`foo.ts`. Import TypeScript files with their real extension, `./foo.ts`, or compile your benchmarks
and run repset on the output. Bun needs neither.

Avoid [tsx](https://github.com/privatenumber/tsx) as the `--node-import` module. It wraps every
named function in a helper call, so code that creates functions while it is timed reads far too
slow. One such benchmark read 20,500 ns with tsx and 380 ns without it.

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
| `npx repset --runtime chromium`       | Run every case in a headless Chromium page              |
| `npx repset --measure time,memory`    | Measure each case's time and memory                     |
| `npx repset -o report.json`           | Also write the JSON report to `report.json`             |
| `npx repset --once`                   | Run every case once, without timing, to check it works  |
| `npx repset -d`                       | Print each failed case's stack and its process's output |

repset's exit code tells a script how the run ended:

| Code  | Meaning                                                                                                                                               |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`   | Every case ran without failing                                                                                                                        |
| `1`   | A case failed, repset could not finish writing its output, or repset crashed                                                                          |
| `2`   | No case ran: a wrong option, config or file, a missing runtime or browser build, an unsupported Node or Bun version, or a report file it cannot write |
| `129` | `SIGHUP` stopped the run                                                                                                                              |
| `130` | `SIGINT` stopped the run, as Ctrl+C does                                                                                                              |
| `141` | The reader of stdout or stderr closed it before the run ended                                                                                         |
| `143` | `SIGTERM` stopped the run                                                                                                                             |

## Run in Chromium

`--runtime chromium` runs each case in a headless Chromium page, in a browser of its own. The table,
the JSON report, `memory` and `retained` read as they do on Node.

### Install the browser

`chromium` runs the headless shell of the Chromium build that repset's playwright-core pins. Install
it after you install or upgrade repset, with the playwright-core version repset installed
(`npm ls playwright-core` prints it):

```sh
npx playwright-core@<version> install chromium-headless-shell
```

repset also runs any Chromium milestone released in about the past year. Name one as
`chromium@<milestone>`, beside or instead of `chromium`; a milestone outside that window fails with
the range repset supports:

```sh
npx repset --runtime chromium,chromium@150
```

Each milestone needs its own build, which `@puppeteer/browsers` installs under `~/.cache/puppeteer`.
When the build is missing, repset exits with code 2 and prints the exact command that installs it.
On Linux on Arm, builds start at milestone 153; for an older milestone, repset names the oldest one
your system has a build for. Each release updates the list of milestones.

Two Chromium versions in one table are two readings, not a verdict. repset measures each case once
on each version, and two runs of the same build can read several percent apart.

### Write a file that loads in a page

repset serves the benchmark file and each module it imports to the page as they are, one file per
module, with TypeScript types stripped as Node strips them. A file loads in Chromium when:

- every module it imports is an ES (ECMAScript) module: no CommonJS package, no `node:` built-in;
- it imports a TypeScript file by its real name, `./foo.ts`, never `./foo.js`;
- its TypeScript needs only its types removed: an `enum`, for one, does not load.

An import by package name resolves with the `browser`, `import` and `default` conditions. A file
that does not load names the file, the file that imported it and the reason.

repset loads each benchmark file on the run's first runtime to find its cases. When that runtime is
Chromium, a file that does not load ends the run with exit code 2 before any case runs. When another
runtime comes first, each of the file's cases fails on Chromium in `load`.

To fix it, import the ES module build of a CommonJS package, or replace a `node:` built-in with code
that runs in a browser. You can also keep the file out of Chromium's runs with a config of its own:
[Keep files that need the DOM (Document Object Model) apart](#keep-files-that-need-the-dom-apart)
shows the reverse case.

A body can `fetch` any file under the working directory, or under the package directory of the
benchmark file or of any module it imports. Some edge cases:

- An import of a path, a package or a `#` subpath counts, and so does a dynamic import written with
  a quoted string, even one that never ran.
- A dynamic import written as a template literal or a computed value adds no directory.
- A package directory is the nearest folder above the file's real path, with symbolic links
  resolved, that holds a `package.json`, or that file's own folder when none does. A package with
  two builds often has a `package.json` in each build folder, so the build folder is its package
  directory, not its root.
- repset refuses any other file, including one that a symbolic link under those directories points
  to.

### Keep files that need the DOM apart

A body can use the DOM in Chromium, but the same file fails on Node and Bun. Give those files a
config of their own that runs Chromium alone, and keep them out of the other config's `include`:

```ts
// repset.dom.config.ts
import { defineConfig } from "repset";

export default defineConfig({
  include: ["benchmarks/dom/*.bench.ts"],
  runtimes: ["chromium"],
});
```

```sh
npx repset --config repset.dom.config.ts
```

### Short bodies in Chromium

Chromium's timer resolution is 5 µs, against well under a microsecond on Node.
[Calibration](#read-a-timing-or-fix-a-failed-case) covers it for most cases, but two clock reads
around an empty function take about 97 ns in a page. A `setupPerCall` body that reads under about
147 ns per call therefore fails in [`optimized-away`](#when-a-case-fails) in Chromium, where on Node
the limit is about 32 ns. Give such a body more work per call.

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

| Case                                                        | Compared by | Limit |
| ----------------------------------------------------------- | ----------- | ----- |
| With `setupPerCall`, calibrated                             | Medians     | 1.51  |
| Without `setupPerCall`, calibrated, on Node or Chromium     | Medians     | 1.42  |
| Any other: without `setupPerCall` on Bun, or not calibrated | Means       | 1.42  |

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
- **Under Bun, every call of `fn` costs about 1 to 2 ns more**, because repset keeps the engine from
  inlining it. Node and Chromium have no such cost, so comparing a short body across runtimes is
  skewed against Bun by that much.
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

- repset reads memory on Node and in Chromium. Bun's tables have neither column.
- Bytes do not compare between Node and Chromium. Chromium stores each pointer in 4 bytes, so the
  same object often reads about half the bytes it reads on Node.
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
- **`not judged`** replaces the verdict when:
  - the contest has too few repetitions: under 6 for two contenders, 7 for three or 11 for eight;
  - fewer than two contenders finished;
  - the contenders' [results differ](#contenders-must-return-the-same-result);
  - a contender that finished has a process whose median is 0, which leaves no ratio to compare.

Each repetition starts one process per contender, and each process takes as long as one plain case.
Judging's cost grows with the cube of the repetitions: about 0.1 seconds per pair at 200
repetitions, and about 7 seconds at 800.

Each process runs `setup` on its own, so `setup` must build the same state every time: random data
needs a fixed seed.

### Contenders must return the same result

A contender that skips part of the work looks faster than it is. So before repset times anything, it
runs each contender once, without timing it, in a process of its own, and compares what the
contenders return. When the results differ, the table shows the medians and `not judged`. The exit
status stays 0, as no case failed. `--once` compares the results too, and prints a line when they
differ. A run that does not measure `time` skips the check.

**For the check to work, `fn` has to return its result.** When every contender returns `undefined`,
repset compares nothing and judges the contest. When only some do, the results differ, and repset
does not judge it. With `setupPerCall`, a contender that returns `undefined` is left out of the
comparison instead, since its work can be a change to the state.

repset compares results by their content:

- **Numbers** are the same when they differ by at most 1e-9 times the larger one, or by at most 1e-9
  when both are under 1 in size. A number inside a `Map` key, or inside an array or object that is a
  member of a `Set`, must be exactly the same.
- **Objects** are the same when their own enumerable fields are, whatever their class and the order
  of the fields. The order of a `Map`'s entries and of a `Set`'s members does not count either.
- **A typed array** is the same as an array of the same numbers. `Date`, `RegExp`, `ArrayBuffer` and
  `DataView` values compare by content.
- **Some results cannot be compared:** one that holds a function, a symbol, a reference to itself, a
  getter that throws, or an instance with no enumerable field of its own, such as a plain `Error` or
  a `WeakMap`. The same goes for a result that nests too deep or takes more than 10,000,000
  characters to encode, and for a contender whose check process failed. repset then judges the
  contest as usual, and a line under its table names the contender and the reason. When the results
  are still known to differ, there is no verdict.

Only the first call is compared, so repset misses contenders that differ on a later one.

When your contenders return different results by design, choose one of these:

- Return an equal value that depends on the work, such as `total > 0`, from every contender.
- Return `undefined` from every contender. Without `setupPerCall`, the engine can then remove the
  work, and the case fails in [`optimized-away`](#when-a-case-fails).

### Contests or plain cases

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

| Option                   | Flag                         | Type                                                          | What it sets                                                                                                                                       | Default                          |
| ------------------------ | ---------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `include`                | file arguments               | `string[]`                                                    | Globs for benchmark files, relative to the config file; file arguments are relative to the working directory                                       | `["**/*.bench.{ts,mts,js,mjs}"]` |
| `runtimes`               | `--runtime`                  | `("node" \| "bun" \| "chromium" \| "chromium@<milestone>")[]` | Runtimes to run on, in this order                                                                                                                  | `["node"]`                       |
| `minTime`                | `--min-time`                 | number, 0 or more                                             | The fewest milliseconds to time each case for                                                                                                      | `1000`                           |
| `minSampleCount`         | `--min-sample-count`         | integer, 1 or more                                            | The fewest samples to take of each case                                                                                                            | `64`                             |
| `contestRepetitionCount` | `--contest-repetition-count` | integer, 1 or more                                            | Repetitions each contest runs; ignored without `time`                                                                                              | by contest size                  |
| `timeout`                | `--timeout`                  | integer, 1 to 2147483647                                      | Milliseconds one process may run before its case fails                                                                                             | `600000`                         |
| `nodeImport`             | `--node-import`              | `string`                                                      | Module Node loads first; a `./` or `../` path is relative to the config file, or to the working directory for the flag. Bun and Chromium ignore it | none                             |
| `measure`                | `--measure`                  | `("time" \| "memory" \| "retained")[]`                        | What to measure of each case: any of `time`, `memory` and `retained`                                                                               | `["time"]`                       |
| `debug`                  | `-d`, `--debug`              | `boolean`                                                     | Print each failed case's stack and its process's output, and keep each measurement's `gc` in the report                                            | `false`                          |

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
rather than each key. The keys changed after 0.3.0, `runtime.entry` appeared after 0.4.0, and
`resultCheck` and `notCompared` after 0.5.0, while `schema` stayed `1`, so also check `repset`, the
version that wrote the report, when you read older reports.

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
