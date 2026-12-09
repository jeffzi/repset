# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Add `-d, --debug` (`debug` in the config), which prints each failed case's stack and its process's
  output to stderr.
- Add `--measure` (`measure` in the config) to read, on Node, the heap bytes one call allocates
  (`memory`) or leaves alive (`retained`).
- Add `time.resolution` to each result and contender in the JSON report, the timer's resolution per
  call.

### Changed

- **Breaking:** A per-call case whose calls per sample were calibrated now fails in `optimized-away`
  when its median per call is under 1.51 times the empty body's median, instead of its mean under
  1.42 times, and its `checks.ratioToEmptyBody` is that ratio of medians.
- **Breaking:** On Node, a shared-state case whose calls per sample were calibrated now fails in
  `optimized-away` when its median per call is under 1.42 times the empty body's median, instead of
  its mean, and its `checks.ratioToEmptyBody` is that ratio of medians. On a loaded machine, a few
  samples the system paused raised the empty body's mean enough to fail real bodies.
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
  and `timingAttemptCount`. Rename the `tie` value `"rounds"` to `"repetitions"`. Update any script
  that reads the report.
- **Breaking:** Count only minor and major garbage collections in `time.gc`, no longer
  incremental-marking steps or weak-callback processing, and write it only with `--debug`. Read its
  counts from `collectionCount`, `durationMs`, `maxDurationMs`, `nodeMinorCollectionCount` and
  `nodeMajorCollectionCount`.

## [0.3.0] - 2026-11-21

### Added

- Add contests: pass `bench()` a record of functions as `fn` to rank them against each other, over
  the number of rounds `--rounds` or the `rounds` option sets.

### Changed

- Fill the report's contest fields, which 0.2.0 left empty or as placeholders.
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

[Unreleased]: https://github.com/jeffzi/repset/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/jeffzi/repset/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/jeffzi/repset/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/jeffzi/repset/releases/tag/v0.1.0
