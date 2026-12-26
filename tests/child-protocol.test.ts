import { describe, expect, it } from "vitest";

import { failedResult } from "../src/child-protocol.js";
import { MeasureError } from "../src/measure/measure.js";
import { trappedProxy } from "./thrown-values.js";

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

    it.each([
      { what: "the name of a cause with no message", cause: new Error(), message: "Error" },
      { what: "an empty message for an empty string", cause: "", message: "" },
    ])("reports $what", ({ cause, message }) => {
      const result = failedResult("child", new MeasureError("fn", cause));

      expect(result.error.message).toBe(message);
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
