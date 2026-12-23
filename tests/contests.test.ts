import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import type { ChildError } from "../src/child-protocol.js";
import type { Outcome } from "../src/children.js";
import { DEFAULT_MIN_SAMPLES, DEFAULT_MIN_TIME } from "../src/measure/measure.js";
import type { Report, Result } from "../src/report.js";
import {
  answered,
  APPLE,
  BANANA,
  type CaseToList,
  checkStarter,
  contender,
  failedOutcome,
  failsLoopInRepetitionTwo,
  listed,
  listingStarter,
  measured,
  measuredOutcome,
  type Readings,
  returnedOutcome,
  returnsPerContender,
  stopped,
} from "./fake-children.js";
import { discoveryFixture, ROOT } from "./fixture-path.js";
import { repeated } from "./repeated.js";
import { reportAt } from "./report-file.js";
import { bytesPerCall, nsPerCall } from "./report-results.js";
import { type Answer, JOIN, LOOP, PLUS, type RunInput, runCases, runHere } from "./run-here.js";
import { runCli } from "./run-to-end.js";
import { SPAWN_TIMEOUT_MS } from "./spawn-limits.js";
import { temporaryProject } from "./temporary-dir.js";

/** Each measurement of `result` as its repetition, its order in the repetition and its median. */
function measurementsOf(result: Result): (number | null)[][] {
  return result.measurements.map((measurement) => [
    measurement.repetition,
    measurement.orderInRepetition,
    measurement.time?.stats.median ?? null,
  ]);
}

/** The result of case `id` in `report`. */
function resultOf(report: Report, id: string): Result | undefined {
  return report.results.find((result) => result.id === id);
}

/** An answer reading, for each contender key, the medians `readings` gives it, the fake child's defaults otherwise. */
function readsPerContender(readings: Readonly<Record<string, Readings>>): Answer {
  return (request) => answered(request, readings[request.id.slice("concat/".length)]);
}

/** What a contender's child answers in one repetition: its median, or `null` to fail. */
type Answered = number | null;

/** An outcome in which the child measured its case on the fake 41.7 ns timer at `callsPerSample` calls per sample. */
function sampledOutcome(callsPerSample: number): Outcome {
  const result = measured(4656);
  const sampling = { ...result.time.sampling, callsPerSample };
  return { status: "ok", result: { ...result, time: { ...result.time, sampling } }, output: "" };
}

/** How many entries of `items` equal `item`. */
function countOf(items: readonly string[], item: string): number {
  return items.filter((candidate) => candidate === item).length;
}

/** Runs the contest `concat`, its contenders listed in key order, each child answered by repetition. */
async function judge(
  byRepetition: Readonly<Record<string, readonly Answered[]>>,
  input: Partial<RunInput> = {},
  cases: readonly CaseToList[] = Object.keys(byRepetition).map((key) => contender(key)),
): Promise<Report> {
  const { report } = await runCases(cases, input, (request, call) => {
    const scheduled = byRepetition[request.id.slice("concat/".length)]?.[call];
    const median = scheduled === undefined ? 4656 : scheduled;
    if (median === null) return failedOutcome("fn", "kiwi");
    return measuredOutcome(median);
  });
  return report;
}

describe("run", () => {
  describe("when a contest runs", () => {
    it("gives each contender one measurement per repetition in run order", async () => {
      const byRepetition: Record<string, number[]> = {
        "concat/join": [50, 10, 40, 20],
        "concat/loop": [30, 60, 5, 70],
      };
      const answer: Answer = (request, call) => {
        return measuredOutcome(byRepetition[request.id]?.[call] ?? 0);
      };

      const { report, started } = await runCases(
        [JOIN, LOOP],
        { contestRepetitionCount: 4 },
        answer,
      );

      const expectedOf = (id: "concat/join" | "concat/loop"): unknown[] => {
        const orders = started.flatMap((startedId, index) =>
          startedId === id ? [(index % 2) + 1] : [],
        );
        const measurements = orders.map((order, repetition) => [
          repetition + 1,
          order,
          byRepetition[id]?.[repetition],
        ]);
        return [id, measurements];
      };
      expect(
        report.results
          .toSorted((left, right) => left.id.localeCompare(right.id))
          .map((result) => [result.id, measurementsOf(result)]),
      ).toStrictEqual([expectedOf("concat/join"), expectedOf("concat/loop")]);
    });

    it.each([
      { repetitions: 3, medians: { "concat/join": 40, "concat/loop": 30 } },
      { repetitions: 4, medians: { "concat/join": 30, "concat/loop": 45 } },
    ])(
      "gives each contender the median of its repetitions' medians over $repetitions repetitions",
      async ({ repetitions, medians }) => {
        const byRepetition: Record<string, number[]> = {
          "concat/join": [50, 10, 40, 20],
          "concat/loop": [30, 60, 5, 70],
        };
        const answer: Answer = (request, call) => {
          return measuredOutcome(byRepetition[request.id]?.[call] ?? 0);
        };

        const { report } = await runCases(
          [JOIN, LOOP],
          { contestRepetitionCount: repetitions },
          answer,
        );

        expect(
          report.results
            .toSorted((left, right) => left.id.localeCompare(right.id))
            .map((result) => [result.id, result.name, result.contender, result.time]),
        ).toStrictEqual([
          ["concat/join", "concat", "join", nsPerCall(medians["concat/join"])],
          ["concat/loop", "concat", "loop", nsPerCall(medians["concat/loop"])],
        ]);
      },
    );

    it("gives each contender the timer's step per call of its repetition with the fewest calls per sample", async () => {
      const callsPerSample = [4, 1, 2];

      const { report } = await runCases(
        [JOIN, LOOP],
        { contestRepetitionCount: callsPerSample.length },
        (_request, call) => sampledOutcome(callsPerSample[call] ?? Number.NaN),
      );

      expect(report.results.map((result) => [result.id, result.time?.resolution])).toStrictEqual([
        ["concat/join", 41.7],
        ["concat/loop", 41.7],
      ]);
    });

    describe("when the repetition orders are drawn", () => {
      it("records the seed drawn when the run starts", async () => {
        const { report } = await runCases([JOIN, LOOP], { drawSeed: () => 1234 });

        expect(report.options.seed).toBe(1234);
      });

      it("starts the measuring children in the seed's own order, asking each for its case alone, once the results were checked", async () => {
        const { asked } = await runCases([APPLE, JOIN, LOOP, PLUS], {
          contestRepetitionCount: 4,
          runtimes: ["node", "bun"],
          startReturnedValue: returnsPerContender({ join: 1, loop: 2, plus: () => 1 }),
        });

        // What the seed gives when nothing else draws from it.
        const orders = [
          ["apple"],
          ["concat/plus", "concat/join", "concat/loop"],
          ["concat/plus", "concat/loop", "concat/join"],
          ["concat/plus", "concat/loop", "concat/join"],
          ["concat/join", "concat/loop", "concat/plus"],
          ["apple"],
          ["concat/loop", "concat/join", "concat/plus"],
          ["concat/loop", "concat/join", "concat/plus"],
          ["concat/plus", "concat/join", "concat/loop"],
          ["concat/join", "concat/loop", "concat/plus"],
        ];
        expect(asked).toStrictEqual(
          orders.flat().map((id) => ({
            mode: "measure",
            file: discoveryFixture("zeta.bench.ts"),
            id,
            minTime: DEFAULT_MIN_TIME,
            minSamples: DEFAULT_MIN_SAMPLES,
            time: true,
            memory: false,
            retained: false,
            callsPerSample: undefined,
          })),
        );
      });
    });

    describe("when a contender's child fails", () => {
      /** Runs `concat` over 4 repetitions with `concat/loop` failing in repetition 2, logging starts and results. */
      async function runWithLoopFailingInRepetitionTwo(): Promise<{
        report: Report;
        started: string[];
        events: string[];
      }> {
        const events: string[] = [];
        const answer = failsLoopInRepetitionTwo();
        const { report, started } = await runCases(
          [JOIN, LOOP, PLUS],
          {
            contestRepetitionCount: 4,
            onResult: (result) => {
              events.push(`result ${result.id}`);
            },
          },
          (request) => {
            events.push(`start ${request.id}`);
            return answer(request);
          },
        );
        return { report, started, events };
      }

      it("gives it a failed result holding the measurements that ran, the failed one last", async () => {
        const { report, started } = await runWithLoopFailingInRepetitionTwo();

        const orders = started.flatMap((id, index) =>
          id === "concat/loop" ? [(index % 3) + 1] : [],
        );
        const loop = report.results.find((result) => result.id === "concat/loop");
        expect({
          status: loop?.status,
          error: loop?.error?.message,
          time: loop?.time,
          measurements: loop === undefined ? [] : measurementsOf(loop),
        }).toStrictEqual({
          status: "failed",
          error: "kiwi",
          time: null,
          measurements: [
            [1, orders[0], 17],
            [2, orders[1], null],
          ],
        });
      });

      it("emits its result before the next child starts", async () => {
        const { events } = await runWithLoopFailingInRepetitionTwo();

        const failedAt = events.lastIndexOf("start concat/loop");
        expect(events[failedAt + 1]).toBe("result concat/loop");
      });

      it("gives every contender exactly one result", async () => {
        const { events } = await runWithLoopFailingInRepetitionTwo();

        expect({
          join: countOf(events, "result concat/join"),
          loop: countOf(events, "result concat/loop"),
          plus: countOf(events, "result concat/plus"),
        }).toStrictEqual({ join: 1, loop: 1, plus: 1 });
      });
    });

    it("emits each surviving contender's result when the contest's last repetition ends", async () => {
      const events: string[] = [];

      await runCases(
        [APPLE, JOIN, LOOP, BANANA],
        {
          contestRepetitionCount: 3,
          onResult: (result) => {
            events.push(`result ${result.id}`);
          },
        },
        (request) => {
          events.push(`start ${request.id}`);
          return measuredOutcome(4656);
        },
      );

      expect([
        events.slice(0, 2),
        events.slice(2, 8).map((event) => event.startsWith("start concat/")),
        events.slice(8, 10).toSorted(),
        events.slice(10),
      ]).toStrictEqual([
        ["start apple", "result apple"],
        Array<boolean>(6).fill(true),
        ["result concat/join", "result concat/loop"],
        ["start banana", "result banana"],
      ]);
    });

    describe("when the stop signal fires mid-contest", () => {
      it("reports the run interrupted with only the results emitted before the signal", async () => {
        const controller = new AbortController();
        let joinCalls = 0;

        const { report } = await runCases(
          [APPLE, JOIN, LOOP, PLUS],
          { contestRepetitionCount: 3, signal: controller.signal },
          (request) => {
            if (request.id === "concat/loop") return failedOutcome("fn", "kiwi");
            if (request.id === "concat/join") joinCalls += 1;
            if (joinCalls < 2) return measuredOutcome(4656);
            controller.abort();
            return stopped;
          },
        );

        expect({
          interrupted: report.interrupted,
          ids: report.results.map((result) => result.id),
        }).toStrictEqual({ interrupted: true, ids: ["apple", "concat/loop"] });
      });
    });
  });

  describe("when files hold contenders of several benchmarks", () => {
    it("forms one contest per benchmark of each file", async () => {
      const contenderOf = (name: string, key: string): CaseToList => ({
        id: `${name}/${key}`,
        setupPerCall: false,
        name,
        contender: key,
      });
      const byFile: Record<string, CaseToList[]> = {
        "zeta.bench.ts": [contenderOf("concat", "join"), contenderOf("concat", "loop")],
        "a.bench.ts": [
          contenderOf("concat", "plus"),
          contenderOf("parse", "regex"),
          contenderOf("concat", "scan"),
          contenderOf("parse", "split"),
        ],
      };

      const report = await runHere({
        files: ["zeta.bench.ts", "a.bench.ts"],
        startChild: async (_runtime, request) =>
          request.mode === "list"
            ? listed(byFile[basename(request.file)] ?? [])
            : measuredOutcome(4656),
      });

      expect(
        report.contests.map(({ name, contenders }) => [
          name,
          contenders.map(({ id }) => id).toSorted(),
        ]),
      ).toStrictEqual([
        ["concat", ["concat/join", "concat/loop"]],
        ["concat", ["concat/plus", "concat/scan"]],
        ["parse", ["parse/regex", "parse/split"]],
      ]);
    });
  });

  describe("when a contest is judged", () => {
    describe("when a contender fails", () => {
      it("lists the failed contenders after the survivor, in results order", async () => {
        const report = await judge({ join: [100, null], loop: [null], plus: repeated(200, 8) });

        expect(report.contests[0]?.contenders.map(({ id }) => id)).toStrictEqual([
          "concat/plus",
          "concat/loop",
          "concat/join",
        ]);
      });
    });

    describe("when every contender fails", () => {
      it("is recorded before onResult receives the last failed result", async () => {
        const seen: string[][] = [];

        await judge(
          { join: [null], loop: [null] },
          {
            onResult: (_result, contests) => {
              seen.push(contests.map((entry) => entry.name));
            },
          },
        );

        expect(seen).toStrictEqual([[], ["concat"]]);
      });
    });

    it("is recorded once per contest and runtime, never for a plain case", async () => {
      const report = await judge({}, { runtimes: ["node", "bun"], contestRepetitionCount: 2 }, [
        APPLE,
        JOIN,
        LOOP,
      ]);

      expect(report.contests.map((entry) => [entry.name, entry.runtime.name])).toStrictEqual([
        ["concat", "node"],
        ["concat", "bun"],
      ]);
    });

    describe("when the stop signal fires mid-contest", () => {
      it("is dropped, keeping the entries of the contests that finished", async () => {
        const controller = new AbortController();
        const stopsOnBun = listingStarter([JOIN, LOOP], (_request, runtime) => {
          if (runtime.runtime === "node") return measuredOutcome(4656);
          controller.abort();
          return stopped;
        });

        const report = await runHere({
          runtimes: ["node", "bun"],
          contestRepetitionCount: 2,
          signal: controller.signal,
          startChild: stopsOnBun,
        });

        expect({
          interrupted: report.interrupted,
          runtimes: report.contests.map((entry) => entry.runtime.name),
        }).toStrictEqual({ interrupted: true, runtimes: ["node"] });
      });
    });
  });

  describe("when the results of a contest are checked", () => {
    /** A starter of check processes in which `concat/loop` fails and every other contender returns 1. */
    const failsLoop = checkStarter((request) =>
      request.id === "concat/loop" ? failedOutcome("fn", "plum") : returnedOutcome(1),
    );

    it("compares what the contenders returned on each runtime apart", async () => {
      const { report } = await runCases([JOIN, LOOP], {
        runtimes: ["node", "bun"],
        startReturnedValue: checkStarter((request, { runtime }) =>
          returnedOutcome(runtime === "bun" ? request.id : 1),
        ),
      });

      expect(
        report.contests.map(({ runtime, resultCheck, pairs }) => [
          runtime.name,
          resultCheck,
          pairs.length,
        ]),
      ).toStrictEqual([
        ["node", "same", 1],
        ["bun", "different", 0],
      ]);
    });

    it("judges a contender whose check process failed but which then finished", async () => {
      const { report } = await runCases([JOIN, LOOP], { startReturnedValue: failsLoop });

      expect({
        statuses: report.results.map(({ status }) => status),
        contests: report.contests.map(({ resultCheck, contenders, pairs }) => ({
          resultCheck,
          notCompared: Object.fromEntries(contenders.map((entry) => [entry.id, entry.notCompared])),
          pairs: pairs.length,
        })),
      }).toStrictEqual({
        statuses: ["ok", "ok"],
        contests: [
          {
            resultCheck: "skipped",
            notCompared: { "concat/join": null, "concat/loop": "process" },
            pairs: 1,
          },
        ],
      });
    });

    it("reports a contender that fails in its check and again when measured once, from its measuring child", async () => {
      const debugged: ChildError[] = [];

      const { report } = await runCases(
        [JOIN, LOOP],
        {
          debug: true,
          onDebugFailure: ({ error }) => debugged.push(error),
          startReturnedValue: failsLoop,
        },
        (request) =>
          request.id === "concat/loop" ? failedOutcome("fn", "kiwi") : answered(request),
      );

      expect({
        debugged: debugged.map(({ message }) => message),
        failed: report.results.flatMap(({ id, error }) =>
          error === null ? [] : [[id, error.message]],
        ),
        notCompared: report.contests.flatMap(({ contenders }) =>
          contenders.map((entry) => entry.notCompared),
        ),
      }).toStrictEqual({
        debugged: ["kiwi"],
        failed: [["concat/loop", "kiwi"]],
        notCompared: [null, null],
      });
    });
  });

  describe("when a contest runs with measure holding time, memory and retained", () => {
    const ALL: Partial<RunInput> = {
      measure: ["time", "memory", "retained"],
      contestRepetitionCount: 3,
    };

    it("asks for memory and retained only in each contender's first repetition", async () => {
      const { asked } = await runCases([JOIN, LOOP], ALL);

      const byId = Object.groupBy(asked, (request) => request.id);
      const kindsOf = (id: string) =>
        byId[id]?.map(({ time, memory, retained }) => [time, memory, retained]);
      const firstOnly = [
        [true, true, true],
        [true, false, false],
        [true, false, false],
      ];
      expect({ join: kindsOf("concat/join"), loop: kindsOf("concat/loop") }).toStrictEqual({
        join: firstOnly,
        loop: firstOnly,
      });
    });

    it("gives each contender its repetition-1 memory as its result's", async () => {
      const { report } = await runCases(
        [JOIN, LOOP],
        ALL,
        readsPerContender({ join: { memory: 40 }, loop: { memory: 80 } }),
      );

      expect(
        ["concat/join", "concat/loop"].map((id) => resultOf(report, id)?.memory),
      ).toStrictEqual([bytesPerCall(40), bytesPerCall(80)]);
    });
  });

  describe("when a contest runs with measure holding no time", () => {
    it("asks each contender's one child for memory alone", async () => {
      const { asked } = await runCases([JOIN, LOOP], {
        measure: ["memory"],
        contestRepetitionCount: 5,
      });

      expect(
        asked
          .map((request) => [request.id, request.time, request.memory] as const)
          .toSorted(([left], [right]) => left.localeCompare(right)),
      ).toStrictEqual([
        ["concat/join", false, true],
        ["concat/loop", false, true],
      ]);
    });
  });
});

describe("the repset command on a contest", { timeout: SPAWN_TIMEOUT_MS }, () => {
  /** A project whose contests `apart` and `alike` return different results and the same one. */
  function contestProject(): string {
    const entry = pathToFileURL(join(ROOT, "dist", "index.js")).href;
    return temporaryProject("repset-contests-", {
      "fruit.bench.mjs": [
        `import { bench } from ${JSON.stringify(entry)};`,
        "const sum = (count) => {",
        "  let total = 0;",
        "  for (let index = 0; index < count; index += 1) total += Math.sqrt(index);",
        "  return total;",
        "};",
        'bench("apart", { fn: { kiwi: () => sum(1000), melon: () => sum(1001) } });',
        'bench("alike", { fn: { kiwi: () => [sum(1000)], melon: () => [sum(1000)] } });',
      ].join("\n"),
    });
  }

  it("compares what real processes returned", () => {
    const cwd = contestProject();

    const { code } = runCli(
      ["fruit.bench.mjs", "--min-time", "1", "--contest-repetition-count", "1", "-o", "out.json"],
      { cwd },
    );

    const { contests } = reportAt(join(cwd, "out.json"));
    expect({
      code,
      checks: contests.map(({ name, resultCheck }) => [name, resultCheck]),
    }).toStrictEqual({
      code: 0,
      checks: [
        ["apart", "different"],
        ["alike", "same"],
      ],
    });
  });

  it("names under --once only the contest whose contenders returned different results", () => {
    const { code, stdout } = runCli(["fruit.bench.mjs", "--once"], { cwd: contestProject() });

    const lines = stdout.trimEnd().split("\n");
    expect({ code, cases: lines.length - 1, last: lines.at(-1) }).toStrictEqual({
      code: 0,
      cases: 4,
      last: expect.stringMatching(/^apart on node\b.*\bkiwi\b.*\bmelon\b/u),
    });
  });
});
