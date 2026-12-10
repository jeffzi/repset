import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { NOT_AVAILABLE } from "../../scripts/design/contests/report.js";
import {
  type AwaitProcess,
  runBuiltRepset,
  runTopLevelAwait,
} from "../../scripts/design/timing/top-level-await.js";
import type { Result } from "../../src/report.js";
import { property } from "../../src/utils.js";
import { cellAt, tableOf } from "../contest-scripts.js";
import { builtProject } from "../design-series.js";
import { failed, flatStats, measured, reportOf, type Runtime } from "../report-results.js";
import {
  capturedRun,
  compressMatching,
  fakeRunner,
  filesUnder,
  type Machine,
  processAt,
} from "../round-series.js";
import { SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { temporaryDir } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

const DIR_PREFIX = "design-top-level-await-";

/**
 * The three bodies both bench files register, each scaled so a body's readings never fall near
 * another's.
 */
const BODY_SCALES = { each: 1, inlined: 10, "square-roots": 1000 } as const;

type Body = keyof typeof BODY_SCALES;

const BODIES: readonly Body[] = ["each", "inlined", "square-roots"];

const SEVEN_ROUNDS = ["--rounds", "7"];

const NODE = ["--runtime", "node"];

/** What a fake process reads for a body of scale 1 in `round` from `file`, in ns per call. */
type Reading = (round: number, file: AwaitProcess["file"]) => number;

/** A reading that differs from round to round and from file to file. */
const VARIED: Reading = (round, file) => 100 + round + (file === "waiting" ? 3 : 0);

/**
 * The power of 1.01 the waiting file reads over the plain one, per round from 1: one round reads
 * faster.
 */
const RATIO_POWERS = [4, -1, 7, 2, 6, 3, 5] as const;

/**
 * The plain file reads 100 plus 10 per round; the waiting file reads that times 1.01^k, `k` from
 * `RATIO_POWERS`.
 */
const RATIO_READING: Reading = (round, file) => {
  const plain = 100 + 10 * round;
  return file === "plain" ? plain : plain * 1.01 ** (RATIO_POWERS[round - 1] ?? 0);
};

/** The failure a failed body's report holds; `body` must name a `BODIES` entry to be failed. */
const FAILURE = { body: "inlined", phase: "fn", message: "kiwi" } as const;

/**
 * The report one process writes, each body reading `reading` times its scale, the `FAILURE` body
 * failed when `bodyFailed`.
 */
function reportText(process: AwaitProcess, reading: Reading, bodyFailed = false): string {
  const results = BODIES.map((body) =>
    bodyFailed && body === FAILURE.body
      ? failed(body, FAILURE.phase, FAILURE.message)
      : measured(
          body,
          process.runtime,
          flatStats(BODY_SCALES[body] * reading(process.round, process.file)),
        ),
  );
  return JSON.stringify(reportOf(results, { runtimes: [process.runtime] }));
}

/**
 * Runs the script on a fake runner and machine; returns status, lines, errors and processes. A
 * process writes the report of `results` when given, and exits 1 when it fails, else 0.
 */
async function compared(
  args: readonly string[],
  {
    reading = VARIED,
    fails = () => false,
    bodyFails = () => false,
    results,
    machine = {},
  }: {
    reading?: Reading;
    fails?: (process: AwaitProcess) => boolean;
    bodyFails?: (process: AwaitProcess) => boolean;
    results?: (process: AwaitProcess) => Result[];
    machine?: Machine;
  } = {},
) {
  const runner = fakeRunner((process: AwaitProcess) => {
    const bodyFailed = bodyFails(process);
    writeFileSync(
      process.reportPath,
      results === undefined
        ? reportText(process, reading, bodyFailed)
        : JSON.stringify(reportOf(results(process), { runtimes: [process.runtime] })),
    );
    return fails(process) || bodyFailed ? 1 : 0;
  }, machine);
  const run = await capturedRun(machine, (input) =>
    runTopLevelAwait(args, { runProcess: runner.runProcess, ...input }),
  );
  return { ...run, processes: runner.processes };
}

/** The cell under `column` of the table headed `title`, in the row whose first cells are `keys`. */
function cellOf(
  lines: readonly string[],
  title: string,
  column: string,
  ...keys: string[]
): string | undefined {
  return cellAt(tableOf(lines, title), column, ...keys);
}

describe("runTopLevelAwait", () => {
  it("runs each file once per round on each default runtime", async () => {
    const run = await compared(["--rounds", "2"]);

    expect(
      run.processes.map(({ round, runtime, file }) => `${round} ${runtime} ${file}`).toSorted(),
    ).toStrictEqual(
      [1, 2].flatMap((round) =>
        ["bun", "node"].flatMap((runtime) =>
          ["plain", "waiting"].map((file) => `${round} ${runtime} ${file}`),
        ),
      ),
    );
  });

  it("alternates the files' order by round, for each runtime", async () => {
    const run = await compared(["--rounds", "3"]);

    const orders = ["node", "bun"].map((runtime) =>
      [1, 2, 3].map((round) =>
        run.processes
          .filter((process) => process.runtime === runtime && process.round === round)
          .map(({ file }) => file),
      ),
    );
    expect({
      files: orders.map(([first = []]) => new Set(first).size),
      orders,
    }).toStrictEqual({
      files: [2, 2],
      orders: orders.map(([first = []]) => [first, first.toReversed(), first]),
    });
  });

  it("accepts 100 rounds", async () => {
    const run = await compared(["--rounds", "100"]);

    expect({
      status: run.status,
      rounds: new Set(run.processes.map(({ round }) => round)).size,
    }).toStrictEqual({ status: 0, rounds: 100 });
  });

  describe("the processes table", () => {
    it.each([{ file: "waiting", median: 142.814 }])(
      "prints the $file file's median over rounds of each body's reading",
      async ({ file, median }) => {
        const run = await compared([...SEVEN_ROUNDS, ...NODE], { reading: RATIO_READING });

        const cell = cellOf(run.lines, "# processes", "median", "each", "node", file);
        expect(Number(cell)).toBeCloseTo(median, 1);
      },
    );
  });

  describe("the estimates table", () => {
    it("prints the Hodges–Lehmann ratio of the waiting file over the plain one, its high bound, level, p and slower rounds", async () => {
      const run = await compared([...SEVEN_ROUNDS, ...NODE], { reading: RATIO_READING });

      expect(
        ["ratio", "high", "level", "p", "slower"].map((column) =>
          cellOf(run.lines, "# estimates", column, "square-roots", "node"),
        ),
      ).toStrictEqual(["+4.06 %", "+7.21 %", "98.3 %", "0.0313", "6 of 7"]);
    });

    it("counts a round the two files read alike as not slower", async () => {
      const run = await compared([...SEVEN_ROUNDS, ...NODE], {
        reading: (round, file) => (file === "waiting" && round > 1 ? 1.01 : 1) * (100 + round),
      });

      expect(cellOf(run.lines, "# estimates", "slower", "square-roots", "node")).toBe("6 of 7");
    });

    it.each([{ runtimes: [], level: "99.2 %" }])(
      "sets the level at 1 less 0.05 over the bodies times the runtimes: $level",
      async ({ runtimes, level }) => {
        const run = await compared(["--rounds", "12", ...runtimes]);

        expect(cellOf(run.lines, "# estimates", "level", "each", "node")).toBe(level);
      },
    );
  });

  describe("the rounds table", () => {
    it("prints the rounds run, the margin, the half-width reached and the fewest rounds that fit the margin", async () => {
      const run = await compared([...SEVEN_ROUNDS, ...NODE], { reading: RATIO_READING });

      expect(
        ["rounds", "margin", "half-width", "needed"].map((column) =>
          cellOf(run.lines, "# rounds each", column, "square-roots", "node"),
        ),
      ).toStrictEqual(["7", "1.00 %", "4.10 %", "118"]);
    });
  });

  describe("when a process fails", () => {
    /** Runs seven rounds on Node whose round-2 process of the waiting file fails. */
    function failingSecondWaiting() {
      return compared([...SEVEN_ROUNDS, ...NODE], {
        fails: ({ round, file }) => round === 2 && file === "waiting",
      });
    }

    it("returns 2 naming its round and file", async () => {
      const run = await failingSecondWaiting();

      expect({
        status: run.status,
        named: run.errors.some(
          (text) => wordsInOrder("round", 2).test(text) && text.includes("waiting"),
        ),
      }).toStrictEqual({ status: 2, named: true });
    });

    it("runs no later process", async () => {
      const run = await failingSecondWaiting();

      const last = run.processes.at(-1);
      expect({ round: last?.round, file: last?.file }).toStrictEqual({ round: 2, file: "waiting" });
    });

    it("returns 2 naming the failed body's phase and message after its round and file when repset exits 1 on it", async () => {
      const run = await compared([...SEVEN_ROUNDS, ...NODE], {
        bodyFails: ({ round, file }) => round === 2 && file === "waiting",
      });

      expect({
        status: run.status,
        named: run.errors.some(
          (text) =>
            wordsInOrder("round", 2).test(text) &&
            wordsInOrder("waiting", FAILURE.phase, FAILURE.message).test(text),
        ),
      }).toStrictEqual({ status: 2, named: true });
    });

    it.each([
      {
        problem: "a body missing from its report",
        results: (runtime: Runtime) => [
          measured("each", runtime, flatStats(100)),
          measured("square-roots", runtime, flatStats(100)),
        ],
      },
      {
        problem: "a body with no time",
        results: (runtime: Runtime) =>
          BODIES.map((body) => measured(body, runtime, body === "inlined" ? null : flatStats(100))),
      },
    ])("returns 2 naming its file and the body at $problem", async ({ results }) => {
      const run = await compared([...SEVEN_ROUNDS, ...NODE], {
        results: ({ runtime }) => results(runtime),
      });

      const { file } = processAt(run.processes, 1);
      expect({
        status: run.status,
        named: run.errors.some(
          (text) => wordsInOrder("round", 1).test(text) && wordsInOrder(file, "inlined").test(text),
        ),
      }).toStrictEqual({ status: 2, named: true });
    });
  });

  describe("--out and --from", () => {
    it("prints from kept reports compressed for publishing the same lines", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const measuredRun = await compared([...SEVEN_ROUNDS, ...NODE, "--out", out], {
        reading: RATIO_READING,
      });
      compressMatching(out, /^round-\d+-(?:node|bun)-(?:plain|waiting)\.json$/u);

      const kept = await compared(["--from", out]);

      expect({ status: kept.status, lines: kept.lines }).toStrictEqual({
        status: 0,
        lines: measuredRun.lines,
      });
    });

    it.each(["plain", "waiting"] as const)(
      "prints n/a for the ratio and p of a cell whose kept reports hold no %s reading",
      async (file) => {
        const out = temporaryDir(DIR_PREFIX);
        await compared([...SEVEN_ROUNDS, ...NODE, "--out", out]);
        for (const path of filesUnder(out).filter((name) => name.endsWith(`-${file}.json`))) {
          rmSync(join(out, path));
        }

        const run = await compared(["--from", out]);

        expect(
          ["ratio", "p"].map((column) => cellOf(run.lines, "# estimates", column, "each", "node")),
        ).toStrictEqual([NOT_AVAILABLE, NOT_AVAILABLE]);
      },
    );

    it("returns 2 naming the phase and message of a kept report's failed body", async () => {
      const out = temporaryDir(DIR_PREFIX);
      await compared([...SEVEN_ROUNDS, ...NODE, "--out", out]);
      const kept = filesUnder(out).find((path) => /^round-0*3-node-waiting\.json$/u.test(path));
      if (kept === undefined) throw new Error(`expected round 3's node waiting report in ${out}`);
      writeFileSync(
        join(out, kept),
        reportText({ round: 3, runtime: "node", file: "waiting", reportPath: "" }, VARIED, true),
      );

      const run = await compared(["--from", out]);

      expect({
        status: run.status,
        named: run.errors.some((text) =>
          wordsInOrder("waiting", FAILURE.phase, FAILURE.message).test(text),
        ),
      }).toStrictEqual({ status: 2, named: true });
    });
  });

  it("runs with --resume only the rounds after the last accepted one", async () => {
    const root = builtProject();
    const out = temporaryDir(DIR_PREFIX);
    await compared([...SEVEN_ROUNDS, ...NODE, "--out", out], {
      machine: { root },
      fails: ({ round }) => round === 3,
    });

    const run = await compared([...SEVEN_ROUNDS, ...NODE, "--out", out, "--resume"], {
      machine: { root },
    });

    expect({
      status: run.status,
      rounds: [...new Set(run.processes.map(({ round }) => round))],
    }).toStrictEqual({ status: 0, rounds: [3, 4, 5, 6, 7] });
  });
});

/** The sorted ids of the results in the report at `path`, and whether each has a median above 0. */
function reportedBodies(path: string): { ids: string[]; timed: boolean } {
  const report: unknown = JSON.parse(readFileSync(path, "utf8"));
  const results = property(report, "results");
  const list: unknown[] = Array.isArray(results) ? results : [];
  return {
    ids: list.map((result) => String(property(result, "id"))).toSorted(),
    timed: list.every((result) => {
      const median = property(property(result, "time"), "median");
      return typeof median === "number" && median > 0;
    }),
  };
}

describe("runBuiltRepset", () => {
  it(
    "runs the waiting bench file, whose report times each, inlined and square-roots",
    { timeout: SPAWN_TIMEOUT_MS },
    async () => {
      const dir = temporaryDir(DIR_PREFIX);
      const reportPath = join(dir, "report.json");

      const end = await runBuiltRepset({ round: 1, runtime: "node", file: "waiting", reportPath });

      expect({ end, report: reportedBodies(reportPath) }).toStrictEqual({
        end: { status: 0, signal: null },
        report: { ids: ["each", "inlined", "square-roots"], timed: true },
      });
    },
  );
});
