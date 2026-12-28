/**
 * Answers one request: lists the cases a benchmark file registered through `bench()`, measures one
 * case, or runs one case once.
 *
 * A Node or Bun child and a browser page answer the same way. What differs between them comes in as
 * a {@link Host}, so this module reads no Node builtin.
 */
import { type RegisteredCase, registeredCases } from "./bench.js";
import {
  type ChildRequest,
  type ChildResult,
  type Failed,
  failedResult,
  type Listed,
  type Measured,
  type MeasuredTime,
  type MeasureRequest,
  type Ran,
} from "./child-protocol.js";
import { type Case, measure, type MeasurementWithSpans, runCaseOnce } from "./measure/measure.js";
import type { HeapAsked, HeapBlocks } from "./measure/memory-pairs.js";
import { hasHeapReading, runningRuntime } from "./measure/runtime.js";
import { perCallNs } from "./measure/statistics.js";
import { nextTurn } from "./utils.js";

/** The timer turns a child and a page both let pass between a result and its delivery. */
const SETTLE_TURNS = 2;

/** What answering a request needs from the process or the page that answers it. */
export interface Host {
  /**
   * Imports a benchmark file.
   *
   * @param file - The request's `file`.
   * @returns A promise that resolves once the file's top-level `await` has finished.
   * @throws The value the import threw or rejected with.
   */
  readonly importFile: (file: string) => Promise<unknown>;
  /**
   * Runs the memory pass on a case.
   *
   * @param selected - The case to run the memory pass on.
   * @param asked - The blocks to read.
   * @returns The blocks asked, `null` for one that was not.
   * @throws A `MeasureError` in the phase the pass failed in.
   */
  readonly readHeap: (selected: Case<unknown>, asked: HeapAsked) => Promise<HeapBlocks>;
}

/**
 * Answers a request.
 *
 * @param request - What to do, and on which benchmark file.
 * @param host - How to import the file and run the memory pass.
 * @returns The result of the request's mode, or a failure; it never rejects for what the file or a
 *   case throws.
 */
// oxlint-disable-next-line typescript/consistent-return -- the switch covers every mode, which tsc and switch-exhaustiveness-check enforce
export async function answerRequest(request: ChildRequest, host: Host): Promise<ChildResult> {
  switch (request.mode) {
    case "list":
      return listCases(request.file, host);
    case "measure":
      return measureCase(request, host);
    case "once":
      return runOnce(request.file, request.id, host);
  }
}

/**
 * Lets the timer turns pass that an error from the last call needs to reach the process or the page.
 *
 * An error that a timer of the last call throws, or a rejected promise nobody awaits, arrives after
 * the result is ready. With fewer turns, the result could leave first and the case would pass in
 * one entry and fail in the other. Both entries call this after {@link answerRequest}, so they judge
 * the same late error the same way.
 */
export async function settleAfterAnswer(): Promise<void> {
  for (let turn = 0; turn < SETTLE_TURNS; turn += 1) await nextTurn();
}

/**
 * Lists the cases a benchmark file registers, in registration order.
 *
 * The file's top-level `await` finishes before the registry is read. A file imported earlier in the
 * same process does not register again.
 *
 * @param file - The benchmark file.
 * @param host - Imports the file.
 * @returns Every registered case, a twice-registered id twice, or a failure in phase `load` when the
 *   import throws or rejects or the registry cannot be read.
 */
async function listCases(file: string, host: Host): Promise<Listed | Failed> {
  try {
    const cases = (await loadCases(file, host)).map(
      ({ id, name, contender, case: registered }) => ({
        id,
        setupPerCall: registered.kind === "perCall",
        name,
        contender,
      }),
    );
    return { status: "ok", cases };
  } catch (error) {
    return failedResult("load", error);
  }
}

/**
 * Measures one case of a benchmark file; the file's other cases register but never run.
 *
 * The memory pass runs after timing, and only on a runtime with a heap reading. The list of timed
 * samples is built after the pass, so the pass runs on a heap that does not hold it.
 *
 * @param request - The file, the case's id, and whether to time the case, read its memory, read its
 *   retained bytes and list the samples behind each block; for timing, the time in milliseconds and
 *   the sample count the body's timing must pass, and the calls per sample to measure at, calibrated
 *   when absent.
 * @param host - Imports the file and runs the memory pass.
 * @returns The `time`, `memory` and `retained` blocks of the report's measurement entry, or a
 *   failure: in phase `load` when the file fails to load or the id does not select exactly one case,
 *   otherwise in the phase timing or the memory pass failed in. A failed timing runs no pass.
 */
async function measureCase(request: MeasureRequest, host: Host): Promise<Measured | Failed> {
  return withSelectedCase(request, host, async (selected): Promise<Measured> => {
    const timed = request.time ? await measure(selected, request) : null;
    const readsHeap = (request.memory || request.retained) && hasHeapReading(runningRuntime());
    const blocks = readsHeap
      ? await host.readHeap(selected, {
          memory: request.memory,
          retained: request.retained,
          rawSamples: request.rawSamples,
        })
      : { memory: null, retained: null };
    return { status: "ok", time: timed === null ? null : timeBlock(timed), ...blocks };
  });
}

/** The `time` block of a measurement, listing its samples when `measure` returned their spans. */
function timeBlock({ spans, ...measurement }: MeasurementWithSpans): MeasuredTime {
  const { callsPerSample } = measurement.sampling;
  return {
    ...measurement,
    rawSamples: spans === undefined ? null : Array.from(perCallNs(spans, callsPerSample)),
  };
}

/**
 * Runs one case of a benchmark file once: one `setup`, one `fn` call and one `teardown`, with no
 * timing and no collector, so it runs on a runtime that cannot measure.
 *
 * @param file - The benchmark file.
 * @param id - The case to run.
 * @param host - Imports the file.
 * @returns A success, or a failure: in phase `load` when the file fails to load or `id` does not
 *   select exactly one case, otherwise in the phase of the callback that failed.
 */
async function runOnce(file: string, id: string, host: Host): Promise<Ran | Failed> {
  return withSelectedCase({ file, id }, host, (selected): Ran => {
    runCaseOnce(selected);
    return { status: "ok" };
  });
}

/**
 * Imports a benchmark file and reads what it registered.
 *
 * @param file - The benchmark file.
 * @param host - Imports the file.
 * @returns The registered cases, once the file's top-level `await` has finished.
 * @throws The value the import threw or rejected with, or the registry's TypeError.
 */
async function loadCases(file: string, host: Host): Promise<readonly RegisteredCase[]> {
  await host.importFile(file);
  return registeredCases();
}

/**
 * Picks one case of a benchmark file and runs `work` on it, encoding either failure as a result.
 *
 * @param target - The benchmark file, and the id of the case to pick.
 * @param host - Imports the file.
 * @param work - Runs on the selected case; it may be asynchronous.
 * @returns What `work` returned, or a failure: in phase `load` when the file fails to load or the id
 *   does not select exactly one case, otherwise in the phase `work` failed in.
 */
async function withSelectedCase<T>(
  { file, id }: Pick<MeasureRequest, "file" | "id">,
  host: Host,
  work: (selected: Case<unknown>) => T | Promise<T>,
): Promise<T | Failed> {
  let selected: Case<unknown>;
  try {
    const matches = (await loadCases(file, host)).filter((registered) => registered.id === id);
    const [match] = matches;
    if (match === undefined) {
      throw new Error(`no benchmark is registered under the id ${id}`);
    }
    if (matches.length > 1) {
      throw new Error(`the id ${id} is registered ${matches.length} times`);
    }
    selected = match.case;
  } catch (error) {
    return failedResult("load", error);
  }
  try {
    return await work(selected);
  } catch (error) {
    // "child" is only the fallback for a value that is not a MeasureError: `work` throws
    // MeasureErrors alone, whose own phase the result carries.
    return failedResult("child", error);
  }
}
