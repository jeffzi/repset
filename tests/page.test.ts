import { pathToFileURL } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ChildRequest } from "../src/child-protocol.js";
import { answerPage } from "../src/page.js";
import { errorMatching, measureRequest } from "./fake-children.js";
import { calls, useCallList } from "./fake-memory-probe.js";
import { childFixture, pageFixture } from "./fixture-path.js";
import { useFreshRegistry } from "./registry.js";

/** Answers `request` as the page does, importing its file by its `file:` URL. */
async function answered(request: ChildRequest): ReturnType<typeof answerPage> {
  return answerPage(request, pathToFileURL(request.file).href);
}

/** A measure request on `file`'s case `id`, short enough for a test. */
function shortMeasure(file: string, id: string): ChildRequest {
  return { ...measureRequest(file, id), minTime: 1, minSamples: 2 };
}

/** Makes `globalThis` an event target, as a page's is. */
function stubEventTarget(): void {
  const target = new EventTarget();
  vi.stubGlobal("addEventListener", target.addEventListener.bind(target));
  vi.stubGlobal("dispatchEvent", target.dispatchEvent.bind(target));
}

useCallList();

useFreshRegistry();

describe("answerPage", () => {
  describe("when the page is not cross-origin isolated", () => {
    it("fails a measure request in phase child before the case runs", async () => {
      vi.stubGlobal("crossOriginIsolated", false);

      const result = await answered(shortMeasure(childFixture("lifecycle.ts"), "quiet"));

      expect({ result, calls: calls() }).toStrictEqual({
        result: {
          status: "failed",
          error: errorMatching("child", expect.any(String)),
        },
        calls: [],
      });
    });
  });

  describe("when the page's global object is not an event target", () => {
    it("throws before the case runs", async () => {
      vi.stubGlobal("addEventListener", undefined);
      const request: ChildRequest = {
        mode: "once",
        file: childFixture("lifecycle.ts"),
        id: "quiet",
      };

      await expect(answered(request)).rejects.toThrow(/event target/u);

      expect(calls()).toStrictEqual([]);
    });
  });

  describe("when the page reports a value nothing caught", () => {
    beforeEach(() => {
      stubEventTarget();
    });

    it.each([
      { what: "the error an event carries, over its message", id: "error", named: "melon" },
      { what: "the message of an event with no error", id: "message", named: "ResizeObserver" },
      { what: "the null error of an event with an empty message", id: "blank", named: "null" },
      { what: "the reason of an event with no message field", id: "rejection", named: "undefined" },
    ])("fails in phase child naming $what", async ({ id, named }) => {
      const result = await answered({ mode: "once", file: pageFixture("events.ts"), id });

      expect(result).toStrictEqual({
        status: "failed",
        error: errorMatching("child", expect.stringContaining(named)),
      });
    });

    it("runs a case whose handler, added after repset's own, prevented the event", async () => {
      const result = await answered({
        mode: "once",
        file: pageFixture("events.ts"),
        id: "prevented",
      });

      expect(result).toStrictEqual({ status: "ok" });
    });

    it("fails naming the first event no handler prevented, past a prevented one", async () => {
      const result = await answered({
        mode: "once",
        file: pageFixture("events.ts"),
        id: "prevented-first",
      });

      expect(result).toStrictEqual({
        status: "failed",
        error: errorMatching("child", expect.stringContaining("lime")),
      });
    });

    it("keeps the phase and message of a case that failed on its own", async () => {
      const result = await answered({ mode: "once", file: pageFixture("events.ts"), id: "fn" });

      expect(result).toStrictEqual({
        status: "failed",
        error: { phase: "fn", message: "kiwi", stack: expect.any(String), teardownError: null },
      });
    });
  });
});
