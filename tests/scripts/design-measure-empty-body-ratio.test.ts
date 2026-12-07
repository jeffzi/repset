import { readdirSync, readFileSync, writeFileSync } from "node:fs";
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
import { builtProject, fakeClock, idleWorkers } from "../helpers/design-series.js";
import {
  fakeMachine,
  filesUnder,
  headerLines,
  type Machine,
  QUIET,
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

/** How a fake process ends: its exit status and the reading it wrote, if any. */
interface Ending {
  status: number;
  reading?: object;
}

/** What the process numbered `call` from 1 over the run does: writes its reading and exits 0 by default. */
type Behavior = (process: RatioProcess, call: number) => Ending;

const MEASURED: Behavior = (process) => ({ status: 0, reading: readingOf(process) });

/** A behavior whose third process exits 1 after its body threw `banana`, the rest measured. */
const THIRD_THROWS: Behavior = (process, call) =>
  call === 3 ? { status: 1, reading: { error: "RangeError: banana" } } : MEASURED(process, call);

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
  const processes: RatioProcess[] = [];
  const lines: string[] = [];
  const errors: string[] = [];
  const status = await runEmptyBodyRatio(args, {
    runProcess: (process: RatioProcess) => {
      processes.push(process);
      machine.afterProcess?.();
      const ending = behavior(process, processes.length);
      if (ending.reading !== undefined) {
        writeFileSync(process.readingPath, JSON.stringify(ending.reading));
      }
      return { status: ending.status, signal: null };
    },
    startWorkers,
    clock: machine.clock ?? fakeClock([QUIET]).clock,
    ...(machine.root === undefined ? {} : { root: machine.root }),
    output: {
      line: (text: string) => lines.push(...text.split("\n")),
      error: (text: string) => errors.push(text),
    },
  });
  return { status, lines, errors, processes };
}

/** Runs two node rounds into a fresh --out, then `extra`, on a machine whose rounds end at `endLoads`. */
async function loadedRun(
  endLoads: readonly number[],
  extra: readonly string[],
  { behavior = MEASURED, root }: { behavior?: Behavior; root?: string } = {},
) {
  const machine = fakeMachine(endLoads, BODIES);
  const out = temporaryDir(DIR_PREFIX);
  const run = await ratioRun([...NODE_ROUNDS, "--out", out, ...extra], {
    behavior,
    machine: {
      clock: machine.clock,
      afterProcess: machine.afterProcess,
      ...(root === undefined ? {} : { root }),
    },
  });
  return { ...run, out };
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

/** The round of each line kept in `out` for `runtime` and `body`. */
function keptRounds(out: string, process: Pick<RatioProcess, "runtime" | "body">): unknown[] {
  return keptLines(out, process).map((line) =>
    typeof line === "object" && line !== null && "round" in line ? line.round : undefined,
  );
}

/** The kept files of every runtime and body that `processes` ran. */
function keptFilesOf(processes: readonly RatioProcess[]): string[] {
  return [...new Set(processes.map(({ runtime, body }) => `${runtime}-${body}.jsonl`))].toSorted();
}

/** The process numbered `call` from 1 over the run. */
function processAt(processes: readonly RatioProcess[], call: number): RatioProcess {
  const process = processes[call - 1];
  if (process === undefined) throw new Error(`expected a process numbered ${call}`);
  return process;
}

/** The cells, separated by two or more spaces, of the first line whose first cells are `keys`. */
function rowOf(lines: readonly string[], ...keys: string[]): string[] | undefined {
  return lines
    .map((line) => line.trim().split(/\s{2,}/u))
    .find((cells) => keys.every((key, index) => cells[index] === key));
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

  it("returns 2 naming an unknown runtime before any process", async () => {
    const run = await ratioRun(["--runtime", "banana"]);

    expect({
      status: run.status,
      processes: run.processes.length,
      named: run.errors.some((text) => text.includes("banana")),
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

    it("prints from the kept lines with --from the same lines, running no process, and exits 0 though a process failed", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const measuredRun = await ratioRun([...NODE_ROUNDS, "--out", out], {
        behavior: THIRD_THROWS,
      });

      const kept = await ratioRun(["--from", out]);

      expect({
        measured: measuredRun.status,
        status: kept.status,
        processes: kept.processes.length,
        lines: kept.lines,
      }).toStrictEqual({ measured: 2, status: 0, processes: 0, lines: measuredRun.lines });
    });
  });

  describe("when a process exits 1 after its body threw", () => {
    it("runs every later process and returns 2 naming its round, runtime and body", async () => {
      const run = await ratioRun(NODE_ROUNDS, { behavior: THIRD_THROWS });

      const failed = processAt(run.processes, 3);
      expect({
        status: run.status,
        processes: run.processes.length,
        named: run.errors.some(
          (text) =>
            wordsInOrder("round", 1).test(text) &&
            text.includes(failed.runtime) &&
            text.includes(failed.body),
        ),
      }).toStrictEqual({ status: 2, processes: 2 * BODIES, named: true });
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
      expect([rowOf(run.lines, "node", failed), rowOf(run.lines, "node", measured)]).toStrictEqual([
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
          call === 3 ? { status: 3, reading: readingOf(process) } : MEASURED(process, call),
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

  describe("with --wait-quiet", () => {
    it("keeps no line of a round set aside", async () => {
      const run = await loadedRun([3, QUIET], ["--wait-quiet"]);

      expect({
        status: run.status,
        rounds: [
          ...new Set(
            keptFilesOf(run.processes).map((name) =>
              JSON.stringify(
                keptRounds(run.out, {
                  runtime: "node",
                  body: name.slice("node-".length, -".jsonl".length),
                }),
              ),
            ),
          ),
        ],
      }).toStrictEqual({ status: 0, rounds: ["[1,2]"] });
    });

    it("keeps the lines of a round set aside under rejected/", async () => {
      const run = await loadedRun([3, QUIET], ["--wait-quiet"]);

      const { runtime, body } = processAt(run.processes, 1);
      expect(keptLines(join(run.out, "rejected"), { runtime, body })).toStrictEqual([
        {
          round: 1,
          runtime,
          body,
          ...readingOf({ round: 1, runtime, body, readingPath: "" }),
          error: null,
        },
      ]);
    });

    it("prints from the kept lines with --from the same lines and status after a round set aside", async () => {
      const measuredRun = await loadedRun([3, QUIET], ["--wait-quiet"]);

      const kept = await ratioRun(["--from", measuredRun.out]);

      expect({ status: kept.status, lines: kept.lines }).toStrictEqual({
        status: measuredRun.status,
        lines: measuredRun.lines,
      });
    });

    it("prints and keeps no line longer than 100 characters when rounds were rejected and lost", async () => {
      const run = await loadedRun([5, 6, 7, 3.5, QUIET], ["--wait-quiet"], {
        behavior: THIRD_THROWS,
      });

      expect(
        [...run.lines, ...headerLines(run.out)].filter((line) => line.length > 100),
      ).toStrictEqual([]);
    });

    it("keeps no absolute path in any file under --out, even in a body's error", async () => {
      const root = builtProject();
      const bench = join(root, "scripts", "design", "timing", "empty-body-ratio.bench.ts");

      const run = await loadedRun([3, QUIET], ["--wait-quiet"], {
        root,
        behavior: (process, call) =>
          call === 3
            ? { status: 1, reading: { error: `RangeError: banana at ${bench}:3:9` } }
            : MEASURED(process, call),
      });

      expect(
        filesUnder(run.out).filter((path) => {
          const text = readFileSync(join(run.out, path), "utf8");
          return text.includes(run.out) || text.includes(root);
        }),
      ).toStrictEqual([]);
    });
  });

  it("runs with --resume only the rounds after the last accepted one, keeping one line per round", async () => {
    const root = builtProject();
    const out = temporaryDir(DIR_PREFIX);
    await ratioRun([...NODE_ROUNDS, "--out", out], {
      machine: { root },
      behavior: (process, call) => {
        if (call === BODIES + 3) throw new Error("banana cannot start");
        return MEASURED(process, call);
      },
    });

    const run = await ratioRun([...NODE_ROUNDS, "--out", out, "--resume"], { machine: { root } });

    const process = processAt(run.processes, 1);
    expect({
      status: run.status,
      rounds: [...new Set(run.processes.map(({ round }) => round))],
      kept: keptRounds(out, process),
    }).toStrictEqual({ status: 0, rounds: [2], kept: [1, 2] });
  });

  describe("--load", () => {
    it("starts that many busy workers before the first process and stops them after the last", async () => {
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

      expect({ first: events[0], last: events.at(-1), processes: events.length - 2 }).toStrictEqual(
        { first: "start 2", last: "stop", processes: 2 * BODIES },
      );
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
