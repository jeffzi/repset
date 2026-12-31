import { describe, expect, it } from "vitest";

import {
  describe as describeValue,
  errorStack,
  finishSteps,
  isRecord,
  property,
  quotedList,
  thrownMessage,
  valueAt,
} from "../src/utils.js";

/** An `Error` whose `stack` getter throws. */
function unreadableStackError(): Error {
  return Object.defineProperty(new Error("fig"), "stack", {
    get: () => {
      throw new Error("trap");
    },
  });
}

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
    ])("returns a string instead of throwing for $thrown", ({ value }) => {
      const read = thrownMessage(value);

      expect(read).toStrictEqual(expect.any(String));
    });
  });

  describe("when the value is not an Error", () => {
    it("returns its string form", () => {
      const read = thrownMessage("plum");

      expect(read).toBe("plum");
    });
  });

  describe("when the value is an Error with an empty message", () => {
    it("returns the error's name", () => {
      const read = thrownMessage(new TypeError());

      expect(read).toBe("TypeError");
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

describe("finishSteps", () => {
  it("resumes the generator with each answer and returns its result", async () => {
    function* sum(): Generator<number, number, number> {
      return (yield 1) + (yield 2);
    }

    const total = await finishSteps(sum(), async (value) => value * 10);

    expect(total).toBe(30);
  });

  it("throws a failed answer into the generator, which can catch it and go on", async () => {
    function* recovering(): Generator<string, string, string> {
      try {
        yield "first";
      } catch (error) {
        return `${thrownMessage(error)}, then ${yield "second"}`;
      }
      return "not reached";
    }

    const result = await finishSteps(recovering(), async (value) => {
      if (value === "first") throw new Error("no answer");
      return value;
    });

    expect(result).toBe("no answer, then second");
  });
});
