import { spawn } from "node:child_process";
import { once } from "node:events";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { property } from "../src/utils.js";
import { fixturePath, ROOT } from "./helpers/fixture-path.js";
import { KILL_AFTER_MS, SPAWN_TIMEOUT_MS } from "./helpers/spawn-limits.js";

/** The absolute path of the child fixture `name`. */
function fixture(name: string): string {
  return fixturePath("child", name);
}

const SHORT_RUN = { minTime: 5, minSamples: 8 };

const LIFECYCLE = fixture("lifecycle.ts");

const CHILD = fileURLToPath(new URL("../src/child.ts", import.meta.url));

/** The bytes the `loud.ts` fixture prints to each stream, its newline included. */
const LOUD_STREAM_BYTES = 1024 * 1024;

const LOUD = fixture("loud.ts");

/** The node flags the child entry needs: an exposed collector and tsx to load TypeScript. */
const NODE_ARGS = ["--expose-gc", "--import", "tsx"];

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
const NO_INSPECTOR_ARGS = [
  "--permission",
  "--allow-fs-read=*",
  "--allow-fs-write=*",
  "--allow-child-process",
  "--allow-worker",
  ...NODE_ARGS,
];

/** Starts the child entry on node with `nodeArgs` and `request` as JSON, and gathers its exit and output. */
async function spawnChild(request: object, nodeArgs = NODE_ARGS): Promise<ChildRun> {
  const child = spawn(process.execPath, [...nodeArgs, CHILD, JSON.stringify(request)], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe", "pipe"],
    timeout: KILL_AFTER_MS,
  });
  const [, stdout, stderr, fd3] = child.stdio;
  if (!(stdout instanceof Readable && stderr instanceof Readable && fd3 instanceof Readable)) {
    throw new Error("the child's stdout, stderr and fd 3 are not all readable pipes");
  }

  const [out, err, result, [status]] = await Promise.all([
    text(stdout),
    text(stderr),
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

/** A request to time the case `id` of the `memory.ts` fixture, then read its memory. */
function measuringMemory(id: string): object {
  return {
    mode: "measure",
    file: fixture("memory.ts"),
    id,
    ...SHORT_RUN,
    time: true,
    memory: true,
    retained: false,
  };
}

/** A request to time the case `id` of the `memory.ts` fixture, then read the bytes it retains. */
function measuringRetained(id: string): object {
  return { ...measuringMemory(id), memory: false, retained: true };
}

/** The median of a child result's memory statistics; throws when the result holds none. */
function memoryMedian(result: unknown): number {
  const median = property(property(property(result, "memory"), "stats"), "median");
  if (typeof median !== "number") {
    throw new Error(`no memory median in ${JSON.stringify(result).slice(0, 400)}`);
  }
  return median;
}

/** The median of a child result's retained statistics; throws when the result holds none. */
function retainedMedian(result: unknown): number {
  const median = property(property(property(result, "retained"), "stats"), "median");
  if (typeof median !== "number") {
    throw new Error(`no retained median in ${JSON.stringify(result).slice(0, 400)}`);
  }
  return median;
}

/** The calls per sample a child result's memory block was taken at. */
function memoryCalls(result: unknown): unknown {
  return property(property(property(result, "memory"), "sampling"), "callsPerSample");
}

/** The JSON of the one newline-terminated line `fd3` holds; throws when it holds anything else. */
function resultLine(fd3: string): unknown {
  const line = /^([^\n]*)\n$/.exec(fd3)?.[1];
  if (line === undefined)
    throw new Error(`fd 3 holds no single result line: ${JSON.stringify(fd3.slice(0, 200))}`);
  return JSON.parse(line);
}

describe("the child started on node", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the file leaves an interval open", () => {
    it("exits 0 after the result line", async () => {
      const run = await spawnChild({
        mode: "list",
        file: fixture("open-interval.ts"),
      });

      expect(run.status).toBe(0);
      expect(resultLine(run.fd3)).toStrictEqual({
        status: "ok",
        cases: [{ id: "orange", setupPerCall: false, name: "orange", contender: null }],
      });
    });
  });

  describe("when the file prints a megabyte to stdout and stderr", () => {
    it("hands the parent every byte", async () => {
      const run = await spawnChild({ mode: "list", file: LOUD });

      expect({
        stdout: run.stdout === `${"o".repeat(LOUD_STREAM_BYTES - 1)}\n`,
        stderr: run.stderr === `${"e".repeat(LOUD_STREAM_BYTES - 1)}\n`,
      }).toStrictEqual({ stdout: true, stderr: true });
    });
  });

  describe("when the file's name holds a hash", () => {
    it("imports it by its file URL", async () => {
      const run = await spawnChild({ mode: "list", file: fixture("hash#name.ts") });

      expect(resultLine(run.fd3)).toStrictEqual({
        status: "ok",
        cases: [{ id: "found", setupPerCall: false, name: "found", contender: null }],
      });
    });
  });

  describe("when a measure request asks time and memory", () => {
    it.each([
      { id: "zero", bytes: 0, within: 0 },
      { id: "object", bytes: 40, within: 1 },
      { id: "zero-per-call", bytes: 0, within: 0 },
      { id: "object-per-call", bytes: 40, within: 1 },
      // Within 0.2 % of the size, the band memory record 12 promises for a large body.
      { id: "pairs", bytes: 49_200, within: 98.4 },
      { id: "pairs-per-call", bytes: 49_200, within: 98.4 },
      { id: "array-1024", bytes: 8240, within: 16.48 },
      { id: "array-1024-per-call", bytes: 8240, within: 16.48 },
      { id: "array-4096", bytes: 32_816, within: 65.632 },
      { id: "array-4096-per-call", bytes: 32_816, within: 65.632 },
    ])(
      "reads $id at $bytes bytes per call, within $within, at 64 calls per sample after timing",
      async ({ id, bytes, within }) => {
        const run = await spawnChild(measuringMemory(id));

        const result = resultLine(run.fd3);
        expect({
          within: Math.abs(memoryMedian(result) - bytes) <= within,
          callsPerSample: memoryCalls(result),
        }).toStrictEqual({ within: true, callsPerSample: 64 });
      },
    );

    // Without the collection forced before each sample, a collection lands inside the samples
    // of this body and the pass halves its calls per sample. That holds only while V8's young
    // generation is small: at `--min-semi-space-size=16` the reading stays at 64 without the
    // forced collection. Capping the semi-space at 1 MB keeps it small whatever size a Node
    // release starts with, so the test keeps catching a removed collection.
    it("reads a body allocating a 1024-element array per call at 64 calls per sample", async () => {
      vi.stubEnv("NODE_OPTIONS", "--max-semi-space-size=1");

      const run = await spawnChild(measuringMemory("array"));

      expect(resultLine(run.fd3)).toMatchObject({
        status: "ok",
        memory: { sampling: { callsPerSample: 64 } },
      });
    });

    it("reads pairs within its band while V8's young generation is capped at 1 MB", async () => {
      vi.stubEnv("NODE_OPTIONS", "--max-semi-space-size=1");

      const run = await spawnChild(measuringMemory("pairs"));

      expect(Math.abs(memoryMedian(resultLine(run.fd3)) - 49_200)).toBeLessThanOrEqual(98.4);
    });

    // At 64 calls per sample, the profiler's cost per allocation would keep this body's pass
    // past the spawn timeout.
    it("reads a body of 100 000 objects per call within its band at no more than 2 calls per sample", async () => {
      const run = await spawnChild(measuringMemory("many-objects"));

      const result = resultLine(run.fd3);
      expect({
        within: Math.abs(memoryMedian(result) - 4_000_000) <= 8000,
        atMostTwo: Number(memoryCalls(result)) <= 2,
      }).toStrictEqual({ within: true, atMostTwo: true });
    });

    describe("when the child may not connect to the inspector", () => {
      it.each([
        { asked: "memory", request: measuringMemory("object") },
        { asked: "retained", request: measuringRetained("object") },
      ])(
        "fails in phase child, saying to allow the inspector, when $asked is asked",
        async ({ request }) => {
          const run = await spawnChild(request, NO_INSPECTOR_ARGS);

          expect(resultLine(run.fd3)).toMatchObject({
            status: "failed",
            error: {
              phase: "child",
              message: expect.stringMatching(
                /allow it with --allow-inspector\): .*(?:ERR_ACCESS_DENIED|Access to this API)/su,
              ),
            },
          });
        },
      );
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

  describe("when a measure request asks time and the retained bytes", () => {
    it.each([
      { id: "zero", bytes: 0, within: 0 },
      { id: "ring-1024", bytes: 0, within: 0 },
      // Measured warm: the first calls of a one-object body read more than its object's size.
      { id: "kept-object", bytes: 40, within: 1 },
    ])(
      "reads $id at $bytes bytes retained per call, within $within, after timing",
      async ({ id, bytes, within }) => {
        const run = await spawnChild(measuringRetained(id));

        expect(Math.abs(retainedMedian(resultLine(run.fd3)) - bytes)).toBeLessThanOrEqual(within);
      },
    );
  });

  describe("when the case fails", () => {
    it("writes the failed result of a once request", async () => {
      const run = await spawnChild({ mode: "once", file: LIFECYCLE, id: "fn-throws" });

      expect(resultLine(run.fd3)).toMatchObject({
        status: "failed",
        error: { phase: "fn", message: "kiwi" },
      });
    });
  });
});
