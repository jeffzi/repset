/**
 * The child entry for returned values: a Node or Bun process that loads one benchmark file, runs one
 * of its cases once and writes what it returned as one line on file descriptor {@link RESULT_FD}.
 *
 * It has its own copy of what `child` does to end the output streams: a measuring process loads
 * `child`, so even an `export` added there would change the compiled code a timed case runs beside.
 */
import { writeSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { settleAfterAnswer } from "./answer.js";
import { RESULT_FD } from "./result-fd.js";
import { answerReturnedValue, type ReturnedValueRequest } from "./returned-value.js";
import { property } from "./utils.js";

/** How long to wait before writing again to a pipe that was full, in milliseconds. */
const FULL_PIPE_WAIT_MS = 1;

/**
 * Parses the child's request argument, before anything loads.
 *
 * @param argument - The request as JSON: `file` and `id`.
 * @returns The request.
 * @throws SyntaxError when `argument` is not JSON.
 * @throws TypeError when the request lacks a field or holds one that is not a string.
 */
function parseRequest(argument: string): ReturnedValueRequest {
  const request: unknown = JSON.parse(argument);
  const file = property(request, "file");
  const id = property(request, "id");
  if (typeof file !== "string" || typeof id !== "string") {
    throw new TypeError("the request must hold a file and an id");
  }
  return { file, id };
}

/**
 * Writes `text` whole on file descriptor {@link RESULT_FD}.
 *
 * A pipe takes only what it has room for: one write can take a part of a long text, or fail with
 * `EAGAIN` when the pipe is full. The wait blocks this thread, so nothing the benchmark file left
 * running can end the process halfway through the line.
 *
 * @param text - The text to write.
 * @throws Error when a write fails for any reason but a full pipe.
 */
function writeWhole(text: string): void {
  const bytes = Buffer.from(text);
  const idle = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  let written = 0;
  while (written < bytes.length) {
    try {
      written += writeSync(RESULT_FD, bytes, written);
    } catch (error) {
      if (property(error, "code") !== "EAGAIN") throw error;
      Atomics.wait(idle, 0, 0, FULL_PIPE_WAIT_MS);
    }
  }
}

/** Watches `stream` for its `close` event; the returned function says whether it came. */
// fallow-ignore-next-line code-duplication -- `child`'s compiled code must not change, not even by an `export`
function closeWatch(stream: NodeJS.WriteStream): () => boolean {
  let closed = false;
  stream.once("close", () => {
    closed = true;
  });
  return () => closed;
}

/**
 * Ends `stream` and waits until the pipe took everything written to it, or the stream failed.
 *
 * It waits for `end`, not for an empty write: on Bun a write calls back before the pipe takes the
 * data.
 *
 * A stream error (a parent that closed the pipe, a file that already ended the stream) must not turn
 * a written result into a failed exit, so it ends the wait too. A stream that already closed has
 * nothing left to deliver, so it is not waited for.
 *
 * @param stream - The output stream to end. Nothing can be written to it afterwards.
 * @param hasClosed - Whether the stream emitted `close` since the child started.
 */
async function ended(stream: NodeJS.WriteStream, hasClosed: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      resolve();
    };
    // A benchmark that ended the stream, once everything it wrote is out, leaves it closed and its
    // state reopened. On Windows, `end` on that stream never calls back and emits no error.
    if (hasClosed()) {
      done();
      return;
    }
    // Without a listener, the stream's `error` event would end the process with a failure.
    stream.on("error", done);
    // A benchmark file can replace the stream's `end` with one that never calls back. Without that
    // property, the call reaches the prototype's.
    Reflect.deleteProperty(stream, "end");
    // A stream the benchmark ended that still holds data takes no chunk, and calls back once the pipe
    // took that data. Once the data is out, Node reopens the stream's state, and `end` would never
    // call back without a chunk: the empty one fails instead.
    if (stream.writableEnded) stream.end(done);
    else stream.end("", done);
  });
}

/**
 * Answers the request on the command line, writes the result line, and exits.
 *
 * The explicit exit ends the child even when the file left a handle open; it waits for the output
 * streams first, since exiting loses what a piped stream still holds.
 *
 * @throws SyntaxError when the request argument is not JSON.
 * @throws TypeError when {@link parseRequest} rejects the request.
 * @throws Error when writing the result line on {@link RESULT_FD} fails.
 */
async function main(): Promise<void> {
  const stdoutClosed = closeWatch(process.stdout);
  const stderrClosed = closeWatch(process.stderr);
  const { file, id } = parseRequest(process.argv[2] ?? "");
  const result = await answerReturnedValue(id, async () => import(pathToFileURL(file).href));
  // A late error ends the child here, with no result, as it fails a case in a page.
  await settleAfterAnswer();
  // fallow-ignore-next-line code-duplication -- `child`'s compiled code must not change, not even by an `export`
  writeWhole(`${JSON.stringify(result)}\n`);
  await ended(process.stdout, stdoutClosed);
  await ended(process.stderr, stderrClosed);
  process.exit(0);
}

// Not awaited at the top level: `main()` imports the benchmark file, so awaiting it here would keep
// this module evaluating until that file finishes loading.
if (import.meta.main) void main();
