# JSON report reference

`-o report.json` writes this report to a file, and `-o -` writes it to stdout. Every key below is
always present, with `null` where a value does not apply.

- [The report](#the-report)
- [Results](#results)
- [Measurements](#measurements)
- [Contests](#contests)

## The report

| Key           | What it holds                                                        |
| ------------- | -------------------------------------------------------------------- |
| `schema`      | The report format's version, `1`                                     |
| `repset`      | The version of repset that wrote the report                          |
| `startedAt`   | When the run started, as an ISO 8601 time                            |
| `interrupted` | Whether a stop signal ended the run before every case ran            |
| `options`     | The options that shaped the run, described below                     |
| `host`        | The host's `os`, `arch`, `cpu` (its processor model) and `coreCount` |
| `results`     | One entry per case and runtime, in run order                         |
| `contests`    | One entry per contest and runtime, in run order                      |

The report's keys changed after 0.3.0 while `schema` stayed `1`. Check `repset` too when you read
reports that an older version wrote.

`options` holds `runtimes`, `measure`, `files`, `filter`, `minTime`, `minSampleCount`,
`contestRepetitionCount`, `debug`, `seed`, `timeout`, `nodeImport` and `rawSamples`:

- `files` is the file arguments, or `null` when the `include` globs chose the files. The globs
  themselves are not in the report.
- `contestRepetitionCount` is `null` when each contest's size set its count.
- `seed` is the seed of the repetition orders, or `null` when the run held no contest.
- `rawSamples` is always `false`.

A run on Node and Bun that does not measure `time` skips Bun: `options.runtimes` lists both, and
`results` and `contests` hold no Bun entry.

## Results

| Key            | What it holds                                                                         |
| -------------- | ------------------------------------------------------------------------------------- |
| `id`           | The case's id                                                                         |
| `name`         | The benchmark's name                                                                  |
| `contender`    | The contender's key, or `null` for a plain case                                       |
| `setupPerCall` | Whether every call got a state of its own                                             |
| `params`       | Always `{}`                                                                           |
| `file`         | The benchmark file, relative to the working directory                                 |
| `runtime`      | The runtime's `name` and `version`                                                    |
| `status`       | `"ok"` or `"failed"`                                                                  |
| `error`        | Why a failed case failed, or `null`                                                   |
| `time`         | `unit`, `"ns/call"`; `median`; and `resolution`, or `null` when time was not measured |
| `memory`       | `unit`, `"B/call"`, and `median`, or `null` when memory was not measured              |
| `retained`     | `unit`, `"B/call"`, and `median`, or `null` when retained bytes were not measured     |
| `measurements` | One entry per process                                                                 |

- `error` holds `phase`, where the case failed; `message`; `stack`; `teardownError`, the failure of
  the teardown that ran after it; and `output`, the end of what the process printed.
- `time.resolution` is the timer's resolution per call, in nanoseconds: the largest across the
  case's measurements.
- `memory` and `retained` are also `null` on Bun. `memory.median` is `null` when no pair of samples
  was [clean](memory.md#when-a-collection-interferes).
- A failed case has `null` for `time`, `memory` and `retained`. The last of its `measurements` is
  the process that failed.

## Measurements

Each entry of `measurements` comes from one process. It holds `repetition` and `orderInRepetition`,
which count from 1 for a contender and are `null` for a plain case, and its own `time`, `memory` and
`retained`.

| Key                            | What it holds                                                                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `time.stats`                   | The timed samples' `min`, `p25`, `median`, `p75`, `p99`, `max` and `mean`, in nanoseconds per call, and `sampleCount`                                  |
| `time.sampling`                | How the process took its samples, described below                                                                                                      |
| `time.checks.ratioToEmptyBody` | The body's time per call divided by an empty function's                                                                                                |
| `time.gc`                      | The garbage collections seen while timing: `collectionCount`, `durationMs`, `maxDurationMs`, `nodeMinorCollectionCount` and `nodeMajorCollectionCount` |
| `time.rawSamples`              | Always `null`                                                                                                                                          |
| `memory`, `retained`           | The bytes per call the process read: `stats`, `sampling.callsPerSample`, and `rawSamples`, always `null`                                               |

- `time.sampling` holds `timerResolutionNs`; `callsPerSample`; `callsPerSampleFixed`, whether
  `REPSET_CALLS_PER_SAMPLE` set that count; `warmupSampleCount`; `timingAttemptCount`; and
  `timingMs`, the length of the timing attempt repset kept.
- `time.checks.ratioToEmptyBody` compares medians or means, depending on the case. The README's
  [table of limits](../README.md#when-a-case-fails) says which, and the ratio under which the case
  fails.
- `time.gc` is `null` unless `--debug` is on, and on a runtime that delivers no collection entries.
- `memory.stats` and `retained.stats` hold the same statistics as `time.stats`, in bytes per call.
  `memory.stats` is `null` when no pair of samples was clean.
- `memory` and `retained` are each `null` when not measured, on Bun, and in a contender's
  repetitions after its first.

## Contests

| Key               | What it holds                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `name`            | The contest's name                                                                                     |
| `params`          | Always `{}`                                                                                            |
| `runtime`         | The runtime's `name` and `version`                                                                     |
| `repetitionCount` | The repetitions the contest ran                                                                        |
| `contenders`      | Each contender's `id`, `time`, `memory`, `retained`, `ratio` and `rank`, by rank, the failed ones last |
| `pairs`           | One entry per pair of contenders                                                                       |

A contender's `time`, `memory` and `retained` are those of its entry in `results`. A contest that
repset [cannot judge](../README.md#compare-functions-in-a-contest) has `null` for each `ratio` and
`rank`, and no `pairs`.

Each entry of `pairs` holds:

| Key         | What it holds                                                                   |
| ----------- | ------------------------------------------------------------------------------- |
| `a`, `b`    | The two contenders' case ids                                                    |
| `ratio`     | How many times longer `b` takes than `a`, estimated from the paired repetitions |
| `interval`  | The ratio's confidence interval, as its two bounds                              |
| `p`         | The signed-rank test's p value                                                  |
| `pAdjusted` | `p` after Holm's correction                                                     |
| `faster`    | The faster contender's case id, or `null` when the pair is tied                 |
| `tie`       | Why the pair is tied, or `null` when one contender is proven faster             |

`tie` is `"repetitions"` when the repetitions did not tell the two contenders apart, and `"timer"`
when their gap is too small for the timer to measure.
