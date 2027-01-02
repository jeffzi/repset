/**
 * The page entry: what a browser page imports, in place of the child entry, to load one benchmark
 * file and answer one request about it, as `answer` does.
 *
 * It runs in the page, so it imports only `answer`, `child-protocol`, `heap-profile`, the `measure`
 * modules and the generic helpers in `utils`, and reads the page's globals through
 * {@link property}: the project's types hold no DOM library.
 */
import { answerRequest, settleAfterAnswer } from "./answer.js";
import { type ChildRequest, type ChildResult, failedResult } from "./child-protocol.js";
import { PAGE_PROFILER, type PageProfilerAction, PROFILER_WANTED } from "./heap-profile.js";
import { MeasureError } from "./measure/measure.js";
import { type AsyncProfiler, readHeapAcross } from "./measure/memory-pairs.js";
import { property, thrownMessage } from "./utils.js";

/** The page events that report a value nothing caught, and the field each carries it in. */
const UNCAUGHT_EVENTS = [
  ["error", "error"],
  ["unhandledrejection", "reason"],
] as const;

/** The answer {@link answerPage} left waiting for the profiler. */
interface WaitingAnswer {
  readonly result: Promise<ChildResult>;
  /** Lets the memory pass start. */
  readonly resume: () => void;
}

let waiting: WaitingAnswer | undefined;

/**
 * Answers a request in the page, up to the memory pass when the request asks for one.
 *
 * @param request - What to do, and on which benchmark file.
 * @param url - The URL the page imports the benchmark file from.
 * @returns The request's result, or {@link PROFILER_WANTED} once timing is over and the memory pass
 *   waits for the parent to expose the profiler and call {@link finishAnswer}.
 * @throws TypeError when the page's global object is not an event target.
 */
export async function answerPage(
  request: ChildRequest,
  url: string,
): Promise<ChildResult | typeof PROFILER_WANTED> {
  const wanted = Promise.withResolvers<typeof PROFILER_WANTED>();
  const exposed = Promise.withResolvers<undefined>();
  const result = resultOf(request, url, async () => {
    wanted.resolve(PROFILER_WANTED);
    await exposed.promise;
  });
  waiting = {
    result,
    resume: () => {
      exposed.resolve(undefined);
    },
  };
  return Promise.race([result, wanted.promise]);
}

/**
 * Runs the memory pass {@link answerPage} left waiting, once the parent has exposed the profiler.
 *
 * @returns The request's result, or a failure.
 * @throws Error when no answer waits.
 */
export async function finishAnswer(): Promise<ChildResult> {
  if (waiting === undefined) throw new Error("the page has no answer to finish");
  waiting.resume();
  return waiting.result;
}

/**
 * Runs a request in the page.
 *
 * @param request - What to do, and on which benchmark file.
 * @param url - The URL the page imports the benchmark file from.
 * @param untilProfiler - Called before the memory pass; resolves once the parent has exposed the
 *   profiler.
 * @returns The result of the request's mode, or a failure. A measurement fails in phase `child`,
 *   before the case runs, on a page that is not cross-origin isolated, whose timer is too coarse. A
 *   value nothing caught that reaches the page before the answer fails the request in phase
 *   `child` too, unless it already failed on its own or a handler prevented the event reporting the
 *   value.
 * @throws TypeError when the page's global object is not an event target.
 */
async function resultOf(
  request: ChildRequest,
  url: string,
  untilProfiler: () => Promise<void>,
): Promise<ChildResult> {
  if (request.mode === "measure" && property(globalThis, "crossOriginIsolated") !== true) {
    return failedResult(
      "child",
      "the page is not cross-origin isolated, so its timer is too coarse to time a case",
    );
  }
  const add = property(globalThis, "addEventListener");
  if (typeof add !== "function") {
    throw new TypeError("the page's global object is not an event target");
  }
  const uncaught: { readonly event: unknown; readonly message: string }[] = [];
  for (const [type, field] of UNCAUGHT_EVENTS) {
    const listener = (event: unknown): void => {
      uncaught.push({ event, message: uncaughtMessage(event, field) });
    };
    Reflect.apply(add, globalThis, [type, listener]);
  }
  const result = await answerRequest(request, {
    importFile: async () => {
      await import(url);
    },
    readHeap: async (selected, asked) => {
      await untilProfiler();
      return readHeapAcross(selected, asked, pageProfiler());
    },
  });
  await settleAfterAnswer();
  // The listeners above run before any the benchmark file adds, so an event reads as prevented only
  // once its dispatch is over.
  const first = uncaught.find(({ event }) => property(event, "defaultPrevented") !== true);
  if (result.status === "failed" || first === undefined) return result;
  return failedResult("child", `the page reported an error nothing caught: ${first.message}`);
}

/**
 * Reads what an event of {@link UNCAUGHT_EVENTS} reports.
 *
 * @param event - The event.
 * @param field - The field the event carries its value in.
 * @returns The message of the value, or the event's own `message` when it carries no value, as the
 *   `ResizeObserver` loop error does. Without either, the string form of the missing value.
 */
function uncaughtMessage(event: unknown, field: string): string {
  const value = property(event, field);
  const message = property(event, "message");
  const isMissing = value === null || value === undefined;
  return isMissing && typeof message === "string" && message !== ""
    ? message
    : thrownMessage(value);
}

/**
 * The sampling heap profiler the parent exposes to the page as {@link PAGE_PROFILER}.
 *
 * @returns A profiler that asks the parent to start and stop sampling.
 * @throws MeasureError in phase `child` when the parent exposed no profiler.
 */
function pageProfiler(): AsyncProfiler {
  const profiler = property(globalThis, PAGE_PROFILER);
  if (typeof profiler !== "function") {
    throw new MeasureError("child", new Error("the page has no heap profiler to read memory with"));
  }
  const ask = async (action: PageProfilerAction): Promise<unknown> =>
    await Reflect.apply(profiler, globalThis, [action]);
  return {
    start: async (retained) => {
      await ask(retained ? "retained" : "allocated");
    },
    stop: async () => {
      const bytes = await ask("stop");
      if (typeof bytes !== "number") throw new TypeError("the heap profiler answered no bytes");
      return bytes;
    },
  };
}
