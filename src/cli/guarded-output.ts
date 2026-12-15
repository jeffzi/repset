/** Watching the streams the command prints to for writes that fail. */
import type { Output } from "./command.js";

/**
 * A stream the command prints to and watches for failed writes: `process.stdout` and
 * `process.stderr` fit.
 */
export interface WatchedOutput extends Output {
  /**
   * Writes `text`; a write that fails reports its error to `done`, and a stream may report it
   * again afterwards as an `error` event.
   *
   * @param text - The text to write.
   * @param done - Called once the write is done, with the error when it failed.
   * @returns Whatever the stream returns, such as Node's `false` when it wants a pause; the
   *   command ignores it.
   */
  write(text: string, done?: (error?: Error | null) => void): unknown;
  /**
   * Listens for the error a failed write reports after it returns, such as `EPIPE` once the
   * reader went away.
   *
   * @param event - The `error` event.
   * @param listener - Called with the error.
   * @returns Whatever the stream returns; the command ignores it.
   */
  on(event: "error", listener: (error: Error) => void): unknown;
  /**
   * Stops listening for the error a failed write reports.
   *
   * @param event - The `error` event.
   * @param listener - The listener {@link WatchedOutput.on} added.
   * @returns Whatever the stream returns; the command ignores it.
   */
  off(event: "error", listener: (error: Error) => void): unknown;
}

/** A stream as the command writes to it, and what it learned of the stream's failure. */
export interface GuardedOutput {
  /**
   * Writes to the stream until a write fails, then drops every write; reads the stream's terminal
   * traits as they are now.
   */
  readonly output: Output;
  /** The first error a write to the stream failed with, or `undefined` when none failed. */
  failure(): Error | undefined;
  /**
   * Waits for every write made so far, then stops listening for the stream's errors unless one
   * arrived or `keepListening` is set.
   *
   * @param keepListening - Whether to keep taking the stream's errors, for a stream its caller
   *   still writes to.
   * @returns Once every write made so far is done.
   */
  close(keepListening?: boolean): Promise<void>;
}

/**
 * Watches `stream` for a failed write, which Node reports after the write returns: to the
 * write's callback, then as an `error` event.
 *
 * @param stream - A stream the command prints to.
 * @param onFailure - Called once, with the first error a write failed with.
 * @returns The output to write to in place of `stream`, and what it learned of its failure.
 */
export function guardOutput(
  stream: WatchedOutput,
  onFailure: (error: Error) => void,
): GuardedOutput {
  let failure: Error | undefined;
  let pending = Promise.resolve();
  const fail = (error: Error): void => {
    if (failure !== undefined) return;
    failure = error;
    onFailure(error);
  };
  stream.on("error", fail);
  return {
    output: {
      write: (text) => {
        if (failure !== undefined) return false;
        pending = new Promise((done) => {
          stream.write(text, (error) => {
            if (error !== undefined && error !== null) fail(error);
            done();
          });
        });
        return true;
      },
      // Getters, not copies: a terminal's width changes as it is resized, and the live progress
      // line is cut to the width at each redraw.
      get isTTY() {
        return stream.isTTY;
      },
      get columns() {
        return stream.columns;
      },
    },
    failure: () => failure,
    close: async (keepListening = false) => {
      await pending;
      // A failed stream emits its error after the write's callback ran, so the listener stays to
      // take it: an error event with no listener crashes the process.
      if (failure === undefined && !keepListening) stream.off("error", fail);
    },
  };
}
