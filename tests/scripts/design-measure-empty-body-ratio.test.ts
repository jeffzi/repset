import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { REJECTED_DIR } from "../../scripts/design/contests/accepted-runs.js";
import type { Workers } from "../../scripts/design/contests/busy-workers.js";
import {
  readingOf as readBody,
  sideOf,
} from "../../scripts/design/timing/empty-body-ratio-child.js";
import {
  runBuiltProcess,
  runEmptyBodyRatio,
} from "../../scripts/design/timing/measure-empty-body-ratio.js";
import type { RatioProcess } from "../../scripts/design/timing/measure-empty-body-ratio.js";
import { roundMarkerFile } from "../../scripts/design/timing/process-rounds.js";
import type { Outcome } from "../../src/children.js";
import type { Case } from "../../src/measure/measure.js";
import { property } from "../../src/utils.js";
import { pinnedBuild } from "../browser/browser-harness.js";
import { browserFound, emptyHome } from "../child-start.js";
import { buildOf, chromiumAt, OLDEST_MILESTONE } from "../chromium-versions.js";
import { builtProject, idleWorkers } from "../design-series.js";
import {
  type Behavior as BehaviorOf,
  fakeMachine,
  type Machine,
  processAt,
  processRun,
  QUIET,
  errorNames,
  errorsWithPaths,
  pathsError,
  thirdThrows,
  writingEnd,
  builtReading,
  keptLinesIn,
} from "../round-series.js";
import { SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { temporaryDir } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

const DIR_PREFIX = "design-empty-body-ratio-";

/** The bodies the bench file registers. */
const BODIES = 12;

const NODE_ROUNDS = ["--runtime", "node", "--rounds", "2"];

/** A Chromium milestone repset lists. */
const CHROMIUM = chromiumAt(OLDEST_MILESTONE);

/** The exact version that milestone's build reports. */
const CHROMIUM_VERSION = buildOf(OLDEST_MILESTONE);

const CHROMIUM_ROUND = ["--runtime", CHROMIUM, "--rounds", "1"];

/** Each browser: the entry `--runtime` takes, the runtime its lines name, and the version its build reports. */
const BROWSERS = [
  { entry: CHROMIUM, runtime: "chromium", version: CHROMIUM_VERSION },
  { entry: "webkit", runtime: "webkit", version: pinnedBuild("webkit").browserVersion },
] as const;

/** One side's statistics a process reads: the readings from `base`, the deviation and count fixed. */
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

type Behavior = BehaviorOf<RatioProcess>;

const MEASURED: Behavior = (process) => ({ status: 0, written: readingOf(process) });

/** A behavior whose third process exits 1 after its body threw `banana`, the rest measured. */
const THIRD_THROWS = thirdThrows(MEASURED);

/** A behavior whose every process reads its body in a browser reporting `version`. */
function measuredOn(version: string): Behavior {
  return (process) => ({ status: 0, written: { ...readingOf(process), version } });
}

/** The lines kept in `out` in the file named `name`, each parsed. */
function linesOfFile(out: string, name: string): unknown[] {
  return readFileSync(join(out, name), "utf8")
    .trimEnd()
    .split("\n")
    .map((line): unknown => JSON.parse(line));
}

/** Runs the script with `args` on a fake runner and `machine`, quiet by default, returning its status, its printed lines and errors, and the processes it ran. */
function ratioRun(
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
  return processRun(machine, writingEnd(behavior), (input) =>
    runEmptyBodyRatio(args, {
      startWorkers,
      ...input,
    }),
  );
}

/** The lines kept in `out` for `runtime` and `body`, each parsed. */
function keptLines(
  out: string,
  { runtime, body }: Pick<RatioProcess, "runtime" | "body">,
): unknown[] {
  return keptLinesIn(out).filter(
    (line) => property(line, "runtime") === runtime && property(line, "body") === body,
  );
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

describe("runEmptyBodyRatio", () => {
  it("runs one process per body and runtime", async () => {
    const run = await ratioRun(["--rounds", "1"]);

    const cells = run.processes.map(({ runtime, body }) => `${runtime} ${body}`);
    expect({
      runtimes: [...new Set(run.processes.map(({ runtime }) => runtime))].toSorted(),
      processes: cells.length,
      distinct: new Set(cells).size,
    }).toStrictEqual({
      runtimes: ["bun", "node"],
      processes: 2 * BODIES,
      distinct: 2 * BODIES,
    });
  });

  describe("--out", () => {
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
  });

  describe("--runtime with a Chromium milestone", () => {
    it("runs its processes on that milestone's build", async () => {
      const run = await ratioRun(CHROMIUM_ROUND, { behavior: measuredOn(CHROMIUM_VERSION) });

      expect([...new Set(run.processes.map(({ runtime }) => runtime))]).toStrictEqual([CHROMIUM]);
    });

    it("returns 2 before any process, naming --runtime with a second Chromium entry", async () => {
      const run = await ratioRun(["--runtime", `chromium,${CHROMIUM}`, "--rounds", "1"]);

      expect({
        status: run.status,
        named: errorNames(run.errors, "--runtime", CHROMIUM),
        processes: run.processes.length,
      }).toStrictEqual({ status: 2, named: true, processes: 0 });
    });
  });

  describe.each(BROWSERS)("--runtime $entry", ({ entry, runtime, version }) => {
    const round = ["--runtime", entry, "--rounds", "1"];

    it(`keeps one line per body in its plain ${runtime} file, with the version the build reports`, async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await ratioRun([...round, "--out", out], { behavior: measuredOn(version) });

      expect(run.processes).toHaveLength(BODIES);
      expect(
        run.processes.map(({ body }) => linesOfFile(out, `${runtime}-${body}.jsonl`)),
      ).toStrictEqual(
        run.processes.map((process) => {
          const { measured, empty, clockStepNs } = readingOf(process);
          const { body } = process;
          return [{ round: 1, runtime, body, measured, empty, clockStepNs, version, error: null }];
        }),
      );
    });

    it("keeps a body the page could not read as a failed line holding its error", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await ratioRun([...round, "--out", out], {
        behavior: (process, call) =>
          call === 3
            ? { status: 1, written: { error: "Error: banana", version } }
            : measuredOn(version)(process, call),
      });

      const { body } = processAt(run.processes, 3);
      expect(linesOfFile(out, `${runtime}-${body}.jsonl`)[0]).toStrictEqual({
        round: 1,
        runtime,
        body,
        measured: null,
        empty: null,
        clockStepNs: null,
        version,
        error: expect.stringContaining("banana"),
      });
    });
  });

  describe("when a round's try ends at a high load", () => {
    it("sets that round's marker file aside as its first try", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const machine = fakeMachine([5, QUIET], BODIES);

      await ratioRun(["--runtime", "node", "--rounds", "1", "--wait-quiet", "--out", out], {
        machine,
      });

      const marker = roundMarkerFile(1).replace(".json", "-try1.json");
      expect(readdirSync(join(out, REJECTED_DIR))).toContain(marker);
    });
  });

  describe("--from", () => {
    it.each([
      {
        problem: "holds round 0",
        line: (body: string) =>
          keptLineText({ runtime: "node", body }).replace('"round":1', '"round":0'),
      },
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

  describe.each(BROWSERS)("--from a kept $runtime set", ({ entry, runtime, version }) => {
    const round = ["--runtime", entry, "--rounds", "1"];

    it("reads it back", async () => {
      const out = temporaryDir(DIR_PREFIX);
      await ratioRun([...round, "--out", out], { behavior: measuredOn(version) });

      const kept = await ratioRun(["--from", out]);

      expect(kept.status).toBe(0);
    });

    it("returns 2 naming the file and line of a line that holds no version", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const measured = await ratioRun([...round, "--out", out], { behavior: measuredOn(version) });
      const { body } = processAt(measured.processes, 1);
      const name = `${runtime}-${body}.jsonl`;
      appendFileSync(join(out, name), `${keptLineText({ runtime, body })}\n`);

      const kept = await ratioRun(["--from", out]);

      expect({
        status: kept.status,
        named: kept.errors.some((text) => wordsInOrder(name, "line", 2).test(text)),
      }).toStrictEqual({ status: 2, named: true });
    });
  });

  describe("when a process exits 1 after its body threw", () => {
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
  });

  describe("when a body's error names absolute paths", () => {
    it("keeps no absolute path in its line", async () => {
      const root = builtProject();
      const out = temporaryDir(DIR_PREFIX);

      await ratioRun([...NODE_ROUNDS, "--out", out], {
        machine: { root },
        behavior: (process, call) =>
          call === 3 ? pathsError(root, process) : MEASURED(process, call),
      });

      expect(errorsWithPaths(out, root)).toStrictEqual({ errors: 1, absolute: [] });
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

  describe("when a process exits 0 without a reading", () => {
    it("keeps its line as failed, not with the reading of the process before it", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await ratioRun([...NODE_ROUNDS, "--out", out], {
        behavior: (process, call) => (call === 3 ? { status: 0 } : MEASURED(process, call)),
      });

      const { runtime, body } = processAt(run.processes, 3);
      expect(keptLines(out, { runtime, body })[0]).toStrictEqual({
        round: 1,
        runtime,
        body,
        measured: null,
        empty: null,
        clockStepNs: null,
        error: expect.any(String),
      });
    });
  });

  describe("--load", () => {
    /** Runs the ratio rounds with `--load 2`, returning each process and worker start in order. */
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
            stop: () => Promise.resolve(),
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
  });
});

describe("runBuiltProcess", () => {
  it(
    "ends with status 0 on a body the empty-body check would reject, writing the clock step in nanoseconds",
    { timeout: SPAWN_TIMEOUT_MS },
    async () => {
      const { end, written: reading } = await builtReading(DIR_PREFIX, async (readingPath) =>
        runBuiltProcess({
          round: 1,
          runtime: "node",
          body: "nothing",
          readingPath,
        }),
      );

      expect({ end, step: isNanosecondStep(property(reading, "clockStepNs")) }).toStrictEqual({
        end: { status: 0, signal: null },
        step: true,
      });
    },
  );

  it(
    "times a per-call body and its empty run one clock pair per call",
    { timeout: SPAWN_TIMEOUT_MS },
    async () => {
      const { written: reading } = await builtReading(DIR_PREFIX, async (readingPath) =>
        runBuiltProcess({ round: 1, runtime: "node", body: "per-call-nothing", readingPath }),
      );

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

describe("runBuiltProcess in a browser", { timeout: SPAWN_TIMEOUT_MS }, () => {
  it.each([
    { runtime: "chromium", body: "nothing" },
    { runtime: "webkit", body: "nothing" },
    { runtime: "webkit", body: "per-call-nothing" },
  ] as const)(
    "ends with status 0 on $runtime's $body, writing a reading that names the version the build reports",
    async ({ runtime, body }) => {
      const { version } = await browserFound(runtime);

      const { end, written: reading } = await builtReading(DIR_PREFIX, async (readingPath) =>
        runBuiltProcess({ round: 1, runtime, body, readingPath }),
      );

      expect({
        end,
        step: isNanosecondStep(property(reading, "clockStepNs")),
        measured: property(property(reading, "measured"), "median"),
        empty: property(property(reading, "empty"), "median"),
        version: property(reading, "version"),
      }).toStrictEqual({
        end: { status: 0, signal: null },
        step: true,
        measured: expect.toSatisfy(isPositive),
        empty: expect.toSatisfy(isPositive),
        version,
      });
    },
  );

  it.each(["chromium", "webkit"] as const)(
    "ends failed on a body the %s page cannot read, writing its error",
    async (runtime) => {
      const { version } = await browserFound(runtime);

      const { end, written: reading } = await builtReading(DIR_PREFIX, async (readingPath) =>
        runBuiltProcess({ round: 1, runtime, body: "banana", readingPath }),
      );

      expect({
        failed: end.status !== 0,
        reading,
      }).toStrictEqual({
        failed: true,
        reading: { error: expect.stringContaining("banana"), version },
      });
    },
  );

  describe("when the milestone's build is missing", () => {
    it("throws instead of ending", async () => {
      emptyHome();

      const end = runBuiltProcess({
        round: 1,
        runtime: CHROMIUM,
        body: "nothing",
        readingPath: join(temporaryDir(DIR_PREFIX), "reading.json"),
      });

      await expect(end).rejects.toThrow(buildOf(OLDEST_MILESTONE));
    });
  });

  describe("when the page's request does not answer", () => {
    /** A full reading the page printed before its request ended. */
    const PRINTED = JSON.stringify(
      readingOf({ round: 1, runtime: "chromium", body: "", readingPath: "" }),
    );

    it.each<{ ending: string; outcome: Outcome<"once">; error: string }>([
      {
        ending: "the browser died after the page printed a reading",
        outcome: {
          status: "failed",
          error: { phase: "child", message: "the browser died", stack: null, teardownError: null },
          output: `${PRINTED}\n`,
        },
        error: "child: the browser died",
      },
      {
        ending: "the page was stopped",
        outcome: { status: "stopped", output: `${PRINTED}\n` },
        error: "stopped",
      },
      {
        ending: "the page answered without printing a reading",
        outcome: { status: "ok", result: { status: "ok" }, output: "banana\n" },
        error: "no reading",
      },
    ])("ends failed when $ending, writing why", async ({ outcome, error }) => {
      const { end, written } = await builtReading(DIR_PREFIX, async (readingPath) =>
        runBuiltProcess({ round: 1, runtime: "chromium", body: "nothing", readingPath }, () =>
          Promise.resolve(outcome),
        ),
      );

      expect({ failed: end.status !== 0, error: property(written, "error") }).toStrictEqual({
        failed: true,
        error: expect.stringContaining(error),
      });
    });
  });
});

describe("readingOf when the collection answers later", () => {
  it.each(["sharedState", "perCall"] as const)(
    "calls a %s body in no collection that has yet to answer",
    async (kind) => {
      let pending = 0;
      let calls = 0;
      let callsWhilePending = 0;
      vi.stubGlobal("gc", async () => {
        pending += 1;
        await nextTurn();
        pending -= 1;
      });
      const benchmark = caseOfKind(kind, () => {
        calls += 1;
        if (pending > 0) callsWhilePending += 1;
      });

      await readBody(benchmark);

      expect(calls).toBeGreaterThan(0);
      expect(callsWhilePending).toBe(0);
    },
  );

  it("rejects with the error of the empty body's collection", async () => {
    let bodyEnded = false;
    vi.stubGlobal("gc", async () => {
      await nextTurn();
      if (bodyEnded) throw new Error("durian");
    });
    // A shared-state run tears its state down before the empty body runs.
    const benchmark = caseOfKind(
      "sharedState",
      () => undefined,
      () => {
        bodyEnded = true;
      },
    );

    const reading = readBody(benchmark);

    await expect(reading).rejects.toThrow("durian");
  });
});

describe("sideOf", () => {
  it("reads the spans as nanoseconds per call, the standard deviation over n - 1", () => {
    const spansMs = Float64Array.of(2e-3, 12e-3, 4e-3);

    const { median, mean, sd } = sideOf(spansMs, 2);

    expect({ median, mean, sd }).toStrictEqual({
      median: expect.closeTo(2000, 6),
      mean: expect.closeTo(3000, 6),
      sd: expect.closeTo(Math.sqrt(7e6), 6),
    });
  });
});

/** Resolves on a later turn of the event loop. */
async function nextTurn(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

/** A case of `kind` with no state, running `fn` as its body and `teardown` after it. */
function caseOfKind(
  kind: Case<unknown>["kind"],
  fn: () => void,
  teardown: () => void = () => undefined,
): Case<unknown> {
  return { kind, setup: () => undefined, fn, teardown };
}

/** Whether `value` is a finite number above 0. */
function isPositive(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** Whether `value` is a clock step in nanoseconds: at least half of one and under 1 ms. */
function isNanosecondStep(value: unknown): boolean {
  return typeof value === "number" && value >= 0.5 && value < 1e6;
}

/** Whether `value`, in nanoseconds per call, holds at least one clock pair, far above an empty loop's call. */
function isClockPairSpan(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 5;
}
