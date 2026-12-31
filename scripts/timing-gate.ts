/**
 * The timing gate: compares the base revision's timings with the head's through gymrat, and fails
 * only on a regression a second compare confirms.
 *
 *   node --import tsx scripts/timing-gate.ts <base> <head>
 *
 * The head checkout is the checkout this file belongs to: the gate runs from the pull request's
 * checkout, whose `scripts/` holds it. gymrat runs there, so it reads that
 * checkout's `gymrat.toml`, and its bench command finds the head's bodies through
 * `TIMING_GATE_HEAD_CHECKOUT`.
 *
 * Each compare runs `gymrat compare --fail-on regressed --format json`. gymrat exits 1 when the
 * gate trips, printing its JSON document, and 2 when it fails itself; the gate reads a document
 * only from an exit 1. When the first compare trips, a second one runs, and the gate fails only on
 * a gating metric that regressed in both. gymrat's stderr, its progress and any error message, goes
 * straight to the gate's stderr.
 *
 * Before the first compare, the gate picks the Chromium both sides time: the newest build, by
 * milestone and exact build, that both revisions' `src/chromium-versions.json` list, so an update of
 * the list never reads as a change in repset. It prints that build and hands it to gymrat as
 * `TIMING_GATE_CHROMIUM` (`chromium@<milestone>`), which `gymrat.toml`'s `prepare` installs and the
 * bench command times. When the two lists share no build, it says so and sets the variable empty,
 * which leaves Chromium out.
 *
 * WebKit has no list: each playwright-core version pins one build. The gate times it when both
 * revisions run WebKit, as the runtime names in their `src/measure/runtime.ts` say, and their
 * `package.json` pin the same playwright-core. It prints that version and hands gymrat `webkit` as
 * `TIMING_GATE_WEBKIT`. Otherwise it says why WebKit is left out and sets that variable empty. Each
 * browser is chosen on its own, so leaving one out changes nothing for the other. The metrics to
 * judge come from gymrat's document, so they follow whichever browsers take part.
 *
 * A revision argument may carry gymrat's label, as in `base=<commit>`; the gate reads the revision
 * after the `=`.
 *
 * The gate exits 0 when no regression is confirmed, 1 when one is, and 2 when it gives no verdict:
 * gymrat failed, an earlier run's file could not be removed, a document could not be saved, a
 * revision's Chromium list or playwright-core version could not be read, as when the revision is
 * unknown or has no such file, a revision's `src/measure/runtime.ts` holds no `RUNTIMES` array, or
 * the arguments were wrong. Run through Task, pass `-x` (`task -x timing-gate`) so Task passes the
 * status through instead of its own 201.
 *
 * When `TIMING_GATE_OUTPUT_DIR` names a directory, the gate writes each compare's JSON document
 * there as `first-compare.json` and `second-compare.json`, then its verdict, `pass` or
 * `regressed`, to `verdict.txt`. It first removes those three files, left by an earlier run, before
 * it checks its arguments or runs a compare, and leaves the directory's other files alone. So after
 * a run that gives no verdict there is no `verdict.txt`, and any compare document there is the
 * run's own, unless the removal itself failed. A crash around the gate also exits 1 but writes no
 * verdict; a crash before the gate starts, such as a module that fails to load, removes nothing.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { isRecord, property, thrownMessage } from "../src/utils.js";
import { CHROMIUM_LIST, type ChromiumVersion, parsedChromiumList } from "./chromium-versions.js";
import { type ChildRun, howRunEnded, spawnChild, throwSpawnError } from "./command-run.js";
import { signedNumber } from "./percent.js";
import { parsedJson } from "./read-report.js";
import { CHROMIUM_VAR, HEAD_CHECKOUT_VAR, WEBKIT_VAR } from "./timing-gate-run.js";

/** Runs gymrat with `args`, adding `env`'s variables to the environment it inherits. */
export type RunGymrat = (
  args: readonly string[],
  env: Readonly<Record<string, string>>,
) => ChildRun;

/** Reads `file`, relative to the repository's root, at `revision`; throws when it cannot. */
export type ReadRevisionFile = (revision: string, file: string) => string;

/** How {@link runGate} runs gymrat, reads the revisions, prints and keeps files. */
interface GateInput {
  readonly runGymrat: RunGymrat;
  readonly readRevisionFile: ReadRevisionFile;
  readonly print: (text: string) => void;
  /** Keeps a file the gate produces: each compare's JSON document, then the verdict. */
  readonly save: (file: string, content: string) => void;
  /** Removes a file an earlier run kept, if there is one. */
  readonly remove: (file: string) => void;
}

type CompareName = "first" | "second";

/** The environment variable naming the directory the gate writes its documents and verdict to. */
export const OUTPUT_DIR_VAR = "TIMING_GATE_OUTPUT_DIR";

/**
 * The file holding the verdict, `pass` or `regressed`, written once the gate reaches one. A caller
 * reads it to tell the gate's status 1 from a crash around the gate that also exits 1.
 */
const VERDICT_FILE = "verdict.txt";

function compareFile(name: CompareName): string {
  return `${name}-compare.json`;
}

/**
 * Every file a run can keep. `runGate` removes an earlier run's copies of exactly these, so one left
 * out would be read as the current run's.
 */
const KEPT_FILES: readonly string[] = [VERDICT_FILE, compareFile("first"), compareFile("second")];

/** The gate's exit status when it gives no verdict: gymrat failed, or the gate could not run. */
const NO_VERDICT = 2;

/** gymrat's exit status when a `--fail-on` condition trips. */
const GATE_TRIPPED = 1;

/** A gating metric's change, in percent of the base median; `null` when it has no finite value. */
type Regressions = ReadonlyMap<string, number | null>;

/**
 * The error for a compare that tripped its gate without printing a compare document.
 *
 * @param name - The compare, as a sentence's subject.
 * @param cause - The error that reading the document threw, if any; its message ends the error's.
 * @returns The error naming the compare, how it ended, and `cause`'s message when there is one.
 */
function notADocument(name: string, cause?: unknown): Error {
  const ended = `${howRunEnded(name, { status: GATE_TRIPPED })} without a compare JSON document`;
  return new Error(cause === undefined ? ended : `${ended}: ${thrownMessage(cause)}`, { cause });
}

/**
 * Reads the metrics of a compare that tripped its gate.
 *
 * @param name - The compare, as a sentence's subject, which every error names.
 * @param run - How the compare ended and what it printed.
 * @returns The document's `metrics` object, keyed by metric name.
 * @throws Error naming the compare and how it ended when it ended otherwise than with the
 *   tripped-gate status.
 * @throws Error naming the compare when its stdout is not JSON holding a `metrics` object.
 */
function compareMetrics(name: string, run: ChildRun): Record<string, unknown> {
  if (run.status !== GATE_TRIPPED) {
    throw new Error(howRunEnded(name, run));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(run.stdout);
  } catch (error) {
    throw notADocument(name, error);
  }
  const metrics = property(parsed, "metrics");
  if (!isRecord(metrics)) throw notADocument(name);
  return metrics;
}

/**
 * Reads the gating metrics that regressed from a compare that tripped its gate.
 *
 * @param name - The compare, as a sentence's subject, which every error names.
 * @param run - How the compare ended and what it printed.
 * @returns Each gating metric whose single candidate regressed, with its change.
 * @throws Error naming the compare and how it ended when it ended otherwise than with the
 *   tripped-gate status.
 * @throws Error naming the compare when its stdout is not a compare document.
 */
function regressions(name: string, run: ChildRun): Regressions {
  const found = new Map<string, number | null>();
  for (const [metric, entry] of Object.entries(compareMetrics(name, run))) {
    const candidate = property(property(entry, "candidates"), 0);
    const change = property(candidate, "delta_pct");
    if (typeof change !== "number" && change !== null) throw notADocument(name);
    if (property(entry, "gating") === true && property(candidate, "verdict") === "regressed") {
      found.set(metric, change);
    }
  }
  return found;
}

/** A change as a signed percentage to one decimal. */
function percent(change: number | null): string {
  if (change === null) return "a change with no finite percentage";
  return `${signedNumber(change, 1)}%`;
}

/** The revision a command-line argument names, without the `<label>=` gymrat reads before it. */
function bareRevision(argument: string): string {
  return argument.slice(argument.indexOf("=") + 1);
}

/**
 * Reads the Chromium builds `revision` lists.
 *
 * @param revision - The revision to read, which every error names.
 * @param readRevisionFile - How to read a file at a revision.
 * @returns Each build the list holds.
 * @throws Error naming the revision when its list is not a list of Chromium builds.
 * @throws The error `readRevisionFile` throws.
 */
function chromiumBuilds(
  revision: string,
  readRevisionFile: ReadRevisionFile,
): readonly ChromiumVersion[] {
  const text = readRevisionFile(revision, CHROMIUM_LIST);
  return parsedChromiumList(text, `${CHROMIUM_LIST} at ${revision}`);
}

/** The newest milestone whose exact build both `base` and `head` hold, if any. */
function sharedBuild(
  base: readonly ChromiumVersion[],
  head: readonly ChromiumVersion[],
): ChromiumVersion | undefined {
  let newest: ChromiumVersion | undefined;
  for (const entry of base) {
    const inHead = head.some(
      ({ milestone, build }) => milestone === entry.milestone && build === entry.build,
    );
    if (inHead && (newest === undefined || entry.milestone > newest.milestone)) newest = entry;
  }
  return newest;
}

/**
 * Picks the Chromium both sides time, and prints it or why Chromium is left out.
 *
 * @param base - The base revision, without its label.
 * @param head - The head revision, without its label.
 * @param input - How to read a file at a revision, and where to print.
 * @returns The runtime entry naming the newest build both revisions list, such as `chromium@152`,
 *   or an empty string when the two lists share none.
 * @throws Error naming the revision whose list is not a list of builds.
 * @throws The error `readRevisionFile` or `print` throws.
 */
function gateChromium(base: string, head: string, { readRevisionFile, print }: GateInput): string {
  const shared = sharedBuild(
    chromiumBuilds(base, readRevisionFile),
    chromiumBuilds(head, readRevisionFile),
  );
  if (shared === undefined) {
    print(`Chromium is left out: ${base} and ${head} list no build in common`);
    return "";
  }
  print(`both sides time Chromium ${shared.build}, milestone ${String(shared.milestone)}`);
  return `chromium@${String(shared.milestone)}`;
}

/**
 * Reads the playwright-core version `revision` pins, which decides its WebKit build.
 *
 * @param revision - The revision to read, which every error names.
 * @param readRevisionFile - How to read a file at a revision.
 * @returns The version, as the revision's `package.json` writes it.
 * @throws Error naming the revision when its `package.json` is not JSON or names no playwright-core
 *   dependency.
 * @throws The error `readRevisionFile` throws.
 */
function playwrightVersion(revision: string, readRevisionFile: ReadRevisionFile): string {
  const name = `package.json at ${revision}`;
  const manifest = parsedJson(readRevisionFile(revision, "package.json"), name);
  const version = property(property(manifest, "dependencies"), "playwright-core");
  if (typeof version !== "string") throw new Error(`${name} names no playwright-core version`);
  return version;
}

/** The module whose `RUNTIMES` array names every runtime a revision runs. */
const RUNTIME_FILE = "src/measure/runtime.ts";

/**
 * Says why `revision` does not run WebKit.
 *
 * Call it only once another file was read at `revision`: a read that fails here then means that the
 * revision has no such file, not that the revision is unknown.
 *
 * @param revision - The revision to read.
 * @param readRevisionFile - How to read a file at a revision.
 * @returns The reason, which names the revision and holds the error of a failed read, or `undefined`
 *   when the revision runs WebKit.
 * @throws Error naming the revision when its runtime names file holds no `RUNTIMES` array.
 */
function whyNoWebkit(revision: string, readRevisionFile: ReadRevisionFile): string | undefined {
  const reason = `${revision} does not run it`;
  let source: string;
  try {
    source = readRevisionFile(revision, RUNTIME_FILE);
  } catch (error) {
    return `${reason}: ${thrownMessage(error)}`;
  }
  // The base's module cannot be imported from the head checkout, so read the names from its text.
  const names = /\bRUNTIMES = \[([^\]]*)\]/u.exec(source)?.[1];
  if (names === undefined) {
    throw new Error(`${RUNTIME_FILE} at ${revision} holds no RUNTIMES array`);
  }
  return names.includes('"webkit"') ? undefined : reason;
}

/**
 * Decides whether both sides time WebKit, and prints the playwright-core whose build they time or
 * why WebKit is left out.
 *
 * @param base - The base revision, without its label.
 * @param head - The head revision, without its label.
 * @param input - How to read a file at a revision, and where to print.
 * @returns The runtime entry `webkit`, or an empty string when a revision does not run WebKit or the
 *   two pin different playwright-core versions.
 * @throws Error naming the revision whose playwright-core version cannot be read.
 * @throws Error naming the revision when its runtime names file holds no `RUNTIMES` array.
 * @throws The error `print` throws.
 */
function gateWebkit(base: string, head: string, { readRevisionFile, print }: GateInput): string {
  const baseVersion = playwrightVersion(base, readRevisionFile);
  const headVersion = playwrightVersion(head, readRevisionFile);
  let leftOutReason = whyNoWebkit(base, readRevisionFile) ?? whyNoWebkit(head, readRevisionFile);
  if (leftOutReason === undefined && baseVersion !== headVersion) {
    leftOutReason = `${base} pins playwright-core ${baseVersion}, ${head} pins ${headVersion}`;
  }
  if (leftOutReason !== undefined) {
    print(`WebKit is left out: ${leftOutReason}`);
    return "";
  }
  print(`both sides time WebKit, the build playwright-core ${headVersion} pins`);
  return "webkit";
}

/**
 * Compares `base` with `head` through gymrat, and once more when the first compare's gate trips,
 * printing each gating metric that regressed in both.
 *
 * @param base - The revision measured against.
 * @param head - The revision judged.
 * @param browsers - The variables naming the browser runtime entries both sides time, each empty for
 *   a browser left out, which gymrat's commands read.
 * @param input - The gymrat runner, where to print and where to save each compare's document.
 * @returns 0 when no gating metric regressed in both compares, 1 when one did.
 * @throws Error naming the compare and how it ended when gymrat cannot start, ends
 *   otherwise than with status 0 or a tripped gate, or trips it without printing a compare JSON
 *   document.
 * @throws The error `save` or `print` throws.
 */
function confirmRegressions(
  base: string,
  head: string,
  browsers: Readonly<Record<string, string>>,
  { runGymrat, print, save }: GateInput,
): 0 | 1 {
  // Save the document only after `regressions` has read it.
  const compare = (name: CompareName): Regressions => {
    const subject = `the ${name} compare`;
    let run: ChildRun;
    try {
      run = runGymrat(
        ["compare", base, head, "--fail-on", "regressed", "--format", "json"],
        browsers,
      );
    } catch (error) {
      throw new Error(`${subject}: ${thrownMessage(error)}`, { cause: error });
    }
    const found = run.status === 0 ? new Map<string, number | null>() : regressions(subject, run);
    save(compareFile(name), run.stdout);
    return found;
  };
  const firstRegressions = compare("first");
  if (firstRegressions.size === 0) return 0;
  print("the first compare found a regression; a second compare confirms it or clears it");
  const secondRegressions = compare("second");
  const confirmed = [...firstRegressions].filter(([metric]) => secondRegressions.has(metric));
  if (confirmed.length === 0) {
    print("the second compare confirms none of the first compare's regressions");
    return 0;
  }
  for (const [metric, change] of confirmed) {
    print(
      `${metric} regressed in both compares: ${percent(change)} then ${percent(secondRegressions.get(metric) ?? null)}`,
    );
  }
  return 1;
}

/**
 * Runs the gate on the command line's two revisions: removes the files an earlier run kept, picks
 * the Chromium and WebKit both sides time from the revisions' files, compares the base with the head
 * through gymrat, and once more when the first compare's gate trips.
 * The removal comes before every check, so a run that ends early cannot leave an earlier run's
 * verdict or compare document to be read as its own.
 *
 * @param args - The arguments after the script's path: the base revision, then the head, each
 *   with or without gymrat's `<label>=` before it.
 * @param input - The gymrat runner, how to read a file at a revision, where to print, how to
 *   remove an earlier run's files and where to save each compare's document and the verdict.
 * @returns 0 when no gating metric regressed in both compares, 1 when one did, and 2 when there is
 *   no verdict: an earlier run's file could not be removed, `args` does not hold exactly two
 *   revisions, a revision's Chromium list or playwright-core version could not be read, a revision's
 *   runtime names file holds no `RUNTIMES` array, gymrat failed, or a document could not be saved.
 *   Before returning 2 it prints the usage, which compare failed and how it ended, or the error.
 * @throws The error `print` throws.
 */
export function runGate(args: readonly string[], input: GateInput): 0 | 1 | 2 {
  const [base, head, ...rest] = args;
  try {
    for (const file of KEPT_FILES) input.remove(file);
    if (base === undefined || head === undefined || rest.length > 0) {
      input.print("usage: timing-gate.ts <base> <head>");
      return NO_VERDICT;
    }
    const [baseRevision, headRevision] = [bareRevision(base), bareRevision(head)];
    const browsers = {
      [CHROMIUM_VAR]: gateChromium(baseRevision, headRevision, input),
      [WEBKIT_VAR]: gateWebkit(baseRevision, headRevision, input),
    };
    const status = confirmRegressions(base, head, browsers, input);
    input.save(VERDICT_FILE, status === 1 ? "regressed\n" : "pass\n");
    return status;
  } catch (error) {
    // Exit 1 must mean a confirmed regression and nothing else, so every other failure, a
    // file that cannot be removed or saved included, ends as no verdict.
    input.print(thrownMessage(error));
    return NO_VERDICT;
  }
}

/**
 * The reader of a file at a revision of the repository `cwd` belongs to, through `git show`.
 *
 * @param cwd - A directory inside the repository.
 * @returns The reader. It throws an Error naming the git command, which holds the revision and the
 *   file, when git cannot start or fails, as it does for an unknown revision, for a revision without
 *   the file and outside any repository. A failure's error ends with what git printed on stderr.
 */
export function revisionFileReader(cwd: string): ReadRevisionFile {
  return (revision, file) => {
    const object = `${revision}:${file}`;
    const command = `git show ${object}`;
    const run = spawnSync("git", ["show", object], { cwd, encoding: "utf8" });
    throwSpawnError(command, run.error);
    if (run.status !== 0) throw new Error(`${howRunEnded(command, run)}: ${run.stderr.trim()}`);
    return run.stdout;
  };
}

/**
 * The writer of each file the gate keeps to `outputDir`, under the file's name.
 *
 * @param outputDir - The directory to write to, created on the first write; unset or empty to
 *   keep no files.
 * @returns The writer, which writes nothing when `outputDir` is unset or empty. The writer throws
 *   the filesystem error from creating the directory or writing the file.
 */
export function documentSaver(
  outputDir: string | undefined,
): (file: string, content: string) => void {
  if (outputDir === undefined || outputDir === "") return () => {};
  return (file, content) => {
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(join(outputDir, file), content);
  };
}

/**
 * The remover of each file an earlier run kept in `outputDir`, under the file's name.
 *
 * @param outputDir - The directory to remove from; unset or empty when the gate keeps no files.
 * @returns The remover, which removes nothing when `outputDir` is unset or empty, or when the file
 *   or the directory does not exist. The remover throws the filesystem error from removing the file,
 *   such as when `outputDir` is not a directory.
 */
export function documentRemover(outputDir: string | undefined): (file: string) => void {
  if (outputDir === undefined || outputDir === "") return () => {};
  return (file) => {
    rmSync(join(outputDir, file), { force: true });
  };
}

if (import.meta.main) {
  const outputDir = process.env[OUTPUT_DIR_VAR];
  const headCheckout = join(import.meta.dirname, "..");
  process.exitCode = runGate(process.argv.slice(2), {
    // cwd: gymrat reads the head checkout's `gymrat.toml` from its working directory.
    runGymrat: (args, env) =>
      spawnChild("gymrat", "gymrat", args, {
        cwd: headCheckout,
        env: { ...process.env, [HEAD_CHECKOUT_VAR]: headCheckout, ...env },
      }),
    readRevisionFile: revisionFileReader(headCheckout),
    print: (text) => {
      process.stdout.write(`${text}\n`);
    },
    save: documentSaver(outputDir),
    remove: documentRemover(outputDir),
  });
}
