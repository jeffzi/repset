// The calls per sample the memory pass starts at, and the sample byte budgets `reading` sweeps
// around repset's own.
import { PASS_CALLS, SAMPLE_BYTES } from "../../../dist/child.js";

/** The calls per sample repset's own pass starts at, which `collection` starts both variants at. */
export const REPSET_START = PASS_CALLS;

/** A start `start` takes: a whole number of 1 or more, without a leading zero. */
export const START = /^[1-9]\d*$/u;

/**
 * Returns `budgets` when it holds a budget below `bytes` and one above, so a sweep of them brackets
 * `bytes`.
 *
 * @param budgets - The budgets, each by its name.
 * @param bytes - The sample bytes the budgets must bracket.
 * @returns `budgets`.
 * @throws Error naming `bytes` when no budget is below it or none is above it.
 */
export function budgetsAround(
  budgets: ReadonlyMap<string, number>,
  bytes: number,
): ReadonlyMap<string, number> {
  const values = [...budgets.values()];
  if (!values.some((budget) => budget < bytes) || !values.some((budget) => budget > bytes)) {
    throw new Error(
      `the sample byte budgets must hold one below ${String(bytes)} and one above it`,
    );
  }
  return budgets;
}

/**
 * The sample byte budgets `reading`'s `repset` variant sweeps on one body, each by the name that
 * follows `repset ` in its variant. They bracket `SAMPLE_BYTES`, repset's own.
 */
export const SAMPLE_BUDGETS = budgetsAround(
  new Map([
    ["1MB", 1_000_000],
    ["2MB", 2_000_000],
    ["4MB", 4_000_000],
    ["8MB", 8_000_000],
    ["32MB", 32_000_000],
  ]),
  SAMPLE_BYTES,
);
