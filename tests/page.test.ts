import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChildRequest } from "../src/child-protocol.js";
import { answerPage } from "../src/page.js";
import { measureRequest } from "./fake-children.js";
import { childFixture, pageFixture } from "./fixture-path.js";
import { enabledGc } from "./garbage-collector.js";

const CALLS = Symbol.for("repset.child-calls");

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
  vi.stubGlobal("removeEventListener", target.removeEventListener.bind(target));
  vi.stubGlobal("dispatchEvent", target.dispatchEvent.bind(target));
}

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(globalThis, CALLS);
});

describe("answerPage", () => {
  describe("when the page is not cross-origin isolated", () => {
    it("fails a measure request in phase child before the case runs", async () => {
      const calls: string[] = [];
      Reflect.set(globalThis, CALLS, calls);
      vi.stubGlobal("crossOriginIsolated", false);

      const result = await answered(shortMeasure(childFixture("lifecycle.ts"), "quiet"));

      expect({ result, calls }).toStrictEqual({
        result: {
          status: "failed",
          error: { phase: "child", message: expect.any(String), stack: null, teardownError: null },
        },
        calls: [],
      });
    });
  });

  describe("when the page is cross-origin isolated", () => {
    beforeEach(() => {
      vi.stubGlobal("crossOriginIsolated", true);
      vi.stubGlobal("gc", enabledGc());
      stubEventTarget();
    });

    it("answers a measure request", async () => {
      const result = await answered(shortMeasure(childFixture("three-cases.ts"), "alpha"));

      expect(result).toMatchObject({ status: "ok", time: { stats: expect.any(Object) } });
    });

    it.each([
      { why: "an error event", id: "error", message: "melon" },
      { why: "an unhandled rejection", id: "rejection", message: "fig" },
    ])(
      "fails in phase child naming what $why carried before the answer",
      async ({ id, message }) => {
        const result = await answered({ mode: "once", file: pageFixture("events.ts"), id });

        expect(result).toStrictEqual({
          status: "failed",
          error: {
            phase: "child",
            message: expect.stringContaining(message),
            stack: null,
            teardownError: null,
          },
        });
      },
    );

    it("keeps the phase and message of a case that failed on its own", async () => {
      const result = await answered({ mode: "once", file: pageFixture("events.ts"), id: "fn" });

      expect(result).toMatchObject({ status: "failed", error: { phase: "fn", message: "kiwi" } });
    });
  });
});
