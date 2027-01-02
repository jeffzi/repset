/**
 * The timing accuracy check: for each scenario, one per runtime, count mode and body, it pairs one
 * run of the built repset command with one run of the baseline loop, back to back, and judges the
 * pairs with `verdict.ts`. The baseline is the body's bare loop, registered
 * as its own case in `accuracy.bench.ts` and run inside repset's own
 * child entry, `dist/child.js`, started with repset's runtime flags. On Chromium and WebKit it runs
 * in a page from repset's page entry, `dist/page.js`, as repset's own cases do.
 *
 * Both sides load the same file, but their processes differ in more than the code around the timed
 * body call:
 *
 * - Request: repset's child gets a `measure` request; the baseline gets a `once` request.
 * - Before the loop: repset probes the timer resolution and, where the runtime reports collections
 *   as on Node, starts a collection observer; under Bun it also awaits an import of `bun:jsc`. The
 *   baseline probes nothing, starts no observer, and under Bun reads `bun:jsc` through
 *   `process.getBuiltinModule`.
 * - Sample buffer: repset allocates it before the timing attempt, sized to capacity. The baseline
 *   allocates it after the collection, sized to the sample count.
 * - Warmup count: in calibrated scenarios, repset's grows from 1 call. The baseline warms up at the
 *   final count from the start.
 * - Loop warmup: in calibrated scenarios on Node, repset runs its timing loop for 100 ms between the
 *   collection and the timing attempt. The baseline goes straight from its collection to its timed
 *   samples.
 * - Timed function: repset calls `sharedStateSample` once per sample and keeps `fn`'s return value.
 *   The baseline calls `timeBare` once. Under Node and Bun both its loops stay inline there. In a
 *   Chromium page it calls its own sample function once per sample, as repset does: with both
 *   loops in one call, V8's Maglev OSR code inlined the body into the timed loop and read slow. A
 *   WebKit page keeps that shape, since WebKit reads some bodies apart by where the loop sits.
 * - Who starts the process: repset's parent starts repset's child, after a separate listing child.
 *   This check starts the baseline with `spawnSync`, or in a page with repset's `startChild`.
 * - In a page, the baseline loads a generated module first, which defines the `process` the bench
 *   file reads its counts from and prints its median through, then imports the bench file.
 * - On WebKit the collection answers later, and a case's body cannot wait for it. The generated
 *   module takes the baseline's reading while it loads, and the `once` request then runs a case that
 *   does nothing. repset times inside its `measure` request. Its forced collection also asks for a
 *   minor collection, which collects nothing there; the baseline asks for the full one alone.
 *
 * The code both sides share cancels out of the comparison: the helpers the baseline imports from
 * `dist/`, repset's calls per sample and sample count, the runtime flags, and the child entry's
 * startup. A regression there moves both sides alike, so the check cannot see it.
 *
 *   node --import tsx scripts/timing-checks/accuracy.ts
 *
 * Every significant difference that a confirmation round repeats fails a scenario, at no margin:
 * a shared runner's noise can tip that strict verdict, so do not add a margin to quiet it. The
 * check is the quiet-machine audit of whether repset's readings match a bare loop at all.
 *
 * Run it from the repository root, as the Taskfile does: every path it hands a child is relative to
 * the current directory. It reads `dist/`, so build first. Nothing in it runs two children at once:
 * the check is a measurement, and a second process would move both readings.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus as realCpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import type { OnceRequest } from "../../src/child-protocol.js";
import { readResult } from "../../src/child-result.js";
import {
  childRuntimeFlags,
  findRuntime,
  type FoundRuntime,
  type Outcome,
  type StartOptions,
  startChild,
} from "../../src/children.js";
import type { SamplingReport } from "../../src/measure/measure.js";
import {
  type BrowserRuntime,
  isProcessRuntime,
  PROCESS_RUNTIMES,
  type ProcessRuntime,
  type Runtime,
  RUNTIMES,
} from "../../src/measure/runtime.js";
import { DEFAULT_TIMEOUT } from "../../src/options.js";
import { RESULT_FD } from "../../src/result-fd.js";
import { cpuModel } from "../../src/run.js";
import { isFiniteNumber, property } from "../../src/utils.js";
import { type CommandRun, howRunEnded, throwSpawnError } from "../command-run.js";
import {
  BASELINE_CALLS_VAR,
  BASELINE_SAMPLES_VAR,
  BODY_NAMES,
  type BodyName,
  baselineName,
  benchName,
  COUNT_MODES,
  type CountMode,
} from "./accuracy-bodies.js";
import { failedInPhase, readRepsetRun, type RepsetReading, TS_LOADER } from "./repset-run.js";
import { pairPlace, roundLines, scenarioLine, type SideLabels } from "./round-lines.js";
import { type JudgedRound, judgeScenario, type Pairs, type ScenarioVerdict } from "./verdict.js";

// ---------------------------------------------------------------------------
// Scenarios, readings and constants
// ---------------------------------------------------------------------------

/** One scenario: a runtime, how its count is chosen, and the body both sides time. */
export interface Scenario<R extends Runtime = Runtime> {
  readonly runtime: R;
  readonly countMode: CountMode;
  readonly body: BodyName;
}

/** The counts a baseline reading runs at, taken from a repset reading. */
type BaselineCounts = Pick<RepsetReading, "callsPerSample" | "sampleCount">;

/** The two sides of a pair: each takes one reading of a scenario. */
export interface Readers {
  readonly repset: (scenario: Scenario) => Promise<RepsetReading>;
  /** Returns the baseline loop's median in nanoseconds per call. */
  readonly baseline: (scenario: Scenario, counts: BaselineCounts) => Promise<number>;
}

/** How one run of a baseline case ended and what it wrote. */
export interface BaselineRun extends CommandRun {
  /** What the child wrote on its result file descriptor. */
  readonly written: string;
}

/** What starts one run of a baseline case on repset's child entry. */
export interface BaselineSpawn {
  readonly request: OnceRequest;
  readonly env: NodeJS.ProcessEnv;
}

/** Starts a page on a `once` request and reads its outcome, as `startChild` does. */
export type StartOnce = (
  runtime: FoundRuntime,
  request: OnceRequest,
  options: StartOptions,
) => Promise<Outcome<"once">>;

/** One round of a scenario: its pairs, and the repset readings behind them in pair order. */
interface Round extends Pairs {
  readonly readings: readonly RepsetReading[];
}

const BENCH_FILE = join("scripts", "timing-checks", "accuracy.bench.ts");
const CHILD_ENTRY = join("dist", "child.js");
const PAGE_ENTRY = join("dist", "page.js");

/** The pairs one round of a timing check takes. */
export const PAIRS = 12;

/** The case a WebKit baseline page's request runs once the page has printed its reading. */
const WEBKIT_CASE = "timing-accuracy-baseline-read";

const BROWSER_RUNTIMES: readonly BrowserRuntime[] = RUNTIMES.filter(
  (runtime): runtime is BrowserRuntime => !isProcessRuntime(runtime),
);

const SCENARIOS: readonly Scenario[] = [
  ...PROCESS_RUNTIMES.flatMap((runtime) =>
    COUNT_MODES.flatMap((countMode) => BODY_NAMES.map((body) => ({ runtime, countMode, body }))),
  ),
  // A page's clock steps 5 µs in Chromium and 20 µs in WebKit, so at one call per sample the bodies
  // read a median of 0 ns and a one-call scenario could never fail.
  ...BROWSER_RUNTIMES.flatMap((runtime) =>
    BODY_NAMES.map((body): Scenario => ({ runtime, countMode: "calibrated", body })),
  ),
];

function scenarioName(scenario: Scenario): string {
  return `${scenario.runtime} ${scenario.countMode} ${scenario.body}`;
}

// ---------------------------------------------------------------------------
// Reading repset and the baseline
// ---------------------------------------------------------------------------

/**
 * Checks a process's count against its scenario: fixed at 1 for a one-call scenario, calibrated
 * otherwise.
 *
 * @param name - The scenario's name.
 * @param scenario - The scenario the process read.
 * @param sampling - How the process sampled.
 * @throws Error naming the scenario when the count does not match.
 */
export function checkCount(name: string, scenario: Scenario, sampling: SamplingReport): void {
  const fixed = sampling.callsPerSampleFixed;
  const reported = `${String(sampling.callsPerSample)} ${fixed ? "fixed" : "calibrated"}`;
  if (scenario.countMode === "one-call" && (!fixed || sampling.callsPerSample !== 1)) {
    throw new Error(`${name}: expected a count fixed at 1, the process reports ${reported}`);
  }
  if (scenario.countMode === "calibrated" && fixed) {
    throw new Error(`${name}: expected a calibrated count, the process reports ${reported}`);
  }
}

/**
 * Reads the median from a baseline child's `{"median": <ns per call>}` line.
 *
 * @param name - What the run read, which the error names first.
 * @param stdout - What the child printed.
 * @returns The median, in nanoseconds per call.
 * @throws Error naming `name`, and quoting `stdout`, when `stdout` is not JSON.
 * @throws Error naming `name` when `stdout` holds no finite numeric median.
 */
function printedMedian(name: string, stdout: string): number {
  let printed: unknown;
  try {
    printed = JSON.parse(stdout);
  } catch (error) {
    throw new Error(
      `${name}: the baseline child printed output that is not JSON: ${JSON.stringify(stdout)}`,
      { cause: error },
    );
  }
  const median = property(printed, "median");
  if (!isFiniteNumber(median)) {
    throw new Error(`${name}: the baseline child printed no finite median`);
  }
  return median;
}

/**
 * Builds what starts one run of `body`'s baseline case: the `once` request for its case in the
 * bench file, and this process's environment with the counts the case reads.
 *
 * @param body - The body the case times.
 * @param counts - The calls per sample and sample count to run at.
 * @returns The request and the environment.
 */
export function baselineSpawn(body: BodyName, counts: BaselineCounts): BaselineSpawn {
  return {
    request: { mode: "once", file: resolve(BENCH_FILE), id: baselineName(body) },
    env: {
      ...process.env,
      [BASELINE_CALLS_VAR]: String(counts.callsPerSample),
      [BASELINE_SAMPLES_VAR]: String(counts.sampleCount),
    },
  };
}

/**
 * Checks one run of a baseline case and reads the median from its `{"median": <ns per call>}`
 * line on stdout.
 *
 * @param name - What the run read, which every error names first.
 * @param run - How the child ended and what it wrote.
 * @param request - The request the child ran, which sets the shape its result line must have.
 * @returns The median the case printed, in nanoseconds per call.
 * @throws Error naming `name`, how the child ended and its stderr when it exited non-zero or a
 *   signal killed it.
 * @throws Error naming `name` and the case's failure when its result line is a failure, or what
 *   was wrong when the line is not an ok result.
 * @throws Error naming `name`, and quoting stdout, when stdout is not JSON.
 * @throws Error naming `name` when stdout holds no finite numeric median.
 */
export function baselineMedian(name: string, run: BaselineRun, request: OnceRequest): number {
  if (run.status !== 0) {
    throw new Error(
      `${howRunEnded(`${name}: the baseline child`, run)}. Its stderr:\n${run.stderr}`,
    );
  }
  const result = readResult(run.written, request);
  if (typeof result === "string") {
    throw new Error(`${name}: the baseline child wrote no usable result: ${result}`);
  }
  if (result.status === "failed") {
    throw new Error(failedInPhase(`${name}: the baseline case`, result.error));
  }
  return printedMedian(name, run.stdout);
}

/**
 * Runs the repset command once on `scenario` under the driver's own Node, with
 * `REPSET_CALLS_PER_SAMPLE=1` for a one-call scenario and the variable removed for a calibrated
 * one.
 *
 * @param scenario - The scenario to read.
 * @returns The reading of the scenario's one result.
 * @throws Error naming the scenario when the command cannot start, its run cannot be trusted (see
 *   {@link repsetReading}), or its count does not match the scenario's.
 * @throws The filesystem error from creating or removing the temporary directory.
 */
function readRepset(scenario: Scenario): RepsetReading {
  const name = scenarioName(scenario);
  return readRepsetRun(
    name,
    [BENCH_FILE, "--runtime", scenario.runtime, "--filter", `^${benchName(scenario.body)}$`],
    (_result, sampling) => {
      checkCount(name, scenario, sampling);
    },
    scenario.countMode === "one-call" ? 1 : undefined,
  );
}

type FoundRuntimes = Readonly<Record<Runtime, FoundRuntime>>;

/**
 * Finds each runtime the check times with repset's own lookup, so the baseline of a scenario runs on
 * the executable or build repset's children run on.
 *
 * @returns Each runtime as the lookup finds it.
 * @throws The `ConfigError` `findRuntime` throws when a runtime's executable is not on `PATH`, the
 *   Chromium or WebKit build is not installed, or a version probe fails or runs past the default
 *   timeout a repset run gets.
 * @throws Error When `process.versions` holds no version for the runtime this process runs on.
 */
async function findRuntimes(): Promise<FoundRuntimes> {
  const lookup = { timeout: DEFAULT_TIMEOUT };
  const [node, bun, chromium, webkit] = await Promise.all([
    findRuntime("node", lookup),
    findRuntime("bun", lookup),
    findRuntime("chromium", lookup),
    findRuntime("webkit", lookup),
  ]);
  return { node, bun, chromium, webkit };
}

/**
 * Runs `scenario`'s baseline case once, as repset's parent starts its child: `dist/child.js` on the
 * scenario's runtime executable, with the flags repset's own children start with (Node loading tsx
 * to run TypeScript), a `once` request for the case, the counts in the environment, and stdout,
 * stderr and the result file descriptor piped. It reads the median the case printed.
 *
 * @param executable - The executable of the scenario's runtime.
 * @param scenario - The scenario to read.
 * @param counts - The calls per sample and sample count to run at.
 * @returns The median the case printed, in nanoseconds per call.
 * @throws Error naming the scenario when the child cannot start, ends badly, writes a result line
 *   other than an ok one, or prints no finite median.
 */
function readBaseline(
  executable: string,
  scenario: Scenario<ProcessRuntime>,
  counts: BaselineCounts,
): number {
  const { request, env } = baselineSpawn(scenario.body, counts);
  const args = [
    ...childRuntimeFlags(scenario.runtime, TS_LOADER),
    resolve(CHILD_ENTRY),
    JSON.stringify(request),
  ];
  const run = spawnSync(executable, args, {
    encoding: "utf8",
    env,
    // `stdio` is positional: the result descriptor exists in the child only when every slot below
    // it is filled.
    stdio: ["ignore", ...Array.from({ length: RESULT_FD }, () => "pipe" as const)],
  });
  const name = scenarioName(scenario);
  throwSpawnError(name, run.error);
  return baselineMedian(
    name,
    {
      status: run.status,
      signal: run.signal,
      written: run.output[RESULT_FD] ?? "",
      stdout: run.stdout,
      stderr: run.stderr,
    },
    request,
  );
}

/**
 * The module a baseline page loads in place of the bench file. A page has no environment and no
 * stdout, so it defines the `process` the bench file reads: `env` holding the counts, and a
 * `stdout.write` that logs, which the page's outcome carries as its output. The bench file loads
 * through a dynamic import, which runs only once `process` is defined.
 *
 * In Chromium the request then runs the body's baseline case. In WebKit the module takes the reading
 * itself, as it loads, since a case cannot wait for WebKit's collection.
 *
 * @param scenario - The scenario to read.
 * @param counts - The calls per sample and sample count to run at.
 * @returns The module's source, and the name of the case the page's request runs.
 */
function pageBaseline(
  { runtime, body }: Scenario<BrowserRuntime>,
  counts: BaselineCounts,
): { readonly source: string; readonly id: string } {
  const env = {
    [BASELINE_CALLS_VAR]: String(counts.callsPerSample),
    [BASELINE_SAMPLES_VAR]: String(counts.sampleCount),
  };
  const benchFile = JSON.stringify(pathToFileURL(resolve(BENCH_FILE)).href);
  const baselines: Readonly<
    Record<BrowserRuntime, { readonly load: string; readonly id: string }>
  > = {
    chromium: { load: `await import(${benchFile});`, id: baselineName(body) },
    webkit: {
      load: `await (await import(${benchFile})).readWhileLoading(${JSON.stringify(body)}, ${JSON.stringify(WEBKIT_CASE)});`,
      id: WEBKIT_CASE,
    },
  };
  const { load, id } = baselines[runtime];
  const lines = [
    "export {};",
    `globalThis.process = { env: ${JSON.stringify(env)}, stdout: { write: (text) => { console.log(text.trimEnd()); return true; } } };`,
    load,
    "",
  ];
  return { source: lines.join("\n"), id };
}

/**
 * Runs `scenario`'s baseline once in a browser page, as repset runs a case there: a `once` request
 * from repset's page entry, `dist/page.js`, within the default timeout a repset run gets. The page
 * loads a generated module that hands it the counts, then the bench file.
 *
 * @param browser - The browser build to run on, of the scenario's runtime.
 * @param scenario - The scenario to read, on Chromium or WebKit.
 * @param counts - The calls per sample and sample count to run at.
 * @param start - Starts the page and reads its outcome.
 * @returns The median the baseline printed, read from the page's output, in nanoseconds per call.
 * @throws Error naming the scenario when the baseline fails, the page is stopped, gives no result
 *   or runs past its timeout, or it prints output that is not JSON or holds no finite median.
 * @throws The filesystem error from creating, writing or removing the temporary module.
 * @throws Whatever `start` throws, such as the page server failing to start.
 */
export async function readPageBaseline(
  browser: FoundRuntime,
  scenario: Scenario<BrowserRuntime>,
  counts: BaselineCounts,
  start: StartOnce = startChild,
): Promise<number> {
  const name = scenarioName(scenario);
  const dir = mkdtempSync(join(tmpdir(), "check-timing-accuracy-"));
  try {
    const file = join(dir, "baseline.js");
    const { source, id } = pageBaseline(scenario, counts);
    writeFileSync(file, source);
    const request: OnceRequest = { mode: "once", file, id };
    const outcome = await start(browser, request, {
      timeout: DEFAULT_TIMEOUT,
      nodeImport: undefined,
      entry: resolve(PAGE_ENTRY),
    });
    if (outcome.status === "stopped") throw new Error(`${name}: the baseline page was stopped`);
    if (outcome.status === "failed") {
      throw new Error(failedInPhase(`${name}: the baseline page`, outcome.error));
    }
    return printedMedian(name, outcome.output);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Rounds
// ---------------------------------------------------------------------------

/**
 * Takes one round of a scenario: {@link PAIRS} pairs, back to back.
 *
 * The first pair runs repset first and the pairs then alternate. A pair that runs the baseline
 * loop first runs it at the previous pair's repset counts, the latest there are.
 *
 * A pair's per-call resolution is its repset reading's timer resolution divided by the fewer calls
 * per sample of its two readings: the coarser of the two sides' per-call resolutions, so a tie on
 * either side stays a tie.
 *
 * @param scenario - The scenario to read.
 * @param readers - The two sides' readers.
 * @returns The round's pairs, `baseline[i]`, `repset[i]` and `perCallResolutions[i]` from pair
 *   `i`, and its repset readings.
 * @throws Whatever a reader throws.
 */
async function takeRound(scenario: Scenario, readers: Readers): Promise<Round> {
  const baseline: number[] = [];
  const perCallResolutions: number[] = [];
  const readings: RepsetReading[] = [];
  let latest: RepsetReading | undefined;
  for (let pair = 0; pair < PAIRS; pair += 1) {
    // Pair 0 is even, so `latest` is unset only where repset reads first anyway.
    const repsetFirst = pair % 2 === 0;
    if (repsetFirst || latest === undefined) latest = await readers.repset(scenario);
    const baselineCounts: BaselineCounts = latest;
    baseline.push(await readers.baseline(scenario, baselineCounts));
    if (!repsetFirst) latest = await readers.repset(scenario);
    readings.push(latest);
    perCallResolutions.push(
      latest.timerResolutionNs / Math.min(latest.callsPerSample, baselineCounts.callsPerSample),
    );
  }
  return {
    baseline,
    repset: readings.map((reading) => reading.median),
    perCallResolutions,
    readings,
  };
}

// ---------------------------------------------------------------------------
// Report layout
// ---------------------------------------------------------------------------

const CHECK_SIDES: SideLabels = { baseline: "baseline", repset: "repset" };

/**
 * Lists the readings of a calibrated scenario whose timing lasted under `minTime`.
 *
 * The sampler already keeps a calibrated run only when its upper median sample, rounded to whole
 * resolutions, reaches the span floor, and fails the case otherwise, so the check does not judge
 * that floor again: the report's interpolated median cannot reproduce the value the sampler judged.
 *
 * @param name - The scenario's name.
 * @param rounds - The verdict's rounds: the first, then the confirmation one when it was taken.
 * @returns One line per reading under `minTime`, naming the round, the pair's number in it and the
 *   value.
 */
function floorBreaks(name: string, rounds: readonly JudgedRound<Round>[]): string[] {
  return rounds.flatMap(({ round }, roundIndex) =>
    round.readings.flatMap((reading, index) =>
      reading.timingMs < reading.minTime
        ? [
            `${pairPlace(name, roundIndex, index)} timing lasted ${reading.timingMs.toFixed(1)} ms, under minTime ${String(reading.minTime)} ms`,
          ]
        : [],
    ),
  );
}

/**
 * Lays out what the check prints for one judged scenario.
 *
 * @param scenario - The scenario.
 * @param verdict - The scenario's verdict.
 * @param cpu - The CPU the scenario ran on, as its outcome line names it.
 * @returns The lines to print, and the lines of calibrated readings whose timing lasted under
 *   `minTime`.
 */
function scenarioReport(
  scenario: Scenario,
  { passed, rounds }: ScenarioVerdict<Round>,
  cpu: string,
): { readonly lines: readonly string[]; readonly floorBreaks: readonly string[] } {
  const name = scenarioName(scenario);
  const lines = roundLines(name, rounds, CHECK_SIDES);
  const outcome = scenarioLine(name, `cpu ${cpu}  ${passed ? "pass" : "FAIL"}`);
  if (scenario.countMode === "one-call") {
    lines.push(outcome);
    return { lines, floorBreaks: [] };
  }
  const readings = rounds.flatMap(({ round }) => round.readings);
  const shortestTiming = Math.min(...readings.map((reading) => reading.timingMs));
  lines.push(scenarioLine(name, `shortest timing ${shortestTiming.toFixed(1)} ms`));
  const breaks = floorBreaks(name, rounds);
  lines.push(...breaks, outcome);
  return { lines, floorBreaks: breaks };
}

// ---------------------------------------------------------------------------
// Running the check
// ---------------------------------------------------------------------------

/** Lists the host's logical CPUs, as `os.cpus` does. */
type CpuLister = () => readonly { readonly model: string }[];

/**
 * Names the host's CPU for the outcome lines.
 *
 * @param cpus - Lists the host's logical CPUs.
 * @returns The first CPU's model, trimmed with each run of whitespace collapsed to one space;
 *   `unknown` when `cpus` lists none or that model is blank.
 * @throws Whatever `cpus` throws.
 */
export function cpuName(cpus: CpuLister): string {
  return cpuModel(cpus()) ?? "unknown";
}

/**
 * Runs the timing accuracy check over every scenario, one reading at a time, printing each once
 * judged.
 *
 * @param readers - The two sides' readers; the real ones run `dist/cli.js` and the baseline, in
 *   `dist/child.js` or, on Chromium and WebKit, in a page from `dist/page.js`.
 * @param print - Where each scenario's lines go.
 * @param cpus - Lists the host's logical CPUs; each outcome line names the first one's model.
 * @returns 1 when any scenario failed or any calibrated reading's timing lasted under `minTime`, 0
 *   otherwise.
 * @throws Error naming the scenario when a reading cannot be trusted; the real repset reader's
 *   filesystem errors from creating or removing its temporary directory, which name no scenario;
 *   whatever a caller-supplied reader throws; whatever a caller-supplied `cpus` throws; and
 *   whatever `print` throws.
 * @throws RangeError when a round's arrays are empty or differ in length.
 */
export async function runCheck(
  readers: Readers,
  print: (text: string) => void,
  cpus: CpuLister = realCpus,
): Promise<0 | 1> {
  const cpu = cpuName(cpus);
  let failed = false;
  for (const scenario of SCENARIOS) {
    const verdict = await judgeScenario(await takeRound(scenario, readers), () =>
      takeRound(scenario, readers),
    );
    const printed = scenarioReport(scenario, verdict, cpu);
    failed ||= !verdict.passed || printed.floorBreaks.length > 0;
    print(printed.lines.join("\n"));
  }
  return failed ? 1 : 0;
}

if (import.meta.main) {
  // The check takes no argument: parseArgs throws a TypeError naming any it is given, except a
  // lone `--`, which only ends the options.
  parseArgs({ args: process.argv.slice(2), options: {} });
  const runtimes = await findRuntimes();
  process.exitCode = await runCheck(
    {
      repset: (scenario) => Promise.resolve(readRepset(scenario)),
      // `readBaseline` throws synchronously: `async` turns that into the rejection a reader gives.
      baseline: async (scenario, counts) => {
        const { runtime } = scenario;
        return isProcessRuntime(runtime)
          ? readBaseline(runtimes[runtime].executable, { ...scenario, runtime }, counts)
          : await readPageBaseline(runtimes[runtime], { ...scenario, runtime }, counts);
      },
    },
    console.log,
  );
}
