/**
 * Measures how the calls per sample move one body's reading, which backs contests record 9: runs
 * the `setup-per-call` body of `count.bench.ts` at two counts fixed through
 * `REPSET_CALLS_PER_SAMPLE`, one process per count and pair, and prints each count's median per
 * call over the pairs, the second count's gap relative to the first, and the exact signed-rank p of
 * the per-pair log ratios.
 *
 *   node --import tsx scripts/design/contests/count.ts [--counts <a>,<b>] [--pairs <n>]
 *
 * `--counts` names the two counts (default 2,4); `--pairs` sets how many pairs of processes run
 * (default 12). Odd pairs run the first count first and even pairs the second, so a drift across
 * the series lands on both counts alike.
 *
 * Run it from the repository root, after a build: it runs `dist/cli.js` on Node, one process at a
 * time. It exits 0 once printed, and 2 on bad arguments or at the first run that fails, naming it.
 */
import { join } from "node:path";
import { parseArgs } from "node:util";

import { signedRankP } from "../../../src/judge.js";
import { medianOf } from "../../../src/run.js";
import { thrownMessage } from "../../../src/utils.js";
import { readRepsetRun } from "../../check-timing-accuracy.js";

const USAGE = "usage: count.ts [--counts <a>,<b>] [--pairs <n>]";

const BENCH_FILE = join("scripts", "design", "contests", "count.bench.ts");

interface CountComparison {
  /** Each count's median per call over the pairs, in the counts' order. */
  readonly medians: readonly [number, number];
  /** The second count's median per call over the first's, minus 1. */
  readonly gap: number;
  /** The exact two-sided signed-rank p of the per-pair log ratios, second count over first. */
  readonly p: number;
}

interface CountOptions {
  readonly counts: readonly [number, number];
  readonly pairs: number;
}

/**
 * Compares the two counts' readings over a series of pairs.
 *
 * @param pairs - Each pair's medians per call, at the first count then at the second.
 * @returns Each count's median over the pairs, the second's gap relative to the first, and the
 *   exact signed-rank p of `ln(second / first)` per pair.
 * @throws RangeError When `pairs` is empty.
 */
export function compareCounts(pairs: readonly (readonly [number, number])[]): CountComparison {
  const first = medianOf(pairs.map(([atFirst]) => atFirst));
  const second = medianOf(pairs.map(([, atSecond]) => atSecond));
  return {
    medians: [first, second],
    gap: second / first - 1,
    p: signedRankP(pairs.map(([atFirst, atSecond]) => Math.log(atSecond / atFirst))),
  };
}

/**
 * Reads a whole number of 1 or more.
 *
 * @param option - The option the value belongs to, which the error names.
 * @param text - The value.
 * @returns The number.
 * @throws Error naming `option` when `text` is not decimal digits naming a safe integer of 1 or
 *   more.
 */
function wholeNumber(option: string, text: string): number {
  const value = /^\d+$/u.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${option} needs whole numbers of 1 or more, got ${text}`);
  }
  return value;
}

/**
 * Reads the counts and the number of pairs the arguments ask for.
 *
 * @param args - The command's arguments.
 * @returns The options.
 * @throws TypeError From `parseArgs` on an unknown option, a positional argument, or an option
 *   without its value.
 * @throws Error naming the option when `--counts` does not hold two different whole numbers of 1
 *   or more, or `--pairs` is not one.
 */
function parseOptions(args: readonly string[]): CountOptions {
  const { values } = parseArgs({
    args: [...args],
    options: {
      counts: { type: "string", default: "2,4" },
      pairs: { type: "string", default: "12" },
    },
    strict: true,
    allowPositionals: false,
  });
  const counts = values.counts.split(",").map((text) => wholeNumber("--counts", text));
  const [first, second] = counts;
  if (counts.length !== 2 || first === undefined || second === undefined || first === second) {
    throw new Error(`--counts needs two different counts, got ${values.counts}`);
  }
  return { counts: [first, second], pairs: wholeNumber("--pairs", values.pairs) };
}

/**
 * Runs the bench file's one case once on Node at a fixed count.
 *
 * @param name - What the run reads, which every error names.
 * @param count - The calls per sample to fix.
 * @returns The run's median, in nanoseconds per call.
 * @throws Error naming `name` when the run cannot start, cannot be trusted, or ran another count.
 * @throws The filesystem error from creating or removing the run's temporary directory.
 */
function medianAt(name: string, count: number): number {
  return readRepsetRun(
    name,
    [BENCH_FILE, "--runtime", "node"],
    (_result, sampling) => {
      if (sampling.callsPerSample !== count) {
        throw new Error(
          `${name}: ran ${String(sampling.callsPerSample)} calls per sample, not ${String(count)}`,
        );
      }
    },
    count,
  ).median;
}

/**
 * Runs every pair of the series, each count once per pair, the order alternating between pairs.
 *
 * @param options - The counts and the number of pairs.
 * @returns Each pair's medians per call, at the first count then at the second.
 * @throws Error naming the run, from {@link medianAt}, at the first run that fails.
 */
function measurePairs(options: CountOptions): [number, number][] {
  const [first, second] = options.counts;
  const pairs: [number, number][] = [];
  for (let index = 1; index <= options.pairs; index++) {
    const firstRunsFirst = index % 2 === 1;
    const [early, late] = firstRunsFirst ? [first, second] : [second, first];
    const at = (count: number): number =>
      medianAt(`pair ${String(index)} at ${String(count)} calls per sample`, count);
    const earlyMedian = at(early);
    const lateMedian = at(late);
    pairs.push(firstRunsFirst ? [earlyMedian, lateMedian] : [lateMedian, earlyMedian]);
  }
  return pairs;
}

/** The record's table: each count's median per call, then the gap and its p. */
function tableLines(options: CountOptions, comparison: CountComparison): string[] {
  const [first, second] = options.counts;
  const [atFirst, atSecond] = comparison.medians;
  const gap = comparison.gap * 100;
  return [
    `# contests record 9: setup-per-call on Node, ${String(options.pairs)} pairs of processes`,
    "calls per sample  median ns per call",
    `${String(first).padStart(16)}  ${atFirst.toFixed(1).padStart(18)}`,
    `${String(second).padStart(16)}  ${atSecond.toFixed(1).padStart(18)}`,
    `gap of ${String(second)} over ${String(first)}: ${gap >= 0 ? "+" : ""}${gap.toFixed(2)} %, ` +
      `signed-rank p ${comparison.p.toPrecision(3)}`,
  ];
}

/**
 * Runs the measurement the arguments ask for (see the module comment).
 *
 * @param args - The command's arguments.
 * @returns 0 once printed; 2 on bad arguments or a failed run, each named on stderr.
 */
function main(args: readonly string[]): 0 | 2 {
  let options: CountOptions;
  try {
    options = parseOptions(args);
  } catch (error) {
    console.error(`count.ts: ${thrownMessage(error)}\n${USAGE}`);
    return 2;
  }
  let pairs: [number, number][];
  try {
    pairs = measurePairs(options);
  } catch (error) {
    console.error(`count.ts: ${thrownMessage(error)}`);
    return 2;
  }
  for (const line of tableLines(options, compareCounts(pairs))) console.log(line);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
