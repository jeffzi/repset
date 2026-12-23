import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Outcome } from "../../src/children.js";
import { countFrom } from "../../src/cli/command-line.js";
import { chromiumAt, OLDEST_MILESTONE } from "../chromium-versions.js";
import {
  captured,
  clearShellEnv,
  command,
  failsParse,
  FILES,
  linesOf,
  measuresAll,
  naming,
  runWithReport,
  starter,
  startsNoCase,
  stubColorTerminalEnv,
  terminal,
  workspace,
} from "../command-harness.js";
import {
  checkStarter,
  chromiumVersionOf,
  contender,
  failedOutcome,
  failsLoopInRepetitionTwo,
  findChromiumBuilds,
  found,
  listingStarter,
  measuredOutcome,
  ranOnce,
  returnedOutcome,
  returnsPerContender,
  starter as fakeStarter,
  type StartChild,
  type StartReturnedValue,
  startsNoChild,
  stopped,
} from "../fake-children.js";
import { configFixture } from "../fixture-path.js";
import { reportAt } from "../report-file.js";
import { escapedPattern } from "../words-in-order.js";

/** The oldest Chromium milestone, as a runtime entry. */
const OLDEST_CHROMIUM = chromiumAt(OLDEST_MILESTONE);

/** A run on plain Chromium and the oldest milestone, which names Chromium twice. */
const CHROMIUM_TWICE = `chromium,${OLDEST_CHROMIUM}`;

/** A run on Node and the oldest Chromium milestone, which names each runtime once. */
const EACH_ONCE = `node,${OLDEST_CHROMIUM}`;

/** The stack of the Error `sort/fast` throws. */
const STACK = "Error: kiwi\n    at plum (sort.bench.ts:3:9)";

/** What `sort/fast`'s child printed before it failed. */
const OUTPUT = "pear\nfig\n";

const SORT_FAILED: Outcome = {
  status: "failed",
  error: { phase: "fn", message: "kiwi", stack: STACK, teardownError: null },
  output: OUTPUT,
};

/** A child starter that fails `sort/fast` with {@link STACK} and {@link OUTPUT}, keeping in `seen` what stderr held as `parse/fast` started. */
function failsSort(stderr: { readonly text: string }, seen: string[]): StartChild {
  return starter((request, runtime, options) => {
    if (request.id === "sort/fast") return SORT_FAILED;
    seen.push(stderr.text);
    return measuresAll(runtime, request, options);
  });
}

/** A child starter that lists the contenders join, loop and plus of `concat` and runs each. */
const listsContest = listingStarter(
  [contender("join"), contender("loop"), contender("plus")],
  (request) => (request.mode === "measure" ? measuredOutcome(4656) : ranOnce),
);

/** Whether `text` holds the failed case's stack and its child's output. */
function holdsFailure(text: string): { stack: boolean; output: boolean } {
  return { stack: text.includes(STACK), output: text.includes(OUTPUT) };
}

describe("main", () => {
  beforeEach(() => {
    clearShellEnv();
  });

  describe("when files with runtimes, a filter, run limits, debug, a loader, measures and an output are given", () => {
    it("hands the positional files, --runtime, --filter, --min-time, --min-sample-count, --contest-repetition-count, -d, --timeout, --node-import, --measure and --output to the run", async () => {
      const dir = workspace();

      const { code } = await command(dir, [
        "sort.bench.ts",
        "--runtime",
        "bun,node",
        "--filter",
        "fast",
        "--min-time",
        "2.5",
        "--min-sample-count",
        "8",
        "--contest-repetition-count",
        "3",
        "-d",
        "--timeout",
        "1234",
        "--node-import",
        "tsx",
        "--measure",
        "memory,time",
        "--output",
        "report.json",
      ]);

      const {
        runtimes,
        files,
        filter,
        minTime,
        minSampleCount,
        contestRepetitionCount,
        debug,
        timeout,
        nodeImport,
        measure,
      } = reportAt(join(dir, "report.json")).options;
      expect({
        code,
        options: {
          runtimes,
          files,
          filter,
          minTime,
          minSampleCount,
          contestRepetitionCount,
          debug,
          timeout,
          nodeImport,
          measure,
        },
      }).toStrictEqual({
        code: 0,
        options: {
          runtimes: ["bun", "node"],
          files: ["sort.bench.ts"],
          filter: "fast",
          minTime: 2.5,
          minSampleCount: 8,
          contestRepetitionCount: 3,
          debug: true,
          timeout: 1234,
          nodeImport: "tsx",
          measure: ["memory", "time"],
        },
      });
    });
  });

  describe("when debug is on", () => {
    it("keeps the config file's true when no flag is given", async () => {
      const { report } = await runWithReport(["--config", configFixture("debug-on.ts")]);

      expect(report.options.debug).toBe(true);
    });

    it("writes a failed case's stack and its child's output to stderr when the case fails", async () => {
      const stderr = captured();
      const seen: string[] = [];

      await command(workspace(), ["--debug", ...FILES], {
        stderr,
        startChild: failsSort(stderr, seen),
      });

      expect(seen.map(holdsFailure)).toStrictEqual([{ stack: true, output: true }]);
    });
  });

  describe("when the command line is wrong", () => {
    it.each([
      { why: "an empty number", args: ["--min-time", ""], named: ["min-time"] },
      {
        why: "a --timeout that is not decimal",
        args: ["--timeout", "1e3"],
        named: ["timeout", "1e3"],
      },
      {
        why: "an unknown --runtime name",
        args: ["--runtime", "node,banana"],
        named: ["node,banana"],
      },
    ])(
      "exits 2 on $why, naming it on stderr, with nothing on stdout and no child",
      async ({ args, named }) => {
        const dir = workspace();

        const { code, stdout, stderr } = await command(dir, args, { startChild: startsNoChild });

        expect({ code, stdout, stderr }).toStrictEqual({
          code: 2,
          stdout: "",
          stderr: naming(...named),
        });
      },
    );

    it("prints a Commander error naming the option without Commander's own error: prefix", async () => {
      const { code, stderr } = await command(workspace(), ["--banana"], {
        startChild: startsNoChild,
      });

      expect({ code, stderr, commander: stderr.includes("error: ") }).toStrictEqual({
        code: 2,
        stderr: naming("banana"),
        commander: false,
      });
    });
  });

  describe("when a file's listing fails", () => {
    it("prints a failed listing's stack and output between the progress line and one error line", async () => {
      const dir = workspace();
      const failsListing: StartChild = async () => ({
        status: "failed",
        error: { phase: "load", message: "kiwi", stack: "at plum", teardownError: null },
        output: "pear\n",
      });

      const { code, stdout, stderr } = await command(dir, ["sort.bench.ts"], {
        startChild: failsListing,
      });

      expect({ code, stdout, stderrLines: linesOf(stderr) }).toStrictEqual({
        code: 2,
        stdout: "",
        stderrLines: [naming("sort.bench.ts"), "at plum", "pear", naming("sort.bench.ts")],
      });
    });
  });

  describe("when --help is given", () => {
    it("exits 0 with output on stdout and nothing on stderr", async () => {
      const dir = workspace();

      const { code, stdout, stderr } = await command(dir, ["--help"], {
        startChild: startsNoChild,
      });

      expect({ code, printed: stdout.length > 0, stderr }).toStrictEqual({
        code: 0,
        printed: true,
        stderr: "",
      });
    });
  });

  describe("when --list is given", () => {
    it("prints each selected case id, in selection order, running no case", async () => {
      const dir = workspace();

      const ended = await command(dir, ["--list", ...FILES], {
        startChild: startsNoCase,
      });

      expect({ code: ended.code, stdout: ended.stdout }).toStrictEqual({
        code: 0,
        stdout: "sort/fast\nparse/fast\n",
      });
    });
  });

  describe("when REPSET_CALLS_PER_SAMPLE is set", () => {
    const NAME = "REPSET_CALLS_PER_SAMPLE";
    const MAX = Number.MAX_SAFE_INTEGER;

    it("asks each measuring child of a run for its count when set to the largest safe integer", async () => {
      vi.stubEnv(NAME, String(MAX));
      const counts: (number | undefined)[] = [];
      const keepsCount = starter((request, runtime, options) => {
        if (request.mode === "measure") counts.push(request.callsPerSample);
        return measuresAll(runtime, request, options);
      });

      const { code } = await command(workspace(), FILES, {
        startChild: keepsCount,
      });

      expect({ code, counts }).toStrictEqual({ code: 0, counts: [MAX, MAX] });
    });

    it("exits 2 on an exponent, naming the value on stderr, with no child", async () => {
      vi.stubEnv(NAME, "1e3");

      const { code, stdout, stderr } = await command(workspace(), ["sort.bench.ts"], {
        startChild: startsNoChild,
      });

      expect({ code, stdout, stderr }).toStrictEqual({
        code: 2,
        stdout: "",
        stderr: naming(NAME, "1e3"),
      });
    });
  });

  describe("when a measured case fails", () => {
    it("exits 1", async () => {
      const dir = workspace();

      const { code } = await command(dir, FILES, { startChild: failsParse });

      expect(code).toBe(1);
    });
  });

  describe("when a contest's contenders return different results", () => {
    it("prints the contest as not judged and exits 0", async () => {
      const { code, stdout } = await command(workspace(), ["sort.bench.ts"], {
        startChild: listsContest,
        startReturnedValue: returnsPerContender({ join: 1, loop: 2, plus: 1 }),
      });

      expect({
        code,
        notJudged: linesOf(stdout).filter((line) => line.startsWith("not judged:")),
      }).toStrictEqual({ code: 0, notJudged: [naming("join", "loop", "plus", "same result")] });
    });
  });

  describe("when --once runs a contest", () => {
    /** Runs `concat` with `--once`, its contenders answering as `startReturnedValue` does, and gives the exit code and the lines after those of its three cases per runtime. */
    async function checkedOnce(
      startReturnedValue: StartReturnedValue,
      runtimes = "node",
    ): Promise<{ code: number; lines: string[] }> {
      const { code, stdout } = await command(
        workspace(),
        ["--once", "--runtime", runtimes, "sort.bench.ts"],
        { startChild: listsContest, startReturnedValue, findRuntime: findChromiumBuilds },
      );
      return { code, lines: linesOf(stdout).slice(3 * runtimes.split(",").length) };
    }

    it("names the contenders of a contest whose results differ, then each it could not compare and why, exiting 0", async () => {
      const ended = await checkedOnce(returnsPerContender({ join: 1, loop: 2, plus: () => 1 }));

      expect(ended).toStrictEqual({
        code: 0,
        lines: [
          naming("concat", "node", "join", "loop", "plus", "same result"),
          naming("concat", "node", "plus", "function"),
        ],
      });
    });

    it("prints no line on a contest whose contenders return the same", async () => {
      const ended = await checkedOnce(returnsPerContender({ join: 1, loop: 1, plus: 1 }));

      expect(ended).toStrictEqual({ code: 0, lines: [] });
    });

    it("names each runtime's version in those lines when the run names a runtime more than once", async () => {
      const { lines } = await checkedOnce(
        returnsPerContender({ join: 1, loop: 2, plus: 1 }),
        CHROMIUM_TWICE,
      );

      expect(lines).toStrictEqual([
        naming("concat", "chromium", chromiumVersionOf("chromium"), "same result"),
        naming("concat", "chromium", chromiumVersionOf(OLDEST_CHROMIUM), "same result"),
      ]);
    });

    it("prints a contender's failure as a failed case, exiting 1", async () => {
      const ended = await command(workspace(), ["--once", "sort.bench.ts"], {
        startChild: listsContest,
        startReturnedValue: checkStarter(({ id }) =>
          id === "concat/loop" ? failedOutcome("fn", "kiwi") : returnedOutcome(1),
        ),
      });

      expect({ code: ended.code, lines: linesOf(ended.stdout) }).toStrictEqual({
        code: 1,
        lines: [
          naming("node", "concat/join"),
          naming("node", "concat/loop", "fn", "kiwi"),
          naming("node", "concat/plus"),
        ],
      });
    });
  });

  describe("when --once is given", () => {
    it("prints one line per case, naming a failure's phase and message, exiting 1", async () => {
      const dir = workspace();

      const { code, stdout } = await command(dir, ["--once", ...FILES], {
        startChild: failsParse,
      });

      expect({ code, lines: linesOf(stdout) }).toStrictEqual({
        code: 1,
        lines: [naming("node", "sort/fast"), naming("node", "parse/fast", "fn", "kiwi")],
      });
    });

    it("exits 0 when every case passes", async () => {
      const dir = workspace();

      const { code } = await command(dir, ["--once", ...FILES]);

      expect(code).toBe(0);
    });

    it("names each line's version when the run names a runtime more than once", async () => {
      const plain = chromiumVersionOf("chromium");
      const oldest = chromiumVersionOf(OLDEST_CHROMIUM);

      const { stdout } = await command(
        workspace(),
        ["--once", "--runtime", CHROMIUM_TWICE, ...FILES],
        { startChild: failsParse, findRuntime: findChromiumBuilds },
      );

      expect(linesOf(stdout)).toStrictEqual([
        naming("chromium", plain, "sort/fast"),
        naming("chromium", plain, "parse/fast", "fn", "kiwi"),
        naming("chromium", oldest, "sort/fast"),
        naming("chromium", oldest, "parse/fast", "fn", "kiwi"),
      ]);
    });

    it("names no version when the run names each runtime once", async () => {
      const versions = [found("node").version, chromiumVersionOf(OLDEST_CHROMIUM)];

      const { stdout } = await command(workspace(), ["--once", "--runtime", EACH_ONCE, ...FILES], {
        findRuntime: findChromiumBuilds,
      });

      const lines = linesOf(stdout);
      expect({
        count: lines.length,
        versioned: lines.filter((line) => versions.some((version) => line.includes(version))),
      }).toStrictEqual({ count: 4, versioned: [] });
    });
  });

  describe("on a terminal stderr", () => {
    const TIMERS = ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] as const;

    beforeEach(() => {
      stubColorTerminalEnv();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    interface SizedTerminal extends ReturnType<typeof terminal> {
      readonly columns: number;
    }

    /** A stream stand-in for a terminal `columns` wide, with nothing written yet. */
    function terminalOf(columns: number): SizedTerminal {
      return Object.assign(terminal(), { columns });
    }

    /** The rows a terminal shows for `text`: a carriage return rewrites its row from the start. */
    function screen(text: string): string[] {
      return text
        .split("\n")
        .map((row) => stripVTControlCharacters(row.slice(row.lastIndexOf("\r") + 1)));
    }

    /** The row a terminal shows last for `text`: the live line while one is drawn. */
    function lastRow(text: string): string {
      return screen(text).at(-1) ?? "";
    }

    /** Wraps `start` to keep the rows `stderr` shows in `screens` as each child starts. */
    function watching(
      stderr: { readonly text: string },
      screens: string[][],
      start: StartChild,
    ): StartChild {
      return async (runtime, request, options) => {
        screens.push(screen(stderr.text));
        return start(runtime, request, options);
      };
    }

    /** A matcher for a row that contains `text`, ignoring the indicator frame before it. */
    const live = (text: string): unknown => expect.stringContaining(text);
    const listing = [[live("[1/2] listing sort.bench.ts")], [live("[2/2] listing parse.bench.ts")]];

    it.each([
      {
        run: "a measuring run",
        args: [],
        screens: [
          ...listing,
          [live("[1/2] measuring sort/fast on node")],
          [live("[2/2] measuring parse/fast on node")],
        ],
      },
      {
        run: "a --once run",
        args: ["--once"],
        screens: [
          ...listing,
          [live("[1/2] running sort/fast on node")],
          [live("[2/2] running parse/fast on node")],
        ],
      },
    ])(
      "shows one counted live line per child of $run, leaving nothing on stderr once it ends",
      async ({ args, screens }) => {
        const stderr = terminalOf(80);
        const seen: string[][] = [];

        await command(workspace(), [...args, ...FILES], {
          stderr,
          startChild: watching(stderr, seen, failsParse),
        });

        expect({ seen, final: screen(stderr.text) }).toStrictEqual({ seen: screens, final: [""] });
      },
    );

    it.each([
      {
        run: "names Chromium twice, naming each runtime's version",
        runtimes: CHROMIUM_TWICE,
        on: [
          `chromium ${chromiumVersionOf("chromium")}`,
          `chromium ${chromiumVersionOf(OLDEST_CHROMIUM)}`,
        ],
      },
      {
        run: "names each runtime once, naming no version",
        runtimes: EACH_ONCE,
        on: ["node", "chromium"],
      },
    ])(
      "shows each measuring child's runtime on its live line when the run $run",
      async ({ runtimes, on }) => {
        const stderr = terminalOf(80);
        const seen: string[][] = [];

        await command(workspace(), ["--runtime", runtimes, ...FILES], {
          stderr,
          findRuntime: findChromiumBuilds,
          startChild: watching(stderr, seen, measuresAll),
        });

        const measuring = seen
          .map((rows) => rows.at(-1) ?? "")
          .filter((row) => row.includes("measuring"));
        expect(measuring).toStrictEqual(
          on.flatMap((runtime) =>
            ["sort/fast", "parse/fast"].map((id) =>
              expect.stringMatching(
                new RegExp(`measuring ${escapedPattern(`${id} on ${runtime}`)}\\s*$`, "u"),
              ),
            ),
          ),
        );
      },
    );

    it.each([
      {
        run: "a measuring run",
        args: ["--contest-repetition-count", "1"],
        doing: "checking",
        of: 6,
      },
      { run: "a --once run", args: ["--once"], doing: "running", of: 3 },
    ])(
      "shows a counted live line naming the contender and the runtime as $run asks what each contender returns",
      async ({ args, doing, of }) => {
        const stderr = terminalOf(80);
        const seen: string[] = [];

        await command(workspace(), [...args, "sort.bench.ts"], {
          stderr,
          startChild: listsContest,
          startReturnedValue: checkStarter(() => {
            seen.push(lastRow(stderr.text));
            return returnedOutcome(1);
          }),
        });

        expect(seen).toStrictEqual([
          live(`[1/${of}] ${doing} concat/join on node`),
          live(`[2/${of}] ${doing} concat/loop on node`),
          live(`[3/${of}] ${doing} concat/plus on node`),
        ]);
      },
    );

    it("lowers the live line's total by the repetitions a failed contender will not run, keeping its started count", async () => {
      const stderr = terminalOf(80);
      const seen: string[][] = [];
      const loopFailsInRepetitionTwo = listingStarter(
        [contender("join"), contender("loop"), contender("plus")],
        failsLoopInRepetitionTwo(),
      );

      await command(workspace(), ["--contest-repetition-count", "4", "sort.bench.ts"], {
        stderr,
        startChild: watching(stderr, seen, loopFailsInRepetitionTwo),
      });

      const counts = seen.slice(1).map((rows) =>
        /\[(\d+)\/(\d+)\]/u
          .exec(rows.at(-1) ?? "")
          ?.slice(1)
          .map(Number),
      );
      expect({
        started: counts.map((count) => count?.[0]),
        first: counts.at(0)?.[1],
        last: counts.at(-1)?.[1],
      }).toStrictEqual({
        started: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
        first: 15,
        last: 13,
      });
    });

    it("redraws the live line with the next indicator frame as time passes", async () => {
      vi.useFakeTimers({ toFake: [...TIMERS] });
      const stderr = terminalOf(80);
      const rows: string[] = [];
      const waits = starter(async (request, runtime, options) => {
        rows.push(lastRow(stderr.text));
        await vi.advanceTimersToNextTimerAsync();
        rows.push(lastRow(stderr.text));
        return measuresAll(runtime, request, options);
      });

      await command(workspace(), ["sort.bench.ts"], { stderr, startChild: waits });

      const line = live("[1/1] measuring sort/fast on node");
      expect({ moved: rows[0] !== rows[1], rows }).toStrictEqual({
        moved: true,
        rows: [line, line],
      });
    });

    it("cuts a live line holding wide characters to the terminal's columns", async () => {
      const dir = workspace();
      const file = "水果水果水果水果水果.bench.ts";
      writeFileSync(join(dir, file), "");
      const stderr = terminalOf(20);
      const seen: string[][] = [];
      const lists = fakeStarter(
        () => ({ id: "fruit/fast", setupPerCall: false }),
        () => ranOnce,
      );

      await command(dir, ["--list", file], { stderr, startChild: watching(stderr, seen, lists) });

      const row = seen[0]?.at(-1) ?? "";
      // Each Han character is one UTF-16 unit drawn two columns wide.
      const columns = row.length + (row.match(/\p{Script=Han}/gu)?.length ?? 0);
      expect({ shown: row.includes("水"), fits: columns < 20 }).toStrictEqual({
        shown: true,
        fits: true,
      });
    });

    it("shows the live line's text on a terminal that reports 0 columns", async () => {
      const stderr = terminalOf(0);
      const seen: string[][] = [];

      await command(workspace(), FILES, {
        stderr,
        startChild: watching(stderr, seen, failsParse),
      });

      expect(seen.slice(0, listing.length)).toStrictEqual(listing);
    });

    it("prints the lines a stderr that is not a terminal gets when TERM is dumb", async () => {
      vi.stubEnv("TERM", "dumb");

      const { stderr } = await command(workspace(), FILES, {
        startChild: failsParse,
        stderr: terminalOf(80),
      });

      expect(linesOf(stderr)).toStrictEqual([
        "listing sort.bench.ts",
        "listing parse.bench.ts",
        "measuring sort/fast on node",
        "measuring parse/fast on node",
      ]);
    });

    it("clears the live line before printing a failed listing's error", async () => {
      const stderr = terminalOf(80);
      const failsListing: StartChild = async () => failedOutcome("load", "kiwi");

      const { code } = await command(workspace(), ["sort.bench.ts"], {
        startChild: failsListing,
        stderr,
      });

      expect({ code, screen: screen(stderr.text) }).toStrictEqual({
        code: 2,
        screen: [expect.stringMatching(/^repset: /u), ""],
      });
    });

    it("stops the live line before rejecting with an error that is not a ConfigError", async () => {
      vi.useFakeTimers({ toFake: [...TIMERS] });
      const stderr = terminalOf(80);
      const error = new Error("kiwi");
      let tickingAtCrash = false;
      const crashes = starter(() => {
        tickingAtCrash = vi.getTimerCount() > 0;
        throw error;
      });

      const ended = command(workspace(), ["sort.bench.ts"], { stderr, startChild: crashes });

      await expect(ended).rejects.toBe(error);
      expect({
        tickingAtCrash,
        timersLeft: vi.getTimerCount(),
        last: lastRow(stderr.text),
      }).toStrictEqual({ tickingAtCrash: true, timersLeft: 0, last: "" });
    });
  });

  describe("on an interrupt", () => {
    it("exits 130 on SIGINT while the config file is still loading, starting no child", async () => {
      const dir = workspace();
      writeFileSync(
        join(dir, "repset.config.mjs"),
        'process.emit("config-loading");\nawait new Promise(() => {});\n',
      );
      const signals = new EventEmitter();
      const loading = new Promise<void>((resolve) => {
        process.once("config-loading", resolve);
      });

      const ending = command(dir, FILES, { signals, startChild: startsNoChild });
      await loading;
      signals.emit("SIGINT");
      const { code, stdout, stderr } = await ending;

      expect({ code, stdout, stderr }).toStrictEqual({ code: 130, stdout: "", stderr: "" });
    });

    it("exits 130 on SIGINT in a --list run, printing nothing on stdout", async () => {
      const dir = workspace();
      const signals = new EventEmitter();
      const stops: StartChild = async () => {
        signals.emit("SIGINT");
        return stopped;
      };

      const ended = await command(dir, ["--list", "sort.bench.ts"], { signals, startChild: stops });

      expect({ code: ended.code, stdout: ended.stdout }).toStrictEqual({ code: 130, stdout: "" });
    });

    it("prints a contender that failed before SIGINT in its contest's block", async () => {
      const signals = new EventEmitter();
      let loopFailed = false;
      const loopFailsThenStops = listingStarter(
        [contender("join"), contender("loop")],
        (request) => {
          if (request.id === "concat/loop") {
            loopFailed = true;
            return failedOutcome("fn", "kiwi");
          }
          if (!loopFailed) return measuredOutcome(4656);
          signals.emit("SIGINT");
          return stopped;
        },
      );

      const ended = await command(workspace(), ["sort.bench.ts"], {
        signals,
        startChild: loopFailsThenStops,
      });

      const lines = linesOf(ended.stdout);
      expect({
        code: ended.code,
        heading: lines.some((line) => /^concat(?:\s|$)/u.test(line)),
        loop: lines.filter((line) => line.includes("kiwi")),
      }).toStrictEqual({
        code: 130,
        heading: true,
        loop: [expect.stringMatching(/^loop +│ \S.* kiwi$/u)],
      });
    });
  });
});

describe("countFrom", () => {
  it.each([
    { text: "0", least: undefined, expected: undefined },
    { text: "0", least: 0, expected: 0 },
    { text: String(Number.MAX_SAFE_INTEGER + 1), least: undefined, expected: undefined },
  ])("reads $text at a least count of $least as $expected", ({ text, least, expected }) => {
    const count = countFrom(text, least);

    expect(count).toBe(expected);
  });
});
