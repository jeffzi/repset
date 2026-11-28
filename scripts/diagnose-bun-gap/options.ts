/**
 * The Bun gap diagnosis's command-line options: the sides it can run, in their default order, and
 * the flags that pick the sides, the cycle count, the output file, pinning, interleaving and the CI
 * matrix job.
 */
import { parseArgs } from "node:util";

import { VARIANTS } from "./variants.js";

export interface Options {
  readonly cyclesPerBody: number;
  readonly sides: readonly Side[];
  readonly out: string;
  readonly pin: boolean;
  /** Whether half the cycles run pinned and half unpinned, in an order drawn from a seed. */
  readonly interleave: boolean;
  /** The seed `--seed` gives the interleaved order; `null` when the driver draws one. */
  readonly seed: number | null;
  /** The index of the CI matrix job the run belongs to; `null` outside a matrix. */
  readonly job: number | null;
}

/** The baseline children of `diagnose-bun-gap/`, each the baseline child plus one piece. */
export const BASELINE_PIECES = [
  "baseline-args",
  "baseline-async",
  "baseline-table",
  "baseline-proc",
  "baseline-with-variants",
  "baseline-child-modules",
] as const;

export type BaselinePiece = (typeof BASELINE_PIECES)[number];

const SIDES = [
  "repset",
  "baseline",
  ...VARIANTS,
  "baseline-again",
  "child-baseline",
  "child-baseline-again",
  ...BASELINE_PIECES,
  "baseline-under-parent",
  "repset-child-direct",
] as const;

export type Side = (typeof SIDES)[number];

const SIDE_NAMES: ReadonlySet<string> = new Set(SIDES);

const DEFAULT_CYCLES = 170;

function isSide(name: string): name is Side {
  return SIDE_NAMES.has(name);
}

/**
 * Picks the sides a `--sides` list names, in the default side order.
 *
 * @param list - The comma-separated side names.
 * @returns The named sides.
 * @throws Error naming the first name that is not a side, or when the list names none.
 */
function pickSides(list: string): Side[] {
  const names = list
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  const unknown = names.find((name) => !isSide(name));
  if (unknown !== undefined) {
    throw new Error(`unknown side '${unknown}': expected ${SIDES.join(", ")}`);
  }
  const picked = SIDES.filter((side) => names.includes(side));
  if (picked.length === 0) throw new Error("--sides names no side");
  return picked;
}

/**
 * Reads the `--job` matrix index.
 *
 * @param value - The flag's value, or `undefined` when it is absent.
 * @returns The index, or `null` when the flag is absent.
 * @throws Error naming the value when it is not a non-negative integer.
 */
function jobOption(value: string | undefined): number | null {
  if (value === undefined) return null;
  if (!/^\d+$/u.test(value)) {
    throw new Error(`bad --job '${value}': expected a non-negative integer`);
  }
  return Number(value);
}

/**
 * Reads the `--seed` of an interleaved run.
 *
 * @param value - The flag's value, or `undefined` when it is absent.
 * @param interleave - Whether `--interleave` is given.
 * @returns The seed, or `null` when the flag is absent.
 * @throws Error naming both flags when `--seed` is given without `--interleave`.
 * @throws Error naming the value when it is not a non-negative safe integer.
 */
function seedOption(value: string | undefined, interleave: boolean): number | null {
  if (value === undefined) return null;
  if (!interleave) throw new Error("--seed applies only with --interleave");
  const seed = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(seed)) {
    throw new Error(`bad --seed '${value}': expected a non-negative safe integer`);
  }
  return seed;
}

/** The pinning flags as `parseArgs` reads them. */
interface PinningFlags {
  readonly pin?: boolean | undefined;
  readonly interleave?: boolean | undefined;
  readonly seed?: string | undefined;
}

/**
 * Reads how the run pins the driver: `--pin`, or `--interleave` with its `--seed`.
 *
 * @param flags - The flags as `parseArgs` read them.
 * @returns Whether the run pins every cycle, whether it interleaves, and the seed `--seed` gives.
 * @throws Error naming both flags when `--interleave` comes with `--pin`, or as
 *   {@link seedOption} says.
 */
function pinningOptions(flags: PinningFlags): Pick<Options, "pin" | "interleave" | "seed"> {
  const pin = flags.pin ?? false;
  const interleave = flags.interleave ?? false;
  if (interleave && pin) throw new Error("--interleave and --pin cannot be combined");
  return { pin, interleave, seed: seedOption(flags.seed, interleave) };
}

/**
 * Validates the flags and rounds the cycle count so that every side holds every position equally
 * often, within each of the pinned and unpinned halves when the run interleaves.
 *
 * @param argv - The arguments after the script path.
 * @returns The options, with the cycles per body rounded up to a multiple of the number of sides,
 *   or of twice that number with `--interleave`.
 * @throws Error when `--out` is missing, `--cycles` is not a positive integer, `--job` is not a
 *   non-negative integer, `--sides` names an unknown side or none, or an argument is not an option
 *   this script takes.
 * @throws Error naming both flags when `--interleave` comes with `--pin`, or `--seed` without
 *   `--interleave`, and naming the value when `--seed` is not a non-negative safe integer.
 */
export function parseOptions(argv: readonly string[]): Options {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      cycles: { type: "string" },
      sides: { type: "string" },
      out: { type: "string" },
      pin: { type: "boolean" },
      interleave: { type: "boolean" },
      seed: { type: "string" },
      job: { type: "string" },
    },
    strict: true,
  });
  if (values.out === undefined) throw new Error("--out <file> is required");
  const pinning = pinningOptions(values);
  const sides = values.sides === undefined ? SIDES : pickSides(values.sides);
  const cycles = values.cycles === undefined ? DEFAULT_CYCLES : Number(values.cycles);
  if (!Number.isSafeInteger(cycles) || cycles < 1) {
    throw new Error(`bad --cycles '${String(values.cycles)}': expected a positive integer`);
  }
  const unit = (pinning.interleave ? 2 : 1) * sides.length;
  return {
    cyclesPerBody: Math.ceil(cycles / unit) * unit,
    sides,
    out: values.out,
    ...pinning,
    job: jobOption(values.job),
  };
}
