/**
 * The timing gate: compares the base revision's timings with the head's through gymrat, and fails
 * only on a regression a second compare confirms.
 *
 *   node --import tsx scripts/timing-gate/gate.ts <base> <head>
 *
 * The head checkout is the checkout this file belongs to: the gate runs from the pull request's
 * checkout, two directories above `scripts/timing-gate/`. gymrat runs there, so it reads that
 * checkout's `gymrat.toml`, and its bench command finds the head's bodies through
 * `TIMING_GATE_HEAD_CHECKOUT`.
 *
 * Each compare runs `gymrat compare --fail-on regressed --format json`. gymrat exits 1 when the
 * gate trips, printing its JSON document, and 2 when it fails itself; the gate reads a document
 * only from an exit 1. When the first compare trips, a second one runs, and the gate fails only on
 * a gating metric that regressed in both. gymrat's stderr, its progress and any error message, goes
 * straight to the gate's stderr.
 *
 * The gate exits 0 when no regression is confirmed, 1 when one is, and 2 when gymrat fails, so a
 * caller can tell a verdict from no verdict. When `TIMING_GATE_OUTPUT_DIR` names a directory, the
 * gate writes each compare's JSON document there as `first-compare.json` and
 * `second-compare.json`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { howItEnded } from "../../src/children.js";
import { isRecord, property } from "../../src/utils.js";
import { type ChildRun, HEAD_CHECKOUT_VAR, spawnChild } from "./run.js";

/** Runs gymrat with `args`, adding `env` to the inherited environment. */
export type RunGymrat = (
  args: readonly string[],
  env: Readonly<Record<string, string>>,
) => ChildRun;

/** What {@link runGate} compares, where, and how it runs gymrat and prints. */
export interface GateInput {
  /** The revision measured against. */
  readonly base: string;
  /** The revision judged. */
  readonly head: string;
  /** The head checkout's directory, which the bench command reads from `HEAD_CHECKOUT_VAR`. */
  readonly headCheckout: string;
  readonly runGymrat: RunGymrat;
  readonly print: (text: string) => void;
  /** Keeps the JSON document a compare printed, under the compare's name. */
  readonly save: (compare: CompareName, document: string) => void;
}

/** Which of the gate's two compares. */
export type CompareName = "first" | "second";

/** The environment variable naming the directory the gate writes each compare's document to. */
export const OUTPUT_DIR_VAR = "TIMING_GATE_OUTPUT_DIR";

/** The gate's exit status when gymrat fails and so gives no verdict. */
const GYMRAT_FAILED = 2;

/** A compare that ended without a verdict: gymrat failed, was killed, or printed no document. */
class GymratFailure extends Error {}

/** gymrat's exit status when a `--fail-on` condition trips. */
const GATE_TRIPPED = 1;

/** A gating metric's change, in percent of the base median; `null` when it has no finite value. */
type Regressions = ReadonlyMap<string, number | null>;

/** What a compare document says of one metric's single candidate. */
interface Judged {
  /** Whether the metric gates and its candidate regressed. */
  readonly regressed: boolean;
  /** The change, in percent of the base median; `null` when it has no finite value. */
  readonly change: number | null;
}

/** The error for a compare that tripped its gate without printing a compare document. */
function notADocument(name: string, cause?: unknown): GymratFailure {
  return new GymratFailure(
    `${howItEnded(name, { kind: "exit", code: GATE_TRIPPED, signal: null })} without a compare JSON document`,
    { cause },
  );
}

/**
 * Reads the metrics of a compare that tripped its gate.
 *
 * @param name - The compare, as a sentence's subject, which every error names.
 * @param run - How the compare ended and what it printed.
 * @returns The document's `metrics` object, keyed by metric name.
 * @throws GymratFailure naming the compare and how it ended when it ended otherwise than with the
 *   tripped-gate status.
 * @throws GymratFailure naming the compare when its stdout is not JSON holding a `metrics` object.
 */
function compareMetrics(name: string, run: ChildRun): Record<string, unknown> {
  if (run.status !== GATE_TRIPPED) {
    throw new GymratFailure(
      howItEnded(name, { kind: "exit", code: run.status, signal: run.signal ?? null }),
    );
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
 * Reads one metric's entry of a compare document.
 *
 * @param entry - The entry, keyed by the metric's name in the document's `metrics`.
 * @returns What it says of its first candidate, or `undefined` when the entry holds no candidate
 *   with a numeric or null `delta_pct`.
 */
function judgedMetric(entry: unknown): Judged | undefined {
  const candidate = property(property(entry, "candidates"), 0);
  const change = property(candidate, "delta_pct");
  if (typeof change !== "number" && change !== null) return undefined;
  const regressed =
    property(entry, "gating") === true && property(candidate, "verdict") === "regressed";
  return { regressed, change };
}

/**
 * Reads the gating metrics that regressed from a compare that tripped its gate.
 *
 * @param name - The compare, as a sentence's subject, which every error names.
 * @param run - How the compare ended and what it printed.
 * @returns Each gating metric whose single candidate regressed, with its change.
 * @throws GymratFailure naming the compare and how it ended when it ended otherwise than with the
 *   tripped-gate status.
 * @throws GymratFailure naming the compare when its stdout is not a compare document.
 */
function regressions(name: string, run: ChildRun): Regressions {
  const found = new Map<string, number | null>();
  for (const [metric, entry] of Object.entries(compareMetrics(name, run))) {
    const judged = judgedMetric(entry);
    if (judged === undefined) throw notADocument(name);
    if (judged.regressed) found.set(metric, judged.change);
  }
  return found;
}

/** A change as a signed percentage to one decimal. */
function percent(change: number | null): string {
  if (change === null) return "a change with no finite percentage";
  return `${change >= 0 ? "+" : ""}${change.toFixed(1)}%`;
}

/**
 * Compares `base` with `head` through gymrat, and once more when the first compare's gate trips,
 * printing each gating metric that regressed in both.
 *
 * @param input - The revisions, the head checkout, the gymrat runner, where to print and where to
 *   save each compare's document.
 * @returns 0 when no gating metric regressed in both compares, 1 when one did.
 * @throws GymratFailure naming the compare and how it ended when gymrat cannot start, ends
 *   otherwise than with status 0 or a tripped gate, or trips it without printing a compare JSON
 *   document.
 * @throws The error `save` throws.
 */
function confirmRegressions({
  base,
  head,
  headCheckout,
  runGymrat,
  print,
  save,
}: GateInput): 0 | 1 {
  // Runs one compare and reads its regressions, saving its document once it is known to be one.
  const compare = (name: CompareName): Regressions => {
    const subject = `the ${name} compare`;
    let run: ChildRun;
    try {
      run = runGymrat(["compare", base, head, "--fail-on", "regressed", "--format", "json"], {
        [HEAD_CHECKOUT_VAR]: headCheckout,
      });
    } catch (error) {
      throw new GymratFailure(
        `${subject}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    const found = run.status === 0 ? new Map<string, number | null>() : regressions(subject, run);
    save(name, run.stdout);
    return found;
  };
  const firstRegressions = compare("first");
  if (firstRegressions.size === 0) return 0;
  print("the first compare found a regression; a second compare confirms it or clears it");
  const secondRegressions = compare("second");
  if (secondRegressions.size === 0) {
    print("the second compare confirms no regression");
    return 0;
  }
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
 * Runs the gate: compares `base` with `head` through gymrat, and once more when the first
 * compare's gate trips.
 *
 * @param input - The revisions, the head checkout, the gymrat runner, where to print and where to
 *   save each compare's document.
 * @returns 0 when no gating metric regressed in both compares, 1 when one did, and 2 when gymrat
 *   gave no verdict, after printing which compare failed and how it ended.
 * @throws The error `save` or `print` throws.
 */
export function runGate(input: GateInput): 0 | 1 | 2 {
  try {
    return confirmRegressions(input);
  } catch (error) {
    if (!(error instanceof GymratFailure)) throw error;
    input.print(error.message);
    return GYMRAT_FAILED;
  }
}

/**
 * The writer of each compare's document to `outputDir`, as `<compare>-compare.json`.
 *
 * @param outputDir - The directory to write to, created on the first write; unset or empty to
 *   keep no documents.
 * @returns The writer, or `undefined` when `outputDir` is unset or empty. The writer throws the
 *   filesystem error from creating the directory or writing the file.
 */
export function documentSaver(
  outputDir: string | undefined,
): ((compare: CompareName, document: string) => void) | undefined {
  if (outputDir === undefined || outputDir === "") return undefined;
  return (compare, document) => {
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(join(outputDir, `${compare}-compare.json`), document);
  };
}

if (import.meta.main) {
  const [base, head, ...rest] = process.argv.slice(2);
  if (base === undefined || head === undefined || rest.length > 0) {
    throw new Error("usage: gate.ts <base> <head>");
  }
  const headCheckout = join(import.meta.dirname, "..", "..");
  process.exitCode = runGate({
    base,
    head,
    headCheckout,
    // cwd: gymrat reads the head checkout's `gymrat.toml` from its working directory.
    runGymrat: (args, env) =>
      spawnChild("gymrat", "gymrat", args, {
        cwd: headCheckout,
        env: { ...process.env, ...env },
      }),
    print: (text) => {
      process.stdout.write(`${text}\n`);
    },
    save: documentSaver(process.env[OUTPUT_DIR_VAR]) ?? ((): void => {}),
  });
}
