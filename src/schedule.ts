/**
 * Starting a run's children: the selection, the processes that check what the contenders of each
 * contest return, then one child per case and runtime, and a contest's contenders in repetitions of
 * one child each, in a seeded random order per repetition.
 */
import type { ChildError, ChildRequest } from "./child-protocol.js";
import type { FoundRuntime, Outcome, StartOptions } from "./children.js";
import { fewestRepetitions } from "./judge.js";
import type { Runtime, RuntimeEntry } from "./measure/runtime.js";
import { type OptionsInput, resolveOptions, type ResolvedOptions } from "./options.js";
import type { ReturnedValueResult } from "./returned-value.js";
import { type ChildFunctions, type SelectedCase, selectCases, startOptions } from "./select.js";
import { pairsOf, valueAt } from "./utils.js";

export interface OnceInput extends OptionsInput, ChildFunctions {
  /** Paths or globs of benchmark files, relative to `cwd`; when there are some, they replace `include`. */
  readonly files?: readonly string[] | undefined;
  /**
   * Kills the running child and starts no further one when it fires. While the config file is
   * loading there is no child to kill: the run gives the load up and throws the signal's reason.
   */
  readonly signal?: AbortSignal | undefined;
  /**
   * Receives the number of children each phase will start, before that phase's first child starts:
   * the benchmark files to list, then one child per case and runtime to measure or run once, and
   * one per contender in each repetition of a contest. A run that times its contests also counts
   * one process per contender and runtime that checks its result. A runtime that can read nothing
   * of what `measure` holds starts neither, so it adds none to the number.
   */
  readonly onPlanned?: ((total: number) => void) | undefined;
  /**
   * Receives a case's failure, before the next child starts, when the `debug` option is on: the
   * error its child gave, stack included, and the tail of the child's output.
   */
  readonly onDebugFailure?:
    | ((failure: { readonly error: ChildError; readonly output: string }) => void)
    | undefined;
}

/** How a child asked for `M` ended when the caller did not stop it. */
type Finished<M extends ChildRequest["mode"]> = Exclude<Outcome<M>, { status: "stopped" }>;

/**
 * One child's outcome, with its case, its group, its runtime and the entry of `runtimes` it ran
 * for, and when it ran within its group: its repetition and its order in it, both from 1 in a
 * contest and `null` for a plain case.
 */
interface Step<M extends ChildRequest["mode"]> {
  readonly runtime: FoundRuntime;
  readonly entry: RuntimeEntry;
  readonly selected: SelectedCase;
  readonly group: readonly SelectedCase[];
  readonly outcome: Finished<M>;
  readonly repetition: number | null;
  readonly orderInRepetition: number | null;
}

/** What the check process of each contender on one runtime answered, by case id. */
type CheckAnswers = ReadonlyMap<string, ReturnedValueResult>;

/** Which runtimes start children, and what those children's outcomes are passed to. */
export interface StartHandlers<M extends ChildRequest["mode"]> {
  /** Whether the cases start their children on `runtime`; they do on every runtime when absent. */
  readonly startsOn?: ((options: ResolvedOptions, runtime: Runtime) => boolean) | undefined;
  /**
   * Called once the selection passed, before the first child of a case starts, with the number of
   * children the cases will start on the runtimes `startsOn` accepts, checks and repetitions
   * included, and the cases of each contest that formed, the same on every runtime.
   */
  readonly passed: (
    options: ResolvedOptions,
    total: number,
    contests: readonly (readonly SelectedCase[])[],
  ) => void;
  /**
   * Starts the process that runs a contender of a contest, in place of the child its request asks
   * for; absent, every case starts that child.
   */
  readonly startContender?:
    | ((
        runtime: FoundRuntime,
        contender: SelectedCase,
        options: StartOptions,
      ) => Promise<Outcome<M>>)
    | undefined;
  /** Receives each child's outcome before the next child starts. */
  readonly finished: (step: Step<M>) => void;
  /** Receives the number of planned children a failed case will no longer start, when there are some. */
  readonly dropped?: ((count: number) => void) | undefined;
  /**
   * Called when a group's last repetition ended on a runtime, with the entry of `runtimes` it ran
   * for and what the runtime's check processes answered, before the next child starts.
   */
  readonly ended?:
    | ((
        runtime: FoundRuntime,
        entry: RuntimeEntry,
        group: readonly SelectedCase[],
        returned: CheckAnswers,
      ) => void)
    | undefined;
}

/** A runtime children start on, with the entry of `runtimes` its lookup found it for. */
interface RuntimeForEntry {
  readonly found: FoundRuntime;
  readonly entry: RuntimeEntry;
}

/**
 * Builds the request of one case's child from the resolved options and the repetition the child
 * runs in: from 1 in a contest, `null` for a plain case.
 */
type RequestOf<R extends ChildRequest> = (
  options: ResolvedOptions,
  selected: SelectedCase,
  repetition: number | null,
) => R;

/** What starting the children of one group takes, shared by every group of a run. */
interface GroupStart<M extends ChildRequest["mode"]> {
  readonly options: ResolvedOptions;
  readonly handlers: StartHandlers<M>;
  /** Starts the child of one case in one repetition, `null` for a plain case. */
  readonly startCase: (
    runtime: FoundRuntime,
    selected: SelectedCase,
    repetition: number | null,
  ) => Promise<Outcome<M>>;
  readonly signal: AbortSignal | undefined;
  /** Draws the numbers that order each repetition of a contest. */
  readonly random: () => number;
  readonly onDebugFailure: OnceInput["onDebugFailure"];
}

// ---------------------------------------------------------------------------
// Seeded ordering
// ---------------------------------------------------------------------------

/** Mulberry32: numbers uniform in [0, 1), the same sequence for the same 32-bit `seed`. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** A uniformly random permutation of `items`, by Fisher–Yates over `random`. */
function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const order = [...items];
  for (let index = order.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [order[index], order[other]] = [valueAt(order, other), valueAt(order, index)];
  }
  return order;
}

// ---------------------------------------------------------------------------
// Contest planning
// ---------------------------------------------------------------------------

/**
 * Groups the selected cases into what runs in turn: each plain case alone, and the selected
 * contenders of one benchmark together, at the place of the first of them.
 *
 * @param cases - The selected cases, in selection order.
 * @returns The groups, in the order they run; a group of two or more contenders is a contest.
 */
function groupsOf(cases: readonly SelectedCase[]): SelectedCase[][] {
  const groups = Map.groupBy(cases, (selected) =>
    selected.contender === null ? selected : contestKey(selected),
  );
  return [...groups.values()];
}

/**
 * The key the contenders of one contest share: their benchmark's file and name. Planning groups the
 * selected contenders by it, and the table groups a stopped contest's results by it.
 *
 * @param contender - The case, selected or reported, whose `file` is the benchmark file as shown.
 * @returns The same string for every contender of one benchmark, a different one for any other.
 */
export function contestKey({
  file,
  name,
}: {
  readonly file: string;
  readonly name: string;
}): string {
  return JSON.stringify([file, name]);
}

/** Whether `group` holds two or more cases, which makes it a contest. */
export function isContest(group: readonly SelectedCase[]): boolean {
  return group.length > 1;
}

/**
 * Counts the repetitions a group runs.
 *
 * @param size - The number of cases in the group.
 * @param options - The resolved options, whose `measure` and `contestRepetitionCount` it reads.
 * @returns 1 for a lone case, and for a contest when `measure` holds no `time`, since repetitions
 *   only order timings and memory is read once; otherwise `contestRepetitionCount`, or when unset
 *   one more than {@link fewestRepetitions}: the smallest `n` with `4 / 2ⁿ ≤ ALPHA / pairs`, at
 *   which a pair can pass Holm's strictest step with one repetition dissenting.
 */
export function repetitionsOf(
  size: number,
  options: Pick<ResolvedOptions, "measure" | "contestRepetitionCount">,
): number {
  const { contestRepetitionCount } = options;
  if (size < 2 || !options.measure.includes("time")) return 1;
  return contestRepetitionCount ?? fewestRepetitions(pairsOf(size)) + 1;
}

// ---------------------------------------------------------------------------
// Starting children
// ---------------------------------------------------------------------------

/**
 * Starts the check process of each contender on one runtime, one at a time.
 *
 * @param startReturnedValue - Starts a check process.
 * @param runtime - The runtime the processes run on.
 * @param contenders - The contenders to check.
 * @param childOptions - The options each process starts with.
 * @returns What each answered, a failure included, or `undefined` when the stop signal ended the
 *   check: before a process, or by stopping the running one.
 * @throws {@link Error} What starting a process throws.
 */
async function startChecks(
  startReturnedValue: OnceInput["startReturnedValue"],
  runtime: FoundRuntime,
  contenders: readonly SelectedCase[],
  childOptions: StartOptions,
): Promise<CheckAnswers | undefined> {
  const answers = new Map<string, ReturnedValueResult>();
  for (const { path, id } of contenders) {
    if (childOptions.signal?.aborted === true) return undefined;
    const outcome = await startReturnedValue(runtime, { file: path, id }, childOptions);
    if (outcome.status === "stopped") return undefined;
    answers.set(id, outcome.status === "ok" ? outcome.result : outcome);
  }
  return answers;
}

/** One repetition of a group: its cases in the order they start. */
interface Repetition {
  /** Every case of the group, in selection order, failed ones included. */
  readonly group: readonly SelectedCase[];
  readonly order: readonly SelectedCase[];
  /** From 1. */
  readonly number: number;
  /** The repetitions still to come after this one. */
  readonly remaining: number;
}

/**
 * Starts one child per case of a repetition, back to back, in its order.
 *
 * @param start - What starting a child takes.
 * @param runtime - The runtime the children run on, with its entry.
 * @param repetition - The repetition to start.
 * @returns The cases whose child failed, or `undefined` when the stop signal ended the repetition.
 * @throws {@link Error} What `finished`, `dropped` or `onDebugFailure` throws, or what starting a
 *   child throws.
 */
async function startRepetition<M extends ChildRequest["mode"]>(
  start: GroupStart<M>,
  { found, entry }: RuntimeForEntry,
  repetition: Repetition,
): Promise<SelectedCase[] | undefined> {
  const { options, handlers, startCase, signal, onDebugFailure } = start;
  const { group, number, remaining } = repetition;
  const contest = isContest(group);
  const inRepetition = contest ? number : null;
  const failed: SelectedCase[] = [];
  for (const [index, selected] of repetition.order.entries()) {
    if (signal?.aborted === true) return undefined;
    const outcome = await startCase(found, selected, inRepetition);
    if (outcome.status === "stopped") return undefined;
    handlers.finished({
      runtime: found,
      entry,
      selected,
      group,
      outcome,
      repetition: inRepetition,
      orderInRepetition: contest ? index + 1 : null,
    });
    if (outcome.status !== "failed") continue;
    if (options.debug) onDebugFailure?.(outcome);
    failed.push(selected);
    if (remaining > 0) handlers.dropped?.(remaining);
  }
  return failed;
}

/**
 * Starts the children of one group on one runtime: each repetition in a fresh random order for a
 * contest, one child per case still running, back to back. A case whose child fails runs in no
 * later repetition.
 *
 * @param start - What starting a child takes.
 * @param target - The runtime the children run on, with its entry.
 * @param group - The group's cases, in selection order.
 * @returns Whether the stop signal ended the group: before a child, or by stopping the running one.
 * @throws {@link Error} What `finished`, `dropped` or `onDebugFailure` throws, or what starting a
 *   child throws.
 */
async function startGroup<M extends ChildRequest["mode"]>(
  start: GroupStart<M>,
  target: RuntimeForEntry,
  group: readonly SelectedCase[],
): Promise<boolean> {
  const count = repetitionsOf(group.length, start.options);
  let running = group;
  for (let number = 1; number <= count; number += 1) {
    const order = isContest(group) ? shuffled(running, start.random) : running;
    const repetition = { group, order, number, remaining: count - number };
    const failed = await startRepetition(start, target, repetition);
    if (failed === undefined) return true;
    running = running.filter((selected) => !failed.includes(selected));
  }
  return false;
}

/**
 * Resolves the caller's options, selects the cases, then starts their children one at a time,
 * runtime by runtime in the selection's order, cases in selection order. With a seed, the selected
 * contenders of one benchmark run together, all the repetitions of their contest at the place of
 * its first contender; without one, every case runs once. A runtime `handlers.startsOn` refuses is
 * still looked up, and lists the files when it comes first, but starts no case's child.
 *
 * With a seed and a `measure` that holds `time`, one process per contender and runtime first sends
 * back what the contender returned. All of them have exited before the first case's child starts, so
 * none runs beside a measurement, and none draws from the seed's sequence.
 *
 * @param input - The caller's options, the positional files, the stop signal, the plan callback
 *   and the child functions.
 * @param request - The request of one case's child, from the resolved options and its repetition.
 * @param handlers - Which runtimes start the cases' children, and what the selection and each
 *   child's outcome are passed to.
 * @param seed - The seed of the repetition orders, or `undefined` to run no repetition.
 * @returns The resolved options, and whether the stop signal ended the run before every child ran:
 *   during listing, before the next child, or by stopping the running one.
 * @throws `ConfigError` When the options are invalid or the selection fails, before any child
 *   but the listing children starts.
 * @throws {@link Error} What the plan callback or a handler throws, or what starting a child
 *   throws.
 * @throws The stop signal's reason when it fires while the config file is loading.
 */
export async function startEach<R extends ChildRequest>(
  input: OnceInput,
  request: RequestOf<R>,
  handlers: StartHandlers<R["mode"]>,
  seed?: number,
): Promise<{ options: ResolvedOptions; interrupted: boolean }> {
  const { signal } = input;
  const options = await resolveOptions(input, signal);
  const selection = await selectCases({ ...input, options, files: input.files ?? [] });
  if (selection.status === "stopped") return { options, interrupted: true };
  // The selection finds one runtime per entry of `options.runtimes`, in its order.
  const runtimes = selection.runtimes
    .map((found, index) => ({ found, entry: valueAt(options.runtimes, index) }))
    .filter(({ found }) => handlers.startsOn?.(options, found.runtime) ?? true);
  const grouped = groupsOf(selection.cases);
  const contests = grouped.filter(isContest);
  const groups = seed === undefined ? selection.cases.map((selected) => [selected]) : grouped;
  const childrenPerRuntime = groups.reduce(
    (total, group) => total + group.length * repetitionsOf(group.length, options),
    0,
  );
  const checked = seed !== undefined && options.measure.includes("time") ? contests.flat() : [];
  handlers.passed(options, runtimes.length * (checked.length + childrenPerRuntime), contests);
  const childOptions = startOptions(options, signal);
  const targets: { target: RuntimeForEntry; returned: CheckAnswers }[] = [];
  for (const target of runtimes) {
    const { startReturnedValue } = input;
    const returned = await startChecks(startReturnedValue, target.found, checked, childOptions);
    if (returned === undefined) return { options, interrupted: true };
    targets.push({ target, returned });
  }
  const contenders = new Set(contests.flat());
  const start: GroupStart<R["mode"]> = {
    options,
    handlers,
    startCase: async (runtime, selected, repetition) =>
      handlers.startContender !== undefined && contenders.has(selected)
        ? handlers.startContender(runtime, selected, childOptions)
        : input.startChild(runtime, request(options, selected, repetition), childOptions),
    signal,
    random: seeded(seed ?? 0),
    onDebugFailure: input.onDebugFailure,
  };
  for (const { target, returned } of targets) {
    for (const group of groups) {
      if (await startGroup(start, target, group)) return { options, interrupted: true };
      handlers.ended?.(target.found, target.entry, group, returned);
    }
  }
  return { options, interrupted: false };
}
