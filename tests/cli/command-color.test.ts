import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  captured,
  clearShellEnv,
  command,
  type CommandIo,
  failsParse,
  FILES,
  linesOf,
  naming,
  runToStdout,
  runWithReport,
  stubColorTerminalEnv,
  styled,
  tableOf,
  terminal,
  workspace,
} from "../command-harness.js";
import { startsNoChild } from "../fake-children.js";

describe("main", () => {
  describe("when the environment allows color", () => {
    beforeEach(() => {
      clearShellEnv();
      stubColorTerminalEnv();
    });

    it.each<{
      readonly why: string;
      readonly args: readonly string[];
      readonly forceColor?: string;
      readonly io: () => CommandIo;
      readonly table: "colored" | "plain";
    }>([
      {
        why: "a terminal stdout",
        args: [],
        io: () => ({ stdout: terminal() }),
        table: "colored",
      },
      {
        why: "a terminal stdout under --no-color",
        args: ["--no-color"],
        io: () => ({ stdout: terminal() }),
        table: "plain",
      },
      {
        why: "a terminal stdout that reports one bit of color",
        args: [],
        io: () => ({ stdout: Object.assign(terminal(), { getColorDepth: () => 1 }) }),
        table: "plain",
      },
      {
        why: "a stdout that is not a terminal while stderr is one",
        args: [],
        io: () => ({ stdout: captured(), stderr: terminal() }),
        table: "plain",
      },
      {
        why: "a stdout that is not a terminal under FORCE_COLOR=1",
        args: [],
        forceColor: "1",
        io: () => ({ stdout: captured() }),
        table: "colored",
      },
      {
        why: "a terminal stdout under FORCE_COLOR=0",
        args: [],
        forceColor: "0",
        io: () => ({ stdout: terminal() }),
        table: "plain",
      },
    ])("prints the $table table on $why", async ({ args, forceColor, io, table }) => {
      vi.stubEnv("FORCE_COLOR", forceColor);
      const color = table === "colored";

      const ended = await runWithReport(args, { startChild: failsParse, ...io() });

      expect({ styled: styled(ended.stdout), stdout: ended.stdout }).toStrictEqual({
        styled: color,
        stdout: tableOf(ended.report, color),
      });
    });

    it("colors the table on a terminal stderr under --output -, even when stdout is not a terminal", async () => {
      const { report, stderr } = await runToStdout({
        startChild: failsParse,
        stdout: captured(),
        stderr: terminal(),
      });

      expect({
        results: report.results.length,
        tableEnd: stderr.endsWith(tableOf(report, true)),
      }).toStrictEqual({ results: 2, tableEnd: true });
    });

    it.each([
      {
        why: "after a group of short flags that holds its own value",
        args: ["-od", "--no-color", "--banana"],
        named: "banana",
      },
      {
        why: "before a value flag missing its value",
        args: ["--no-color", "--filter"],
        named: "filter",
      },
    ])("prints a plain error line when --no-color comes $why", async ({ args, named }) => {
      const { code, stderr } = await command(workspace(), args, {
        startChild: startsNoChild,
        stderr: terminal(),
      });

      expect({ code, styled: styled(stderr), stderr }).toStrictEqual({
        code: 2,
        styled: false,
        stderr: naming(named),
      });
    });

    it.each([
      { why: "after a -- terminator", args: ["--", "--no-color"] },
      { why: "as the value of a value flag", args: ["--filter", "--no-color", "--banana"] },
      {
        why: "as the value of the last flag in a group of short flags",
        args: ["-do", "--no-color", "--banana"],
      },
    ])("keeps color on a terminal stderr when --no-color comes $why", async ({ args }) => {
      const { code, stderr } = await command(workspace(), args, {
        startChild: startsNoChild,
        stderr: terminal(),
      });

      expect({ code, styled: styled(stderr) }).toStrictEqual({ code: 2, styled: true });
    });

    it("colors a --once failure on a terminal stdout", async () => {
      const args = ["--once", ...FILES];

      const colored = await command(workspace(), args, {
        startChild: failsParse,
        stdout: terminal(),
      });

      const failure = linesOf(colored.stdout).find((line) => line.includes("parse/fast")) ?? "";
      expect(styled(failure)).toBe(true);
    });
  });
});
