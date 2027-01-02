# AGENTS.md

## Local overrides

If `AGENTS.local.md` exists at the repo root, read it and let its instructions take precedence over
this file. It is gitignored for personal, machine-specific preferences and never committed.

## Commands

`Taskfile.yml` is the only entry point (`task --list`); the git hooks only call tasks.

- `task install` — install the pinned tools, the npm dependencies and the git hooks
- `task lock-tools` — write the exact version and checksum of every tool in `mise.toml` to
  `mise.lock`, for each platform `Taskfile.yml` lists, taking no release younger than 3 days.
  Arguments after `--` go to `mise lock`; `--bump` raises the versions within their ranges.
- `task browser` — install the Chromium and WebKit builds the installed playwright-core pins. On
  Linux, WebKit also needs system packages, which no task installs: run
  `mise exec -- npx --no-install playwright-core install-deps webkit`, which needs root. Milestones
  after `--` also install the build `src/chromium-versions.json` lists for each, under
  `~/.cache/puppeteer`. `REPSET_TEST_CHROMIUM=<milestone>` runs the browser tests on that build.
- `task test` — build `dist/`, then run the tests with coverage; coverage thresholds fail the run.
  Arguments after `--` go to Vitest, which then runs without coverage.
- `task check` — every check; run before committing. Fixing steps rewrite files in place. The
  `design-tables` step runs first, then the `docs` step: it rewrites the code fence inside each
  `docs CODE` comment block of a Markdown file with the file its `src` names, in the language its
  `lang` names (`ts` when it names none). The README's benchmark examples live in `docs/snippets/`.
  To change one, edit its snippet file; an edit to the fence is overwritten. The README's
  `repset.config.ts` example has no snippet file: edit it in the README. The types step builds
  `dist/` before it type-checks. The Python under `scripts/` and `tests/scripts/` goes through ruff,
  pymaxlines and pyrefly, configured in `pyproject.toml`. The quality step refuses a coverage report
  older than a `.ts` source under `src/` or `scripts/`, any file under `tests/`, or
  `vitest.config.ts`: run `task test` first. Adding, deleting or renaming an entry of a directory
  under `src/`, `tests/` or `scripts/` makes the report stale too. Editing a `.d.ts` file under
  `src/` or `scripts/` does not, nor does any change inside a `__pycache__` directory,
  `scripts/design/tables/` or `scripts/design/reports/`. `ONLY=<names>` runs some steps; files after
  `--` narrow them. Security candidates never fail the run: verify each before reporting it.
- `task fix` — auto-fix, then delete unused exports, dependencies and enum members. Review the diff.
- `task build` — compile `src/` to `dist/`
- `task design-tables` — build, then write each table the design records embed to
  `scripts/design/tables/<script>-<set>-<table>.txt`, running its script on the report sets under
  `scripts/design/reports/` (a measuring script with `--from` on its kept files). It runs only when
  a script, a report set, `src/` or a lock file changed; CI keeps no checksums and regenerates every
  table. A table with a set missing and no file yet is skipped as not yet measured. A table whose
  file exists while a set is missing, or whose script fails, fails the run and keeps its file.
- `task prepare-design-reports -- <set>` — make a report set ready to commit: refuse it, naming the
  file and line, when a file holds an absolute path; otherwise format each report with oxfmt,
  compress it to `.json.gz` and remove the plain file. No step of `task check` touches a compressed
  report.
- `task fixtures` — regenerate `tests/fixtures/signed-rank.json` from
  `scripts/signed-rank-fixtures.py`, with the Python and scipy that `mise.lock` and `uv.lock` pin
- `task check-package` — pack the package, install it in an empty app, import the package entry and
  run the installed `repset --version` once, which loads the command's static imports. CI runs it.
- `task -x timing-gate -- <base> <head>` — compare repset's timings at two revisions with gymrat,
  run from the head checkout. gymrat builds each revision in its own worktree, then alternates their
  runs on this machine. Both sides time the head checkout's copy of the gate's bodies on Node and
  Bun: `each` and `inlined`, calibrated and at one call per sample, plus calibrated `inlined8` on
  Node alone. In Chromium they time the three calibrated ones, on the newest milestone whose exact
  build both revisions' `src/chromium-versions.json` list; when the two lists share none, Chromium
  is left out. In WebKit they time the same three when both revisions run WebKit and pin the same
  playwright-core, and leave WebKit out otherwise. `prepare` in `gymrat.toml` installs the builds.
  All 15 time metrics gate, at 12 samples (`gymrat.toml`). Without `-x`, Task replaces every failing
  status with its own 201. The gate exits 0 when no regression is confirmed, 1 only when the same
  metric regresses in two compares in a row, and 2 when it gives no verdict: gymrat failed, a
  revision is unknown, has no `src/chromium-versions.json`, pins no playwright-core or has a
  `src/measure/runtime.ts` with no `RUNTIMES` array, a document could not be saved, an earlier run's
  could not be removed, or the arguments were wrong. `TIMING_GATE_OUTPUT_DIR` names a directory to
  keep each compare's JSON document in, and the verdict, `pass` or `regressed`, in `verdict.txt`; a
  run first removes those files of an earlier run. gymrat is not in `mise.toml` or on PyPI: install
  it with `uv tool install git+<repo URL from ci.yml>@<commit>`, where `<commit>` is the one the
  `Install gymrat` step of `.github/workflows/ci.yml` pins.
- `task check-timing-accuracy` — build, then compare repset's timings with a baseline loop that
  times the same bodies with nothing around the body call, run inside repset's own child entry
  (`dist/child.js`) as a case of the same bench file, and in Chromium and WebKit on Playwright's
  builds, through the page entry (`dist/page.js`). The browsers run the calibrated scenarios only.
  It exits 1 when a calibrated reading's timing lasted under its `minTime`, or when repset and the
  baseline differ significantly in the same direction in both rounds. It takes no arguments.
- `task check-memory-timing` — build, then compare repset's timings on Node and in Chromium with
  `--measure time` and with `--measure time,memory,retained`, one run of each in alternating pairs.
  A Chromium milestone after `--` runs on that milestone's build instead of Playwright's. The memory
  and retained readings run after timing in the same child, so this checks that they leave its
  timing alone. It exits 1 when a body's timing with memory and retained measured differs
  significantly from its timing alone, in the same direction, in both rounds.

## Timing checks

CI runs the three timing tasks in the required `Timing checks` job. The `Timing gate` step in
`.github/workflows/ci.yml` says which base each event compares against. `task check` runs none of
them.

The head checkout's `scripts/timing-gate-run.ts` drives both revisions' builds, so the base build's
report gets the head's `isReport`, which reads the `schema` number and the `results` and `contests`
arrays, and the base build gets the head's flag names and name for `REPSET_CALLS_PER_SAMPLE`. A pull
request that raises `schema`, renames `results` or `contests`, or renames a flag the gate passes to
repset, gets no verdict: the base run fails, the gate exits 2, and the required `Timing checks` job
fails. Any other change to the report's keys passes the check. A pull request that renames
`REPSET_CALLS_PER_SAMPLE` fails nothing, but the base build ignores the new name, so its one-call
metrics time calibrated counts. No setting overrides the base or the runner.

Five calibrations, of 12 CI runs each, ran the gate on unchanged code; the last four also timed
Chromium, and the last two WebKit. They drew seven CPU models: AMD EPYC 7763, 9V45 and 9V74, and
Intel Xeon Platinum 8573C, 6973P-C, 6975P-C and Platinum 8370C. Four first compares read a false
regression, on 6 metrics in all, and the second compare cleared each one, so no run read
`regressed`.

At 12 samples, a metric's median detectable change per CPU is about 1 to 8% calibrated, on every
runtime, and about 5 to 11% at one call per sample. A single compare can be far less sensitive. The
worst could detect only 9.0% in Chromium and 8.3% in WebKit. Calibrated on Node and Bun, one compare
of Node's `inlined8` could detect only 136%, and the next worst 13.7%. At one call per sample, the
worst could detect only 45.0%, on Bun's `each`, so a one-call slowdown well above 10% can still
pass.

Bun does not time `inlined8`: its body is too short for repset's optimized-away check to tell from
an empty one. Neither the gate nor the accuracy check times a browser at one call per sample: a
page's clock steps 5 µs in Chromium and 20 µs in WebKit, so a 1 µs body reads a median of 0 ns there
and such a metric could never move.

The `Timing gate calibration` workflow repeats those runs; start it from the Actions tab. Run it
after a Node, Bun or playwright-core bump, after a change to the gated bodies, scenarios or sample
count, and when the gate fails a change that cannot affect timing. A new CPU model alone is no
reason to run it: GitHub picks each runner's CPU, so the runs may never draw that model, and the
gate compares both sides on one machine, with no per-CPU setting.

`task check-timing-accuracy` audits whether repset's readings are right at all: run it alone on a
quiet machine. CI runs it but never fails on it, since a shared runner's noise can tip it either
way. On macOS, Bun's one-call readings move in whole clock steps of about 4%, so a local run cannot
catch a Bun one-call slowdown smaller than one step. Each scenario's verdict line names the CPU it
ran on, as `<scenario>  cpu <model>  pass|FAIL`.

CI runs `task check-memory-timing` after the gate and the accuracy check, and fails on it.

Before a release, also run the accuracy and memory checks alone on a quiet machine, which resolves
gaps smaller than a shared runner's noise. Both of those checks judge each round by the mean of its
paired differences, so a slowdown that hits only some processes can pass: one slow process on the
other side of a pair cancels it.

## Supported versions

`src/supported-versions.ts` holds each runtime's oldest supported version and newest supported
major. The command's entry, `src/cli.ts`, refuses a Node or Bun older than its oldest supported
version before it loads any other module. Keep `src/supported-versions.ts` its only static import,
and keep that module free of runtime imports. `findRuntime` in `src/children.ts` checks every
runtime a run selects, and also refuses a newer major.

`REPSET_ALLOW_NEWER_MAJOR`, when set to any value, lets a newer major run. It is internal: the
`Update dependencies` workflow sets it to test the next Node major. Keep it out of the README, the
help text and the error messages.

The `Update dependencies` workflow runs every week. After it opens or updates the dependency pull
request, it runs the test suite on:

- the oldest supported Node with the oldest supported Bun;
- the Node and Bun that `mise.lock` pins after the update;
- the newest prerelease of the next Node major, when there is one, with the pinned Bun.

repset supports the Chromium milestones from the one that was Chrome's newest stable release a year
ago to the one the installed playwright-core pins. Two files hold that window, and the same weekly
run writes both into the pull request: `package.json` pins playwright-core to its newest release,
and `scripts/chromium-versions.ts` then rewrites `src/chromium-versions.json` with each milestone's
build and the platforms it has a headless shell for. Never edit that list by hand. The run then
tests every listed milestone with the browser tests, and runs `task check-memory-timing` on
Playwright's build and on the oldest listed milestone.

repset runs WebKit on one build alone, the one the installed playwright-core pins, so a
playwright-core bump changes it. The same weekly run tests that build in each Node and Bun version's
job, with no line of its own. After a bump that changes WebKit's version, measure its empty-body
limit again (record 11 of `docs/design/timing.md`). For the runner's readings, start the
`Design evidence` workflow from the Actions tab with `webkit-probe` checked. For the local ones, run
`task build` and `task browser`, then run this command once with `--wait-quiet` and once with
`--load 16`, each with its own `<directory>`:

```sh
mise exec -- node --import tsx scripts/design/timing/measure-empty-body-ratio.ts \
  --runtime webkit --out <directory>
```

It comments the results on the pull request. It never merges: approve the pull request's CI run,
review it, then merge. A manual run on another branch only tests that branch.

The workflow keeps at most one issue open, titled "repset needs a change for a Node or Bun version",
whose text also covers Chromium. It replaces the issue's text every week, and closes the issue when
nothing needs a change. Read its text by line:

- A version marked `failed` links its job. Fix what failed before you merge the pull request. When
  the line says it does not block the pull request, the next Node major broke something: fix it
  before that major is stable.
- `Released, but not supported by repset yet` names a stable major to add.
- A `Chromium <milestone>` line marked `failed` names a milestone whose browser tests broke.
  Reproduce it with `task browser -- <milestone>`, then
  `REPSET_TEST_CHROMIUM=<milestone> npx vitest run tests/browser/browser.test.ts`.
- A `Memory timing on Chromium <milestone>` line marked `failed` names a milestone whose
  memory-timing check broke: reproduce it with `task browser -- <milestone>`, then
  `task check-memory-timing -- <milestone>`. `Memory timing on Playwright's Chromium` runs the same
  check on Playwright's build: reproduce it with `task check-memory-timing`.
- Fix a failed Chromium line before you merge: the milestone stays supported until it leaves the
  window.
- A line about the dependency update, or about versions that could not be listed, links the workflow
  run: fix the job that failed there.

To add a Node or Bun major:

1. Raise `newestMajor` in `src/supported-versions.ts`.
2. For Node, change `engines.node` and `@types/node` in `package.json`.
3. Change the tool's range in `mise.toml`, then lock it as [Tools (mise)](#tools-mise) says.
4. Run the `Timing gate calibration` workflow.
5. Read every "Revisit when" line in `docs/design/` that names that runtime, or a runtime in
   general: a bump, a release and a major all count. When the new major meets a line's condition,
   measure again what that record covers, and update the record.
6. Update the versions in the README's "Install" section.

Drop a Node major when Node stops supporting it: raise `oldest` in `src/supported-versions.ts`, and
change `engines.node` and the README with it.

## Design records

`docs/design/` explains why repset times, judges contests and reads memory the way it does, one
numbered record per decision. When you change a constant or rule a record describes, update that
record in the same commit, with the measurement behind the change.

A record embeds the tables it quotes, or names the record that does: a `docs CODE` block with
`lang="text"` names the file under `scripts/design/tables/`. A figure no table shows comes from
measurements kept in no report set, as `docs/design/README.md` says. A table changes only through
its script or its report set, never by hand. When an embedded table changes, read the record's prose
against it again.

## Tools (mise)

`mise.toml` holds tool ranges; `mise.lock` pins exact versions and checksums. To change a range,
edit `mise.toml`, run `task lock-tools`, and commit both.

When `mise` is missing, ask the person to install it (<https://mise.jdx.dev/installing-mise.html>)
and never install it yourself; once it is there, run `mise exec -- task install`.

## Git hygiene

- Never run `git commit --no-verify`, `git commit -n`, or anything else that skips the lefthook
  hooks — the hooks are the gate, not an obstacle.
- Fix a failing check at its source. Never weaken a test to make it pass. A test whose assertion is
  right but whose input is wrong (a sample value that collides with a fixture, a typo, a bad import)
  is a test bug: fix the input and say so in one line.

## Linter and type-checker configuration

Treat lint and type-check config as fixed. Never add to an ignore list, disable a rule, lower a
severity, or exclude a file to get a check passing — fix the code instead. A suppression is
warranted only when the finding is a genuine false positive or the rule cannot apply (e.g. a
generated file, a documented upstream bug); then suppress at the narrowest scope — an inline
directive with a reason — not in the shared config. When the same inline directive keeps recurring
for the same rule, that is a signal the rule may deserve a config-level ignore — propose it to the
user and wait for explicit approval; never promote a suppression into config on your own.

## Module layout

A line-count check caps a file's code lines and a function's: `max-lines` and
`max-lines-per-function` in `.oxlintrc.json`, with a higher file cap for tests. Blank lines and
comments, TSDoc included, are not code lines. The cap marks a file that holds more than one concern;
it is not a budget.

Before adding, moving, splitting or folding a module, or creating, removing or renaming a directory,
load `Skill(organize-code)`: its rules decide where code lives. This project's own layout facts (its
entry files, what each top-level directory holds and may import) belong under `## Project layout`,
never here.

## Project layout

- The page entry, `src/page.ts`, runs a request in a Chromium or WebKit page, as the child entry,
  `src/child.ts`, runs one in a child process. `src/browser/page-server.ts` serves it and the
  benchmark file to the page, and `src/browser/browser.ts` drives the browser from the parent. Only
  `src/children.ts` imports `src/browser/`; fallow's `boundaries` enforce it.
- The generic-helpers module is `src/utils.ts`. The measure modules import it and load in a browser
  page, so code that needs a Node built-in goes to its home under the shared-code rule instead.
- Tests, files under `scripts/`, and the package entries (the modules `package.json` `exports` and
  `bin` point to) are not importers.
- `[tool.pymaxlines]` in `pyproject.toml` caps the Python under `scripts/`.

## Doc comments

TSDoc. None is required on private functions, void functions with no parameters, or non-function
symbols. A one-line doc comment is complete on its own — no `@param`, `@returns`, or `@throws` tags
— when the signature says the rest. When a function needs more than one line (a side effect, an
invariant, a precondition, what `undefined` means, or behavior the name does not convey), use a
multi-line doc comment with tags: `@param` for every parameter, however obvious its name,
`@returns`, and `@throws` for every error thrown or propagated. Parameters, return values, and
errors are described only in their tags, never in prose. A function you edit gets its doc comment
brought to this shape even if you did not write it; deadlines and reviewer preference do not change
that. Tests: no doc comments on test cases, the title carries the intent; shared helpers get a
one-line summary.

## Spelling (cspell)

Treat a cspell failure as a prompt to reword, not to grow the dictionary. Prefer plain words in
prose and identifiers. A word earns a `cspell.json` entry only when it comes from outside the
project and cannot be renamed — command names, API identifiers, file formats, proper nouns, domain
vocabulary (e.g. `taskkill`, `unref`, `tsbuildinfo`). In tests, never invent gibberish that needs a
suppression — any real word works for an unknown command, a bogus flag, or filler data, so pick one
(`banana`, not an invented pseudo-word). `// cspell:disable-line` is reserved for fixtures where the
gibberish itself is the behavior under test, never a dictionary entry.
