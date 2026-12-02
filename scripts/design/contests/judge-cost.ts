/**
 * Times judging one pair, which backs contests record 4: for each repetition count, repset's exact
 * signed-rank p and its exact interval at a two-contender contest's level, `1 − ALPHA`, over one
 * draw of log ratios, timed over several runs, and prints the median seconds per count.
 *
 *   node --import tsx scripts/design/contests/judge-cost.ts [--repetitions <n>,...] [--runs <k>]
 *
 * `--repetitions` lists the counts (default 200,800); `--runs` sets how many runs each count's
 * median takes (default 5). The log ratios are fresh random draws on each start: the judging's cost
 * depends on their number, not their values.
 *
 * It exits 0 once printed, and 2 on bad arguments or when judging throws, naming the count.
 */
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";

import { signedRankInterval, signedRankP } from "../../../src/judge.js";
import { medianOf } from "../../../src/run.js";
import { ALPHA } from "../../../src/schedule.js";
import { thrownMessage } from "../../../src/utils.js";

const USAGE = "usage: judge-cost.ts [--repetitions <n>,...] [--runs <k>]";

/** The interval's level in a contest of two contenders, whose family holds one pair. */
const LEVEL = 1 - ALPHA;

interface CostOptions {
  readonly repetitions: readonly number[];
  readonly runs: number;
}

/**
 * Reads a count of 1 or more.
 *
 * @param option - The option the value belongs to, which the error names.
 * @param text - The value.
 * @returns The count.
 * @throws Error naming `option` when `text` is not decimal digits naming a safe integer of 1 or
 *   more.
 */
function countOf(option: string, text: string): number {
  const count = /^\d+$/u.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new Error(`${option} takes counts of 1 or more, got ${text}`);
  }
  return count;
}

/**
 * Reads the repetition counts and the runs per count the arguments ask for.
 *
 * @param args - The command's arguments.
 * @returns The options.
 * @throws TypeError From `parseArgs` on an unknown option, a positional argument, or an option
 *   without its value.
 * @throws Error naming the option when a value is not a count of 1 or more.
 */
function parseOptions(args: readonly string[]): CostOptions {
  const { values } = parseArgs({
    args: [...args],
    options: {
      repetitions: { type: "string", default: "200,800" },
      runs: { type: "string", default: "5" },
    },
    strict: true,
    allowPositionals: false,
  });
  return {
    repetitions: values.repetitions.split(",").map((text) => countOf("--repetitions", text)),
    runs: countOf("--runs", values.runs),
  };
}

/** `count` random log ratios of a few percent, most of them positive. */
function drawRatios(count: number): number[] {
  return Array.from({ length: count }, () => (Math.random() - 0.4) * 0.1);
}

/**
 * Times judging one pair of `repetitions` log ratios `runs` times.
 *
 * @param repetitions - The pair's number of repetitions.
 * @param runs - How many times the judging is timed.
 * @returns The median of the runs, in seconds.
 * @throws RangeError From `signedRankInterval` when `repetitions` are too few for an interval at
 *   the level.
 */
function medianSeconds(repetitions: number, runs: number): number {
  const ratios = drawRatios(repetitions);
  const seconds: number[] = [];
  for (let run = 0; run < runs; run++) {
    const start = performance.now();
    signedRankP(ratios);
    signedRankInterval(ratios, LEVEL);
    seconds.push((performance.now() - start) / 1000);
  }
  return medianOf(seconds);
}

/**
 * Times every repetition count, in the order given.
 *
 * @param options - The counts and the runs per count.
 * @returns The record's table.
 * @throws Error naming the count whose judging threw.
 */
function tableLines(options: CostOptions): string[] {
  const lines = [
    `# contests record 4: judging one pair at level ${String(LEVEL)}, ` +
      `median of ${String(options.runs)} runs`,
    "repetitions  median s per pair",
  ];
  for (const repetitions of options.repetitions) {
    let seconds: number;
    try {
      seconds = medianSeconds(repetitions, options.runs);
    } catch (error) {
      throw new Error(`judging ${String(repetitions)} repetitions: ${thrownMessage(error)}`, {
        cause: error,
      });
    }
    lines.push(`${String(repetitions).padStart(11)}  ${seconds.toFixed(4).padStart(17)}`);
  }
  return lines;
}

/**
 * Runs the timing the arguments ask for (see the module comment).
 *
 * @param args - The command's arguments.
 * @returns 0 once printed; 2 on bad arguments or when judging throws, each named on stderr.
 */
function main(args: readonly string[]): 0 | 2 {
  let options: CostOptions;
  try {
    options = parseOptions(args);
  } catch (error) {
    console.error(`judge-cost.ts: ${thrownMessage(error)}\n${USAGE}`);
    return 2;
  }
  let lines: string[];
  try {
    lines = tableLines(options);
  } catch (error) {
    console.error(`judge-cost.ts: ${thrownMessage(error)}`);
    return 2;
  }
  for (const line of lines) console.log(line);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
