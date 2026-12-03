/**
 * Reads the series `run.ts` runs from its arguments; its module comment describes them.
 */
import { basename } from "node:path";

import { thrownMessage } from "../../../src/utils.js";
import type { SeriesPlan } from "./accepted-runs.js";
import { countOption } from "./command.js";

/** What the arguments ask for, as far as the arguments say it. */
export interface SeriesArgs extends Omit<SeriesPlan, "layout"> {
  readonly name: string;
  /** How many busy workers run beside the series, which each header names. */
  readonly load: number;
  readonly bench: string;
  /** Every argument that is not a series option, in order; `-o` is refused, since each run sets it. */
  readonly repsetArgs: readonly string[];
}

export const PROGRAM = "run.ts";

export const USAGE = `usage: ${PROGRAM} <bench> --out <dir> [--runs <k>] [--load <n> | --wait-quiet [--allow-loaded]] [--keep-going] [--resume] [repset options...]`;

const BENCH_SUFFIX = ".bench.ts";

/** Thrown for arguments the series cannot run with; its message names the argument. */
class UsageError extends Error {}

/** The series' own options that take a value; every option outside these and {@link FLAGS} goes to repset. */
const VALUE_OPTIONS: ReadonlySet<string> = new Set(["--out", "--runs", "--load"]);

/** The series' own options that take no value. */
const FLAGS: ReadonlySet<string> = new Set([
  "--wait-quiet",
  "--allow-loaded",
  "--keep-going",
  "--resume",
]);

/** repset's report options, which the series sets per run from `--out`. */
const OUTPUT_OPTIONS: ReadonlySet<string> = new Set(["-o", "--output"]);

/** The arguments after the bench file, split between the series and repset. */
interface SplitOptions {
  /** Each value option given, with the argument after it, `undefined` when none follows. */
  readonly values: ReadonlyMap<string, string | undefined>;
  /** Each of {@link FLAGS} given. */
  readonly flags: ReadonlySet<string>;
  readonly repsetArgs: readonly string[];
}

/**
 * Reads a count option's value.
 *
 * @param option - The option, which the error names.
 * @param values - The value options given.
 * @param fallback - The count when the option is not given.
 * @param least - The smallest count allowed.
 * @returns The count.
 * @throws UsageError when the option is given without a value, or with one that is not decimal
 *   digits naming a safe integer of `least` or more.
 */
function countOf(
  option: string,
  values: SplitOptions["values"],
  fallback: number,
  least: number,
): number {
  if (!values.has(option)) return fallback;
  const value = values.get(option);
  if (value === undefined) throw new UsageError(`${option} needs a value`);
  try {
    return countOption(option, value, least);
  } catch (error) {
    throw new UsageError(thrownMessage(error), { cause: error });
  }
}

/**
 * Splits the arguments after the bench file between the series' options and repset's.
 *
 * @param rest - The arguments after the bench file.
 * @returns The series' options and the arguments left for repset, in order.
 * @throws UsageError when repset's own output option is given.
 */
function splitOptions(rest: readonly string[]): SplitOptions {
  const values = new Map<string, string | undefined>();
  const flags = new Set<string>();
  const repsetArgs: string[] = [];
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index] ?? "";
    if (OUTPUT_OPTIONS.has(arg)) throw new UsageError(`${arg} is set per run from --out`);
    if (VALUE_OPTIONS.has(arg)) values.set(arg, rest[++index]);
    else if (FLAGS.has(arg)) flags.add(arg);
    else repsetArgs.push(arg);
  }
  return { values, flags, repsetArgs };
}

/**
 * Drops `--out` with its value and `--resume` from the arguments, keeping the rest in order.
 *
 * @param args - The command's arguments.
 * @returns The arguments a resumed start must repeat.
 */
function startArgsOf(args: readonly string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";
    if (arg === "--out") index++;
    else if (arg !== "--resume") kept.push(arg);
  }
  return kept;
}

/**
 * Reads the series the arguments ask for; options it does not know go to repset.
 *
 * @param args - The command's arguments.
 * @returns The series.
 * @throws UsageError when the bench file or `--out` is missing, the bench file's name does not end
 *   in `.bench.ts`, a count is not a whole number in range, repset's own output option is given,
 *   `--allow-loaded` comes without `--wait-quiet`, or `--wait-quiet` comes with a `--load` above 0.
 */
export function parseSeries(args: readonly string[]): SeriesArgs {
  const [bench, ...rest] = args;
  if (bench === undefined || bench.startsWith("-")) throw new UsageError("no bench file given");
  if (!bench.endsWith(BENCH_SUFFIX)) {
    throw new UsageError(`the bench file ${bench} does not end in ${BENCH_SUFFIX}`);
  }
  const { values, flags, repsetArgs } = splitOptions(rest);
  const out = values.get("--out");
  if (out === undefined) throw new UsageError("no --out directory given");
  const waitQuiet = flags.has("--wait-quiet");
  const allowLoaded = flags.has("--allow-loaded");
  if (allowLoaded && !waitQuiet) throw new UsageError("--allow-loaded needs --wait-quiet");
  const load = countOf("--load", values, 0, 0);
  if (waitQuiet && load > 0) {
    throw new UsageError(
      "--wait-quiet cannot come with --load: it would wait out the workers' load",
    );
  }
  return {
    bench,
    name: basename(bench, BENCH_SUFFIX),
    out,
    runs: countOf("--runs", values, 1, 1),
    load,
    waitQuiet,
    allowLoaded,
    keepGoing: flags.has("--keep-going"),
    resume: flags.has("--resume"),
    repsetArgs,
    startArgs: startArgsOf(args),
  };
}
