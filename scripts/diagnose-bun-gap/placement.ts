/**
 * Reads the readings files of interleaved Bun gap diagnosis jobs, applies the placement rules and
 * prints a plain-text report on stdout:
 *
 * ```sh
 * node --import tsx scripts/diagnose-bun-gap/placement.ts <readings.jsonl> [...]
 * ```
 *
 * Every threshold below is a fixed rule written down before any run. Never derive one from the
 * data, never re-cut a job whose readings miss the cut-off: an excluded job is reported, not
 * rescued.
 */
import { readFileSync } from "node:fs";

import { BODY_NAMES, type BodyName } from "../check-timing-accuracy/bodies.js";
import { type Reading, type Run, parseRun } from "./parse-input.js";
import { type ShareBounds, binomialBounds, twoProportionP } from "./statistics.js";

const SLOW_FROM_NS = 1345;
const OUTLIER_FROM_NS = 2000;
const MODE_BIN_NS = 10;
const FAST_MODE_LOW_NS = 1280;
const FAST_MODE_HIGH_NS = 1320;
const CPU_MODEL = "EPYC 7763";
const BUN_VERSION = "1.4.4";
/** 348 cycles, each timing both bodies on six sides. */
const FINISHED_READINGS = 348 * 2 * 6;
const SHARE_LIMIT = 0.05;
const EFFECT_ALPHA = 0.01;
const CONTROL_ALPHA = 0.05;
const MIN_COUNTING_JOBS = 3;
const REPSET = "repset";
const CHILD_BASELINE = "child-baseline";
const CHILD_BASELINE_AGAIN = "child-baseline-again";
const CONDITIONS = ["pinned", "unpinned"] as const;

type Condition = (typeof CONDITIONS)[number];

/** Why a job does not count, in the order the rules check them. */
export type Exclusion =
  | "not EPYC 7763"
  | "not finished"
  | "fast mode outside 1280-1320 ns"
  | "Bun version not 1.4.4"
  | "A/A control failed";

/** Readings on each side of the fixed cut-off. */
export interface Counts {
  fast: number;
  slow: number;
  outliers: number;
}

/** A side whose pinned and unpinned slow shares differ, and which way pinning moves it. */
export interface Effect {
  side: string;
  direction: "pinned slower" | "pinned faster";
}

/** The outcome the counting jobs agree on, or why there is none. */
export type Outcome =
  | { kind: "outcome"; number: 1 | 2 | 3 | 4 | 5 }
  | {
      kind: "inconclusive";
      reason: "fewer than 3 counting jobs" | "a body with no informative counting job";
    };

const OUTCOME_TEXT: Readonly<Record<1 | 2 | 3 | 4 | 5, string>> = {
  1: "pinning clears both bodies",
  2: "pinning clears inlined only",
  3: "no side shows an Effect on either body: placement ruled out",
  4: "counting jobs disagree",
  5: "an Effect that clears neither body, or clearing each only",
};

/** Counts `medians` as fast, slow or outliers by the fixed cut-off. */
export function countByCutOff(medians: readonly number[]): Counts {
  const counts = { fast: 0, slow: 0, outliers: 0 };
  for (const median of medians) {
    if (median >= OUTLIER_FROM_NS) {
      counts.outliers++;
    } else if (median >= SLOW_FROM_NS) {
      counts.slow++;
    } else {
      counts.fast++;
    }
  }
  return counts;
}

function conditionOf(reading: Reading): Condition {
  return reading.pinnedCpu === null ? "unpinned" : "pinned";
}

/** The sides a run's readings name, in the order they first appear. */
function sidesOf(run: Run): string[] {
  return [...new Set(run.readings.map((reading) => reading.side))];
}

function countsOf(run: Run, side: string, body: BodyName, condition: Condition): Counts {
  return countByCutOff(
    run.readings
      .filter(
        (reading) =>
          reading.side === side && reading.body === body && conditionOf(reading) === condition,
      )
      .map((reading) => reading.median),
  );
}

/** The fast and slow readings; outliers are left out of every share. */
function judged(counts: Counts): number {
  return counts.fast + counts.slow;
}

/** The share of slow readings among the fast and slow ones. */
function shareOf(counts: Counts): number {
  return counts.slow / judged(counts);
}

function boundsOf(counts: Counts): ShareBounds {
  return binomialBounds(counts.slow, judged(counts));
}

function differP(a: Counts, b: Counts): number {
  return twoProportionP(a.slow, judged(a), b.slow, judged(b));
}

function yesNo(value: boolean): "yes" | "no" {
  return value ? "yes" : "no";
}

function isEpyc(run: Run): boolean {
  return run.header.cpuModel?.includes(CPU_MODEL) === true;
}

/**
 * Finds the fast mode of one body: the 10 ns bin, `floor(median / 10) × 10`, holding the most fast
 * readings, every side and condition pooled.
 *
 * @param readings - The job's readings.
 * @param body - The body whose readings count.
 * @returns The lowest edge of the fullest bin, the lowest such bin on a tie, or `null` when the
 *   body has no fast reading.
 */
export function fastMode(readings: readonly Reading[], body: BodyName): number | null {
  const bins = new Map<number, number>();
  for (const reading of readings) {
    if (reading.body === body && reading.median < SLOW_FROM_NS) {
      const bin = Math.floor(reading.median / MODE_BIN_NS) * MODE_BIN_NS;
      bins.set(bin, (bins.get(bin) ?? 0) + 1);
    }
  }
  let mode: number | null = null;
  let most = 0;
  for (const [bin, count] of [...bins].toSorted(([a], [b]) => a - b)) {
    if (count > most) {
      mode = bin;
      most = count;
    }
  }
  return mode;
}

function fastModeFails(run: Run): boolean {
  return BODY_NAMES.some((body) => {
    const mode = fastMode(run.readings, body);
    return mode === null || mode < FAST_MODE_LOW_NS || mode > FAST_MODE_HIGH_NS;
  });
}

function controlFails(run: Run): boolean {
  return BODY_NAMES.some((body) =>
    CONDITIONS.some(
      (condition) =>
        differP(
          countsOf(run, CHILD_BASELINE, body, condition),
          countsOf(run, CHILD_BASELINE_AGAIN, body, condition),
        ) < CONTROL_ALPHA,
    ),
  );
}

/**
 * Applies the rules a job must pass to count: an EPYC 7763 job, finished, its fast mode and Bun
 * version as fixed, and its A/A control passing.
 *
 * @param run - The job's readings file.
 * @returns Every rule the job fails, in rule order; empty when the job counts.
 */
export function exclusions(run: Run): Exclusion[] {
  const failed: [boolean, Exclusion][] = [
    [!isEpyc(run), "not EPYC 7763"],
    [run.readings.length !== FINISHED_READINGS, "not finished"],
    [fastModeFails(run), "fast mode outside 1280-1320 ns"],
    [run.header.bunVersion !== BUN_VERSION, "Bun version not 1.4.4"],
    [controlFails(run), "A/A control failed"],
  ];
  return failed.flatMap(([fails, reason]) => (fails ? [reason] : []));
}

function countingJobs(runs: readonly Run[]): Run[] {
  return runs.filter((run) => exclusions(run).length === 0);
}

/**
 * Tells whether a job can show a pinning effect on a body: some side's unpinned slow share lies
 * above 5 % by its one-sided 99 % exact lower bound.
 *
 * @param run - The job's readings file.
 * @param body - The body to check.
 * @returns Whether the job is informative on the body.
 */
export function isInformative(run: Run, body: BodyName): boolean {
  return sidesOf(run).some(
    (side) => boundsOf(countsOf(run, side, body, "unpinned")).low > SHARE_LIMIT,
  );
}

/**
 * Finds the sides whose pinned and unpinned slow shares on a body differ at p < 0.01.
 *
 * @param run - The job's readings file.
 * @param body - The body to check.
 * @returns Each such side with the way pinning moves its share, in side order.
 */
export function effects(run: Run, body: BodyName): Effect[] {
  return sidesOf(run).flatMap((side): Effect[] => {
    const pinned = countsOf(run, side, body, "pinned");
    const unpinned = countsOf(run, side, body, "unpinned");
    if (differP(pinned, unpinned) >= EFFECT_ALPHA) {
      return [];
    }
    const direction = shareOf(pinned) > shareOf(unpinned) ? "pinned slower" : "pinned faster";
    return [{ side, direction }];
  });
}

/**
 * Tells whether pinning clears a body: every side's pinned slow share has a one-sided 99 % exact
 * upper bound under 5 %, in every informative counting job and in at least one.
 *
 * @param runs - The jobs; those that do not count are left out.
 * @param body - The body to check.
 * @returns Whether pinning clears the body.
 */
export function clears(runs: readonly Run[], body: BodyName): boolean {
  const informative = countingJobs(runs).filter((run) => isInformative(run, body));
  return (
    informative.length > 0 &&
    informative.every((run) =>
      sidesOf(run).every(
        (side) => boundsOf(countsOf(run, side, body, "pinned")).high < SHARE_LIMIT,
      ),
    )
  );
}

function effectKey(effect: Effect): string {
  return `${effect.side} ${effect.direction}`;
}

/**
 * Splits the Effects of counting jobs into those that count, shown by every job in the same
 * direction, and whether any other Effect makes the jobs disagree.
 */
function agreement(jobs: readonly Run[], body: BodyName): { counted: Effect[]; disagree: boolean } {
  const perJob = jobs.map((run) => effects(run, body));
  const seen = new Set(perJob.flat().map(effectKey));
  const counted = (perJob[0] ?? []).filter((effect) =>
    perJob.every((found) => found.some((other) => effectKey(other) === effectKey(effect))),
  );
  return { counted, disagree: seen.size > counted.length };
}

/**
 * Maps the counting jobs to one outcome of the fixed outcome map.
 *
 * @param runs - The jobs; those that do not count are left out.
 * @returns The outcome every counting job agrees on, or why the jobs are inconclusive.
 */
export function outcome(runs: readonly Run[]): Outcome {
  const jobs = countingJobs(runs);
  if (jobs.length < MIN_COUNTING_JOBS) {
    return { kind: "inconclusive", reason: "fewer than 3 counting jobs" };
  }
  if (BODY_NAMES.some((body) => !jobs.some((run) => isInformative(run, body)))) {
    return { kind: "inconclusive", reason: "a body with no informative counting job" };
  }
  const agreements = BODY_NAMES.map((body) => agreement(jobs, body));
  if (agreements.some((found) => found.disagree)) {
    return { kind: "outcome", number: 4 };
  }
  const clearsEach = clears(jobs, "each");
  const clearsInlined = clears(jobs, "inlined");
  if (clearsInlined) {
    return { kind: "outcome", number: clearsEach ? 1 : 2 };
  }
  if (clearsEach || agreements.some((found) => found.counted.length > 0)) {
    return { kind: "outcome", number: 5 };
  }
  return { kind: "outcome", number: 3 };
}

function percent(share: number): string {
  return (share * 100).toFixed(2);
}

function points(difference: number): string {
  return `${difference >= 0 ? "+" : ""}${(difference * 100).toFixed(2)}`;
}

function listEffects(found: readonly Effect[]): string {
  return found.length === 0 ? "no side" : found.map(effectKey).join(", ");
}

function jobLine(run: Run): string {
  const { runId, job, cpuModel, bunVersion, interleaved } = run.header;
  const modes = BODY_NAMES.map((body) => `${body} ${fastMode(run.readings, body) ?? "none"}`);
  const reasons = exclusions(run);
  const verdict = reasons.length === 0 ? "counts" : `excluded: ${reasons.join(", ")}`;
  return (
    `job ${run.file} (run ${runId ?? "-"} job ${job ?? "-"}, ${cpuModel ?? "unknown CPU"}, ` +
    `Bun ${bunVersion}, interleaved ${yesNo(interleaved)}, fast mode ${modes.join(" ")}): ` +
    verdict
  );
}

function cellLines(run: Run, body: BodyName, condition: Condition): string[] {
  const lines = sidesOf(run).map((side) => {
    const counts = countsOf(run, side, body, condition);
    const bounds = boundsOf(counts);
    return (
      `  ${body} ${condition} ${side}: fast ${counts.fast} slow ${counts.slow} ` +
      `outliers ${counts.outliers} share ${percent(shareOf(counts))}% ` +
      `99% [${percent(bounds.low)}%, ${percent(bounds.high)}%]`
    );
  });
  const difference =
    shareOf(countsOf(run, REPSET, body, condition)) -
    shareOf(countsOf(run, CHILD_BASELINE, body, condition));
  lines.push(
    `  ${body} ${condition} D (${REPSET} - ${CHILD_BASELINE}): ${points(difference)} points`,
  );
  return lines;
}

/** The slow share by start CPU, the CPU changes and the multi-CPU thread sets of one condition. */
function placementLines(run: Run, condition: Condition): string[] {
  const readings = run.readings.filter((reading) => conditionOf(reading) === condition);
  const starts = [...new Set(readings.map((reading) => reading.cpuStart))].toSorted(
    (a, b) => (a ?? -1) - (b ?? -1),
  );
  const lines = starts.map((cpu) => {
    const counts = countByCutOff(
      readings.filter((reading) => reading.cpuStart === cpu).map((reading) => reading.median),
    );
    return `  ${condition} start CPU ${cpu ?? "unknown"}: slow ${counts.slow}/${judged(counts)} ${percent(shareOf(counts))}%`;
  });
  const changed = readings.filter(
    (reading) =>
      reading.cpuStart !== null && reading.cpuEnd !== null && reading.cpuStart !== reading.cpuEnd,
  ).length;
  const spread = readings.filter((reading) => new Set(reading.threadCpus ?? []).size > 1).length;
  lines.push(
    `  ${condition} CPU changed: ${changed}`,
    `  ${condition} threads on several CPUs: ${spread}`,
  );
  return lines;
}

function jobSection(run: Run): string[] {
  const lines = [`== job ${run.file}`];
  for (const body of BODY_NAMES) {
    for (const condition of CONDITIONS) {
      lines.push(...cellLines(run, body, condition));
    }
    lines.push(
      `  ${body}: informative ${yesNo(isInformative(run, body))}; ` +
        `Effects: ${listEffects(effects(run, body))}`,
    );
  }
  for (const condition of CONDITIONS) {
    lines.push(...placementLines(run, condition));
  }
  return lines;
}

function outcomeLine(result: Outcome): string {
  return result.kind === "outcome"
    ? `outcome: ${result.number} (${OUTCOME_TEXT[result.number]})`
    : `outcome: inconclusive (${result.reason})`;
}

/**
 * Builds the placement report: each job and whether it counts, every EPYC 7763 job's counts,
 * shares, Effects and CPU placement, then the Effects that count per body and the outcome.
 *
 * @param runs - The jobs' readings files.
 * @returns The report, one line per fact, ending in a newline.
 */
export function report(runs: readonly Run[]): string {
  const jobs = countingJobs(runs);
  const lines = ["== jobs", ...runs.map(jobLine)];
  for (const run of runs.filter(isEpyc)) {
    lines.push("", ...jobSection(run));
  }
  lines.push("", `== bodies over ${jobs.length} counting jobs`);
  for (const body of BODY_NAMES) {
    const { counted, disagree } = agreement(jobs, body);
    lines.push(
      `  ${body}: counting Effects: ${listEffects(counted)}; ` +
        `jobs disagree: ${yesNo(disagree)}; clears: ${yesNo(clears(jobs, body))}`,
    );
  }
  lines.push("", `counting ${CPU_MODEL} jobs: ${jobs.length}`, outcomeLine(outcome(jobs)));
  return `${lines.join("\n")}\n`;
}

if (import.meta.main) {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    throw new Error("usage: placement.ts <readings.jsonl> [<readings.jsonl> ...]");
  }
  // Every diagnosis job runs on a GitHub-hosted runner; the report reads the CPU model, never the
  // cloud label.
  const runs = files.map((file) => parseRun(file, "github", readFileSync(file, "utf8")));
  process.stdout.write(report(runs));
}
