import { pathToFileURL } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { answerRequest, type Host } from "../src/answer.js";
import type { ChildResult } from "../src/child-protocol.js";
import { MEMORY_AND_RETAINED, measureRequest } from "./fake-children.js";
import { calls, useCallList } from "./fake-memory-probe.js";
import { fixturePath } from "./fixture-path.js";
import { enabledGc } from "./garbage-collector.js";
import { resetRegistry } from "./registry.js";
import { MEASURE_TIMEOUT_MS } from "./spawn-limits.js";

/** The absolute path of the child fixture `name`. */
function fixture(name: string): string {
  return fixturePath("child", name);
}

const FILE = fixture("three-cases.ts");

/** What `FILE` lists: its three cases in registration order. */
const FILE_LISTED = {
  status: "ok",
  cases: [
    { id: "alpha", setupPerCall: false, name: "alpha", contender: null },
    { id: "beta", setupPerCall: true, name: "beta", contender: null },
    { id: "gamma", setupPerCall: false, name: "gamma", contender: null },
  ],
};

const LIFECYCLE = fixture("lifecycle.ts");

/** A plain benchmark, then the contest `sort` of the contenders `quick` and `merge`. */
const CONTEST = fixture("contest.ts");

/** What the fake host records in the call list when it is asked for a memory pass. */
const HEAP_READ = "heap read";

/** A block no answer may hold when no memory pass ran. */
const READ_BLOCK = {
  stats: { min: 1, p25: 1, median: 1, p75: 1, p99: 1, max: 1, mean: 1, sampleCount: 1 },
  sampling: { callsPerSample: 1 },
  rawSamples: null,
};

/** A host that imports files as a process does and records each memory pass it is asked for. */
const host: Host = {
  importFile: async (file) => import(pathToFileURL(file).href),
  readHeap: async () => {
    calls().push(HEAP_READ);
    return { memory: READ_BLOCK, retained: READ_BLOCK };
  },
};

/** Lists the cases of `file`. */
async function list(file: string): Promise<ChildResult> {
  return answerRequest({ mode: "list", file }, host);
}

/** Runs `id` of `file` once. */
async function runOnce(file: string, id: string): Promise<ChildResult> {
  return answerRequest({ mode: "once", file, id }, host);
}

useCallList();

beforeEach(() => {
  vi.resetModules();
  resetRegistry();
});

describe("a list request", () => {
  describe("when the file registers cases", () => {
    it("returns each case's id, setupPerCall, name and contender in registration order", async () => {
      const result = await list(FILE);

      expect(result).toStrictEqual(FILE_LISTED);
    });
  });

  describe("when the file registers a contest", () => {
    it("returns each contender's benchmark name and key beside a plain benchmark's null contender", async () => {
      const result = await list(CONTEST);

      expect(result).toStrictEqual({
        status: "ok",
        cases: [
          { id: "plain", setupPerCall: false, name: "plain", contender: null },
          { id: "sort/quick", setupPerCall: false, name: "sort", contender: "quick" },
          { id: "sort/merge", setupPerCall: false, name: "sort", contender: "merge" },
        ],
      });
    });
  });

  describe("when the file fails to load", () => {
    it("fails in phase load with the message of the Error the file threw", async () => {
      const result = await list(fixture("top-level-throw.ts"));

      expect(result).toMatchObject({
        status: "failed",
        error: { phase: "load", message: "banana" },
      });
    });
  });
});

describe("a measure request", () => {
  beforeEach(() => {
    vi.stubGlobal("gc", enabledGc());
  });

  describe("when the id does not select exactly one case", () => {
    it("fails in phase load naming an id that is not registered", async () => {
      const result = await answerRequest(measureRequest(FILE, "banana"), host);

      expect(result).toMatchObject({
        status: "failed",
        error: { phase: "load", message: expect.stringContaining("banana") },
      });
    });
  });

  describe("when the case measures", { timeout: MEASURE_TIMEOUT_MS }, () => {
    it("measures at the calls per sample it is given", async () => {
      const result = await answerRequest(
        { ...measureRequest(LIFECYCLE, "steady"), callsPerSample: 3 },
        host,
      );

      expect(result).toMatchObject({ status: "ok", time: { sampling: { callsPerSample: 3 } } });
    });
  });

  describe("when time alone is asked", { timeout: MEASURE_TIMEOUT_MS }, () => {
    it("returns a null memory", async () => {
      const result = await answerRequest(measureRequest(LIFECYCLE, "steady"), host);

      expect(result).toMatchObject({ status: "ok", memory: null });
    });

    it("reads no heap", async () => {
      await answerRequest(measureRequest(LIFECYCLE, "steady"), host);

      expect(calls()).not.toContain(HEAP_READ);
    });
  });

  describe("when the runtime is Bun", () => {
    it("returns a null memory and a null retained", async () => {
      vi.stubGlobal("Bun", {});

      const result = await answerRequest(
        measureRequest(LIFECYCLE, "quiet", MEMORY_AND_RETAINED),
        host,
      );

      expect(result).toStrictEqual({ status: "ok", time: null, memory: null, retained: null });
    });

    it("reads no heap", async () => {
      vi.stubGlobal("Bun", {});

      await answerRequest(measureRequest(LIFECYCLE, "quiet", MEMORY_AND_RETAINED), host);

      expect(calls()).not.toContain(HEAP_READ);
    });
  });
});

describe("a once request", () => {
  describe("when the id does not select exactly one case", () => {
    it("fails in phase load naming an id registered more than once", async () => {
      const result = await runOnce(fixture("duplicate.ts"), "apple");

      expect(result).toMatchObject({
        status: "failed",
        error: { phase: "load", message: expect.stringContaining("apple") },
      });
    });
  });

  describe("when the case runs", () => {
    it("calls the selected case's setup, fn, then teardown once, no other case's", async () => {
      const result = await runOnce(LIFECYCLE, "quiet");

      expect(result.status).toBe("ok");
      expect(calls()).toStrictEqual(["quiet setup", "quiet fn", "quiet teardown"]);
    });

    it("runs the contender its id names, no other contender", async () => {
      await runOnce(CONTEST, "sort/merge");

      expect(calls()).toStrictEqual(["merge fn"]);
    });
  });
});
