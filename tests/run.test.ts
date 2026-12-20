import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_MIN_SAMPLES, DEFAULT_MIN_TIME } from "../src/measure/measure.js";
import { ConfigError, DEFAULT_TIMEOUT } from "../src/options.js";
import type { Report, Result } from "../src/report.js";
import { runOnce } from "../src/run.js";
import { CHROMIUM_ENTRIES, chromiumAt, NEWEST_MILESTONE } from "./chromium-versions.js";
import { expectConfigError } from "./config-error.js";
import {
  answered,
  APPLE,
  BANANA,
  chromiumVersionOf,
  contender,
  failedOutcome,
  findAny,
  findChromiumBuilds,
  type FindRuntime,
  found,
  listed,
  listingStarter,
  MELON,
  measured,
  measuredOutcome,
  memoryOf,
  ranOnce,
  retainedOf,
  type StartChild,
  startsNoChild,
  stopped,
} from "./fake-children.js";
import { fixturePath } from "./fixture-path.js";
import {
  cpu,
  DISCOVERY,
  JOIN,
  LOOP,
  measuresAll,
  type RunInput,
  runHere,
  starter,
} from "./run-here.js";

/** The config fixtures that import a module beside them. */
const NESTED_CONFIGS = fixturePath("config", "nested");

/** A config file that sets `nodeImport` to `./loader.mjs`, beside which `loader.mjs` resolves. */
const DOT_IMPORT_CONFIG = join(NESTED_CONFIGS, "dot-import.ts");

/** A child starter that measures every case as each request asks, reading 4656 ns and 40 B per call. */
const answersAsked = starter((request) => answered(request));

/** A child starter that lists, then fails the run with a plain error if a measuring child starts. */
const startsNoMeasuringChild = starter(() => {
  throw new Error("a measuring child started");
});

/** The version two Chromium entries report alike in a run on the same build. */
const SHARED_VERSION = "160.0.8195.19";

/** A runtime lookup that finds every Chromium entry at {@link SHARED_VERSION}. */
const findOneBuild: FindRuntime = async (entry) => ({
  runtime: "chromium",
  executable: `/bin/${entry}`,
  version: SHARED_VERSION,
});

/** One plain case, then the two contenders of the contest `concat`. */
const PLAIN_AND_CONTEST = [APPLE, JOIN, LOOP];

/** The time `Date` is frozen at while a run starts. */
const STARTED_AT = new Date("2026-11-01T12:00:00.000Z");

type OnceInput = Parameters<typeof runOnce>[0];

/** Runs every case once from the discovery fixtures with no config file and the fake lookup. */
async function runOnceHere(input: Partial<OnceInput> = {}): ReturnType<typeof runOnce> {
  return runOnce({
    cwd: DISCOVERY,
    files: ["zeta.bench.ts"],
    findRuntime: findAny,
    startChild: starter(() => ranOnce),
    ...input,
  });
}

/** Wraps `start` to log each non-listing child's mode in `events` as it starts. */
function logsStarts(events: string[], start: StartChild): StartChild {
  return async (runtime, request, options) => {
    if (request.mode !== "list") events.push(request.mode);
    return start(runtime, request, options);
  };
}

/** A plan callback that logs each phase's child count in `events` as `planned <n>`. */
function logsPlans(events: string[]): NonNullable<OnceInput["onPlanned"]> {
  return (total) => {
    events.push(`planned ${String(total)}`);
  };
}

/** Freezes `Date` at `STARTED_AT`, leaving every timer real. */
function freezeClock(): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(STARTED_AT);
}

/** Starts each child echoing its mode and one start option, as a listed id or a failure message. */
function echoingOption(read: (options: Parameters<StartChild>[2]) => string): StartChild {
  return async (_runtime, request, options) => {
    const asked = `${request.mode} ${read(options)}`;
    return request.mode === "list"
      ? listed([{ id: asked, setupPerCall: false }])
      : failedOutcome("fn", asked);
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("run", () => {
  describe("when the run completes", () => {
    it("returns a report holding the inputs, the host and each measured case's result", async () => {
      freezeClock();
      const { time } = measured(4656);

      const report = await runHere({
        cwd: join(DISCOVERY, "nested"),
        files: ["../a.bench.ts"],
        filter: "bench",
        runtimes: ["node"],
        debug: true,
        nodeImport: "tsx",
        cpus: () => [cpu("Apple M2 Max"), cpu("Apple M2 Max"), cpu("Apple M2 Max")],
      });

      expect(report).toMatchObject({
        repset: "1.2.3",
        startedAt: STARTED_AT.toISOString(),
        interrupted: false,
        options: {
          runtimes: ["node"],
          measure: ["time"],
          files: ["../a.bench.ts"],
          filter: "bench",
          minTime: DEFAULT_MIN_TIME,
          minSampleCount: DEFAULT_MIN_SAMPLES,
          contestRepetitionCount: null,
          debug: true,
          seed: null,
          timeout: DEFAULT_TIMEOUT,
          nodeImport: "tsx",
        },
        host: { os: process.platform, arch: process.arch, cpu: "Apple M2 Max", coreCount: 3 },
        results: [
          {
            id: "a.bench.ts",
            name: "a.bench.ts",
            contender: null,
            file: "../a.bench.ts",
            runtime: { name: "node", version: found("node").version, entry: "node" },
            setupPerCall: true,
            status: "ok",
            error: null,
            time: { median: 4656, resolution: 20.85 },
            memory: null,
            retained: null,
            measurements: [
              { repetition: null, orderInRepetition: null, time, memory: null, retained: null },
            ],
          },
        ],
        contests: [],
      });
    });

    describe("when no files, filter or nodeImport was given", () => {
      it("records each as null", async () => {
        const report = await runHere({ files: undefined, include: ["zeta.bench.ts"] });

        const { files, filter, nodeImport } = report.options;
        expect({ files, filter, nodeImport }).toStrictEqual({
          files: null,
          filter: null,
          nodeImport: null,
        });
      });
    });

    it("records a relative nodeImport from the config file as written", async () => {
      const report = await runHere({ config: DOT_IMPORT_CONFIG });

      expect(report.options.nodeImport).toBe("./loader.mjs");
    });

    describe("when the OS lists no CPU", () => {
      it("records a null cpu and coreCount", async () => {
        const report = await runHere({ cpus: () => [] });

        const { cpu: model, coreCount } = report.host;
        expect({ model, coreCount }).toStrictEqual({ model: null, coreCount: null });
      });
    });

    it("records the CPU's model trimmed with each run of inner whitespace collapsed to one space", async () => {
      const report = await runHere({ cpus: () => [cpu("  Apple   M4\t Pro  ")] });

      expect(report.host.cpu).toBe("Apple M4 Pro");
    });

    describe("when the CPU models differ", () => {
      it("records the first listed CPU's model", async () => {
        const report = await runHere({ cpus: () => [cpu("Apple M4"), cpu("Banana")] });

        expect(report.host.cpu).toBe("Apple M4");
      });
    });

    describe("when the first CPU's model is blank", () => {
      it("records a null cpu, keeping the coreCount", async () => {
        const report = await runHere({ cpus: () => [cpu(" \t "), cpu(" \t ")] });

        const { cpu: model, coreCount } = report.host;
        expect({ model, coreCount }).toStrictEqual({ model: null, coreCount: 2 });
      });
    });

    it("records the time run was called as startedAt, not a later one", async () => {
      freezeClock();
      const later = starter(() => {
        vi.setSystemTime(new Date("2026-11-01T13:00:00.000Z"));
        return measuredOutcome(4656);
      });

      const report = await runHere({ startChild: later });

      expect(report.startedAt).toBe("2026-11-01T12:00:00.000Z");
    });
  });

  describe("when several cases are selected", () => {
    it("starts one measuring child per case per runtime, runtime by runtime", async () => {
      const echo = starter((request, runtime) =>
        failedOutcome("fn", [runtime.runtime, basename(request.file), request.id].join(" ")),
      );

      const report = await runHere({
        files: ["zeta.bench.ts", "a.bench.ts"],
        runtimes: ["bun", "node"],
        startChild: echo,
      });

      expect(
        report.results.map((result) => [result.runtime.name, result.id, result.error?.message]),
      ).toStrictEqual([
        ["bun", "zeta.bench.ts", "bun zeta.bench.ts zeta.bench.ts"],
        ["bun", "a.bench.ts", "bun a.bench.ts a.bench.ts"],
        ["node", "zeta.bench.ts", "node zeta.bench.ts zeta.bench.ts"],
        ["node", "a.bench.ts", "node a.bench.ts a.bench.ts"],
      ]);
    });
  });

  describe("when minTime and minSampleCount are given", () => {
    it("passes the merged minTime and minSampleCount to each measuring child", async () => {
      const echo = starter((request) =>
        failedOutcome(
          "fn",
          request.mode === "measure"
            ? `${String(request.minTime)} ${String(request.minSamples)}`
            : "",
        ),
      );

      const report = await runHere({
        files: ["zeta.bench.ts", "a.bench.ts"],
        minTime: 7,
        minSampleCount: 9,
        startChild: echo,
      });

      expect(report.results.map((result) => result.error?.message)).toStrictEqual(["7 9", "7 9"]);
    });
  });

  describe("when Chromium milestones are given", () => {
    it("runs every case on each runtime entry's build, entry by entry in the order given", async () => {
      const report = await runHere({
        files: ["zeta.bench.ts", "a.bench.ts"],
        runtimes: CHROMIUM_ENTRIES,
        findRuntime: findChromiumBuilds,
      });

      expect(
        report.results.map(({ id, runtime }) => `${runtime.name} ${runtime.version} ${id}`),
      ).toStrictEqual(
        CHROMIUM_ENTRIES.flatMap((entry) => [
          `chromium ${chromiumVersionOf(entry)} zeta.bench.ts`,
          `chromium ${chromiumVersionOf(entry)} a.bench.ts`,
        ]),
      );
    });

    describe("when two entries report the same version", () => {
      it("keeps each entry's results and contests apart, naming the entry on each", async () => {
        const entries = ["chromium", chromiumAt(NEWEST_MILESTONE)] as const;

        const report = await runHere({
          runtimes: entries,
          findRuntime: findOneBuild,
          startChild: listingStarter(PLAIN_AND_CONTEST, (request) => answered(request)),
        });

        expect({
          results: report.results.map(({ id, runtime }) => `${runtime.entry} ${id}`),
          contests: report.contests.map(
            ({ name, runtime, contenders }) =>
              `${runtime.entry} ${name} ${contenders
                .map(({ id }) => id)
                .toSorted()
                .join(" ")}`,
          ),
        }).toStrictEqual({
          results: entries.flatMap((entry) => [
            `${entry} apple`,
            `${entry} concat/join`,
            `${entry} concat/loop`,
          ]),
          contests: entries.map((entry) => `${entry} concat concat/join concat/loop`),
        });
      });
    });
  });

  describe("when a case fails", () => {
    it("gives a failed result when its child answers with a failure whose cleanup teardown failed too", async () => {
      const error = { phase: "fn", message: "kiwi", stack: "at fn", teardownError: MELON } as const;
      const failsFn = starter(() => ({ status: "failed", error, output: "plum\n" }));

      const report = await runHere({ startChild: failsFn });

      expect(report.results).toMatchObject([
        {
          id: "zeta.bench.ts",
          name: "zeta.bench.ts",
          contender: null,
          file: "zeta.bench.ts",
          runtime: { name: "node", version: found("node").version, entry: "node" },
          setupPerCall: false,
          status: "failed",
          error: { ...error, output: "plum\n" },
          time: null,
          memory: null,
          retained: null,
          measurements: [
            {
              repetition: null,
              orderInRepetition: null,
              time: null,
              memory: null,
              retained: null,
            },
          ],
        },
      ]);
    });
  });

  describe("when measure holds one kind", () => {
    it.each<{
      measure: NonNullable<RunInput["measure"]>;
      time: unknown;
      memory: unknown;
      retained: unknown;
      measurement: object;
    }>([
      {
        measure: ["time"],
        time: expect.objectContaining({ median: 4656, resolution: 20.85 }),
        memory: null,
        retained: null,
        measurement: { time: { ...measured(4656).time, gc: null }, memory: null, retained: null },
      },
      {
        measure: ["memory"],
        time: null,
        memory: expect.objectContaining({ median: 40 }),
        retained: null,
        measurement: { time: null, memory: memoryOf(40), retained: null },
      },
      {
        measure: ["retained"],
        time: null,
        memory: null,
        retained: expect.objectContaining({ median: 16 }),
        measurement: { time: null, memory: null, retained: retainedOf(16) },
      },
    ])(
      "gives a measured result under the measure option $measure its time $time, memory $memory and retained $retained",
      async ({ measure, time, memory, retained, measurement }) => {
        const report = await runHere({ measure, startChild: answersAsked });

        expect(
          report.results.map((result) => ({
            status: result.status,
            time: result.time,
            memory: result.memory,
            retained: result.retained,
            measurements: result.measurements,
          })),
        ).toStrictEqual([
          {
            status: "ok",
            time,
            memory,
            retained,
            measurements: [{ repetition: null, orderInRepetition: null, ...measurement }],
          },
        ]);
      },
    );
  });

  describe("when measure holds memory", () => {
    describe("when the child kept no clean pair", () => {
      it("gives a null memory median", async () => {
        const noCleanPair = starter((request) => answered(request, { memory: null }));

        const report = await runHere({ measure: ["memory"], startChild: noCleanPair });

        expect(report.results.map((result) => result.memory)).toStrictEqual([
          expect.objectContaining({ median: null }),
        ]);
      });
    });

    describe("when Bun is also given", () => {
      it("gives results on Node alone", async () => {
        const started: string[] = [];

        const report = await runHere({
          runtimes: ["bun", "node"],
          measure: ["memory", "retained"],
          startChild: listingStarter(PLAIN_AND_CONTEST, (request, { runtime }) => {
            started.push(runtime);
            return answered(request);
          }),
        });

        expect({
          started,
          results: report.results.map(({ id, runtime }) => `${id} ${runtime.name}`),
          contests: report.contests.map(({ name, runtime }) => `${name} ${runtime.name}`),
        }).toStrictEqual({
          started: ["node", "node", "node"],
          results: ["apple node", "concat/join node", "concat/loop node"],
          contests: ["concat node"],
        });
      });

      it("gives results on Chromium alone", async () => {
        const started: string[] = [];

        const report = await runHere({
          runtimes: ["bun", "chromium"],
          measure: ["memory", "retained"],
          startChild: listingStarter([APPLE], (request, { runtime }) => {
            started.push(runtime);
            return answered(request);
          }),
        });

        expect({
          started,
          results: report.results.map(({ id, runtime }) => `${id} ${runtime.name}`),
        }).toStrictEqual({ started: ["chromium"], results: ["apple chromium"] });
      });
    });

    describe("when measure also holds time", () => {
      it("times a case on runtimes with no heap reading", async () => {
        const report = await runHere({
          runtimes: ["bun"],
          measure: ["time", "memory"],
          startChild: starter((request) =>
            request.mode === "measure"
              ? answered({ ...request, memory: false, retained: false })
              : answered(request),
          ),
        });

        expect(report.results.map((result) => result.status)).toStrictEqual(["ok"]);
      });
    });

    describe("when no runtime has a heap reading and measure holds no time", () => {
      it("throws a ConfigError naming the runtimes given and the measure memory before any measuring child starts", async () => {
        const result = runHere({
          runtimes: ["bun"],
          measure: ["memory"],
          startChild: startsNoMeasuringChild,
        });

        await expectConfigError(result, ["bun", "memory"]);
      });
    });
  });

  describe("onResult", () => {
    it("receives each result in run order before the next child starts", async () => {
      const received: Result[] = [];
      const countsReceived = starter(() => measuredOutcome(received.length));

      const report = await runHere({
        files: ["zeta.bench.ts", "a.bench.ts"],
        runtimes: ["node", "bun"],
        startChild: countsReceived,
        onResult: (result) => {
          received.push(result);
        },
      });

      expect(report.results.map((result) => result.time?.median)).toStrictEqual([0, 1, 2, 3]);
      expect(received).toStrictEqual(report.results);
    });
  });

  describe("onSelected", () => {
    it("receives the report with no result once listing passed, before the first measuring child", async () => {
      let selected: Report | undefined;
      const seesSelected = starter(() => measuredOutcome(selected === undefined ? 0 : 1));

      const report = await runHere({
        startChild: seesSelected,
        onSelected: (head) => {
          selected = head;
        },
      });

      expect(report.results.map((result) => result.time?.median)).toStrictEqual([1]);
      expect(selected).toStrictEqual({ ...report, results: [] });
    });

    describe("when the stop signal fires during listing", () => {
      it("is not called", async () => {
        const controller = new AbortController();
        const stopping: StartChild = async () => {
          controller.abort();
          return stopped;
        };

        const report = await runHere({
          signal: controller.signal,
          startChild: stopping,
          onSelected: () => {
            throw new Error("pear");
          },
        });

        expect(report.interrupted).toBe(true);
      });
    });
  });

  describe("onPlanned", () => {
    it("receives the measuring child count before the first measuring child starts", async () => {
      const events: string[] = [];

      await runHere({
        files: ["zeta.bench.ts", "a.bench.ts"],
        runtimes: ["node", "bun"],
        startChild: logsStarts(events, measuresAll),
        onPlanned: logsPlans(events),
      });

      expect(events.slice(-5)).toStrictEqual([
        "planned 4",
        "measure",
        "measure",
        "measure",
        "measure",
      ]);
    });
  });

  describe("the package's version", () => {
    describe("when it holds no version", () => {
      it("throws a plain error naming the file, before any child starts", async () => {
        const packageJson = fixturePath("run", "no-version.json");

        const result = runHere({ packageJson, startChild: startsNoChild });

        await expect(result).rejects.toThrow(packageJson);
        await expect(result).rejects.not.toBeInstanceOf(ConfigError);
      });
    });
  });

  describe("when the stop signal fires while a case is measured", () => {
    it("returns the finished results as interrupted, starting no further child", async () => {
      const controller = new AbortController();
      const stopAtA = starter((request) => {
        if (request.mode === "measure" && request.id === "a.bench.ts") {
          controller.abort();
          return stopped;
        }
        return measuredOutcome(4656);
      });

      const report = await runHere({
        files: ["zeta.bench.ts", "a.bench.ts"],
        runtimes: ["node", "bun"],
        signal: controller.signal,
        startChild: stopAtA,
      });

      expect({
        interrupted: report.interrupted,
        ran: report.results.map((result) => [result.runtime.name, result.id]),
      }).toStrictEqual({ interrupted: true, ran: [["node", "zeta.bench.ts"]] });
    });

    it("starts no further child once a child that finished fired it", async () => {
      const controller = new AbortController();
      const measuring: string[] = [];
      const stopAfterZeta = starter((request) => {
        if (request.mode !== "measure") return measuredOutcome(4656);
        measuring.push(request.id);
        if (request.id === "zeta.bench.ts") controller.abort();
        return measuredOutcome(4656);
      });

      const report = await runHere({
        files: ["zeta.bench.ts", "a.bench.ts"],
        signal: controller.signal,
        startChild: stopAfterZeta,
      });

      expect({ interrupted: report.interrupted, measuring }).toStrictEqual({
        interrupted: true,
        measuring: ["zeta.bench.ts"],
      });
    });
  });

  describe("when the config file sets a relative nodeImport", () => {
    it("starts every child with the nodeImport as the file URL beside the config", async () => {
      const resolved = pathToFileURL(join(NESTED_CONFIGS, "loader.mjs")).href;
      const echoOptions = echoingOption((options) => String(options.nodeImport));

      const report = await runHere({ config: DOT_IMPORT_CONFIG, startChild: echoOptions });

      expect(report.results.map((result) => [result.id, result.error?.message])).toStrictEqual([
        [`list ${resolved}`, `measure ${resolved}`],
      ]);
    });
  });

  describe("when timeout is given", () => {
    it("starts every child with that timeout", async () => {
      const echoOptions = echoingOption((options) => String(options.timeout));

      const report = await runHere({ timeout: 1234, startChild: echoOptions });

      expect(report.results.map((result) => [result.id, result.error?.message])).toStrictEqual([
        ["list 1234", "measure 1234"],
      ]);
    });
  });
});

describe("runOnce", () => {
  it("runs each case once per runtime, runtime by runtime, giving that it ran or how it failed", async () => {
    const failZeta = starter((request, runtime) =>
      request.id === "zeta.bench.ts"
        ? failedOutcome(
            "fn",
            `${runtime.runtime} ${basename(request.file)} ${request.mode}`,
            runtime.runtime === "bun" ? MELON : null,
          )
        : ranOnce,
    );

    const outcome = await runOnceHere({
      files: ["zeta.bench.ts", "a.bench.ts"],
      runtimes: ["bun", "node"],
      startChild: failZeta,
    });

    expect(outcome).toStrictEqual({
      interrupted: false,
      results: [
        {
          id: "zeta.bench.ts",
          runtime: "bun",
          entry: "bun",
          status: "failed",
          error: { phase: "fn", message: "bun zeta.bench.ts once", teardownError: MELON },
        },
        { id: "a.bench.ts", runtime: "bun", entry: "bun", status: "ok" },
        {
          id: "zeta.bench.ts",
          runtime: "node",
          entry: "node",
          status: "failed",
          error: { phase: "fn", message: "node zeta.bench.ts once", teardownError: null },
        },
        { id: "a.bench.ts", runtime: "node", entry: "node", status: "ok" },
      ],
    });
  });

  it("runs each selected contender once in selection order, forming no repetitions", async () => {
    const outcome = await runOnceHere({
      contestRepetitionCount: 3,
      startChild: listingStarter(
        [APPLE, contender("join"), BANANA, contender("loop")],
        () => ranOnce,
      ),
    });

    expect(outcome.results.map((result) => result.id)).toStrictEqual([
      "apple",
      "concat/join",
      "banana",
      "concat/loop",
    ]);
  });

  describe("when measure holds only memory", () => {
    it("runs each case once on runtimes with no heap reading", async () => {
      const outcome = await runOnceHere({ runtimes: ["bun"], measure: ["memory"] });

      expect(outcome.results.map((result) => [result.runtime, result.status])).toStrictEqual([
        ["bun", "ok"],
      ]);
    });
  });

  describe("onPlanned", () => {
    it("receives the once child count before the first once child starts", async () => {
      const events: string[] = [];

      await runOnceHere({
        files: ["zeta.bench.ts", "a.bench.ts"],
        runtimes: ["node", "bun"],
        startChild: logsStarts(
          events,
          starter(() => ranOnce),
        ),
        onPlanned: logsPlans(events),
      });

      expect(events.slice(-5)).toStrictEqual(["planned 4", "once", "once", "once", "once"]);
    });
  });
});
