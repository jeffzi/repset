import { describe, expect, it } from "vitest";

import { failedResult, parseRequest } from "../src/child-protocol.js";
import { MeasureError } from "../src/measure/measure.js";
import { fixturePath } from "./helpers/fixture-path.js";
import { trappedProxy } from "./helpers/thrown-values.js";

const FILE = fixturePath("child", "three-cases.ts");

const MEASURE_REQUEST = {
  mode: "measure",
  file: FILE,
  id: "alpha",
  minTime: 5,
  minSamples: 8,
  time: true,
  memory: false,
  retained: false,
};

describe("parseRequest", () => {
  describe("when the request is complete", () => {
    const unfixed = { ...MEASURE_REQUEST, callsPerSample: undefined };
    const fixed = { ...MEASURE_REQUEST, callsPerSample: 200 };
    it.each([
      {
        why: "a list request",
        request: { mode: "list", file: FILE },
        expected: { mode: "list", file: FILE },
      },
      {
        why: "a once request",
        request: { mode: "once", file: FILE, id: "alpha" },
        expected: { mode: "once", file: FILE, id: "alpha" },
      },
      { why: "a measure request", request: MEASURE_REQUEST, expected: unfixed },
      { why: "a measure request with its calls per sample", request: fixed, expected: fixed },
    ])("returns $why", ({ request, expected }) => {
      const parsed = parseRequest(JSON.stringify(request));

      expect(parsed).toStrictEqual(expected);
    });
  });

  describe("when the request is malformed", () => {
    it.each([
      { why: "not an object", error: /\b3\b/, argument: "3" },
      { why: "null", error: /\bnull\b/, argument: "null" },
      {
        why: "an unknown mode",
        error: /"walk"/,
        argument: JSON.stringify({ mode: "walk", file: FILE }),
      },
      {
        why: "a file that is not a string",
        error: /file/,
        argument: JSON.stringify({ mode: "list", file: 7 }),
      },
      {
        why: "a relative file",
        error: /bench\/sort\.ts/,
        argument: JSON.stringify({ mode: "list", file: "bench/sort.ts" }),
      },
      {
        why: "a callsPerSample that is a string",
        error: /\bcallsPerSample\b.*"200"/,
        argument: JSON.stringify({ ...MEASURE_REQUEST, callsPerSample: "200" }),
      },
      {
        why: "a measure request with no time",
        error: /\btime\b/,
        argument: JSON.stringify({ ...MEASURE_REQUEST, time: undefined }),
      },
      {
        why: "a measure request with no retained",
        error: /\bretained\b/,
        argument: JSON.stringify({ ...MEASURE_REQUEST, retained: undefined }),
      },
    ])("throws a TypeError for $why", ({ argument, error }) => {
      const parse = (): unknown => parseRequest(argument);

      expect(parse).toThrow(TypeError);
      expect(parse).toThrow(error);
    });
  });
});

describe("failedResult", () => {
  describe("when the thrown value is an Error", () => {
    it("encodes it in the phase given, with its message and stack", () => {
      const error = new Error("banana");

      const result = failedResult("load", error);

      expect(result).toStrictEqual({
        status: "failed",
        error: { phase: "load", message: "banana", stack: error.stack, teardownError: null },
      });
    });
  });

  describe("when the thrown value is a MeasureError", () => {
    it("takes its own phase and message, and the stack of its cause", () => {
      const cause = new Error("kiwi");

      const result = failedResult("child", new MeasureError("fn", cause));

      expect(result).toStrictEqual({
        status: "failed",
        error: { phase: "fn", message: "kiwi", stack: cause.stack, teardownError: null },
      });
    });

    it("encodes its teardown failure as the message and stack of the Error it threw", () => {
      const melon = new Error("melon");
      const thrown = new MeasureError("fn", new Error("lime"), new MeasureError("teardown", melon));

      const result = failedResult("child", thrown);

      expect(result.error.teardownError).toStrictEqual({ message: "melon", stack: melon.stack });
    });
  });

  describe("when the thrown value's instanceof check throws", () => {
    it("encodes it in the phase given", () => {
      const result = failedResult("load", trappedProxy());

      expect(result).toMatchObject({
        status: "failed",
        error: { phase: "load", stack: null, teardownError: null },
      });
    });
  });
});
