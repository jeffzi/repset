import { pathToFileURL } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { answerRequest, type Host } from "../src/answer.js";
import type { ChildResult } from "../src/child-protocol.js";
import { MEMORY_AND_RETAINED, measureRequest, memoryOf, retainedOf } from "./fake-children.js";
import { calls, useCallList } from "./fake-memory-probe.js";
import { childFixture } from "./fixture-path.js";
import { enabledGc } from "./garbage-collector.js";
import { useFreshRegistry } from "./registry.js";
import { MEASURE_TIMEOUT_MS } from "./spawn-limits.js";
import { stubGlobals } from "./stub-globals.js";

const FILE = childFixture("three-cases.ts");

/** What `FILE` lists: its three cases in registration order. */
const FILE_LISTED = {
  status: "ok",
  cases: [
    { id: "alpha", setupPerCall: false, name: "alpha", contender: null },
    { id: "beta", setupPerCall: true, name: "beta", contender: null },
    { id: "gamma", setupPerCall: false, name: "gamma", contender: null },
  ],
};

const LIFECYCLE = childFixture("lifecycle.ts");

/** A plain benchmark, then the contest `sort` of the contenders `quick` and `merge`. */
const CONTEST = childFixture("contest.ts");

/** A host that imports files as a process does; its heap blocks are non-null, so an answer wrongly holding one fails. */
const host: Host = {
  importFile: async (file) => import(pathToFileURL(file).href),
  readHeap: async () => ({ memory: memoryOf(40), retained: retainedOf(16) }),
};

async function list(file: string): Promise<ChildResult> {
  return answerRequest({ mode: "list", file }, host);
}

async function runOnce(file: string, id: string): Promise<ChildResult> {
  return answerRequest({ mode: "once", file, id }, host);
}

useCallList();

useFreshRegistry();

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
      const result = await list(childFixture("top-level-throw.ts"));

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

  describe("when time alone is asked", { timeout: MEASURE_TIMEOUT_MS }, () => {
    it("returns a null memory", async () => {
      const result = await answerRequest(measureRequest(LIFECYCLE, "steady"), host);

      expect(result).toMatchObject({ status: "ok", memory: null });
    });
  });

  describe("when the runtime has no heap reading", () => {
    it.each([
      { runtime: "Bun", globals: { Bun: {} } },
      {
        runtime: "WebKit",
        globals: { process: undefined, navigator: { vendor: "Apple Computer, Inc." } },
      },
    ])("returns a null memory and a null retained on $runtime", async ({ globals }) => {
      stubGlobals(globals);

      const result = await answerRequest(
        measureRequest(LIFECYCLE, "quiet", MEMORY_AND_RETAINED),
        host,
      );

      expect(result).toStrictEqual({ status: "ok", time: null, memory: null, retained: null });
    });
  });
});

describe("a once request", () => {
  describe("when the id does not select exactly one case", () => {
    it("fails in phase load naming an id registered more than once", async () => {
      const result = await runOnce(childFixture("duplicate.ts"), "apple/green");

      expect(result).toMatchObject({
        status: "failed",
        error: { phase: "load", message: expect.stringContaining("apple/green") },
      });
    });
  });

  describe("when the case runs", () => {
    it("calls the selected case's setup, fn, then teardown once, no other case's", async () => {
      const result = await runOnce(LIFECYCLE, "quiet");

      expect(result.status).toBe("ok");
      expect(calls()).toStrictEqual(["quiet setup", "quiet fn", "quiet teardown"]);
    });
  });
});
