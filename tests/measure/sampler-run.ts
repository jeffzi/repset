import type { SamplerResult, SamplerSteps } from "../../src/measure/sampler.js";

/** A timer resolution fine enough that 100 ms samples span far more than 200 times the resolution. */
export const FINE_RESOLUTION = 2 ** -10;

/** A timer resolution coarse enough that short samples span few multiples of the resolution or none. */
export const COARSE_RESOLUTION = 2 ** -4;

/**
 * Runs a sampler whose collections all answer at once to its end.
 *
 * @param steps - The sampler's steps, which yield only a collection that answers later.
 * @returns What the sampler returned.
 * @throws Whatever the sampler throws; Error when it waits at a collection.
 */
export function finished(steps: SamplerSteps): SamplerResult {
  const step = steps.next();
  if (step.done !== true) throw new Error("waited at a collection that answered at once");
  return step.value;
}

export interface RunOptions {
  readonly callsPerSample?: number;
  readonly minTime?: number;
  readonly minSamples?: number;
}

/** A run's sampler minimums, 1000 ms and 64 samples unless given, and its fixed count when given. */
export function samplingOptions(options: RunOptions): {
  readonly minTime: number;
  readonly minSamples: number;
  readonly callsPerSample?: number;
} {
  return {
    minTime: options.minTime ?? 1000,
    minSamples: options.minSamples ?? 64,
    ...(options.callsPerSample === undefined ? {} : { callsPerSample: options.callsPerSample }),
  };
}
