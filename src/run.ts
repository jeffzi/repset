/**
 * A run: the results of each case's children, the judged entry of each contest, and the report
 * that holds them.
 */
import { randomInt } from "node:crypto";
import { readFile } from "node:fs/promises";
import { cpus as realCpus } from "node:os";
import { fileURLToPath } from "node:url";

import type { ChildError, MeasureRequest } from "./child-protocol.js";
import type { FoundRuntime } from "./children.js";
import { comparisonOf, contestOf } from "./judge.js";
import {
  entryRuntime,
  HEAP_READING_RUNTIMES,
  hasHeapReading,
  type Runtime,
  type RuntimeEntry,
} from "./measure/runtime.js";
import { type ByteMeasure, ConfigError, type Measure, type ResolvedOptions } from "./options.js";
import type {
  CaseMeasurement,
  Contest,
  ContestContender,
  FailedResult,
  HeadlineMemory,
  HeadlineTime,
  Host,
  MeasuredResult,
  Report,
  ReportOptions,
  Result,
  ResultBase,
  ResultError,
  ResultRuntime,
} from "./report.js";
import type { ReturnedValueResult } from "./returned-value.js";
import { isContest, type OnceInput, type StartHandlers, startEach } from "./schedule.js";
import type { SelectedCase } from "./select.js";
import { property, quantile, quotedList, valueAt } from "./utils.js";

/**
 * The package's own `package.json`: one directory above this module, which holds from `src/` and
 * from `dist/` alike.
 */
const PACKAGE_JSON = fileURLToPath(new URL("../package.json", import.meta.url));

export interface RunInput extends OnceInput {
  /**
   * Receives each result when it finishes, before the next child starts, with the entries of the
   * contests finished so far: a contest's entry comes with its last result.
   */
  readonly onResult?: ((result: Result, contests: readonly Contest[]) => void) | undefined;
  /**
   * Receives the number of planned measuring children that will no longer start when a contender
   * fails: the repetitions of its contest still to come on that runtime.
   */
  readonly onDropped?: ((count: number) => void) | undefined;
  /**
   * Receives the report with no result once listing has passed, with the cases of each contest
   * that formed, scheduled the same on every runtime, before the first measuring child starts; what
   * it throws ends the run with no measuring child started.
   */
  readonly onSelected?:
    | ((report: Report, contests: readonly (readonly SelectedCase[])[]) => void)
    | undefined;
  /** Lists the host's logical CPUs; `os.cpus` by default. */
  readonly cpus?: (() => readonly { readonly model: string }[]) | undefined;
  /** The calls per sample every measuring child times its case at; absent means each calibrates one. */
  readonly callsPerSample?: number | undefined;
  /** The `package.json` whose version the report records; the package's own by default. */
  readonly packageJson?: string | undefined;
  /** Draws the seed of the repetition orders when the run starts; a random 32-bit integer by default. */
  readonly drawSeed?: (() => number) | undefined;
}

/** What every once result holds: the case, and the runtime and entry of `runtimes` it ran for. */
interface OnceRan {
  readonly id: string;
  readonly runtime: Runtime;
  readonly entry: RuntimeEntry;
}

/** One case's once run on one runtime entry: it ran, or it failed in a phase. */
type OnceResult =
  | (OnceRan & { readonly status: "ok" })
  | (OnceRan & {
      readonly status: "failed";
      readonly error: Pick<ChildError, "phase" | "message" | "teardownError">;
    });

/** The comparison of what a contest's contenders returned in a once run on one runtime entry. */
export interface OnceContest extends Omit<OnceRan, "id">, Pick<Contest, "name" | "resultCheck"> {
  /** The contenders that ran, in selection order. */
  readonly contenders: readonly (Pick<SelectedCase, "id" | "contender"> &
    Pick<ContestContender, "notCompared">)[];
}

interface OnceRun {
  readonly interrupted: boolean;
  readonly results: readonly OnceResult[];
  /** One per contest and runtime entry on which every contender ran or failed. */
  readonly contests: readonly OnceContest[];
}

// ---------------------------------------------------------------------------
// Report scaffolding
// ---------------------------------------------------------------------------

/**
 * Reads the `version` string of a `package.json`.
 *
 * @param path - The `package.json` to read; the package's own by default.
 * @returns Its `version`.
 * @throws {@link Error} The read or parse error as it is, or a plain `Error` when the file holds no
 *   version string.
 */
export async function packageVersion(path: string = PACKAGE_JSON): Promise<string> {
  const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
  const version = property(parsed, "version");
  if (typeof version !== "string") throw new Error(`${path} holds no version string`);
  return version;
}

/**
 * What every result of a case holds, whether it was measured or failed.
 *
 * @param selected - The case.
 * @param runtime - The runtime its children ran on, as the report records it.
 * @returns Its id, name, contender, parameters, file, runtime and whether it set up per call.
 */
function resultBase(selected: SelectedCase, runtime: ResultRuntime): ResultBase {
  return {
    id: selected.id,
    name: selected.name,
    contender: selected.contender,
    params: {},
    file: selected.file,
    runtime,
    setupPerCall: selected.setupPerCall,
  };
}

/** The runtime the report records for children that ran on `runtime` for the entry `entry`. */
function resultRuntime(runtime: FoundRuntime, entry: RuntimeEntry): ResultRuntime {
  return { name: runtime.runtime, version: runtime.version, entry };
}

// ---------------------------------------------------------------------------
// Result handlers
// ---------------------------------------------------------------------------

/**
 * Reads the median of `values`, interpolated between the two middle values when their count is
 * even.
 *
 * @param values - The values, in any order; they are left as they are.
 * @returns The median.
 * @throws RangeError when `values` is empty.
 */
export function medianOf(values: readonly number[]): number {
  return quantile(
    values.toSorted((left, right) => left - right),
    0.5,
  );
}

/**
 * Builds the result of a case whose every measuring child measured.
 *
 * @param selected - The case.
 * @param runtime - The runtime its children ran on, as the report records it.
 * @param measurements - Its measurements, in run order.
 * @returns The measured result: its `time.median` the median of the measurements'
 *   `time.stats.median`s, its `time.resolution` the largest timer step per call among them, and its
 *   `memory.median` and `retained.median` those of the one measurement that read each. Its `time`
 *   is `null` when no measurement timed the case, and its `memory` and `retained` each `null` when
 *   none read it.
 */
function measuredResult(
  selected: SelectedCase,
  runtime: ResultRuntime,
  measurements: readonly [CaseMeasurement, ...CaseMeasurement[]],
): MeasuredResult {
  const timed = measurements.flatMap(({ time }) => (time === null ? [] : [time]));
  const time: HeadlineTime | null =
    timed.length === 0
      ? null
      : {
          unit: "ns/call",
          median: medianOf(timed.map(({ stats }) => stats.median)),
          resolution: Math.max(
            ...timed.map(({ sampling }) => sampling.timerResolutionNs / sampling.callsPerSample),
          ),
        };
  return {
    ...resultBase(selected, runtime),
    status: "ok",
    error: null,
    time,
    memory: headlineBytes(measurements, "memory"),
    retained: headlineBytes(measurements, "retained"),
    measurements,
  };
}

/** The headline of the `memory` or `retained` block, `null` when no measurement read one. */
function headlineBytes(
  measurements: readonly CaseMeasurement[],
  name: ByteMeasure,
): HeadlineMemory | null {
  const read = measurements.find((measurement) => measurement[name] !== null)?.[name] ?? null;
  return read === null ? null : { unit: "B/call", median: read.stats?.median ?? null };
}

/**
 * Builds the result of a case whose measuring child failed.
 *
 * @param selected - The case.
 * @param runtime - The runtime its children ran on, as the report records it.
 * @param error - Why its child failed.
 * @param measurements - Its measurements, in run order, the failed child's last.
 * @returns The failed result, with a `null` time, memory and retained.
 */
function failedResult(
  selected: SelectedCase,
  runtime: ResultRuntime,
  error: ResultError,
  measurements: FailedResult["measurements"],
): FailedResult {
  return {
    ...resultBase(selected, runtime),
    status: "failed",
    error,
    time: null,
    memory: null,
    retained: null,
    measurements,
  };
}

/**
 * Takes the failed results of `group`'s cases out of `failed`.
 *
 * @param failed - The failed results kept until their group's entry is recorded, by case.
 * @param group - The group whose failed results to take.
 * @returns Those results, in the order they failed.
 */
function takeFailures(
  failed: Map<SelectedCase, FailedResult>,
  group: readonly SelectedCase[],
): FailedResult[] {
  return [...failed].flatMap(([selected, result]) => {
    if (!group.includes(selected)) return [];
    failed.delete(selected);
    return [result];
  });
}

/**
 * The handlers that turn measuring children into results: a case gathers one measurement per
 * repetition; a failed child finishes its case at once, and the rest finish when their group's last
 * repetition ends. A contest's entry is recorded just before its last result is emitted: the last
 * survivor's when its last repetition ends, or the last failure's when no contender is left
 * running. A group the stop signal ends gives no further result and no entry.
 *
 * @param emit - Receives each result as it finishes.
 * @param record - Receives each contest's entry as it finishes.
 * @param keepsGc - Tells whether the resolved `debug` option is on, asked for each child because
 *   the options resolve after these handlers are built; when it returns false, each measurement's
 *   `gc` is `null`.
 * @returns The handlers of each child's outcome and of each group's end.
 */
function resultHandlers(
  emit: (result: Result) => void,
  record: (contest: Contest) => void,
  keepsGc: () => boolean,
): Pick<StartHandlers<"measure">, "finished" | "ended"> {
  const ran = new Map<SelectedCase, CaseMeasurement[]>();
  const failed = new Map<SelectedCase, FailedResult>();
  return {
    finished: ({ runtime, entry, selected, group, outcome, repetition, orderInRepetition }) => {
      const measurements = ran.get(selected) ?? [];
      if (outcome.status === "ok") {
        const { time: measured, memory, retained } = outcome.result;
        const time = measured === null || keepsGc() ? measured : { ...measured, gc: null };
        ran.set(selected, [
          ...measurements,
          { repetition, orderInRepetition, time, memory, retained },
        ]);
        return;
      }
      ran.delete(selected);
      const { phase, message, stack, teardownError } = outcome.error;
      const result = failedResult(
        selected,
        resultRuntime(runtime, entry),
        { phase, message, stack, teardownError, output: outcome.output },
        [
          ...measurements,
          { repetition, orderInRepetition, time: null, memory: null, retained: null },
        ],
      );
      const contestEnds =
        isContest(group) && group.every((member) => member === selected || failed.has(member));
      if (contestEnds) {
        const [first, ...rest] = [...takeFailures(failed, group), result];
        record(contestOf([first, ...rest]));
      } else {
        failed.set(selected, result);
      }
      emit(result);
    },
    ended: (runtime, entry, group, returned) => {
      const ranOn = resultRuntime(runtime, entry);
      const finished = group.flatMap((selected) => {
        const [first, ...rest] = ran.get(selected) ?? [];
        ran.delete(selected);
        return first === undefined ? [] : [measuredResult(selected, ranOn, [first, ...rest])];
      });
      const [first, ...rest] = [...takeFailures(failed, group), ...finished];
      for (const result of finished.slice(0, -1)) emit(result);
      if (isContest(group) && first !== undefined) record(contestOf([first, ...rest], returned));
      const last = finished.at(-1);
      if (last !== undefined) emit(last);
    },
  };
}

// ---------------------------------------------------------------------------
// Run entry points
// ---------------------------------------------------------------------------

/**
 * Names the host's CPU.
 *
 * @param listed - The host's logical CPUs.
 * @returns The first CPU's model, trimmed with each run of whitespace collapsed to one space, or
 *   `null` when `listed` is empty or that model is blank.
 */
export function cpuModel(listed: readonly { readonly model: string }[]): string | null {
  const model = listed[0]?.model.trim().replaceAll(/\s+/gu, " ") ?? "";
  return model === "" ? null : model;
}

/**
 * Describes the host.
 *
 * @param cpus - Lists the host's logical CPUs.
 * @returns The OS, the architecture, the first CPU's model and the CPU count; `cpu` is `null` when
 *   `cpus` lists none or that model is blank, `coreCount` when `cpus` lists none.
 */
function hostOf(cpus: () => readonly { readonly model: string }[]): Host {
  const listed = cpus();
  return {
    os: process.platform,
    arch: process.arch,
    cpu: cpuModel(listed),
    coreCount: listed.length === 0 ? null : listed.length,
  };
}

/**
 * The options the report records: the merged values, with `files`, `filter` and `nodeImport` as
 * the caller or the config file wrote them.
 *
 * @param input - The caller's options.
 * @param options - The resolved options.
 * @param seed - The seed of the repetition orders, `null` when the run holds no contest.
 * @returns The report's options.
 */
function reportOptions(
  input: OnceInput,
  options: ResolvedOptions,
  seed: number | null,
): ReportOptions {
  return {
    runtimes: options.runtimes,
    measure: options.measure,
    files: input.files === undefined || input.files.length === 0 ? null : [...input.files],
    filter: input.filter ?? null,
    minTime: options.minTime,
    minSampleCount: options.minSampleCount,
    contestRepetitionCount: options.contestRepetitionCount ?? null,
    debug: options.debug,
    seed,
    timeout: options.timeout,
    nodeImport: options.nodeImport?.written ?? null,
    rawSamples: false,
  };
}

/**
 * Builds the request of one measuring child.
 *
 * @param resolved - The resolved options, whose run limits and `measure` it reads.
 * @param selected - The case the child measures.
 * @param repetition - The child's repetition, `null` for a plain case.
 * @param callsPerSample - The calls per sample to fix, none when `undefined`.
 * @returns The request. It asks for the heap readings `measure` holds only of a plain case or of a
 *   contender's first repetition, so a contender's heap is read once per contest.
 */
function measureRequest(
  resolved: ResolvedOptions,
  selected: SelectedCase,
  repetition: number | null,
  callsPerSample: number | undefined,
): MeasureRequest {
  const readsHeap = repetition === null || repetition === 1;
  return {
    mode: "measure",
    file: selected.path,
    id: selected.id,
    minTime: resolved.minTime,
    minSamples: resolved.minSampleCount,
    callsPerSample,
    time: resolved.measure.includes("time"),
    memory: readsHeap && resolved.measure.includes("memory"),
    retained: readsHeap && resolved.measure.includes("retained"),
  };
}

/**
 * Whether a measuring child on `runtime` can read anything `measure` holds. A run starts none on a
 * runtime that cannot, so its report lists that runtime in its options but holds no result on it.
 *
 * @param runtime - The runtime the child would run on, or the runtime entry naming it.
 * @param measure - What the run measures of each case.
 * @returns `true` when `runtime` reads the heap or `measure` holds `time`, which every runtime
 *   reads.
 */
export function canRead(runtime: RuntimeEntry, measure: readonly Measure[]): boolean {
  return hasHeapReading(entryRuntime(runtime)) || measure.includes("time");
}

/**
 * Refuses a run that would read nothing: `measure` holds no `time`, so only heap readings, while no
 * runtime has a heap reading.
 *
 * @param options - The resolved options, whose `measure` and `runtimes` it reads.
 * @throws `ConfigError` Naming the measures and the runtimes, when the run would read nothing.
 */
function requireReading(options: ResolvedOptions): void {
  if (options.runtimes.some((runtime) => canRead(runtime, options.measure))) return;
  throw new ConfigError(
    `measure holds only ${quotedList(options.measure, "and")}, and no runtime in runtimes (${options.runtimes.join(", ")}) has a heap reading: add ${quotedList(HEAP_READING_RUNTIMES, "or")} to runtimes or "time" to measure`,
  );
}

/**
 * Runs a benchmark run: resolves the options, selects the cases, then measures each selected case
 * on each runtime in its own child, one at a time, and each contest in repetitions of one child per
 * contender. When `measure` holds `time`, each contender first runs once in a process of its own
 * that sends back what it returned, all of them before the first measuring child starts, and a
 * contest whose contenders returned different results is not judged. A runtime that can read nothing
 * of what `measure` holds starts no child and gets no result. It never prints.
 *
 * A failed case is a result with an `error`, never a throw, and does not stop the run. A plain
 * case's result is emitted when its child ends, a failed contender's when its failing child ends,
 * and the other contenders' when their contest's last repetition ends. When the stop signal fires,
 * the running child is killed, its case and the unfinished contenders of its contest get no
 * result, and no further child starts. A contender whose check process failed is still measured, and
 * only its measuring child can fail it.
 *
 * @param input - The caller's options, the positional files, the stop signal, the result,
 *   selection, plan and dropped-children callbacks, the calls per sample to fix, the functions that
 *   look a runtime up and start a child, and those that list the CPUs, draw the seed and name the
 *   `package.json` to read the version from, the real ones by default.
 * @returns The report of the results that finished, with `interrupted` set when the stop signal
 *   ended the run.
 * @throws {@link Error} The error reading the package's `package.json`, before any child starts;
 *   what `onSelected` or `onPlanned` throws, before the first child of its phase starts; what
 *   `onResult` or `onDropped` throws, once a child has finished; or what starting a child throws.
 * @throws `ConfigError` When the options are invalid, the selection fails, or `measure` holds no
 *   `time` while no runtime in `runtimes` has a heap reading, before any measuring child starts.
 * @throws The stop signal's reason when it fires while the config file is loading.
 */
export async function run(input: RunInput): Promise<Report> {
  const startedAt = new Date().toISOString();
  const repset = await packageVersion(input.packageJson);
  const host = hostOf(input.cpus ?? realCpus);
  // A random 32-bit seed for the repetition orders unless the caller draws it.
  const seed = (input.drawSeed ?? (() => randomInt(2 ** 32)))();
  const results: Result[] = [];
  const contests: Contest[] = [];
  let contested = false;
  let debug = false;
  const reportOf = (options: ResolvedOptions, interrupted: boolean): Report => ({
    schema: 1,
    repset,
    startedAt,
    interrupted,
    options: reportOptions(input, options, contested ? seed : null),
    host,
    results: [...results],
    contests: [...contests],
  });
  const emit = (result: Result): void => {
    results.push(result);
    input.onResult?.(result, [...contests]);
  };
  const { options, interrupted } = await startEach<MeasureRequest>(
    input,
    (resolved, selected, repetition) =>
      measureRequest(resolved, selected, repetition, input.callsPerSample),
    {
      startsOn: (resolved, runtime) => canRead(runtime, resolved.measure),
      passed: (resolved, total, formed) => {
        requireReading(resolved);
        contested = formed.length > 0;
        debug = resolved.debug;
        input.onSelected?.(reportOf(resolved, false), formed);
        input.onPlanned?.(total);
      },
      dropped: input.onDropped,
      ...resultHandlers(
        emit,
        (contest) => {
          contests.push(contest);
        },
        () => debug,
      ),
    },
    seed,
  );
  return reportOf(options, interrupted);
}

/**
 * Compares what a contest's contenders returned in their once runs on one runtime.
 *
 * @param contest - The contest's selected contenders.
 * @param ranOn - The runtime and the entry they ran for.
 * @param returned - What each contender that ran returned there, by case id.
 * @returns The contest's comparison, among the contenders that ran.
 */
function onceContest(
  contest: readonly SelectedCase[],
  ranOn: Pick<OnceContest, "runtime" | "entry">,
  returned: ReadonlyMap<string, ReturnedValueResult>,
): OnceContest {
  const { resultCheck, notCompared } = comparisonOf(contest, returned);
  return {
    name: valueAt(contest, 0).name,
    ...ranOn,
    resultCheck,
    contenders: contest.flatMap(({ id, contender }) => {
      const reason = notCompared.get(id);
      return reason === undefined ? [] : [{ id, contender, notCompared: reason }];
    }),
  };
}

/**
 * Runs every selected case once per runtime, each in its own child, with no timing, one at a time
 * in selection order; a contest's contenders run once each, forming no repetitions, in a process
 * that also sends back what they returned. A failed case does not stop it.
 *
 * @param input - The caller's options, the positional files, the stop signal, the plan callback,
 *   and the functions that look a runtime up and start a child.
 * @returns Per case and runtime entry, that it ran or how it failed, and per contest and runtime
 *   entry, how the results of the contenders that ran compare, with `interrupted` set when the stop
 *   signal ended it.
 * @throws `ConfigError` When the options are invalid or the selection fails, before any once
 *   child starts.
 * @throws {@link Error} What `onPlanned` throws, before the first child of its phase starts, or
 *   what starting a child throws.
 * @throws The stop signal's reason when it fires while the config file is loading.
 */
export async function runOnce(input: OnceInput): Promise<OnceRun> {
  const results: OnceResult[] = [];
  const contests: OnceContest[] = [];
  let formed: readonly (readonly SelectedCase[])[] = [];
  // One runtime's children all end before the next one's start, so an id names one run at a time.
  const returned = new Map<string, ReturnedValueResult>();
  const { interrupted } = await startEach(
    input,
    (_options, selected) => ({ mode: "once", file: selected.path, id: selected.id }),
    {
      passed: (_options, total, contested) => {
        formed = contested;
        input.onPlanned?.(total);
      },
      startContender: async (runtime, { path, id }, options) => {
        const outcome = await input.startReturnedValue(runtime, { file: path, id }, options);
        if (outcome.status === "ok") returned.set(id, outcome.result);
        else returned.delete(id);
        return outcome;
      },
      finished: ({ runtime, entry, selected, outcome }) => {
        const ranOn = { runtime: runtime.runtime, entry };
        const ran: OnceRan = { id: selected.id, ...ranOn };
        if (outcome.status === "ok") {
          results.push({ ...ran, status: "ok" });
        } else {
          const { phase, message, teardownError } = outcome.error;
          results.push({ ...ran, status: "failed", error: { phase, message, teardownError } });
        }
        const ended = formed.find((contest) => contest.at(-1) === selected);
        if (ended !== undefined) contests.push(onceContest(ended, ranOn, returned));
      },
    },
  );
  return { interrupted, results, contests };
}
