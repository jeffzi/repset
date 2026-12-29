/**
 * The empty-body ratio probe's page side: takes one reading of one body of
 * `empty-body-ratio.bench.ts` in a Chromium or WebKit page, as `empty-body-ratio-child.ts` takes it
 * in a process, and prints it. `measure-empty-body-ratio.ts` writes a module that calls
 * {@link readInPage} and hands it to repset's page entry as a `once` request's file.
 *
 * The reading reaches the parent as one line on the page's console, which the page's outcome
 * carries as its output, never as the request's answer: the parent accepts only the answer a `once`
 * request asks for. The line is the child's reading, or the error it would write:
 *
 *   {"measured": <side>, "empty": <side>, "clockStepNs": <number>}
 *   {"error": "<phase>: <message>"}
 *
 * The page server maps no `.js` name to a `.ts` file, so this module imports the repository's
 * TypeScript modules by their `.ts` names, and imports no Node built-in.
 */
import { bench } from "../../../dist/index.js";
import { caseOf, failureOf, readingOf } from "./empty-body-ratio-child.ts";

/**
 * Loads the bench file, reads one body and prints the reading, or the error that kept it from being
 * loaded or read, then registers the case the `once` request runs: one that does nothing, so the
 * request answers whether or not the body could be read.
 *
 * @param body - The body's name.
 * @param caseName - The name of the case the `once` request runs.
 */
export async function readInPage(body: string, caseName: string): Promise<void> {
  let printed: object;
  try {
    await import("./empty-body-ratio.bench.ts");
    printed = await readingOf(caseOf(body));
  } catch (error) {
    printed = { error: failureOf(error) };
  }
  console.log(JSON.stringify(printed));
  bench(caseName, () => undefined);
}
