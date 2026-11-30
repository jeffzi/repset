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
 */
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
}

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
function notADocument(name: string, cause?: unknown): Error {
  return new Error(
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
 * @throws Error naming the compare and how it ended when it ended otherwise than with the
 *   tripped-gate status.
 * @throws Error naming the compare when its stdout is not JSON holding a `metrics` object.
 */
function compareMetrics(name: string, run: ChildRun): Record<string, unknown> {
  if (run.status !== GATE_TRIPPED) {
    throw new Error(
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
 * @throws Error naming the compare and how it ended when it ended otherwise than with the
 *   tripped-gate status.
 * @throws Error naming the compare when its stdout is not a compare document.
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
 * @param input - The revisions, the head checkout, the gymrat runner and where to print.
 * @returns 0 when no gating metric regressed in both compares, 1 when one did.
 * @throws Error naming the compare and how it ended when gymrat ends otherwise than with status 0
 *   or a tripped gate, or trips it without printing a compare JSON document.
 */
export function runGate({ base, head, headCheckout, runGymrat, print }: GateInput): 0 | 1 {
  const compare = (): ChildRun =>
    runGymrat(["compare", base, head, "--fail-on", "regressed", "--format", "json"], {
      [HEAD_CHECKOUT_VAR]: headCheckout,
    });
  const first = compare();
  if (first.status === 0) return 0;
  const firstRegressions = regressions("the first compare", first);
  print("the first compare found a regression; a second compare confirms it or clears it");
  const second = compare();
  if (second.status === 0) {
    print("the second compare confirms no regression");
    return 0;
  }
  const secondRegressions = regressions("the second compare", second);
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
  });
}
