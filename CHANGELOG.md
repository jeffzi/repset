# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Run benchmarks in headless WebKit with `--runtime webkit`, which measures time but not `memory` or
  `retained`.

### Changed

- **Breaking:** Compare medians instead of means on Node and Bun when `REPSET_CALLS_PER_SAMPLE` is
  1, in the `optimized-away` check and `time.checks.ratioToEmptyBody`, and raise the check's limit
  with `setupPerCall` there to 1.51, so that a few samples the system paused no longer fail a
  benchmark that does real work. An empty function's median under the timer's resolution counts as
  one resolution there.

### Fixed

- Write a `--raw-samples` report whole when its JSON is longer than one string can hold, instead of
  ending the run with an error.
- Load a dynamic import whose absolute path, `file:` URL, package name or `#` subpath a browser
  benchmark computes when it runs, as on Node and Bun.
- Name the file, its importer and the reason when a browser benchmark imports a missing absolute
  path or `file:` URL, or when an import it computes fails, and give the written position of an
  error in a module imported through a symbolic link.
- Load a browser benchmark that quotes a dynamic import of a URL that is malformed or that no file
  path can have, as on Node and Bun, and fail only that import when it runs.
- Refuse every import of a file outside the directories a browser benchmark's page may read, where a
  file created during the run could load.
- Pass a browser benchmark whose handlers prevent the event of an uncaught error or rejection, as on
  Node and Bun, instead of failing it.
- Keep a result whole on Bun when a signal interrupts its write, instead of failing the case.
- Give equal and opposite gaps the same rank when judging a contest, which moves some p values and
  can leave a contest near the limit without a winner.
- Keep measuring `memory` or `retained` from slowing a benchmark's timing in Chromium, as it did on
  one Intel Xeon CPU.
- Count the bytes allocated deep in a recursion in Chromium, where an allocation 128 or more calls
  deep read 0 bytes.

## [0.6.0] - 2026-12-27

### Added

- Support CSS module imports in benchmark files that run in Chromium.
- Add the `--raw-samples` flag and the `rawSamples` config option, which put every sample behind the
  statistics in the JSON report's `rawSamples` lists.

### Changed

- Warm up `setupPerCall` cases on every runtime, and other cases on Node, for longer before timing
  them.
- **Breaking:** Read a `--node-import` value that is absolute or starts with `./` or `../` as a file
  path, so that a path holding `#`, `?` or `%` loads. A percent-encoded relative path, or one with a
  query, no longer loads: pass a `file:` URL instead.

### Fixed

- Report an error thrown with no message by its name, and an error event that carries no error value
  in Chromium by its message, instead of giving no reason.
- Keep the phase and message of a case or a file that failed when an uncaught error follows on Node
  or Bun, instead of reporting that its process wrote no result.
- Run a benchmark file that replaces `setTimeout`, instead of waiting for its timeout or reporting
  no result.
- Exit 2 with an error that names the config file, instead of exiting 13, when Node has nothing left
  to run and the file's top-level `await` has not settled.
- Report the error a benchmark file throws after it caught a failed `import()` in Chromium, and name
  the file and the reason when a JSON import fails there.
- Keep only the current state of a `setupPerCall` case in memory while Node times it at one call per
  sample, and leave the state built before timing out of `time.gc`.
- When Chromium hangs at launch, stop within seconds on Ctrl-C, and end the browser when the launch
  times out instead of leaving it running beside the next case.
- Exit 2 with an error that says to run repset on Node when it runs Chromium cases under Bun.
- Fail a case in phase `child`, instead of blaming its `fn` or `setup`, when `minTime` or
  `minSampleCount` asks for more samples than a process can hold.

## [0.5.0] - 2026-12-23

### Added

- Add the `chromium` runtime, which measures each case, `memory` and `retained` included, in a
  headless Chromium page, and `chromium@<milestone>` for any Chromium milestone released in about
  the past year.
- Add `runtime.entry` to each result and contest in the JSON report: the entry of `options.runtimes`
  it ran for, as written.

### Changed

- **Breaking:** Refuse, with exit code 2, to start on a Node or Bun older than repset supports, and
  to run cases on an older version or a newer major; run repset on Node 26, and Bun cases on Bun 1.4
  or a later 1.x.

### Fixed

- Exit 2 with the reason when a selected runtime cannot start, and report a case whose process
  cannot start as failed and run the next case, instead of crashing.
- Find a runtime in a quoted `PATH` entry on Windows.
- Exit when the work is done, instead of hanging, when the config file leaves a timer or a
  connection open.
- Exit 141 on Windows when the reader of stdout or stderr closes it, instead of 1 with an error.
- Leave a contest not judged when a contender's median is 0, instead of naming the slower contender
  as the faster one.
- Refuse a benchmark name registered twice in one file, and a generator function as `fn`, a
  contender or `teardown`, instead of reporting wrong results.
- Stop at Ctrl+C, `SIGTERM` or `SIGHUP` while the config file is loading.
- Write the target of a symbolic link given to `--output` and keep the link, and refuse a target
  that is not a regular file.
- Set `interrupted` to `true` in the report file until the run ends, so that a file left by a killed
  run reads as partial.
- End a case whose benchmark replaced `process.stdout.write`, instead of waiting for its timeout,
  and keep the last output a failed case printed on Bun.
- Read 0 bytes of `memory`, instead of 16, for a `setupPerCall` body that allocates nothing when
  `setup` returns a fraction, or an array or a one-field object holding one.
- Measure a body that triggers hundreds of thousands of garbage collections, instead of failing.
- Load an absolute `nodeImport` path that is a Windows drive path or holds `#`, instead of failing.
- Fail a case in phase `child` when an empty function reads 0 ns against a slower body, instead of
  writing `null` or a malformed `time.checks.ratioToEmptyBody` to the report.

## [0.4.0] - 2026-12-12

### Added

- Add `-d, --debug` (`debug` in the config), which prints each failed case's stack and its process's
  output to stderr.
- Add `--measure` (`measure` in the config) to read, on Node, the heap bytes one call allocates
  (`memory`) or leaves alive (`retained`).
- Add `time.resolution` to each result and contender in the JSON report, the timer's resolution per
  call.
- Add each contest ratio's confidence interval to the table.

### Changed

- **Breaking:** Compare medians instead of means for most cases in the `optimized-away` check and
  `time.checks.ratioToEmptyBody`, so that fewer benchmarks that do real work fail on a busy Node
  machine.
- **Breaking:** Rename `--min-samples` and `minSamples` to `--min-sample-count` and
  `minSampleCount`, and `--rounds` and `rounds` to `--contest-repetition-count` and
  `contestRepetitionCount`; update your config files and scripts.
- **Breaking:** Rename and move keys of the JSON report. Move each result's and each contender's
  `median` to `time.median`, and each result's `processes[]` to `measurements[]`, whose entries hold
  their `stats`, `sampling`, `checks`, `gc` and `rawSamples` under `time`. Rename a measurement's
  `round` and `orderInRound` to `repetition` and `orderInRepetition`, which a plain case writes as
  `null`, and each contest's `rounds` to `repetitionCount`. Rename `machine` to `host`, `cores` to
  `coreCount`, `options.minSamples` and `options.rounds` to `options.minSampleCount` and
  `options.contestRepetitionCount`, and `warmupSamples` and `timingAttempts` to `warmupSampleCount`
  and `timingAttemptCount`. Rename the `tie` value `"rounds"` to `"repetitions"`. `schema` stays
  `1`: update any script that reads the report, and tell the two formats apart by the report's
  `repset` version.
- **Breaking:** Count only minor and major garbage collections in `time.gc`, and write `null` there
  unless `--debug` is on. Pass `--debug` on Node to get it, and read it from `collectionCount`,
  `durationMs`, `maxDurationMs`, `nodeMinorCollectionCount` and `nodeMajorCollectionCount`.
- Show each plain case's `p25` and `p75` in the table instead of its mean, min and max, which stay
  in the JSON report.

### Fixed

- Strip extra whitespace from the CPU model in the JSON report's `host.cpu`, and write `null` when
  the model is blank.

## [0.3.0] - 2026-11-21

### Added

- Add contests: pass `bench()` a record of functions as `fn` to rank them against each other in the
  table and the JSON report, over the number of rounds `--rounds` or the `rounds` option sets.

### Changed

- Refuse to run a benchmark file that loads repset 0.2 beside this version, instead of misreading
  its cases.

### Fixed

- Stop the run and exit 141 instead of crashing when stderr's reader closes early, as for stdout.
- Fix Node timings of a benchmark that iterates over its `setup` state, which some processes
  measured much slower than others.

## [0.2.0] - 2026-11-19

### Added

- Add `--no-color` to print without color on a terminal.
- Show live progress on stderr when it is a terminal.
- Show defaults and usage examples in `--help`.
- Add `-o` for `--output` and `-h` for `--help`.
- Suggest the closest flag after an unknown one.
- Print a link to a prefilled GitHub issue when repset crashes.

### Changed

- Rename `--out` to `--output`.
- Read the last of a repeated flag, accept a value that starts with `-`, and print the version when
  `--version` comes with `--help`.

### Removed

- Remove `--metric-lines`; read the JSON report from `--output -` instead.

### Fixed

- Write the final report and exit 129 on `SIGHUP`, as on `SIGINT` and `SIGTERM`.
- Stop the run and exit 141 instead of crashing when stdout's reader closes early.
- Report a benchmark that throws an unusual value, such as an error whose stack cannot be read, as
  failing with that value's message.

## [0.1.0] - 2026-11-17

### Added

- Add `bench()` to register a synchronous function as a benchmark case.
- Add the `repset` command, which measures each benchmark case in its own process on Node and Bun.
- Add `defineConfig` to type a repset config file.

[Unreleased]: https://github.com/jeffzi/repset/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/jeffzi/repset/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/jeffzi/repset/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/jeffzi/repset/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/jeffzi/repset/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/jeffzi/repset/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/jeffzi/repset/releases/tag/v0.1.0
