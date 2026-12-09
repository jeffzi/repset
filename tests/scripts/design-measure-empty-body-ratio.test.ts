import { appendFileSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CalibrationError } from "../../dist/measure/sampler.js";
import type { Workers } from "../../scripts/design/contests/busy-workers.js";
import { failureOf, sideOf } from "../../scripts/design/timing/empty-body-ratio-child.js";
import {
  runBuiltProcess,
  runEmptyBodyRatio,
} from "../../scripts/design/timing/measure-empty-body-ratio.js";
import type { RatioProcess } from "../../scripts/design/timing/measure-empty-body-ratio.js";
import { property } from "../../src/utils.js";
import { rowAt } from "../helpers/contest-scripts.js";
import { idleWorkers } from "../helpers/design-series.js";
import {
  capturedRun,
  type Ending,
  fakeRunner,
  type Machine,
  processAt,
  writingEnd,
} from "../helpers/round-series.js";
import { SPAWN_TIMEOUT_MS } from "../helpers/spawn-limits.js";
import { temporaryDir } from "../helpers/temporary-dir.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

const DIR_PREFIX = "design-empty-body-ratio-";

/** The bodies the bench file registers. */
const BODIES = 12;

const NODE_ROUNDS = ["--runtime", "node", "--rounds", "2"];

/** One side's statistics a process reads, every value from `base`. */
function sideAt(base: number) {
  return {
    min: base,
    p25: base + 1,
    median: base + 2,
    p75: base + 3,
    mean: base + 2.5,
    sd: 1.5,
    callsPerSample: 64,
  };
}

/** The reading a process writes when its body ran, different from round to round. */
function readingOf(process: RatioProcess) {
  return {
    measured: sideAt(100 + process.round),
    empty: sideAt(10 + process.round),
    clockStepNs: 41,
  };
}

/** What the process numbered `call` from 1 over the run does: writes its reading and exits 0 by default. */
type Behavior = (process: RatioProcess, call: number) => Ending;

const MEASURED: Behavior = (process) => ({ status: 0, written: readingOf(process) });

/** A behavior whose third process exits 1 after its body threw `banana`, the rest measured. */
const THIRD_THROWS: Behavior = (process, call) =>
  call === 3 ? { status: 1, written: { error: "RangeError: banana" } } : MEASURED(process, call);

/** Runs the script with `args` on a fake runner and `machine`, quiet by default, returning its status, its printed lines and errors, and the processes it ran. */
async function ratioRun(
  args: readonly string[],
  {
    behavior = MEASURED,
    machine = {},
    startWorkers = idleWorkers,
  }: {
    behavior?: Behavior;
    machine?: Machine;
    startWorkers?: (count: number) => Promise<Workers>;
  } = {},
) {
  const runner = fakeRunner(writingEnd(behavior), machine);
  const run = await capturedRun(machine, (input) =>
    runEmptyBodyRatio(args, { runProcess: runner.runProcess, startWorkers, ...input }),
  );
  return { ...run, processes: runner.processes };
}

/** The lines kept in `out` for `runtime` and `body`, each parsed. */
function keptLines(
  out: string,
  { runtime, body }: Pick<RatioProcess, "runtime" | "body">,
): unknown[] {
  return readFileSync(join(out, `${runtime}-${body}.jsonl`), "utf8")
    .trimEnd()
    .split("\n")
    .map((line): unknown => JSON.parse(line));
}

/** A kept line of round 1 for `runtime` and `body` holding a full reading, and `error` (none by default). */
function keptLineText({
  runtime,
  body,
  error = null,
}: {
  runtime: string;
  body: string;
  error?: string | null;
}): string {
  const reading = readingOf({ round: 1, runtime: "node", body, readingPath: "" });
  return JSON.stringify({ round: 1, runtime, body, ...reading, error });
}

/** The kept files of every runtime and body that `processes` ran. */
function keptFilesOf(processes: readonly RatioProcess[]): string[] {
  return [...new Set(processes.map(({ runtime, body }) => `${runtime}-${body}.jsonl`))].toSorted();
}

describe("runEmptyBodyRatio", () => {
  it("runs one process per body and runtime each round, on node and bun by default", async () => {
    const run = await ratioRun(["--rounds", "2"]);

    const rounds = [1, 2].map((round) =>
      run.processes.filter((process) => process.round === round),
    );
    expect({
      processes: rounds.map((processes) => processes.length),
      distinct: rounds.map(
        (processes) => new Set(processes.map(({ runtime, body }) => `${runtime} ${body}`)).size,
      ),
      runtimes: [...new Set(run.processes.map(({ runtime }) => runtime))].toSorted(),
    }).toStrictEqual({
      processes: [2 * BODIES, 2 * BODIES],
      distinct: [2 * BODIES, 2 * BODIES],
      runtimes: ["bun", "node"],
    });
  });

  it.each([
    { problem: "an unknown runtime", runtimes: "banana" },
    { problem: "a runtime named twice", runtimes: "node,node" },
  ])("returns 2 naming $problem before any process", async ({ runtimes }) => {
    const run = await ratioRun(["--runtime", runtimes]);

    expect({
      status: run.status,
      processes: run.processes.length,
      named: run.errors.some((text) => text.includes(runtimes)),
    }).toStrictEqual({ status: 2, processes: 0, named: true });
  });

  describe("--out", () => {
    it("keeps one file per runtime and body", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await ratioRun([...NODE_ROUNDS, "--out", out]);

      const kept = readdirSync(out)
        .filter((name) => name.endsWith(".jsonl"))
        .toSorted();
      expect({ kept, count: kept.length }).toStrictEqual({
        kept: keptFilesOf(run.processes),
        count: BODIES,
      });
    });

    it("keeps one line per process, holding its round, runtime, body and reading", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await ratioRun([...NODE_ROUNDS, "--out", out]);

      const { runtime, body } = processAt(run.processes, 1);
      expect(keptLines(out, { runtime, body })).toStrictEqual(
        [1, 2].map((round) => {
          const { measured, empty, clockStepNs } = readingOf({
            round,
            runtime,
            body,
            readingPath: "",
          });
          return { round, runtime, body, measured, empty, clockStepNs, error: null };
        }),
      );
    });

    it("exits 0 with --from though a kept process failed", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const measuredRun = await ratioRun([...NODE_ROUNDS, "--out", out], {
        behavior: THIRD_THROWS,
      });

      const kept = await ratioRun(["--from", out]);

      expect({ measured: measuredRun.status, status: kept.status }).toStrictEqual({
        measured: 2,
        status: 0,
      });
    });
  });

  describe("--from", () => {
    it("returns 2 naming the directory when it keeps no kept file", async () => {
      const out = temporaryDir(DIR_PREFIX);
      await ratioRun([...NODE_ROUNDS, "--out", out]);
      for (const name of readdirSync(out).filter((file) => file.endsWith(".jsonl"))) {
        rmSync(join(out, name));
      }

      const kept = await ratioRun(["--from", out]);

      expect({
        status: kept.status,
        named: kept.errors.some((text) => text.includes(out)),
      }).toStrictEqual({ status: 2, named: true });
    });

    it.each([
      { problem: "is not JSON", line: () => "banana" },
      {
        problem: "names another runtime",
        line: (body: string) => keptLineText({ runtime: "bun", body }),
      },
      {
        problem: "names another body",
        line: () => keptLineText({ runtime: "node", body: "banana" }),
      },
      {
        problem: "holds no reading and no error",
        line: (body: string) => JSON.stringify({ round: 1, runtime: "node", body, error: null }),
      },
      {
        problem: "holds an error beside a reading",
        line: (body: string) =>
          keptLineText({ runtime: "node", body, error: "RangeError: banana" }),
      },
    ])("returns 2 naming the file and line of a kept line that $problem", async ({ line }) => {
      const out = temporaryDir(DIR_PREFIX);
      const measured = await ratioRun([...NODE_ROUNDS, "--out", out]);
      const { runtime, body } = processAt(measured.processes, 1);
      const name = `${runtime}-${body}.jsonl`;
      appendFileSync(join(out, name), `${line(body)}\n`);

      const kept = await ratioRun(["--from", out]);

      expect({
        status: kept.status,
        named: kept.errors.some((text) => wordsInOrder(name, "line", 3).test(text)),
      }).toStrictEqual({ status: 2, named: true });
    });
  });

  describe("when a process exits 1 after its body threw", () => {
    it("runs every later process", async () => {
      const run = await ratioRun(NODE_ROUNDS, { behavior: THIRD_THROWS });

      expect(run.processes).toHaveLength(2 * BODIES);
    });

    it("returns 2 naming its round, runtime and body", async () => {
      const run = await ratioRun(NODE_ROUNDS, { behavior: THIRD_THROWS });

      const failed = processAt(run.processes, 3);
      expect({
        status: run.status,
        named: run.errors.some(
          (text) =>
            wordsInOrder("round", 1).test(text) &&
            text.includes(failed.runtime) &&
            text.includes(failed.body),
        ),
      }).toStrictEqual({ status: 2, named: true });
    });

    it("keeps its line with the body's error and no reading", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await ratioRun([...NODE_ROUNDS, "--out", out], { behavior: THIRD_THROWS });

      const { runtime, body } = processAt(run.processes, 3);
      expect(keptLines(out, { runtime, body })[0]).toStrictEqual({
        round: 1,
        runtime,
        body,
        measured: null,
        empty: null,
        clockStepNs: null,
        error: expect.stringContaining("banana"),
      });
    });

    it("counts it in the processes table beside a body that did not fail", async () => {
      const run = await ratioRun([...NODE_ROUNDS, "--table", "processes"], {
        behavior: THIRD_THROWS,
      });

      const failed = processAt(run.processes, 3).body;
      const measured = processAt(run.processes, 4).body;
      expect([rowAt(run.lines, "node", failed), rowAt(run.lines, "node", measured)]).toStrictEqual([
        ["node", failed, "2", "1"],
        ["node", measured, "2", "0"],
      ]);
    });
  });

  describe("when a process exits 3 after writing a full reading", () => {
    it("keeps its line as failed, with no reading and an error naming the status", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await ratioRun([...NODE_ROUNDS, "--out", out], {
        behavior: (process, call) =>
          call === 3 ? { status: 3, written: readingOf(process) } : MEASURED(process, call),
      });

      const { runtime, body } = processAt(run.processes, 3);
      expect(keptLines(out, { runtime, body })[0]).toStrictEqual({
        round: 1,
        runtime,
        body,
        measured: null,
        empty: null,
        clockStepNs: null,
        error: expect.stringMatching(wordsInOrder(3)),
      });
    });
  });

  describe("when a process exits 7 without a reading", () => {
    it("keeps its line with an error naming the status", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await ratioRun([...NODE_ROUNDS, "--out", out], {
        behavior: (process, call) => (call === 3 ? { status: 7 } : MEASURED(process, call)),
      });

      const line = keptLines(out, processAt(run.processes, 3))[0];
      const error =
        typeof line === "object" && line !== null && "error" in line ? line.error : null;
      expect(typeof error === "string" && wordsInOrder(7).test(error)).toBe(true);
    });
  });

  describe("--load", () => {
    /** Runs the ratio rounds with `--load 2`, returning each process, worker start and stop in order. */
    async function loadedEvents(): Promise<string[]> {
      const events: string[] = [];
      await ratioRun([...NODE_ROUNDS, "--load", "2"], {
        behavior: (process, call) => {
          events.push("process");
          return MEASURED(process, call);
        },
        startWorkers: (count) => {
          events.push(`start ${count}`);
          return Promise.resolve({
            processIds: [],
            stop: () => {
              events.push("stop");
              return Promise.resolve();
            },
          });
        },
      });
      return events;
    }

    it("starts that many busy workers once, before the first process", async () => {
      const events = await loadedEvents();

      expect({
        first: events[0],
        starts: events.filter((event) => event.startsWith("start")).length,
      }).toStrictEqual({ first: "start 2", starts: 1 });
    });

    it("stops the busy workers once, after the last process", async () => {
      const events = await loadedEvents();

      expect({
        last: events.at(-1),
        stops: events.filter((event) => event === "stop").length,
      }).toStrictEqual({ last: "stop", stops: 1 });
    });

    it("returns 2 naming --wait-quiet and --load given both, before any process", async () => {
      const run = await ratioRun([...NODE_ROUNDS, "--load", "2", "--wait-quiet"]);

      expect({
        status: run.status,
        processes: run.processes.length,
        named: run.errors.some((text) =>
          ["--wait-quiet", "--load"].every((option) =>
            (text.split("\nusage: ")[0] ?? "").includes(option),
          ),
        ),
      }).toStrictEqual({ status: 2, processes: 0, named: true });
    });
  });
});

describe("runBuiltProcess", () => {
  it(
    "writes the body's and the empty run's statistics for a body the empty-body check would reject",
    { timeout: SPAWN_TIMEOUT_MS },
    async () => {
      const readingPath = join(temporaryDir(DIR_PREFIX), "reading.json");

      const end = await runBuiltProcess({
        round: 1,
        runtime: "node",
        body: "nothing",
        readingPath,
      });

      const reading: unknown = JSON.parse(readFileSync(readingPath, "utf8"));
      expect({
        end,
        keys:
          typeof reading === "object" && reading !== null ? Object.keys(reading).toSorted() : [],
        measured: isOrderedSide(property(reading, "measured")),
        empty: isOrderedSide(property(reading, "empty")),
        clockStep: isNanosecondStep(property(reading, "clockStepNs")),
      }).toStrictEqual({
        end: { status: 0, signal: null },
        keys: ["clockStepNs", "empty", "measured"],
        measured: true,
        empty: true,
        clockStep: true,
      });
    },
  );

  it(
    "times a per-call body and its empty run one clock pair per call",
    { timeout: SPAWN_TIMEOUT_MS },
    async () => {
      const readingPath = join(temporaryDir(DIR_PREFIX), "reading.json");

      await runBuiltProcess({ round: 1, runtime: "node", body: "per-call-nothing", readingPath });

      const reading: unknown = JSON.parse(readFileSync(readingPath, "utf8"));
      expect({
        measured: property(property(reading, "measured"), "median"),
        empty: property(property(reading, "empty"), "median"),
      }).toStrictEqual({
        measured: expect.toSatisfy(isClockPairSpan),
        empty: expect.toSatisfy(isClockPairSpan),
      });
    },
  );
});

describe("sideOf", () => {
  it("reads spans as nanoseconds per call, the standard deviation over n - 1", () => {
    const spansMs = Float64Array.of(2e-3, 6e-3, 4e-3);

    const side = sideOf(spansMs, 3, 2);

    expect(side).toStrictEqual({
      min: expect.closeTo(1000, 6),
      p25: expect.toSatisfy((value: number) => value >= 1000 && value <= 2000),
      median: expect.closeTo(2000, 6),
      p75: expect.toSatisfy((value: number) => value >= 2000 && value <= 3000),
      mean: expect.closeTo(2000, 6),
      sd: expect.closeTo(1000, 6),
      callsPerSample: 2,
    });
  });
});

describe("failureOf", () => {
  it.each([
    { thrown: new CalibrationError("banana"), expected: "calibration: banana" },
    { thrown: new RangeError("banana"), expected: "child: banana" },
  ])("files a $thrown.name under $expected", ({ thrown, expected }) => {
    const failure = failureOf(thrown);

    expect(failure).toBe(expected);
  });
});

/** Whether `value` is a clock step in nanoseconds: at least half of one and under 1 ms. */
function isNanosecondStep(value: unknown): boolean {
  return typeof value === "number" && value >= 0.5 && value < 1e6;
}

/** Whether `value`, in nanoseconds per call, holds at least one clock pair, far above an empty loop's call. */
function isClockPairSpan(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 5;
}

/** Whether `value` is a finite number above 0. */
function isPositive(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** Whether `values` are finite numbers above 0, each at or under the next. */
function isAscending(values: readonly unknown[]): boolean {
  return (
    values.every(isPositive) &&
    values.every((value, index) => index === 0 || Number(values[index - 1]) <= Number(value))
  );
}

/** Whether `side` holds ordered quartiles, a mean within its range, a finite standard deviation and a whole count. */
function isOrderedSide(side: unknown): boolean {
  const [min, p25, median, p75, mean, sd, calls] = [
    "min",
    "p25",
    "median",
    "p75",
    "mean",
    "sd",
    "callsPerSample",
  ].map((key) => property(side, key));
  const spread = typeof sd === "number" && Number.isFinite(sd) && sd >= 0;
  return (
    isAscending([min, p25, median, p75]) &&
    isAscending([min, mean]) &&
    spread &&
    Number.isInteger(calls) &&
    Number(calls) >= 1
  );
}
