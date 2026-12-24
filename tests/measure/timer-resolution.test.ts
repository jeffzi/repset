import { describe, expect, it } from "vitest";

import { timerResolutionMs } from "../../src/measure/measure.js";

const RESOLUTION = 0.125;

/**
 * The first transition that spans a single resolution; every one before it spans several.
 *
 * Tied to `TRANSITIONS_PER_PASS` (P) in `src/measure/measure.ts`, together with
 * {@link FINE_TRANSITIONS_END}: both must stay strictly between P and 2P, this one first. The
 * discarded first pass is then entirely coarse, and the measured second pass runs coarse, fine,
 * then coarse again, so a probe that keeps its largest, first or last change instead of the
 * smallest fails. Move both when P changes.
 */
const FINE_TRANSITIONS_START = 3000;

/**
 * The first transition after {@link FINE_TRANSITIONS_START} that spans several resolutions again.
 */
const FINE_TRANSITIONS_END = 3500;

/**
 * Builds a clock that advances by `resolutionsAt(transition)` resolutions per transition, repeating each value a few times.
 */
function scriptedClock(
  resolutionsAt: (transition: number) => number,
  resolution: number,
): () => number {
  let value = 1000;
  let transition = 0;
  let repeatsLeft = 1;
  return () => {
    if (repeatsLeft === 0) {
      value += resolutionsAt(transition) * resolution;
      transition += 1;
      repeatsLeft = (transition % 3) + 1;
    }
    repeatsLeft -= 1;
    return value;
  };
}

describe("timerResolutionMs", () => {
  describe("when a run of single-resolution transitions falls inside the measured second pass, between coarser ones", () => {
    it("returns the single resolution", () => {
      const now = scriptedClock(
        (transition) =>
          transition >= FINE_TRANSITIONS_START && transition < FINE_TRANSITIONS_END
            ? 1
            : 2 + (transition % 2),
        RESOLUTION,
      );

      const resolution = timerResolutionMs(now);

      expect(resolution).toBe(RESOLUTION);
    });
  });
});
