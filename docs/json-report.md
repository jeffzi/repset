# JSON report reference

`-o report.json` writes this report to a file, and `-o -` writes it to stdout. Every key below is
always present, with `null` where a value does not apply.

- [The report](#the-report)
- [Results](#results)
- [Measurements](#measurements)
- [Contests](#contests)

The report below is a run of the README's
[`concat` contest](../README.md#compare-functions-in-a-contest) that measured `time` alone, cut to
one result holding one measurement: `results` leaves out `concat/join`, which `contests` still
holds. Every number is the run's. The run came from an unreleased build after release 0.4.0, which
still reports its version as `0.4.0`. `resultCheck` and `notCompared` were added to it later.

```json
{
  "schema": 1,
  "repset": "0.4.0",
  "startedAt": "2026-12-12T09:15:53.397Z",
  "interrupted": false,
  "options": {
    "runtimes": ["node"],
    "measure": ["time"],
    "files": ["docs/snippets/concat.bench.ts"],
    "filter": null,
    "minTime": 1000,
    "minSampleCount": 64,
    "contestRepetitionCount": null,
    "debug": false,
    "seed": 1401246951,
    "timeout": 600000,
    "nodeImport": null,
    "rawSamples": false
  },
  "host": {
    "os": "darwin",
    "arch": "arm64",
    "cpu": "Apple M2 Max",
    "coreCount": 12
  },
  "results": [
    {
      "id": "concat/loop",
      "name": "concat",
      "contender": "loop",
      "params": {},
      "file": "docs/snippets/concat.bench.ts",
      "runtime": {
        "name": "node",
        "version": "26.15.0",
        "entry": "node"
      },
      "setupPerCall": false,
      "status": "ok",
      "error": null,
      "time": {
        "unit": "ns/call",
        "median": 2583.250000000703,
        "resolution": 10.249999998990234
      },
      "memory": null,
      "retained": null,
      "measurements": [
        {
          "repetition": 1,
          "orderInRepetition": 1,
          "time": {
            "stats": {
              "min": 2364.4999999987704,
              "p25": 2499.9999999977263,
              "median": 2572.9999999839492,
              "p75": 2656.250000001137,
              "p99": 5593.749999976296,
              "max": 41395.99999999177,
              "mean": 2806.84888085024,
              "sampleCount": 88594
            },
            "sampling": {
              "timerResolutionNs": 40.999999995960934,
              "callsPerSample": 4,
              "callsPerSampleFixed": false,
              "warmupSampleCount": 20921,
              "timingAttemptCount": 1,
              "timingMs": 1000.052125
            },
            "checks": {
              "ratioToEmptyBody": 6166.1944998736735
            },
            "gc": null,
            "rawSamples": null
          },
          "memory": null,
          "retained": null
        }
      ]
    }
  ],
  "contests": [
    {
      "name": "concat",
      "params": {},
      "runtime": {
        "name": "node",
        "version": "26.15.0",
        "entry": "node"
      },
      "repetitionCount": 7,
      "resultCheck": "same",
      "contenders": [
        {
          "id": "concat/loop",
          "time": {
            "unit": "ns/call",
            "median": 2583.250000000703,
            "resolution": 10.249999998990234
          },
          "memory": null,
          "retained": null,
          "ratio": 1,
          "rank": 1,
          "notCompared": null
        },
        {
          "id": "concat/join",
          "time": {
            "unit": "ns/call",
            "median": 8520.999999973355,
            "resolution": 20.499999997980467
          },
          "memory": null,
          "retained": null,
          "ratio": 3.2984782164317474,
          "rank": 2,
          "notCompared": null
        }
      ],
      "pairs": [
        {
          "a": "concat/loop",
          "b": "concat/join",
          "ratio": 3.2984782164317474,
          "interval": [3.281179750066026, 3.305024710583241],
          "p": 0.015625,
          "pAdjusted": 0.015625,
          "faster": "concat/loop",
          "tie": null
        }
      ]
    }
  ]
}
```

## The report

| Key           | What it holds                                                        |
| ------------- | -------------------------------------------------------------------- |
| `schema`      | The report format's version, `1`                                     |
| `repset`      | The version of repset that wrote the report                          |
| `startedAt`   | When the run started, as an ISO 8601 time                            |
| `interrupted` | Whether the run ended before every case ran, described below         |
| `options`     | The options that shaped the run, described below                     |
| `host`        | The host's `os`, `arch`, `cpu` (its processor model) and `coreCount` |
| `results`     | One entry per case and runtime, in run order                         |
| `contests`    | One entry per contest and runtime, in run order                      |

The report's keys changed after release 0.3.0 while `schema` stayed `1`. `runtime.entry` appeared in
results and contests after release 0.4.0, and `resultCheck` and `notCompared` in contests after
release 0.5.0, so older reports lack them. Check `repset` too when you read reports that an older
version wrote.

`options` holds the values the run used, after the config file and the flags were merged. The
README's [Configure a project](../README.md#configure-a-project) table describes the options it
lists:

| Key                      | What it holds                                                                                 |
| ------------------------ | --------------------------------------------------------------------------------------------- |
| `runtimes`               | The runtimes the run used, in order: `node`, `bun`, `chromium` or `chromium@<milestone>`      |
| `measure`                | What the run measured of each case: any of `time`, `memory` and `retained`                    |
| `files`                  | The file arguments, or `null` when `include` chose the files; the globs are not in the report |
| `filter`                 | The `--filter` expression that kept only the cases whose id it matches, or `null`             |
| `minTime`                | The fewest milliseconds to time each case for                                                 |
| `minSampleCount`         | The fewest samples taken of each case                                                         |
| `contestRepetitionCount` | The repetitions asked of each contest, or `null` when each contest's size set its count       |
| `debug`                  | Whether the `debug` option was on                                                             |
| `seed`                   | The seed of the repetition orders, or `null` when the run held no contest                     |
| `timeout`                | Milliseconds one process may run before its case fails                                        |
| `nodeImport`             | The module Node loads first, as written, or `null` when none was set                          |
| `rawSamples`             | Always `false`                                                                                |

A run that does not measure `time` ignores `contestRepetitionCount` and runs each contest once. The
`repetitionCount` of each entry in `contests` holds what that contest ran.

When `REPSET_CALLS_PER_SAMPLE` fixes the calls per sample, a process can stop timing before
`minTime`: it stops when its sample buffer fills.

A run on Node and Bun that does not measure `time` measures nothing on Bun: `options.runtimes` lists
both, and `results` and `contests` hold no Bun entry. Bun must still be installed.

`interrupted` is `true` when a stop signal, or a failed write to stdout or stderr, ended the run
early. `results` and `contests` then hold only the cases and contests that finished before it. The
file `--output` names also holds `true` while the run goes on, and gets the final value when it
ends, so a file that a killed command leaves behind reads as partial.

## Results

| Key            | What it holds                                                                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`           | The case's id                                                                                                                                           |
| `name`         | The benchmark's name                                                                                                                                    |
| `contender`    | The contender's key, or `null` for a plain case                                                                                                         |
| `setupPerCall` | Whether every call got a state of its own                                                                                                               |
| `params`       | Always `{}`                                                                                                                                             |
| `file`         | The benchmark file, relative to the working directory                                                                                                   |
| `runtime`      | The runtime's `name` (`node`, `bun` or `chromium`), its `version`, and the `entry` of `options.runtimes` it ran for, as written, such as `chromium@150` |
| `status`       | `"ok"` or `"failed"`                                                                                                                                    |
| `error`        | Why a failed case failed, or `null`                                                                                                                     |
| `time`         | `null` when time was not measured; otherwise an object with `unit` (`"ns/call"`), `median` and `resolution`                                             |
| `memory`       | `null` when memory was not measured; otherwise an object with `unit` (`"B/call"`) and `median`                                                          |
| `retained`     | `null` when retained bytes were not measured; otherwise an object with `unit` (`"B/call"`) and `median`                                                 |
| `measurements` | One entry per process, or per page in Chromium                                                                                                          |

- `error` holds `phase`, where the case failed, one of the values below; `message`; `stack`;
  `teardownError`, the failure of the teardown that ran after it; and `output`, the end of what the
  process printed.
- `time.resolution` is the timer's resolution per call, in nanoseconds: the largest across the
  case's measurements.
- `memory` and `retained` are also `null` on Bun. `memory.median` is `null` when no pair of samples
  was [clean](memory.md#when-a-collection-interferes).
- A failed case has `null` for `time`, `memory` and `retained`. The last of its `measurements` is
  the process that failed.

`error.phase` is one of:

| Phase            | Where the case failed                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------ |
| `load`           | The benchmark file failed to load, or did not register the case exactly once                                 |
| `setup`          | `setup` threw, or its first call returned a promise or another value with a `then` method                    |
| `fn`             | `fn` threw, or its first call returned a promise or another value with a `then` method                       |
| `teardown`       | `teardown` threw, or its first call returned a promise or another value with a `then` method                 |
| `optimized-away` | The body is too close to an empty function to tell apart                                                     |
| `calibration`    | A count of calls per sample passed its cap, or a third timing attempt was discarded                          |
| `child`          | The process gave no result, the runtime lacks what measuring needs, or the clock is too coarse for the count |

- Phase `load` also covers a file that registers the case on one runtime and not on another, or
  registers its id twice there.
- Phase `child` covers a process that could not start, passed its `timeout`, or ended without a
  result. It also covers a runtime that lacks what measuring needs, such as an exposed garbage
  collector, and a clock too coarse for the empty body's calls per sample, whether
  `REPSET_CALLS_PER_SAMPLE` fixed the count or warmup calibrated it: the empty body read 0 ns per
  call while the body read above 0.

In Chromium, the case runs in a page rather than a process:

- Phase `load` also covers a module the page cannot load. `message` names the module, the file that
  imported it, and why. Common causes are a CommonJS module, a `node:` built-in, a missing file, a
  file that is not JavaScript, a JSON import without `{ type: "json" }`, a `.ts` file imported by
  its `.js` name, and TypeScript that needs more than its types removed.
- Phase `child` covers a browser that could not start or died, and a page that passed its `timeout`
  or gave no usable answer. It also covers a page that is not cross-origin isolated, since its timer
  is then too coarse to time a case, and an error that nothing in the page caught.
- `output` holds the end of what the page logged to its console, and its uncaught errors.

## Measurements

Each entry of `measurements` comes from one process. It holds `repetition` and `orderInRepetition`,
which count from 1 in a contest and are `null` for a plain case or a contender that ran alone, and
its own `time`, `memory` and `retained`.

| Key                            | What it holds                                                                                                         |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `time.stats`                   | The timed samples' `min`, `p25`, `median`, `p75`, `p99`, `max` and `mean`, in nanoseconds per call, and `sampleCount` |
| `time.sampling`                | How the process took its samples, described below                                                                     |
| `time.checks.ratioToEmptyBody` | The body's time per call divided by an empty function's                                                               |
| `time.gc`                      | The garbage collections seen while timing, described below                                                            |
| `time.rawSamples`              | Always `null`                                                                                                         |
| `memory`, `retained`           | The bytes per call the process read: `stats`, `sampling.callsPerSample`, and `rawSamples`, always `null`              |

`time.sampling` holds:

| Key                   | What it holds                                                                          |
| --------------------- | -------------------------------------------------------------------------------------- |
| `timerResolutionNs`   | The timer's resolution in nanoseconds: the smallest change the clock can show          |
| `callsPerSample`      | The calls of the body that each sample timed                                           |
| `callsPerSampleFixed` | Whether `REPSET_CALLS_PER_SAMPLE` set that count                                       |
| `warmupSampleCount`   | The samples taken before the kept timing attempt, those of discarded attempts included |
| `timingAttemptCount`  | The timing attempts taken, the kept one included                                       |
| `timingMs`            | The length of the timing attempt repset kept, in milliseconds                          |

`time.gc` holds:

| Key                        | What it holds                                                    |
| -------------------------- | ---------------------------------------------------------------- |
| `collectionCount`          | The minor and major collections seen while timing                |
| `durationMs`               | Their total duration, in milliseconds                            |
| `maxDurationMs`            | The longest duration of one of them, in milliseconds             |
| `nodeMinorCollectionCount` | How many of them were minor, collections of the young generation |
| `nodeMajorCollectionCount` | How many of them were major, full mark-compact collections       |

- `time.checks.ratioToEmptyBody` compares medians or means, depending on the case. The README's
  [table of limits](../README.md#when-a-case-fails) says which, and the ratio under which the case
  fails.
- `time.gc` is `null` on Bun and in Chromium, and on Node unless the `debug` option is on.
- `memory.stats` and `retained.stats` hold the same statistics as `time.stats`, in bytes per call.
  `memory.stats` is `null` when no pair of samples was clean.
- `time` is `null` when not measured. The entry of a process that failed has `null` for `time`,
  `memory` and `retained`.
- `memory` and `retained` are each `null` when not measured, on Bun, and in a contender's
  repetitions after its first.

## Contests

| Key               | What it holds                                                    |
| ----------------- | ---------------------------------------------------------------- |
| `name`            | The contest's name                                               |
| `params`          | Always `{}`                                                      |
| `runtime`         | The runtime's `name`, `version` and `entry`                      |
| `repetitionCount` | The repetitions the contest ran                                  |
| `resultCheck`     | Whether the contenders returned the same result, described below |
| `contenders`      | One entry per contender, described below                         |
| `pairs`           | One entry per pair of contenders that did not fail               |

Each entry of `contenders` holds:

| Key           | What it holds                                                              |
| ------------- | -------------------------------------------------------------------------- |
| `id`          | The contender's case id                                                    |
| `time`        | The `time` of its entry in `results`                                       |
| `memory`      | The `memory` of its entry in `results`                                     |
| `retained`    | The `retained` of its entry in `results`                                   |
| `ratio`       | How many times longer it takes than the first contender, `1` for the first |
| `rank`        | 1 plus the number of contenders proven faster                              |
| `notCompared` | Why its result could not be compared, described below, or `null`           |

Contenders are sorted by rank then median, by median alone when the contest was not judged, and in
run order when it was not timed. Failed contenders come last.

A contest that repset [cannot judge](../README.md#compare-functions-in-a-contest) has `null` for
each `ratio` and `rank`, and no `pairs`. A failed contender has `null` for `time`, `memory`,
`retained`, `ratio`, `rank` and `notCompared`, and appears in no pair.

`resultCheck` says how the results of the contenders that finished
[compare](../README.md#contenders-must-return-the-same-result):

| `resultCheck` | What it means                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------------- |
| `"same"`      | They returned the same result                                                                  |
| `"different"` | Two of them returned different results, so repset did not judge the contest                    |
| `"skipped"`   | A result could not be compared, and no difference is known. repset can still judge the contest |
| `null`        | Nothing was compared, for one of the reasons below. repset can still judge the contest         |

`resultCheck` is `null` when:

- every contender returned `undefined`;
- fewer than two contenders were left to compare: the others failed, or returned `undefined` with
  `setupPerCall`;
- the run did not measure `time`.

`notCompared` holds one of these reasons:

| `notCompared` | Why the result could not be compared                                                       |
| ------------- | ------------------------------------------------------------------------------------------ |
| `"function"`  | It holds a function                                                                        |
| `"symbol"`    | It holds a symbol                                                                          |
| `"cycle"`     | It holds a reference to itself                                                             |
| `"object"`    | It holds an instance with no enumerable field, of a class whose content repset cannot read |
| `"getter"`    | It holds a getter that throws                                                              |
| `"size"`      | It takes more than 10,000,000 characters to encode, or nests too deep                      |
| `"process"`   | The process that ran the contender for the check failed                                    |

Each entry of `pairs` holds:

| Key         | What it holds                                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `a`, `b`    | The two contenders' case ids                                                                                                         |
| `ratio`     | How many times longer `b` takes than `a`, estimated from the paired repetitions                                                      |
| `interval`  | The ratio's confidence interval, as its lower and upper bounds, at the level 1 − 0.05 / the number of pairs: 95 % for two contenders |
| `p`         | The signed-rank test's p value                                                                                                       |
| `pAdjusted` | `p` after Holm's correction                                                                                                          |
| `faster`    | The faster contender's case id, or `null` when the pair is tied                                                                      |
| `tie`       | Why the pair is tied, or `null` when one contender is proven faster                                                                  |

`tie` is `"repetitions"` when the repetitions did not tell the two contenders apart, and `"timer"`
when their gap is too small for the timer to measure.
