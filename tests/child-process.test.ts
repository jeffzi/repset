import { spawn } from "node:child_process";
import { once } from "node:events";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { finished } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { property } from "../src/utils.js";
import { MEMORY_ONLY, measureRequest, TIME_AND_RETAINED, TIME_ONLY } from "./fake-children.js";
import { band } from "./fake-memory-probe.js";
import { childFixture, ROOT } from "./fixture-path.js";
import { requiresRealBunHere } from "./real-bun.js";
import { KILL_AFTER_MS, POSIX, SPAWN_TIMEOUT_MS } from "./spawn-limits.js";

const CHILD = fileURLToPath(new URL("../src/child.ts", import.meta.url));

/** How long a busy parent leaves the child's output unread: a Bun child is done well before. */
const BUSY_PARENT_MS = 1000;

/** The node flags the child entry needs: an exposed collector and tsx to load TypeScript. */
const NODE_ARGS = ["--expose-gc", "--import", "tsx"];

/** A runtime's executable and the flags the child entry needs on it. */
interface Runtime {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
}

const NODE: Runtime = { name: "node", command: process.execPath, args: NODE_ARGS };

/** Bun loads TypeScript itself, so its child needs no tsx. */
const BUN: Runtime = { name: "bun", command: "bun", args: ["--expose-gc"] };

/** The runtimes a child starts on, and whether this machine must run their cases. */
const RUNTIMES: readonly { runtime: Runtime; installed: boolean }[] = [
  { runtime: NODE, installed: true },
  { runtime: BUN, installed: requiresRealBunHere() },
];

/**
 * What the parent does with the child's output: reads it at once, reads it after
 * `BUSY_PARENT_MS`, or closes stdout once the child sent its result.
 */
type Parent = "reads" | "reads-late" | "closes-stdout";

interface ChildRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly fd3: string;
}

/**
 * The node flags of a child under the permission model that may read and write files and start the
 * processes and workers tsx starts, but not connect to the inspector.
 */
const NO_INSPECTOR_ARGS: readonly string[] = [
  "--permission",
  "--allow-fs-read=*",
  "--allow-fs-write=*",
  "--allow-child-process",
  "--allow-worker",
  ...NODE_ARGS,
];

/** The text of `stream`, left unread for `BUSY_PARENT_MS`; what an earlier exit flushes is kept too. */
async function textReadLate(stream: Readable): Promise<string> {
  const chunks: string[] = [];
  stream.setEncoding("utf8");
  stream.pause();
  stream.on("data", (chunk: string) => chunks.push(chunk));
  const ended = finished(stream);
  await delay(BUSY_PARENT_MS);
  stream.resume();
  await ended;
  return chunks.join("");
}

/** Closes `stdout` once `fd3` holds the child's result; the parent keeps none of its text. */
async function closedAfterResult(stdout: Readable, fd3: Readable): Promise<string> {
  await once(fd3, "readable");
  stdout.destroy();
  return "";
}

/** Starts the child entry on `runtime` with `request` as JSON, and gathers its exit and output. */
async function spawnChild(
  request: object,
  runtime: Runtime = NODE,
  parent: Parent = "reads",
): Promise<ChildRun> {
  const child = spawn(runtime.command, [...runtime.args, CHILD, JSON.stringify(request)], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe", "pipe"],
    timeout: KILL_AFTER_MS,
  });
  const [, stdout, stderr, fd3] = child.stdio;
  if (!(stdout instanceof Readable && stderr instanceof Readable && fd3 instanceof Readable)) {
    throw new Error("the child's stdout, stderr and fd 3 are not all readable pipes");
  }

  const read = parent === "reads-late" ? textReadLate : text;
  const [out, err, result, [status]] = await Promise.all([
    parent === "closes-stdout" ? closedAfterResult(stdout, fd3) : read(stdout),
    read(stderr),
    text(fd3),
    once(child, "close"),
  ]);

  return {
    status: typeof status === "number" ? status : null,
    stdout: out,
    stderr: err,
    fd3: result,
  };
}

/** A request to time the case `id` of the `streams.ts` fixture. */
function measuringStreams(id: string): object {
  return measureRequest(childFixture("streams.ts"), id);
}

/** A request to time the case `id` of the `memory.ts` fixture, then read its memory. */
function measuringMemory(id: string): object {
  return measureRequest(childFixture("memory.ts"), id, { ...TIME_ONLY, memory: true });
}

/** A request to time the case `id` of the `memory.ts` fixture, then read the bytes it retains. */
function measuringRetained(id: string): object {
  return measureRequest(childFixture("memory.ts"), id, TIME_AND_RETAINED);
}

/** The median of a child result's `kind` statistics; throws when the result holds none. */
function medianOf(result: unknown, kind: "memory" | "retained"): number {
  const median = property(property(property(result, kind), "stats"), "median");
  if (typeof median !== "number") {
    throw new Error(`no ${kind} median in ${JSON.stringify(result).slice(0, 400)}`);
  }
  return median;
}

/** The calls per sample a child result's memory block was taken at. */
function memoryCalls(result: unknown): unknown {
  return property(property(property(result, "memory"), "sampling"), "callsPerSample");
}

/** The samples the raw samples test asks for: their list takes several megabytes. */
const MANY_SAMPLES = 200_000;

/** The JSON of the one newline-terminated line `fd3` holds; throws when it holds anything else. */
function resultLine(fd3: string): unknown {
  const line = /^([^\n]*)\n$/.exec(fd3)?.[1];
  if (line === undefined)
    throw new Error(`fd 3 holds no single result line: ${JSON.stringify(fd3.slice(0, 200))}`);
  return JSON.parse(line);
}

describe("the child started on node", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the file's name holds a hash", () => {
    it("lists the file's cases", async () => {
      const run = await spawnChild({ mode: "list", file: childFixture("hash#name.ts") });

      expect(resultLine(run.fd3)).toMatchObject({ status: "ok", cases: [{ id: "found" }] });
    });
  });

  describe("when a measure request asks time and memory", () => {
    it.each([
      { id: "zero", bytes: 0, within: 0 },
      { id: "zero-per-call", bytes: 0, within: 0 },
      { id: "pairs", bytes: 49_200, within: band(49_200) },
      { id: "pairs-per-call", bytes: 49_200, within: band(49_200) },
    ])(
      "reads $id at $bytes bytes per call, within $within, at 64 calls per sample after timing",
      async ({ id, bytes, within }) => {
        const run = await spawnChild(measuringMemory(id));

        const result = resultLine(run.fd3);
        expect(Math.abs(medianOf(result, "memory") - bytes)).toBeLessThanOrEqual(within);
        expect(memoryCalls(result)).toBe(64);
      },
    );

    describe("when V8's young generation is capped at 1 MB", () => {
      beforeEach(() => {
        vi.stubEnv("NODE_OPTIONS", "--max-semi-space-size=1");
      });

      it("reads a body allocating a 1024-element array per call at 64 calls per sample", async () => {
        const run = await spawnChild(measuringMemory("array"));

        expect(resultLine(run.fd3)).toMatchObject({
          status: "ok",
          memory: { sampling: { callsPerSample: 64 } },
        });
      });
    });

    // At 64 calls per sample, the profiler's cost per allocation would keep this body's pass
    // past the spawn timeout.
    it("reads a body of 100 000 objects per call within its band", async () => {
      const run = await spawnChild(measuringMemory("many-objects"));

      expect(Math.abs(medianOf(resultLine(run.fd3), "memory") - 4_000_000)).toBeLessThanOrEqual(
        band(4_000_000),
      );
    });

    describe("when the child may not connect to the inspector", () => {
      it("fails in phase child, carrying the inspector's refusal", async () => {
        const run = await spawnChild(measuringMemory("object"), {
          ...NODE,
          args: NO_INSPECTOR_ARGS,
        });

        expect(resultLine(run.fd3)).toMatchObject({
          status: "failed",
          error: {
            phase: "child",
            message: expect.stringMatching(
              /allow it with --allow-inspector\): .*(?:ERR_ACCESS_DENIED|Access to this API)/su,
            ),
          },
        });
      });
    });

    describe("when every call collects", () => {
      it("reads null statistics at one call per sample", async () => {
        const run = await spawnChild(measuringMemory("collect"));

        expect(resultLine(run.fd3)).toMatchObject({
          status: "ok",
          memory: { stats: null, sampling: { callsPerSample: 1 } },
        });
      });
    });
  });

  describe("when a measure request asks memory alone of a per-call body that allocates nothing", () => {
    // The case runs alone in a new process. V8 keeps a slot's fraction unboxed only until a slot of
    // the same shape has held something else, as it has in a process that ran other cases, and
    // reading an unboxed fraction is what allocates.
    it("reads 0 bytes per call on states that are fractions", async () => {
      const run = await spawnChild(
        measureRequest(childFixture("per-call-states.ts"), "compared-fraction", MEMORY_ONLY),
      );

      expect(resultLine(run.fd3)).toMatchObject({
        status: "ok",
        memory: { stats: { median: 0 } },
      });
    });
  });

  describe("when a measure request asks time and the retained bytes", () => {
    it.each([
      { id: "ring-1024", bytes: 0, within: 0 },
      // Measured warm: the first calls of a one-object body read more than its object's size.
      { id: "kept-object", bytes: 40, within: 1 },
    ])(
      "reads $id at $bytes bytes retained per call, within $within, after timing",
      async ({ id, bytes, within }) => {
        const run = await spawnChild(measuringRetained(id));

        expect(Math.abs(medianOf(resultLine(run.fd3), "retained") - bytes)).toBeLessThanOrEqual(
          within,
        );
      },
    );
  });
});

describe.each(RUNTIMES)(
  "the child started on $runtime.name",
  { timeout: SPAWN_TIMEOUT_MS },
  ({ runtime, installed }) => {
    describe("when an error nothing catches follows a case that succeeded", () => {
      it.runIf(installed)("exits non-zero without writing a result line", async () => {
        const run = await spawnChild(
          { mode: "once", file: childFixture("uncaught.ts"), id: "timer" },
          runtime,
        );

        expect({ exitedZero: run.status === 0, fd3: run.fd3 }).toStrictEqual({
          exitedZero: false,
          fd3: "",
        });
      });
    });

    describe("when an error nothing catches follows a failure", () => {
      it.runIf(installed).each([
        {
          whose: "the file's",
          request: { mode: "list", file: childFixture("uncaught-load.ts") },
          phase: "load",
          message: "pear",
        },
        {
          whose: "the case's",
          request: { mode: "once", file: childFixture("uncaught.ts"), id: "fn" },
          phase: "fn",
          message: "kiwi",
        },
      ])(
        "keeps $whose own failure and prints the late error",
        async ({ request, phase, message }) => {
          const run = await spawnChild(request, runtime);

          expect(run.stderr).toContain("lime");
          expect(resultLine(run.fd3)).toMatchObject({
            status: "failed",
            error: { phase, message },
          });
        },
      );
    });

    describe("when the file replaces setTimeout with one that never calls back", () => {
      it.runIf(installed).each([
        {
          act: "lists its cases",
          request: { mode: "list", file: childFixture("replaced-timer.ts") },
          result: { cases: [{ id: "apple" }] },
        },
        {
          act: "runs a case once",
          request: { mode: "once", file: childFixture("replaced-timer.ts"), id: "apple" },
          result: {},
        },
        {
          act: "measures a case",
          request: measureRequest(childFixture("replaced-timer.ts"), "apple"),
          result: { time: { stats: { sampleCount: expect.any(Number) } } },
        },
      ])("$act", async ({ request, result }) => {
        const run = await spawnChild(request, runtime);

        expect(resultLine(run.fd3)).toMatchObject({ status: "ok", ...result });
      });
    });
  },
);

describe.each(RUNTIMES)(
  "the child started on $runtime.name, asked for raw samples",
  { timeout: SPAWN_TIMEOUT_MS },
  ({ runtime, installed }) => {
    // One call per sample: the body's few microseconds keep the whole run near a second.
    it.runIf(installed)("sends a list of several megabytes whole", async () => {
      const request = {
        ...measureRequest(childFixture("memory.ts"), "zero"),
        minTime: 0,
        minSamples: MANY_SAMPLES,
        callsPerSample: 1,
        rawSamples: true,
      };

      const run = await spawnChild(request, runtime);

      const time = property(resultLine(run.fd3), "time");
      const sampleCount = property(property(time, "stats"), "sampleCount");
      expect(sampleCount).toBeGreaterThanOrEqual(MANY_SAMPLES);
      expect(property(time, "rawSamples")).toHaveLength(Number(sampleCount));
    });
  },
);

describe.each(RUNTIMES)(
  "the child started on $runtime.name, with a timer left open",
  { timeout: SPAWN_TIMEOUT_MS },
  ({ runtime, installed }) => {
    it.runIf(installed).each([
      { act: "replaced stdout's write with one that never calls back", id: "replaces-write" },
      { act: "replaced stdout's end with one that never calls back", id: "replaces-end" },
      { act: "ended stdout", id: "ends-stdout" },
    ])("exits 0 after its result when the benchmark $act", async ({ id }) => {
      const run = await spawnChild(measuringStreams(id), runtime);

      expect(run).toMatchObject({ status: 0, stderr: "" });
      expect(resultLine(run.fd3)).toMatchObject({ status: "ok" });
    });

    // Node writes to a pipe synchronously on Windows, so the child would wait for the parent there.
    it.runIf(installed && POSIX)(
      "exits 0 after its result when the parent closes stdout before reading it all",
      async () => {
        const run = await spawnChild(
          measuringStreams("prints-a-megabyte"),
          runtime,
          "closes-stdout",
        );

        expect(run.status).toBe(0);
        expect(resultLine(run.fd3)).toMatchObject({ status: "ok" });
      },
    );

    it.runIf(installed).each([
      { act: "left stdout open", id: "prints-a-megabyte" },
      { act: "ended stdout", id: "ends-with-a-megabyte" },
    ])(
      "hands a parent that reads late the end of its output when the benchmark $act",
      async ({ id }) => {
        const run = await spawnChild(measuringStreams(id), runtime, "reads-late");

        expect(run.status).toBe(0);
        expect({ stdout: run.stdout.slice(-5), stderr: run.stderr.slice(-5) }).toStrictEqual({
          stdout: "last\n",
          stderr: "last\n",
        });
      },
    );
  },
);
