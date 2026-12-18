import { describe, expect, it } from "vitest";

import {
  describe as describeValue,
  errorStack,
  isRecord,
  parsedJson,
  property,
  pText,
  quotedList,
  signedPercent,
  thrownMessage,
  timerResolutionMs,
  valueAt,
  wrapped,
} from "../src/utils.js";
import { errorOf } from "./error-of.js";
import { wordsInOrder } from "./words-in-order.js";

const RESOLUTION = 0.125;

/** An `Error` whose `stack` getter throws. */
function unreadableStackError(): Error {
  return Object.defineProperty(new Error("fig"), "stack", {
    get: () => {
      throw new Error("trap");
    },
  });
}

/**
 * The first transition that spans a single resolution; every one before it spans several.
 *
 * Tied to `TRANSITIONS_PER_PASS` (P) in `src/utils.ts`, together with {@link FINE_TRANSITIONS_END}:
 * both must stay strictly between P and 2P, this one first. The discarded first pass is then
 * entirely coarse, and the measured second pass runs coarse, fine, then coarse again, so a probe
 * that keeps its largest, first or last change instead of the smallest fails. Move both when P
 * changes.
 */
const COARSE_TRANSITIONS = 3000;

/** The first transition after {@link COARSE_TRANSITIONS} that spans several resolutions again. */
const FINE_TRANSITIONS_END = 3500;

/**
 * Builds a clock that advances by `resolutionsAt(transition)` resolutions per transition, repeating each value a few times.
 */
function scriptedClock(
  resolutionsAt: (transition: number) => number,
  resolution: number,
): () => number {
  let value = 1000;
  let transition = 0;
  let repeatsLeft = 1;
  return () => {
    if (repeatsLeft === 0) {
      value += resolutionsAt(transition) * resolution;
      transition += 1;
      repeatsLeft = (transition % 3) + 1;
    }
    repeatsLeft -= 1;
    return value;
  };
}

describe("timerResolutionMs", () => {
  describe("when a run of single-resolution transitions falls inside the measured second pass, between coarser ones", () => {
    it("returns the single resolution", () => {
      const now = scriptedClock(
        (transition) =>
          transition >= COARSE_TRANSITIONS && transition < FINE_TRANSITIONS_END
            ? 1
            : 2 + (transition % 2),
        RESOLUTION,
      );

      const resolution = timerResolutionMs(now);

      expect(resolution).toBe(RESOLUTION);
    });
  });
});

describe("the describe function", () => {
  it.each([
    { value: null, text: "null" },
    { value: [1], text: "an array" },
    { value: { apple: 1 }, text: "an object" },
    { value: 5n, text: "5n" },
  ])("names the value as $text", ({ value, text }) => {
    const described = describeValue(value);

    expect(described).toBe(text);
  });

  describe("when given a function", () => {
    it("does not print its source", () => {
      const value = (): number => 1;

      const described = describeValue(value);

      expect(described).not.toContain(String(value));
    });
  });
});

describe("property", () => {
  it.each([
    { what: "an object", value: { version: "1.2.3" }, expected: "1.2.3" },
    { what: "null", value: null, expected: undefined },
    { what: "a string", value: "1.2.3", expected: undefined },
  ])("reads the key of $what as $expected", ({ value, expected }) => {
    const read = property(value, "version");

    expect(read).toBe(expected);
  });
});

describe("isRecord", () => {
  it.each([
    { value: null, why: "null", expected: false },
    { value: [1], why: "an array", expected: false },
    { value: { apple: 1 }, why: "a plain object", expected: true },
  ])("answers $expected for $why", ({ value, expected }) => {
    const answer = isRecord(value);

    expect(answer).toBe(expected);
  });
});

describe("parsedJson", () => {
  describe("when the text is not JSON", () => {
    it("throws naming the text's source, then the parser's reason", () => {
      const parseError = errorOf(() => JSON.parse("banana"));

      const error = errorOf(() => parsedJson("banana", "kiwi.json"));

      expect(error.message).toMatch(wordsInOrder("kiwi.json", parseError.message));
    });
  });
});

describe("thrownMessage", () => {
  describe("when reading or converting the value throws", () => {
    it.each<{ thrown: string; value: unknown }>([
      { thrown: "a value with no string form", value: Object.create(null) },
      {
        thrown: "an Error whose message getter throws",
        value: Object.defineProperty(new Error("plum"), "message", {
          get: () => {
            throw new Error("kiwi");
          },
        }),
      },
      {
        thrown: "an Error whose message has no string form",
        value: Object.defineProperty(new Error("cherry"), "message", {
          value: Object.create(null),
        }),
      },
    ])("returns a string instead of throwing for $thrown", ({ value }) => {
      const message = thrownMessage(value);

      expect(message).toBeTypeOf("string");
    });
  });

  describe("when the value is not an Error", () => {
    it("returns its string form", () => {
      const read = thrownMessage("plum");

      expect(read).toBe("plum");
    });
  });

  describe("when the value is an Error whose message is not a string", () => {
    it("returns the string form of the message", () => {
      const error = Object.defineProperty(new Error("cherry"), "message", { value: 42 });

      const read = thrownMessage(error);

      expect(read).toBe("42");
    });
  });
});

describe("errorStack", () => {
  describe("when the value is an Error with a string stack", () => {
    it("returns that stack", () => {
      const error = Object.defineProperty(new Error("plum"), "stack", { value: "at plum" });

      const stack = errorStack(error);

      expect(stack).toBe("at plum");
    });
  });

  describe("when the value holds no readable string stack", () => {
    it.each([
      {
        thrown: "a value that is not an Error, even with a string stack",
        value: { stack: "at pear" },
      },
      {
        thrown: "an Error whose stack is not a string",
        value: Object.defineProperty(new Error("plum"), "stack", { value: 42 }),
      },
      { thrown: "an Error whose stack getter throws", value: unreadableStackError() },
    ])("returns null for $thrown", ({ value }) => {
      const stack = errorStack(value);

      expect(stack).toBeNull();
    });
  });
});

describe("valueAt", () => {
  describe("when the index holds a value", () => {
    it("returns that value", () => {
      const value = valueAt([10, 20], 1);

      expect(value).toBe(20);
    });
  });

  describe("when the index is past the values", () => {
    it("throws a RangeError", () => {
      const read = (): number => valueAt([10, 20], 2);

      expect(read).toThrow(RangeError);
    });
  });
});

describe("quotedList", () => {
  it("quotes each name and joins them with the conjunction between spaces", () => {
    const list = quotedList(["node", "bun", "deno"], "or");

    expect(list).toBe('"node" or "bun" or "deno"');
  });
});

describe("wrapped", () => {
  it("breaks before an item that would pass the width, indented two past the head", () => {
    const lines = wrapped("  ties:", ["apple", "plum", "cherry", "fig"], 20);

    expect(lines).toStrictEqual(["  ties: apple, plum,", "    cherry, fig"]);
  });

  it("prints none for no items", () => {
    const lines = wrapped("  ties:", [], 19);

    expect(lines).toStrictEqual(["  ties: none"]);
  });
});

describe("pText", () => {
  it.each([
    { side: "below 0.001", p: 0.000488, text: "4.88e-4" },
    { side: "at 0.001", p: 0.001, text: "0.00100" },
    { side: "above 0.001", p: 0.0123, text: "0.0123" },
  ])("prints a p-value $side as $text", ({ p, text }) => {
    const printed = pText(p);

    expect(printed).toBe(text);
  });
});

describe("signedPercent", () => {
  it.each([
    { fraction: 0, printed: "+0.00 %" },
    { fraction: -0.125, printed: "-12.50 %" },
  ])("prints $fraction as $printed", ({ fraction, printed }) => {
    const percent = signedPercent(fraction);

    expect(percent).toBe(printed);
  });
});
