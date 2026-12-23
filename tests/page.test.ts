import { pathToFileURL } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ChildRequest } from "../src/child-protocol.js";
import { answerPage } from "../src/page.js";
import { answerPage as answerReturnedValuePage } from "../src/returned-value-page.js";
import { errorMatching, measureRequest } from "./fake-children.js";
import { calls, useCallList } from "./fake-memory-probe.js";
import { childFixture, pageFixture } from "./fixture-path.js";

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

useCallList();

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

  describe("when the page reports a value nothing caught", () => {
    beforeEach(() => {
      stubEventTarget();
    });

    it("fails in phase child naming what an error event carried before the answer", async () => {
      const result = await answered({ mode: "once", file: pageFixture("events.ts"), id: "error" });

      expect(result).toStrictEqual({
        status: "failed",
        error: errorMatching("child", expect.stringContaining("melon")),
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

describe("answerPage of the check of returned values", () => {
  beforeEach(() => {
    stubEventTarget();
  });

  it.each([
    { why: "an error event before the answer", id: "error", phase: "child", message: "melon" },
    { why: "a body that failed on its own first", id: "fn", phase: "fn", message: "kiwi" },
  ])("fails in phase $phase for $why", async ({ id, phase, message }) => {
    const file = pageFixture("events.ts");

    const result = await answerReturnedValuePage({ file, id }, pathToFileURL(file).href);

    expect(result).toMatchObject({
      status: "failed",
      error: { phase, message: expect.stringContaining(message) },
    });
  });
});
