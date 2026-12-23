import type { Case } from "../../src/measure/measure.js";

/** The resolution of the scripted clock, in milliseconds. */
export const STEP_MS = 0.125;

export interface SteppedClock {
  readonly now: () => number;
  /**
   * Moves the clock on by `ms`, as a call outside the clock does, ending the run of reads. Returns
   * the new time.
   */
  readonly advance: (ms: number) => number;
}

/**
 * Builds a scripted clock that starts at 1000 ms: a read that directly follows another read finds
 * it `resolutionMs(time)` on.
 *
 * @param resolutionMs - How far a read that follows another moves the clock, in milliseconds, given
 *   the clock's time before that read.
 * @returns The clock's read and its advance.
 */
export function steppedClock(resolutionMs: (time: number) => number = () => STEP_MS): SteppedClock {
  let time = 1000;
  let followsRead = false;
  return {
    now: () => {
      if (followsRead) time += resolutionMs(time);
      followsRead = true;
      return time;
    },
    advance: (ms) => {
      followsRead = false;
      time += ms;
      return time;
    },
  };
}

export interface Scripted {
  readonly benchmark: Case<number>;
  readonly now: () => number;
}

/** A cost in clock resolutions, raised by `extra` resolutions on every `every`-th occurrence. */
export interface Spiked {
  readonly steps: number;
  readonly every: number;
  readonly extra: number;
}

/**
 * The shared-state body of the skewed run: 290 resolutions a call. Against
 * {@link SKEWED_SHARED_STATE_READ}, the medians are 1.45 apart and the means under 1.42.
 */
export const SKEWED_SHARED_STATE_BODY: Spiked = { steps: 290, every: 1, extra: 0 };

/** The empty body's reads of the skewed shared-state run: 200 resolutions, 300 more every fifth read. */
export const SKEWED_SHARED_STATE_READ: Spiked = { steps: 200, every: 5, extra: 300 };

/**
 * Builds a benchmark whose body and empty body read skewed, on a scripted clock. Setup and teardown
 * end the run of reads. Rare spikes raise a mean while leaving the median sample untouched. The
 * caller provides `globalThis.gc`.
 *
 * @param kind - The benchmark's lifecycle.
 * @param body - The body's cost per call; its spikes are counted over its calls.
 * @param read - How far a clock read that directly follows another moves the clock once the body
 *   has run; its spikes are counted over those reads. Before the body's first call such a read
 *   moves it one resolution.
 * @returns The benchmark and its scripted clock.
 */
export function skewedBench(kind: Case<number>["kind"], body: Spiked, read: Spiked): Scripted {
  let bodyCalls = 0;
  let follows = 0;
  const spiked = (cost: Spiked, count: number): number =>
    (cost.steps + (count % cost.every === 0 ? cost.extra : 0)) * STEP_MS;
  const clock = steppedClock(() => {
    if (bodyCalls === 0) return STEP_MS;
    follows += 1;
    return spiked(read, follows);
  });
  return {
    benchmark: {
      kind,
      setup: () => {
        clock.advance(0);
        return 0;
      },
      fn: () => {
        bodyCalls += 1;
        clock.advance(spiked(body, bodyCalls));
      },
      teardown: () => {
        clock.advance(0);
      },
    },
    now: clock.now,
  };
}
