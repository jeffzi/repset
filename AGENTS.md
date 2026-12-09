# AGENTS.md

## Local overrides

If `AGENTS.local.md` exists at the repo root, read it and let its instructions take precedence over
this file. It is gitignored for personal, machine-specific preferences and never committed.

## Commands

`Taskfile.yml` is the only entry point (`task --list`); the git hooks only call tasks.

- `task install` — install the pinned tools, the npm dependencies and the git hooks
- `task test` — build `dist/`, then run the tests with coverage; coverage thresholds fail the run.
  Arguments after `--` go to Vitest, which then runs without coverage.
- `task check` — every check; run before committing. Fixing steps rewrite files in place. The
  `design-tables` step runs first, then the `docs` step: it rewrites the code fence inside each
  `docs CODE` comment block of a Markdown file with the file its `src` names, in the language its
  `lang` names (`ts` when it names none). The README's examples live in `docs/snippets/`. To change
  a README example, edit its snippet file; an edit to the fence is overwritten. The types step
  builds `dist/` before it type-checks. The Python under `scripts/` and `tests/scripts/` goes
  through ruff, pymaxlines and pyrefly, configured in `pyproject.toml`. The quality step refuses a
  coverage report older than `src/`, `tests/`, `scripts/` or `vitest.config.ts`: run `task test`
  first. `ONLY=<names>` runs some steps; files after `--` narrow them. Security candidates never
  fail the run: verify each before reporting it.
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
- `task check-package` — pack the package, install it in an empty app, import every entry and run
  the installed `repset --version` once, which loads the command's static imports. CI runs it.
- `task -x timing-gate -- <base> <head>` — compare repset's timings at two revisions with gymrat,
  run from the head checkout. gymrat builds each revision in its own worktree, then alternates their
  runs on this machine. Both sides time the head checkout's copy of the gate's bodies on Node and
  Bun: `each` and `inlined`, calibrated and at one call per sample, plus calibrated `inlined8`. All
  ten time metrics gate, at 12 samples (`gymrat.toml`). Without `-x`, Task replaces every failing
  status with its own 201. The gate exits 0 when no regression is confirmed, 1 only when the same
  metric regresses in two compares in a row, and 2 when it gives no verdict: gymrat failed, a
  document could not be saved, or the arguments were wrong. `TIMING_GATE_OUTPUT_DIR` names a
  directory to keep each compare's JSON document in, and the verdict, `pass` or `regressed`, in
  `verdict.txt`. gymrat is not in `mise.toml` or on PyPI: install it with
  `uv tool install git+<repo URL from ci.yml>@<commit>`, where `<commit>` is the one the
  `Install gymrat` step of `.github/workflows/ci.yml` pins.
- `task check-timing-accuracy` — build, then compare repset's timings with a baseline loop that
  times the same bodies with nothing around the body call, run inside repset's own child entry
  (`dist/child.js`) as a case of the same bench file. It exits 1 when a calibrated reading's timing
  lasted under its `minTime`, or when repset and the baseline differ significantly in the same
  direction in both rounds. It takes no arguments.
- `task check-memory-timing` — build, then compare repset's timings on Node with `--measure time`
  and with `--measure time,memory,retained`, one run of each in alternating pairs. The memory and
  retained readings run after timing in the same child, so this checks that they leave its timing
  alone. It exits 1 when a body's timing with memory and retained measured differs significantly
  from its timing alone, in the same direction, in both rounds.

## Timing checks

CI runs the three timing tasks in the required `Timing checks` job. The `Timing gate` step in
`.github/workflows/ci.yml` says which base each event compares against. `task check` runs none of
them.

On unchanged code, 12 CI runs on AMD EPYC 7763, 9V74 and 9V45 runners ran the gate. Two first
compares read a false regression, on 3 metrics in all; the second compare cleared both, so no run
failed. At 12 samples a calibrated metric's median detectable change is about 1 to 6% per CPU, and a
one-call metric's about 5 to 10%. The worst single compare could detect only 9.9% calibrated and
14.6% one-call, so a one-call slowdown of 10% or more can still pass.

The `Timing gate calibration` workflow repeats those runs; start it from the Actions tab. Run it
after a Node or Bun bump, after a change to the gated bodies, scenarios or sample count, and when a
runner reports a CPU model other than those three.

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

## Design records

`docs/design/` explains why repset times, judges contests and reads memory the way it does, one
numbered record per decision. When you change a constant or rule a record describes, update that
record in the same commit, with the measurement behind the change.

A record's measured figure is one a table it embeds shows: a `docs CODE` block with `lang="text"`
names the file under `scripts/design/tables/`. A table changes only through its script or its report
set, never by hand. When an embedded table changes, read the record's prose against it again.

## Tools (mise)

`mise.toml` holds tool ranges; `mise.lock` pins exact versions and checksums. To change a range,
edit `mise.toml`, run
`mise lock --minimum-release-age 3d --platform macos-arm64,linux-x64,windows-x64`, and commit both.

When `mise` is missing, ask the person to install it (<https://mise.jdx.dev/installing-mise.html>)
and never install it yourself; once it is there, run `mise exec -- task install`.

## Git hygiene

- Never run `git commit --no-verify`, `git commit -n`, or anything else that skips the lefthook
  hooks — the hooks are the gate, not an obstacle.
- Fix a failing check at its source. Never weaken a test to make it pass; never widen a lint ignore
  to silence a real finding. A test whose assertion is right but whose input is wrong (a sample
  value that collides with a fixture, a typo, a bad import) is a test bug: fix the input and say so
  in one line.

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
`max-lines-per-function` in `.oxlintrc.json`, with a higher file cap for tests, and
`[tool.pymaxlines]` in `pyproject.toml` for the Python under `scripts/`. Blank lines and comments,
TSDoc included, are not code lines. The cap marks a file that holds more than one concern; it is not
a budget. These rules decide where code lives. A reason that is not written here does not move code:
apply the rules as written and report the reason in one line.

A module's **importers** are the project modules that import it in any form: a static `import`, an
`import type`, an `export … from`, or a dynamic `import()`. Tests, files under `scripts/`, and the
package entries (the modules `package.json` `exports` and `bin` point to) are not importers. To
**fold** a module is to move all of it into another module and delete the file.

**Registration is not use.** A module that only registers another (a command, a handler, a plugin)
and never calls it is neither its user nor its home, and does not count among its importers. A
module that nothing but its registrar imports is a module of its own at any size; one that other
modules also import is placed by those importers alone.

The **generic-helpers module**, `src/utils.ts`, holds code that passes this admission test: it names
no project type, imports nothing, Node built-ins (`node:` modules) included, and would make sense
pasted unchanged into an unrelated repository. The measure modules import it and load in a browser
page, so code that needs a Node built-in goes to its home under rule 2's later tests instead.

1. **New code goes in the module that uses it.** One user: that module. No new file until rule 2 or
   rule 6 calls for one.
2. **Shared code goes to its home.** When two or more modules use it, the first of these that
   applies:
   - It passes the admission test: the generic-helpers module.
   - One of its importers is already imported by every other importer: that importer is the home,
     because nobody loads the code without loading it. The home must use the code at runtime, and
     the fold must not turn another module's `import type` of the home into a runtime import.
   - It is a rule about one project type (a predicate, a constructor, a conversion) and every user
     already imports the module that defines the type: beside the type.
   - Otherwise: an existing module you have read that already owns that concern, or a module of its
     own, named for what it does, whatever its size.
3. **A module that has a home folds into it.** A module with one importer folds into that importer.
   A shared module that passes the admission test folds into the generic-helpers module. Any other
   shared module whose importers satisfy the second test in rule 2 folds into that home. A module
   nothing in the project imports (a package entry, a script under `scripts/`) stands.
4. **Only size and the name block a fold**: the target would exceed the cap, summing the code lines
   of every file that goes into it, or the target's name would no longer say what everything in it
   does (rule 5).

   None of these block a fold: "it is a distinct concern", "it is pure logic", "it is easier to test
   alone", "it is one of several alike", "reusable later", "keeps the importer small", "matches the
   existing small modules". Small modules already in the tree are debt, not precedent: report one
   that has a home and no block, and fold it when asked.

5. **Never pool.** Merging two modules when neither imports the other is pooling, whatever the file
   count gained. A module's name says what everything in it does; a name that fits only because it
   is wide (`helpers`, `common`, `shared`, `core`, `misc`) marks a pool. The generic-helpers module
   is the one exemption from both sentences: the admission test, not its name, decides what belongs
   in it, and it obeys the cap like any file.
6. **At the cap, move one whole concern**: the code least tied to the rest that changes together for
   one reason. The code just added is never the concern that moves. It goes to a new module named
   for what it does, or to an existing module you have read that already owns that concern. The file
   must land under the cap; if it does not, pick a different, larger concern. Never move just enough
   to pass, never top up the move with unrelated code, and never compress code to fit. The module
   carved out stands for as long as folding it back would exceed the cap.
7. **A directory is a group of modules that each stand under these rules.** It holds no `index.ts`
   unless that file is a package entry. When folding leaves a directory with one module, the
   directory becomes that module (`src/cli/run.ts` becomes `src/cli.ts`).
8. **One import path per name.** Import a name from the module that defines it. Only a package entry
   re-exports, and only its public API; no project module imports from an entry. Every other module
   exports only names it defines, never `export … from`.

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
