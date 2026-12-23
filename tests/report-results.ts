import type { ChildPhase } from "../src/child-protocol.js";
import type { StrictOmit } from "../src/cli/command-line.js";
import { formatTable } from "../src/cli/table.js";
import type {
  CaseMeasurement,
  Contest,
  ContestContender,
  ContestPair,
  FailedResult,
  HeadlineMemory,
  HeadlineTime,
  MeasuredResult,
  Report,
  Result,
  ResultError,
} from "../src/report.js";
import { measured as measuredChild, memoryOf, runtimeOf } from "./fake-children.js";

export type Runtime = Result["runtime"]["name"];
type Measurement = MeasuredResult["measurements"][number];
export type Stats = NonNullable<Measurement["time"]>["stats"];
type UnreadMeasurement = Extract<FailedResult["measurements"][number], { time: null }>;
type ResultBase = StrictOmit<
  Result,
  "status" | "error" | "time" | "memory" | "retained" | "measurements"
>;

const FAKE_CHILD_SAMPLING = measuredChild(0).time.sampling;

/**
 * `nsPerCall`'s default resolution: it must equal the fake child's step, so a headline built here
 * matches one the run builds from fake measurements.
 */
const FAKE_CHILD_STEP = FAKE_CHILD_SAMPLING.timerResolutionNs / FAKE_CHILD_SAMPLING.callsPerSample;

/** The headline time of `median` ns per call and `resolution`, a fake child's step unless given. */
export function nsPerCall(median: number, resolution = FAKE_CHILD_STEP): HeadlineTime {
  return { unit: "ns/call", median, resolution };
}

/** The headline memory of `median` bytes per call, `null` when no clean pair was kept. */
export function bytesPerCall(median: number | null): HeadlineMemory {
  return { unit: "B/call", median };
}

/** The statistics of a case whose every time is `median`, measured over 64 samples. */
export function flatStats(median: number): Stats {
  return {
    min: median,
    p25: median,
    median,
    p75: median,
    p99: median,
    max: median,
    mean: median,
    sampleCount: 64,
  };
}

/** The one measurement of a measured plain case, timed with `stats` (none when null) and reading `memory`. */
function measurement(stats: Stats | null, memory: HeadlineMemory | null): Measurement {
  return {
    repetition: null,
    orderInRepetition: null,
    time: stats === null ? null : { ...measuredChild(stats.median).time, stats, gc: null },
    memory: memory === null ? null : memoryOf(memory.median),
    retained: null,
  };
}

/** A measurement at `repetition` and `order` that read nothing. */
function unread(repetition: number | null, order: number | null): UnreadMeasurement {
  return { repetition, orderInRepetition: order, time: null, memory: null, retained: null };
}

/** What every result of case `id` on `runtime` holds, measured or failed. */
function resultBase(id: string, runtime: Runtime): ResultBase {
  return {
    id,
    name: id,
    contender: null,
    params: {},
    file: "fruit.bench.ts",
    runtime: runtimeOf(runtime),
    setupPerCall: false,
  };
}

/** A result of case `id` measured on `runtime` with `stats` (no time when null) and the memory reading `memory`. */
export function measured(
  id: string,
  runtime: Runtime,
  stats: Stats | null,
  memory: HeadlineMemory | null = null,
): MeasuredResult {
  return {
    ...resultBase(id, runtime),
    status: "ok",
    error: null,
    time: stats === null ? null : nsPerCall(stats.median),
    memory,
    retained: null,
    measurements: [measurement(stats, memory)],
  };
}

/** A result of case `id` on Node that failed in `phase` with `message`, its cleanup teardown `teardownError`. */
export function failed(
  id: string,
  phase: ChildPhase,
  message: string,
  teardownError: ResultError["teardownError"] = null,
): FailedResult {
  return {
    ...resultBase(id, "node"),
    status: "failed",
    error: { phase, message, stack: null, teardownError, output: "" },
    time: null,
    memory: null,
    retained: null,
    measurements: [unread(null, null)],
  };
}

/** A result of contender `key` of contest `name` with every time `median` (none when null), on Node and reading no memory unless told otherwise. */
export function contenderResult(
  name: string,
  key: string,
  median: number | null,
  { runtime = "node", memory = null }: { runtime?: Runtime; memory?: HeadlineMemory | null } = {},
): MeasuredResult {
  const stats = median === null ? null : flatStats(median);
  return { ...measured(`${name}/${key}`, runtime, stats, memory), name, contender: key };
}

/** One process of a contender: its repetition, its order in it, and its median. */
export interface Process {
  readonly repetition: number;
  readonly order: number;
  readonly median: number;
}

/** The processes of a contender that ran at `order` in every repetition, at `medians` from repetition 1. */
export function processesAt(
  order: number,
  medians: readonly [number, ...number[]],
): [Process, ...Process[]] {
  const [first, ...rest] = medians;
  return [
    { repetition: 1, order, median: first },
    ...rest.map((median, index) => ({ repetition: index + 2, order, median })),
  ];
}

/** The processes of a contender that ran first in each `[repetition, median]` entry, in the order given. */
export function processesOf(
  entries: readonly [readonly [number, number], ...(readonly [number, number])[]],
): [Process, ...Process[]] {
  const [[firstRepetition, firstMedian], ...rest] = entries;
  return [
    { repetition: firstRepetition, order: 1, median: firstMedian },
    ...rest.map(([repetition, median]) => ({ repetition, order: 1, median })),
  ];
}

/** The headline's resolution, a fake child's step unless given. */
interface ContenderOptions {
  readonly resolution?: number | undefined;
}

/** The median of `values`, the mean of the two middle values when their count is even. */
function medianOf(values: readonly number[]): number {
  const sorted = values.toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? Number.NaN;
  if (sorted.length % 2 === 1) return upper;
  const lower = sorted[middle - 1] ?? Number.NaN;
  return (lower + upper) / 2;
}

/** The measurement of `process`, timed by a fake child's timer. */
function processMeasurement({ repetition, order, median }: Process): CaseMeasurement {
  return {
    repetition,
    orderInRepetition: order,
    time: measuredChild(median).time,
    memory: null,
    retained: null,
  };
}

/** What every result of contender `key` of contest `name` on Node holds, measured or failed. */
export function contenderBase(name: string, key: string): ResultBase {
  return { ...resultBase(`${name}/${key}`, "node"), name, contender: key };
}

/** Contender `key` of contest `name` on Node, measured in `processes` in the order given, its headline the median of their medians. */
export function contenderOver(
  name: string,
  key: string,
  processes: readonly [Process, ...Process[]],
  { resolution }: ContenderOptions = {},
): MeasuredResult {
  const [first, ...rest] = processes;
  return {
    ...contenderBase(name, key),
    status: "ok",
    error: null,
    time: nsPerCall(medianOf(processes.map(({ median }) => median)), resolution),
    memory: null,
    retained: null,
    measurements: [processMeasurement(first), ...rest.map(processMeasurement)],
  };
}

/** Contender `key` of contest `name` on Node, measured in `processes` and failed in the repetition after them. */
export function failedContender(
  name: string,
  key: string,
  processes: readonly Process[],
): FailedResult {
  return {
    ...failed(`${name}/${key}`, "fn", "kiwi"),
    name,
    contender: key,
    measurements: [
      ...processes.map((process) => processMeasurement(process)),
      unread(processes.length + 1, 1),
    ],
  };
}

/** A schema-1 report of `results` and `contests`, started at `startedAt`, run on `runtimes` with `seed`. */
export function reportOf(
  results: readonly Result[],
  {
    contests = [],
    runtimes = ["node"],
    seed = null,
    startedAt = "2026-11-30T09:00:00.000Z",
  }: {
    contests?: readonly Contest[];
    runtimes?: Report["options"]["runtimes"];
    seed?: number | null;
    startedAt?: string;
  } = {},
): Report {
  return {
    schema: 1,
    repset: "0.3.0",
    startedAt,
    interrupted: false,
    options: {
      runtimes,
      measure: ["time"],
      files: null,
      filter: null,
      minTime: 1000,
      minSampleCount: 64,
      contestRepetitionCount: null,
      debug: false,
      seed,
      timeout: 600_000,
      nodeImport: null,
      rawSamples: false,
    },
    host: { os: "darwin", arch: "arm64", cpu: "Apple M4", coreCount: 10 },
    results,
    contests,
  };
}

/** Contender `id` of a contest entry, with its median, and its ratio and rank once judged (null otherwise). */
export function contender(
  id: string,
  median: number | null,
  ratio: number | null = null,
  rank: number | null = null,
): ContestContender {
  return {
    id,
    time: median === null ? null : nsPerCall(median),
    memory: null,
    retained: null,
    ratio,
    rank,
  };
}

/** The entry of contest `name` on Node over `repetitionCount` repetitions. */
export function contest(
  name: string,
  repetitionCount: number,
  contenders: readonly ContestContender[],
  pairs: Contest["pairs"],
): Contest {
  return {
    name,
    params: {},
    runtime: runtimeOf("node"),
    repetitionCount,
    contenders,
    pairs,
  };
}

/** The verdict of contenders `a` and `b` of contest `name`: the faster's key, or the kind of tie. */
export function pair(
  name: string,
  [a, b]: readonly [string, string],
  [ratio, interval]: readonly [number, readonly [number, number]],
  verdict: { readonly faster: string } | { readonly tie: "repetitions" | "timer" },
): ContestPair {
  return {
    a: `${name}/${a}`,
    b: `${name}/${b}`,
    ratio,
    interval,
    p: 0.01,
    pAdjusted: 0.01,
    faster: "faster" in verdict ? `${name}/${verdict.faster}` : null,
    tie: "tie" in verdict ? verdict.tie : null,
  };
}

/** The entry of contest `name` judged over `repetitions` repetitions, `fast` proven faster than `slow` with a ratio of 2 within `interval`, each contender reading the memory `memories` gives it. */
export function judgedContest(
  name: string,
  repetitions: number,
  [fast, slow]: readonly [string, string],
  {
    interval = [1.9, 2.1],
    memories = [null, null],
  }: {
    interval?: readonly [number, number];
    memories?: readonly [HeadlineMemory | null, HeadlineMemory | null];
  } = {},
): Contest {
  return contest(
    name,
    repetitions,
    [
      { ...contender(`${name}/${fast}`, 100, 1, 1), memory: memories[0] },
      { ...contender(`${name}/${slow}`, 200, 2, 2), memory: memories[1] },
    ],
    [pair(name, [fast, slow], [2, interval], { faster: fast })],
  );
}

/** The results of the two contenders of `judgedContest(name, …, [fast, slow])`, each reading the memory `memories` gives it. */
export function judgedResults(
  name: string,
  [fast, slow]: readonly [string, string],
  {
    memories = [null, null],
  }: { memories?: readonly [HeadlineMemory | null, HeadlineMemory | null] } = {},
): MeasuredResult[] {
  return [
    contenderResult(name, fast, 100, { memory: memories[0] }),
    contenderResult(name, slow, 200, { memory: memories[1] }),
  ];
}

/** `entry` as it would read on Bun. */
export function onBun(entry: Contest): Contest {
  return { ...entry, runtime: runtimeOf("bun") };
}

/** `item`, a result or a contest entry, as it would read run on `runtime`. */
export function onRuntime<T extends Result | Contest>(item: T, runtime: Result["runtime"]): T {
  return { ...item, runtime };
}

/** The lines of the table of `results` and `contests`, for an uncolored run on Node timed on an Apple M4 unless `options` says, the last one empty after the closing newline. */
export function tableLines(
  results: readonly Result[],
  contests: readonly Contest[] = [],
  options: Partial<Parameters<typeof formatTable>[2]> = {},
): string[] {
  return formatTable(results, contests, {
    color: false,
    contested: new Set(),
    cpu: "Apple M4",
    measure: ["time"],
    runtimes: ["node"],
    ...options,
  }).split("\n");
}

/** The index of the first line that starts with `id` and a space, or -1 when no row does. */
export function rowIndex(lines: readonly string[], id: string): number {
  return lines.findIndex((line) => line.startsWith(`${id} `));
}

/** The trimmed cells of `line`, split on ` │ `. */
export function cellsOf(line: string | undefined): string[] {
  return (line ?? "").split(" │ ").map((cell) => cell.trim());
}
