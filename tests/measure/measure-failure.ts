import { MeasureError } from "../../src/measure/measure.js";

/** The `MeasureError` a run rejects with, failing the test when it resolves or rejects otherwise. */
export async function failure(outcome: Promise<unknown>): Promise<MeasureError> {
  const reason = await outcome.then(
    () => new Error("measure resolved"),
    (error: unknown) => error,
  );
  if (reason instanceof MeasureError) {
    return reason;
  }
  throw new Error("measure did not reject with a MeasureError", { cause: reason });
}
