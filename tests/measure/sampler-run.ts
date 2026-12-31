import type {
  SamplerResult,
  SamplerSteps,
  Sampling,
  TimedMinimums,
} from "../../src/measure/sampler.js";

/** A timer resolution fine enough that 100 ms samples span far more than 200 times the resolution. */
export const FINE_RESOLUTION = 2 ** -10;

/** A timer resolution coarse enough that short samples span few multiples of the resolution or none. */
export const COARSE_RESOLUTION = 2 ** -4;

/** A sampler's result when its collections answer at once; fails the test if it waits at one. */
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

/** A run's sampler minimums, 1000 ms and 64 samples unless given, and its fixed count, calibrated unless given. */
export function samplingOptions(
  options: RunOptions,
): TimedMinimums & Pick<Sampling, "callsPerSample"> {
  return {
    minTime: options.minTime ?? 1000,
    minSamples: options.minSamples ?? 64,
    callsPerSample: options.callsPerSample,
  };
}
