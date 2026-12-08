/**
 * Times judging one pair, which backs contests record 4: for each repetition count, repset's exact
 * signed-rank p and its exact interval at a two-contender contest's level, `1 − ALPHA`, over one
 * seeded draw of log ratios, timed in rounds, and prints the median seconds per count.
 *
 *   node --import tsx scripts/design/contests/judge-cost.ts [--repetitions <n>,...] [--rounds <n>]
 *     [--runs <k>] [--seed <n>] [--wait-quiet [--allow-loaded]] [--out <dir> [--resume]]
 *     [--table <name>]
 *   node --import tsx scripts/design/contests/judge-cost.ts --from <dir> [--table <name>]
 *
 * `--repetitions` lists different counts (default 200,800); `--rounds` sets how many accepted
 * rounds the timing holds (default 5); `--runs` sets how many times each round times each count
 * (default 1). `--seed` (default 7) fixes the draw: one draw of log ratios per count, each ratio
 * taken from a SHA-256 of the seed, the count and its place, so two starts with one seed judge the
 * same ratios. The judging's cost depends on their number, not their values.
 *
 * Rounds follow the rules of `count.ts`'s rounds: `--wait-quiet`, `--allow-loaded` and `--resume`
 * act on each round as they do there, a round rejected for its end load runs again, and one
 * rejected on its third try is lost and a further round takes its place.
 *
 * The header, kept as `header.txt` in `--out` and printed before the tables, is the one `count.ts`
 * keeps, with the seed. The tables, in order:
 *
 * - `timings`: for each count, ascending, the timings kept and their median in seconds.
 * - `rejected`: each try rejected for its end load, and each round lost, with each try's start and
 *   end load; printed only when a round was rejected.
 *
 * `--table` prints one of them alone, without the header. `--out` keeps each round's timings of a
 * count as `round-NN-repetitions-R.json`; `--from` prints the same header and tables from such a
 * directory without timing.
 *
 * It exits 0 once printed, and 2 on bad arguments, a directory it may not use, an unreadable kept
 * timing or header, a wait that ran out, tries spent short of the rounds asked, or when judging
 * throws, naming it.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import { signedRankInterval, signedRankP } from "../../../src/judge.js";
import { medianOf } from "../../../src/run.js";
import { ALPHA } from "../../../src/schedule.js";
import { property, thrownMessage } from "../../../src/utils.js";
import { CONSOLE_OUTPUT, countOption } from "./command.js";
import { rejectedTable, triesOf } from "./count-tables.js";
import {
  type RoundScript,
  roundFile,
  roundsIn,
  runRounds,
  type RoundsInput,
  valuesIn,
} from "./round-series.js";

const PROGRAM = "judge-cost.ts";

const USAGE = [
  `usage: ${PROGRAM} [--repetitions <n>,...] [--rounds <n>] [--runs <k>] [--seed <n>]`,
  "         [--wait-quiet [--allow-loaded]] [--out <dir> [--resume]] [--table <name>]",
  `       ${PROGRAM} --from <dir> [--table <name>]`,
].join("\n");

/** The interval's level in a contest of two contenders, whose family holds one pair. */
const LEVEL = 1 - ALPHA;

const TABLES = ["timings", "rejected"] as const;

type TableName = (typeof TABLES)[number];

/** A kept timing's file name (see `roundFile`): its round, then its repetition count. */
const TIMING_FILE = /^round-(\d+)-repetitions-(\d+)\.json$/u;

const REPETITIONS_LABEL = "repetitions";
const TIMINGS_LABEL = "timings";
const MEDIAN_LABEL = "median s per pair";

/**
 * Times judging one pair of log ratios once.
 *
 * @param ratios - The pair's log ratios, one per repetition.
 * @returns The seconds the judging took.
 * @throws RangeError When the ratios are too few for an interval at the level.
 */
type TimeJudging = (ratios: readonly number[]) => number;

/** What {@link runJudgeCost} times and where it prints. */
interface CostInput extends RoundsInput {
  readonly timeJudging: TimeJudging;
}

interface Measurement {
  /** In the order given, each different. */
  readonly repetitions: readonly number[];
  readonly runs: number;
  readonly seed: number;
  /** One draw of log ratios per count, in the order of `repetitions`. */
  readonly ratios: readonly (readonly number[])[];
}

function timingFile(round: number, repetitions: number): string {
  return roundFile(round, "repetitions", repetitions);
}

/** The values a 32-bit digest prefix takes, which scale it to a uniform draw in [0, 1). */
const UINT32_VALUES = 2 ** 32;

/** The uniform draw that gives a log ratio of 0; the draws above it, 60 %, give positive ones. */
const ZERO_RATIO_DRAW = 0.4;

/** The width of the log ratios' range: a few percent. */
const RATIO_RANGE = 0.1;

const MS_PER_SECOND = 1000;

/**
 * Draws `count` log ratios of a few percent, most of them positive, from `seed`: each the same
 * for the same seed, count and place, whatever the other counts drawn.
 *
 * @param seed - The seed.
 * @param count - How many ratios to draw.
 * @returns The ratios.
 */
function drawnRatios(seed: number, count: number): number[] {
  return Array.from({ length: count }, (_, place) => {
    const digest = createHash("sha256").update(`${String(seed)}:${String(count)}:${String(place)}`);
    const uniform = digest.digest().readUInt32BE(0) / UINT32_VALUES;
    return (uniform - ZERO_RATIO_DRAW) * RATIO_RANGE;
  });
}

/**
 * Reads the timing to measure from its options, each at its default when absent.
 *
 * @param valueOf - The value of each option, `undefined` when absent.
 * @returns The timing, its ratios drawn.
 * @throws Error naming the option when `--repetitions` does not hold different whole numbers of 1
 *   or more, `--runs` is not one, or `--seed` is not a whole number.
 */
function measurementOf(valueOf: (option: string) => string | undefined): Measurement {
  const repetitionsText = valueOf("repetitions") ?? "200,800";
  const repetitions = repetitionsText.split(",").map((text) => countOption("--repetitions", text));
  if (new Set(repetitions).size !== repetitions.length) {
    throw new Error(`--repetitions needs different counts, got ${repetitionsText}`);
  }
  const runs = countOption("--runs", valueOf("runs") ?? "1");
  const seed = countOption("--seed", valueOf("seed") ?? "7", 0);
  return {
    repetitions,
    runs,
    seed,
    ratios: repetitions.map((count) => drawnRatios(seed, count)),
  };
}

/**
 * Times judging one pair with repset's exact signed-rank p and interval.
 *
 * @param ratios - The pair's log ratios, one per repetition.
 * @returns The seconds the judging took.
 * @throws RangeError From `signedRankInterval` when the ratios are too few for an interval at the
 *   level.
 */
function judgingSeconds(ratios: readonly number[]): number {
  const start = performance.now();
  signedRankP(ratios);
  signedRankInterval(ratios, LEVEL);
  return (performance.now() - start) / MS_PER_SECOND;
}

/**
 * Runs one try of a round: times each count's judging `runs` times, in the order given, and keeps
 * each count's timings in `dir`.
 *
 * @param measurement - The timing and its ratios.
 * @param dir - The directory that keeps the timings.
 * @param round - The round.
 * @param timeJudging - Times one judging.
 * @throws Error naming the round and count whose judging threw.
 * @throws The filesystem error from writing a timing.
 */
function measureRound(
  measurement: Measurement,
  dir: string,
  round: number,
  timeJudging: TimeJudging,
): void {
  for (const [at, count] of measurement.repetitions.entries()) {
    const ratios = measurement.ratios[at] ?? [];
    let seconds: number[];
    try {
      seconds = Array.from({ length: measurement.runs }, () => timeJudging(ratios));
    } catch (error) {
      throw new Error(
        `round ${String(round)}, judging ${String(count)} repetitions: ${thrownMessage(error)}`,
        { cause: error },
      );
    }
    const kept = { repetitions: count, seconds };
    writeFileSync(join(dir, timingFile(round, count)), `${JSON.stringify(kept)}\n`);
  }
}

/**
 * Reads one kept timing.
 *
 * @param path - The file `--out` kept it in.
 * @param repetitions - The count its name gives.
 * @returns Its seconds, one per run.
 * @throws Error naming `path` when it cannot be read, is not JSON, or does not hold `repetitions`
 *   and one or more seconds.
 */
function keptSeconds(path: string, repetitions: number): number[] {
  let kept: unknown;
  try {
    kept = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${path}: not a kept timing: ${thrownMessage(error)}`, { cause: error });
  }
  const listed = property(kept, "seconds");
  const values: readonly unknown[] = Array.isArray(listed) ? listed : [];
  const seconds = values.filter(
    (value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0,
  );
  if (property(kept, "repetitions") !== repetitions || seconds.length === 0) {
    throw new Error(`${path}: not a timing of ${String(repetitions)} repetitions with its seconds`);
  }
  if (seconds.length !== values.length) throw new Error(`${path}: a timing is not seconds`);
  return seconds;
}

/**
 * Prints the timings table of what `dir` keeps.
 *
 * @param dir - The directory `--out` kept the timings in.
 * @param rounds - The rounds it keeps, ascending.
 * @returns The lines.
 * @throws Error naming `dir` when it holds no timing, or the timing that is missing or unreadable
 *   (see {@link keptSeconds}).
 * @throws The filesystem error from listing `dir`.
 */
function timingsTable(dir: string, rounds: readonly number[]): string[] {
  const counts = valuesIn(dir, TIMING_FILE).toSorted((left, right) => left - right);
  if (counts.length === 0) throw new Error(`${dir} holds no kept timing`);
  const rows = counts.map((count) => {
    const seconds = rounds.flatMap((round) =>
      keptSeconds(join(dir, timingFile(round, count)), count),
    );
    return [
      String(count).padStart(REPETITIONS_LABEL.length),
      String(seconds.length).padStart(TIMINGS_LABEL.length),
      medianOf(seconds).toFixed(4).padStart(MEDIAN_LABEL.length),
    ].join("  ");
  });
  return [
    `# contests record 4: judging one pair at level ${String(LEVEL)}, ` +
      `median of every timing over ${String(rounds.length)} rounds`,
    `${REPETITIONS_LABEL}  ${TIMINGS_LABEL}  ${MEDIAN_LABEL}`,
    ...rows,
  ];
}

/**
 * Prints each table of what `dir` keeps.
 *
 * @param dir - The directory `--out` kept the timings in.
 * @param header - The header kept in `dir`.
 * @returns Each table's printer by name; one prints no line when it has none.
 * @throws The filesystem error from listing `dir`.
 */
function tablesOf(dir: string, header: string): Record<TableName, () => string[]> {
  const rounds = roundsIn(dir, TIMING_FILE);
  return {
    timings: () => timingsTable(dir, rounds),
    rejected: () => rejectedTable(new Set(rounds), triesOf(header)),
  };
}

/**
 * The timing as a measuring script of rounds.
 *
 * @param timeJudging - Times one judging.
 * @returns The script.
 */
function costScript(timeJudging: TimeJudging): RoundScript<Measurement, TableName> {
  return {
    program: PROGRAM,
    usage: USAGE,
    defaultRounds: "5",
    options: ["repetitions", "runs", "seed"],
    measurementOf,
    tables: TABLES,
    filesOf: (measurement, round) =>
      measurement.repetitions.map((count) => timingFile(round, count)),
    filePattern: TIMING_FILE,
    headerLines: ({ seed }) => [
      `# seed ${String(seed)}: one draw of log ratios per repetition count, ` +
        `judged at level ${String(LEVEL)}`,
    ],
    measure: (measurement, dir, round) => {
      measureRound(measurement, dir, round, timeJudging);
    },
    tablesOf,
  };
}

/**
 * Runs the timing the arguments ask for, or reads a kept one, and prints its tables (see the
 * module comment).
 *
 * @param args - The command's arguments.
 * @param input - Times each judging, reads the load, names the repository, and where the lines,
 *   the progress and the error go.
 * @returns 0 once printed; 2 on bad arguments, a directory it may not use, an unreadable kept
 *   timing or header, a wait that ran out, tries spent short of the rounds asked or a judging that
 *   threw, each named on the error output, after the usage line when the arguments are not valid.
 * @throws The filesystem error from creating the temporary directory or removing it.
 */
export function runJudgeCost(args: readonly string[], input: CostInput): Promise<0 | 2> {
  return runRounds(costScript(input.timeJudging), args, input);
}

if (import.meta.main) {
  process.exitCode = await runJudgeCost(process.argv.slice(2), {
    timeJudging: judgingSeconds,
    output: CONSOLE_OUTPUT,
    progress: CONSOLE_OUTPUT.error,
  });
}
