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

repset needs Node 26. Bun 1 is optional, as a second runtime to time the same cases on. Node cases
run on the Node that runs repset, and Bun cases on the first `bun` on your `PATH`.

```sh
npm install --save-dev repset
```

## Write a benchmark

By default, a benchmark file is any file named `*.bench.ts`, `.mts`, `.js` or `.mjs`. Its top-level
code calls `bench()` once per benchmark: a plain case, or a contest of several.

### Time a function

Pass a name and the function to time. Return the result of the work: repset consumes what the
function returns, which keeps the engine from deleting work whose result nothing uses. The name is
the case's id, which the table shows and `--filter` matches.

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
and `fn` receives it. `setup` runs once, and every call of `fn` reuses its state. Pass `teardown` to
release the state off the clock once timing ends.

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
machine's CPU. Each row gives a case's median time per call, its `p25` and `p75`, each with its own
unit, and the number of samples. A quarter of the samples took less than `p25` and a quarter took
more than `p75`, so half of them lie between the two:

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

Under Bun, repset keeps the engine from inlining `fn`, so every call is a real call that costs about
1 to 2 ns. Node has no such cost, so comparing a short body across the two runtimes is skewed
against Bun by that much.

Node runs TypeScript files by stripping their types, but it does not map an import of `./foo.js` to
`foo.ts`. If your benchmarks import TypeScript files that way, give Node a loader such as
[tsx](https://github.com/privatenumber/tsx): `npx repset --node-import tsx`. Bun needs none.

## Read a timing, or fix a failed case

When a process starts, repset probes the timer's resolution, the smallest change the clock can show.
It then grows the calls per sample until a sample spans at least 200 times that resolution, so the
timer's resolution is at most 0.5 % of a sample.

### When a case fails

A case can fail before it gives a reading. Two failures have a fix in how you write the body:

- **`failed in optimized-away`.** The body read under 1.42 times the time of an empty function, or
  for a per-call case whose calls per sample were calibrated, its median under 1.51 times the empty
  function's, so the engine most likely removed its work. On Node, a shared-state case whose calls
  per sample were calibrated compares medians too, at 1.42. Return the body's result, or make it
  depend on its input.
- **`failed in calibration`.** repset could not settle the calls per sample. Either the body kept
  getting faster through three timing attempts, or the calls per sample passed the cap set for the
  shortest body repset can time. Give the body more work per call.

### Compare readings

Some readings need care when you compare them:

- **On Node, `p99`, the 99th-percentile sample, includes a body's slow first samples.** The table
  does not show it; [the JSON report](#read-the-json-report) holds it at
  `measurements[].time.stats.p99`. Compare cases by their median.
- **On Node, the readings of a body that walks thousands of objects depend on which modules its
  process loaded.** repset's own code can change those between versions, so compare such readings
  only with the same repset version on the same runtime.
- **A body that allocates reads a lower mean in a process that timed it twice.** The table does not
  show the mean; [the JSON report](#read-the-json-report) holds it at
  `measurements[].time.stats.mean`. repset sometimes discards a timing attempt and times again;
  `measurements[].time.sampling.timingAttemptCount` records how many attempts a process took.
  Compare such bodies by their median, or compare means only between results with the same
  `timingAttemptCount`.
- **Under Bun, a benchmark file's imports can move its readings**, even when their code never runs.
  Keep each benchmark file to the imports its cases need.

[How repset times a case](https://github.com/jeffzi/repset/blob/main/docs/design/timing.md) explains
each of these rules and the measurements behind them.

## Measure memory

`--measure time,memory` adds a `memory` column at the end of the table: the heap bytes one call of
`fn` allocates. `--measure memory` reads bytes alone and skips timing, so it runs faster. The
default is `--measure time`.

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

- **What it counts.** On Node, the bytes a call allocates on the JavaScript heap, counted by V8's
  sampling heap profiler, objects a collection frees before the sample ends included. An
  `ArrayBuffer`'s backing store lives outside the heap, so a `Uint8Array` reads only its object on
  the heap. The count goes through the inspector: under Node's `--permission`, allow it with
  `--allow-inspector`, or each case fails in phase `child`. Bun has no heap reading, so its tables
  have no `memory` column, and a line under its heading says that memory is measured on Node only.
  `--measure memory` skips Bun, and exits with an error when Bun is the only runtime.
- **How exact it is.** repset subtracts the bytes of an empty function measured the same way, so a
  body that allocates nothing reads 0. A reading is held to the larger of 8 bytes per call and 0.2 %
  of what the body allocates. repset reports the bytes and never judges them against a budget.
- **When a collection interferes.** When a garbage collection runs inside a sample, repset halves
  the calls per sample and starts its count of clean samples again. A row reads `no clean pair` when
  every sample was disturbed.
- **What it costs.** The profiler costs resident memory in proportion to what a sample allocates.
  repset keeps a sample under 16 MB of allocations by taking fewer calls per sample for a heavier
  body. One call is the floor, so a body whose one call allocates more than 16 MB costs resident
  memory in proportion to that call.
- **Without `time`.** `--measure memory` reads each body cold, before V8 has optimized it. An
  unoptimized call can allocate objects the optimizer later removes, so it can read more bytes than
  the same body read after timing. A heavy body's single-call floor then costs that larger
  allocation in resident memory.
- **With `setupPerCall`.** To read memory, repset sets up every call of a sample before it runs the
  first, so one sample's per-call states are alive together. To read an empty call, it also sets up
  and tears down states it never passes to `fn`. State shared across calls, such as a pool or a
  cache, must handle many calls' states alive at once, and states that `fn` never receives.
- **In a contest.** repset reads each contender's memory once, in its first repetition. Read after
  timing, bytes per call agree across processes where times do not, though some bodies that allocate
  many kilobytes per call still vary from process to process. Ranks and ratios still come from time.
  A contest measured for memory alone shows each contender's bytes and ranks nothing.

A number kept across calls allocates once it outgrows a small integer: on Node, every add past 2³¹ −
1 allocates 16 bytes. If `fn` adds into a module-level sink that is never reset, its bytes per call
then depend on how many calls ran before. Keep such a sink small, for example
`sink = (sink + x) & 0x3fffffff`.

### What a call leaves alive

`--measure retained` adds a `retained` column after `memory`: the bytes each further call of `fn`
leaves alive. It counts the objects a sample allocated that are still reachable once the sample ends
and a full collection has run. repset reads this at two call counts, so state the body replaces
cancels out. repset does not subtract older objects a call releases, so it is not the growth of the
heap. Combine it with `time`, `memory` or both, for example `--measure time,memory,retained`.

- **What 0 means.** The body leaves nothing more alive with each call. It may still allocate:
  `memory` shows that.
- **Growth by rare reallocation.** A body whose only per-call growth is an array's or a `Map`'s
  backing store, such as pushing numbers, reads 0 at the median, because most readings fall between
  two reallocations. The growth shows in `measurements[].retained.stats.max` in
  [the JSON report](#read-the-json-report).
- **What it costs.** Each reading forces a full collection, so the run takes longer the more the
  body allocates. Timings are read before it and are unaffected.
- **Without `time`.** Without `time`, repset reads the body cold, before V8 has optimized it, so its
  figure can differ from the one read after timing.
- **On Bun.** Bun has no heap reading, so its tables have no `retained` column. As for `memory`, a
  run that does not measure `time` skips Bun, and exits with an error when Bun is the only runtime.
- **Under `--permission`.** Under Node's `--permission`, reading retained bytes also needs
  `--allow-inspector`.
- **In a contest.** repset reads each contender's retained bytes once, in its first repetition.

## Compare functions in a contest

To find which of several functions is faster, pass `fn` a record instead of a function. Each entry
is a contender, whose case id is the benchmark's name, a `/` and the contender's key: `concat/loop`
and `concat/join`. The contenders share `setup`, `teardown` and `setupPerCall`, so they time the
same work on the same state.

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

- **Rank** is 1 plus the number of contenders proven faster. Two contenders share a rank when the
  repetitions did not tell them apart. A pair is also tied when its gap is within 1.25 times the
  timer's resolution per call. When the repetitions leave pairs tied, a line under the contest's
  table names those pairs and suggests twice as many repetitions:
  `npx repset --contest-repetition-count 14`. Pairs whose gap is too small for the timer get no such
  suggestion, since more repetitions do not help.
- **Ratio** is how many times longer each contender takes than the first row, estimated from the
  paired repetitions, so it can differ from the ratio of the two medians. `±N %` is the ratio's 95 %
  confidence interval: the distance to its farther bound, as a percentage of the ratio, rounded up.
  The JSON report holds both bounds for every pair. With more than two contenders the level rises to
  cover every pair, so each interval widens.
- **Repetitions** default to the fewest at which one repetition may disagree and repset can still
  judge the pair: 7 for two contenders, 8 for three, 12 for eight. `--contest-repetition-count` sets
  another count.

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

| Option                   | Flag                         | Type                                   | What it sets                                                                                            | Default                          |
| ------------------------ | ---------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `include`                | file arguments               | `string[]`                             | Globs for benchmark files, relative to the config file                                                  | `["**/*.bench.{ts,mts,js,mjs}"]` |
| `runtimes`               | `--runtime`                  | `("node" \| "bun")[]`                  | Runtimes to run on, in this order                                                                       | `["node"]`                       |
| `minTime`                | `--min-time`                 | number, 0 or more                      | The fewest milliseconds to time each case for                                                           | `1000`                           |
| `minSampleCount`         | `--min-sample-count`         | integer, 1 or more                     | The fewest samples to take of each case                                                                 | `64`                             |
| `contestRepetitionCount` | `--contest-repetition-count` | integer, 1 or more                     | Repetitions each contest runs                                                                           | by contest size                  |
| `timeout`                | `--timeout`                  | integer, 1 to 2147483647               | Milliseconds one process may run before its case fails                                                  | `600000`                         |
| `nodeImport`             | `--node-import`              | `string`                               | Module Node loads first; a `./` or `../` path is relative to the config file. Bun ignores it            | none                             |
| `measure`                | `--measure`                  | `("time" \| "memory" \| "retained")[]` | What to measure of each case: any of `time`, `memory` and `retained`                                    | `["time"]`                       |
| `debug`                  | `-d`, `--debug`              | `boolean`                              | Print each failed case's stack and its process's output, and keep each measurement's `gc` in the report | `false`                          |

A flag on the command line overrides the file: `npx repset --runtime node` runs Node alone.

## Read the JSON report

`-o report.json` writes the JSON report to `report.json`. `-o -` writes it to stdout and the table
to stderr. Every key is always present, with `null` where a value does not apply, so a script checks
`schema` rather than each key.

| Key           | What it holds                                                                   |
| ------------- | ------------------------------------------------------------------------------- |
| `schema`      | The report format's version, `1`                                                |
| `repset`      | The version of repset that wrote the report                                     |
| `startedAt`   | When the run started, as an ISO 8601 time                                       |
| `interrupted` | Whether a stop signal ended the run before every case ran                       |
| `options`     | Every option that shaped the run, and `seed`, the seed of the repetition orders |
| `host`        | The host's `os`, `arch`, `cpu` and `coreCount`                                  |
| `results`     | One entry per case and runtime, in run order                                    |
| `contests`    | One entry per contest and runtime, in run order                                 |

A run on Node and Bun that does not measure `time` skips Bun: `options.runtimes` lists both, and
`results` and `contests` hold no Bun entry.

Each entry of `results` holds:

- `id`, `name`, `contender`, `file` and `runtime`, which name the case and where it ran.
- `status`, `"ok"` or `"failed"`, and `error`, which says why a failed case failed.
- `time`, `memory` and `retained`, each `null` when it was not measured, and `memory` and `retained`
  also on Bun. `time.median` is in nanoseconds per call. `memory.median` and `retained.median` are
  in bytes per call; `memory.median` is `null` when no pair of samples was free of a collection.
- `time.resolution`, the timer's resolution per call, in nanoseconds: the largest across the case's
  measurements.
- `measurements[]`, one entry per process, each with its own `time`, `memory` and `retained`.
- `measurements[].time.stats`, the per-call statistics of the timed samples in nanoseconds: `min`,
  `p25`, `median`, `p75`, `p99`, `max`, `mean` and `sampleCount`.
- `measurements[].time.sampling`, how the process took its samples: `timerResolutionNs`,
  `callsPerSample`, `callsPerSampleFixed`, `warmupSampleCount`, `timingAttemptCount` and `timingMs`.
- `measurements[].time.checks.ratioToEmptyBody`, the body's time per call divided by an empty
  function's: the ratio of medians for a per-call case whose calls per sample were calibrated, which
  fails in `optimized-away` under 1.51; the ratio of medians for a shared-state case on Node whose
  calls per sample were calibrated, which fails under 1.42; and the ratio of means otherwise, which
  fails under 1.42.
- `measurements[].time.gc`, the garbage collections seen while the samples were timed:
  `collectionCount`, `durationMs`, `maxDurationMs`, `nodeMinorCollectionCount` and
  `nodeMajorCollectionCount`. It is `null` unless `--debug` is on, and on a runtime that delivers no
  collection entries.
- `measurements[].time.rawSamples`, always `null`.
- `measurements[].memory` and `measurements[].retained`, the bytes per call a process read. Each
  holds `stats`, the same statistics as `time.stats` in bytes (for `memory`, `null` when no pair of
  samples was free of a collection); `sampling.callsPerSample`; and `rawSamples`, always `null`.
  Each is `null` when not measured, on Bun, and in a contender's repetitions after its first.

Each entry of `contests` holds `repetitionCount`, `contenders[]` with each contender's `ratio` and
`rank`, and `pairs[]`. Each pair names its contenders `a` and `b` and gives their `ratio`, its
confidence `interval`, `p`, `pAdjusted` after Holm's correction, the `faster` contender's case id,
and `tie`: `"repetitions"`, `"timer"` or `null`.

## Learn more

- `npx repset --help` lists every option.
- [examples/](https://github.com/jeffzi/repset/tree/main/examples) shows a benchmark file for each
  common scenario: comparing implementations, scaling with input size, mutating the input and
  returning objects to a pool with `teardown`.
- [VISION.md](https://github.com/jeffzi/repset/blob/main/VISION.md) says what repset is for and what
  it will not do.
- [docs/design/](https://github.com/jeffzi/repset/tree/main/docs/design) explains why repset times,
  judges contests and reads memory the way it does, and what was tried instead.

## License

MIT. See [LICENSE](https://github.com/jeffzi/repset/blob/main/LICENSE).
