/**
 * The page entry for returned values: what a browser page imports, in place of the page entry, to
 * load one benchmark file, run one of its cases once and answer with what it returned.
 *
 * It has its own copy of what `page` does to catch late errors: a measuring page loads `page`, so
 * even an `export` added there would change the compiled code a timed case runs beside.
 */
import { settleAfterAnswer } from "./answer.js";
import { failedResult } from "./child-protocol.js";
import {
  answerReturnedValue,
  type ReturnedValueRequest,
  type ReturnedValueResult,
} from "./returned-value.js";
import { property, thrownMessage } from "./utils.js";

/** The page events that report a value nothing caught, and the field each carries it in. */
const UNCAUGHT_EVENTS = [
  ["error", "error"],
  ["unhandledrejection", "reason"],
] as const;

/**
 * Answers a request for a returned value in the page.
 *
 * @param request - The case to run.
 * @param url - The URL the page imports the benchmark file from.
 * @returns What the case returned, encoded, or a failure. A value nothing caught that reaches the
 *   page before the answer fails the request in phase `child`, unless it already failed on its own.
 * @throws TypeError when the page's global object is not an event target.
 */
export async function answerPage(
  request: ReturnedValueRequest,
  url: string,
): Promise<ReturnedValueResult> {
  // fallow-ignore-next-line code-duplication -- `page`'s compiled code must not change, not even by an `export`
  const uncaught: unknown[] = [];
  const stopListening = UNCAUGHT_EVENTS.map(([type, field]) =>
    listen(type, (event) => {
      uncaught.push(property(event, field));
    }),
  );
  // fallow-ignore-next-line code-duplication -- `page`'s compiled code must not change, not even by an `export`
  try {
    const result = await answerReturnedValue(request.id, async () => import(url));
    await settleAfterAnswer();
    if (result.status === "failed" || uncaught.length === 0) return result;
    return failedResult(
      "child",
      `the page reported an error nothing caught: ${thrownMessage(uncaught[0])}`,
    );
  } finally {
    for (const stop of stopListening) stop();
  }
}

// fallow-ignore-next-line code-duplication -- `page`'s compiled code must not change, not even by an `export`
/**
 * Listens to an event of the page's global object.
 *
 * @param type - The event's type.
 * @param listener - Called with each event.
 * @returns What stops the listening.
 * @throws TypeError when the global object is not an event target.
 */
function listen(type: string, listener: (event: unknown) => void): () => void {
  const add = property(globalThis, "addEventListener");
  const remove = property(globalThis, "removeEventListener");
  if (typeof add !== "function" || typeof remove !== "function") {
    throw new TypeError("the page's global object is not an event target");
  }
  Reflect.apply(add, globalThis, [type, listener]);
  return () => {
    Reflect.apply(remove, globalThis, [type, listener]);
  };
}
