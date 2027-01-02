import { describe, expect, it } from "vitest";

import { type Case, observedBodyRun } from "../../src/measure/measure.js";
import { stubGlobals } from "../stub-globals.js";
import { steppedClock } from "./stepped-clock.js";

interface BodyRunOptions {
  readonly loopWarmupMs?: number;
}

/**
 * Runs a shared-state body of 1 ms a call, one call per sample, under the collection observer, on a
 * clock only the body moves.
 *
 * @param options - `loopWarmupMs`, `observedBodyRun`'s default unless given.
 * @returns How many samples ran between the one collection and the kept timing attempt.
 * @throws MeasureError from `observedBodyRun`.
 */
async function loopWarmupSamples(options: BodyRunOptions): Promise<number> {
  const clock = steppedClock(() => 0);
  let callsSinceCollection = 0;
  const benchmark: Case<number> = {
    kind: "sharedState",
    setup: () => 0,
    fn: () => {
      callsSinceCollection += 1;
      clock.advance(1);
    },
  };
  const sampling = {
    now: clock.now,
    resolutionMs: 2 ** -10,
    collect: () => {
      callsSinceCollection = 0;
    },
    minTime: 50,
    minSamples: 10,
    loopWarmupMs: options.loopWarmupMs,
  };

  const { run: bodyRun } = await observedBodyRun(benchmark, sampling, { startMs: 0, endMs: 0 });
  return callsSinceCollection - bodyRun.spans.length;
}

describe("observedBodyRun", () => {
  it.each<{
    why: string;
    options: BodyRunOptions;
    globals?: Readonly<Record<string, unknown>>;
    expected: number;
  }>([
    { why: "a shared-state case on Node", options: {}, expected: 100 },
    { why: "a shared-state case on Node given 0", options: { loopWarmupMs: 0 }, expected: 0 },
    { why: "a shared-state case on Bun", options: {}, globals: { Bun: {} }, expected: 0 },
    {
      why: "a shared-state case in Chromium",
      options: {},
      globals: { process: undefined },
      expected: 0,
    },
  ])(
    "warms the timing loop up for $expected ms on $why",
    async ({ options, globals = {}, expected }) => {
      stubGlobals(globals);

      const samples = await loopWarmupSamples(options);

      expect(samples).toBe(expected);
    },
  );
});
