import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import {
  captured,
  clearShellEnv,
  closed,
  closedHeld,
  command,
  FILES,
  linesOf,
  measuresAll,
  naming,
  runWithReport,
  starter,
  startsNoCase,
  tableOf,
  workspace,
} from "../command-harness.js";
import { type StartChild, stopped } from "../fake-children.js";
import { reportAt } from "../report-file.js";

/** A child starter that ends as stopped once the run is aborted, and measures every case before. */
const measuresUnlessAborted: StartChild = async (runtime, request, options) =>
  options.signal?.aborted === true ? stopped : measuresAll(runtime, request, options);

describe("main", () => {
  beforeEach(() => {
    clearShellEnv();
  });

  /** Runs three files with --output while `stream` fails with `code` as `parse/fast` starts. */
  async function failsInParse(
    stream: "stdout" | "stderr",
    code: string,
  ): Promise<{
    ended: Awaited<ReturnType<typeof command>>;
    started: string[];
    report: ReturnType<typeof reportAt>;
  }> {
    const dir = workspace();
    writeFileSync(join(dir, "pear.bench.ts"), "");
    const failing = captured();
    const started: string[] = [];
    const failsStreamInParse = starter((request, runtime, options) => {
      started.push(request.id);
      if (request.id === "parse/fast") failing.fail(code);
      return measuresUnlessAborted(runtime, request, options);
    });
    const failingStream = stream === "stdout" ? { stdout: failing } : { stderr: failing };

    const ended = await command(dir, [...FILES, "pear.bench.ts", "--output", "report.json"], {
      ...failingStream,
      startChild: failsStreamInParse,
    });

    return { ended, started, report: reportAt(join(dir, "report.json")) };
  }

  describe("when a write to stdout fails", () => {
    it.each([
      { code: "EPIPE", exit: 141, said: [] },
      { code: "EOF", exit: 141, said: [] },
      { code: "EIO", exit: 1, said: [naming("EIO")] },
    ])("on $code stops the run like an interrupt, exiting $exit", async ({ code, exit, said }) => {
      const { ended, started } = await failsInParse("stdout", code);

      expect({
        code: ended.code,
        started,
        stdout: ended.stdout,
        said: linesOf(ended.stderr).filter((line) => line.includes(code)),
      }).toStrictEqual({
        code: exit,
        started: ["sort/fast", "parse/fast"],
        stdout: "",
        said,
      });
    });

    it("exits 141 with interrupted false when the closed stdout only met the table, the last write", async () => {
      const { code, report } = await runWithReport([], { stdout: closed("EPIPE") });

      expect({
        code,
        interrupted: report.interrupted,
        ran: report.results.length,
      }).toStrictEqual({ code: 141, interrupted: false, ran: 2 });
    });

    it.each([
      { first: "SIGTERM", second: "EPIPE", exit: 143 },
      { first: "EPIPE", second: "SIGINT", exit: 141 },
    ])("exits $exit when $first comes before $second", async ({ first, second, exit }) => {
      const signals = new EventEmitter();
      const stdout = captured();
      const deliver = (event: string): void => {
        if (event.startsWith("SIG")) signals.emit(event);
        else stdout.fail(event);
      };
      const stopsTwice = starter(() => {
        deliver(first);
        deliver(second);
        return stopped;
      });

      const { code } = await command(workspace(), FILES, {
        signals,
        stdout,
        startChild: stopsTwice,
      });

      expect(code).toBe(exit);
    });

    it("names the error's message on stderr when it carries no code", async () => {
      const stdout = captured();
      const failsStdout = starter((request, runtime, options) => {
        stdout.fail(new Error("banana"));
        return measuresUnlessAborted(runtime, request, options);
      });

      const { code, stderr } = await command(workspace(), ["sort.bench.ts"], {
        stdout,
        startChild: failsStdout,
      });

      expect({
        code,
        said: linesOf(stderr).filter((line) => line.includes("banana")),
      }).toStrictEqual({
        code: 1,
        said: [naming("banana")],
      });
    });

    it("keeps listening for stdout's error once a write failed, so its late error event does not crash", async () => {
      const stdout = closedHeld("EPIPE");

      await command(workspace(), ["sort.bench.ts"], { stdout });

      expect(() => {
        stdout.emitHeld();
      }).not.toThrow();
    });
  });

  describe("when a write to stderr fails", () => {
    it("on EIO stops the run like an interrupt, exiting 1", async () => {
      const { ended, started, report } = await failsInParse("stderr", "EIO");

      expect({
        code: ended.code,
        started,
        ran: report.results.map((result) => result.id),
        stdout: ended.stdout,
      }).toStrictEqual({
        code: 1,
        started: ["sort/fast", "parse/fast"],
        ran: ["sort/fast"],
        stdout: tableOf(report, false),
      });
    });

    it("keeps listening for stderr's error after a crash, so the crash report's failed write does not crash", async () => {
      const stderr = captured();

      await expect(
        command(workspace(), ["sort.bench.ts"], { stderr, startChild: startsNoCase }),
      ).rejects.toThrow("a case started");

      expect(() => {
        stderr.fail("EPIPE");
      }).not.toThrow();
    });
  });
});
