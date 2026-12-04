// The `growth` measure's tables of `timing-loop-variants.ts`: each body's time per call in clock
// steps, and per factor the processes whose warmup applied it and the others, apart.
import { medianOf } from "../../../src/run.js";
import { aligned, valueAt } from "../../../src/utils.js";
import type { VariantReading } from "./variant-analysis.js";

/** What a `growth` process's warmup did, as its child wrote it. */
export interface Growth {
  /** The clock step, in nanoseconds. */
  readonly stepNs: number;
  /** Whether the warmup read a sample with no clock change, so its count grew by the factor. */
  readonly applied: boolean;
  readonly warmupSamples: number;
  readonly callsPerSample: number;
  readonly warmupMs: number;
}

/** A `growth` process that read: its reading and what its warmup did. */
export interface GrownReading extends VariantReading {
  readonly reading: number;
  readonly growth: Growth;
}

/**
 * The `steps` table: per body and runtime, the median time per call in clock steps.
 *
 * @param grown - The `growth` processes that read.
 * @returns The table's lines.
 */
export function stepsTable(grown: readonly GrownReading[]): string[] {
  const cells = Map.groupBy(grown, ({ body, runtime }) => JSON.stringify([body, runtime]));
  const rows = [...cells.values()].map((cell) => {
    const { body, runtime } = valueAt(cell, 0);
    const steps = medianOf(cell.map(({ reading, growth }) => reading / growth.stepNs));
    return [body, runtime, String(cell.length), steps.toFixed(3)];
  });
  return [
    "# steps: median time per call in clock steps over every factor",
    ...aligned(["body", "runtime", "processes", "steps"], rows),
  ];
}

/** The `growth` table's groups of a factor's processes, by whether the warmup applied it. */
const GROUPS = [
  ["applied", true],
  ["other", false],
] as const;

/** A median printed with `digits` decimals, or `n/a` when there is no value. */
function medianText(values: readonly number[], digits: number): string {
  return values.length === 0 ? "n/a" : medianOf(values).toFixed(digits);
}

/**
 * The `growth` table: per body, runtime, factor and group, the processes and their medians.
 *
 * @param grown - The `growth` processes that read.
 * @returns The table's lines.
 */
export function growthTable(grown: readonly GrownReading[]): string[] {
  const cells = Map.groupBy(grown, ({ body, runtime, variant }) =>
    JSON.stringify([body, runtime, variant]),
  );
  const rows = [...cells.values()].flatMap((cell) => {
    const { body, runtime, variant } = valueAt(cell, 0);
    return GROUPS.map(([group, applied]) => {
      const members = cell.filter((line) => line.growth.applied === applied);
      return [
        body,
        runtime,
        variant,
        group,
        String(members.length),
        medianText(
          members.map(({ growth }) => growth.warmupSamples),
          1,
        ),
        medianText(
          members.map(({ growth }) => growth.callsPerSample),
          1,
        ),
        medianText(
          members.map(({ growth }) => growth.warmupMs),
          1,
        ),
        medianText(
          members.map(({ reading }) => reading),
          2,
        ),
      ];
    });
  });
  return [
    "# growth: applied when warmup read no clock change; medians; warmup in ms, reading in ns/call",
    ...aligned(
      ["body", "runtime", "factor", "group", "processes", "samples", "calls", "warmup", "reading"],
      rows,
    ),
  ];
}
