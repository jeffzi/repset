import { describe, expect, it } from "vitest";

import type { Case } from "../src/measure/measure.js";
import { runForReturnedValue } from "../src/returned-value.js";
import { errorOf } from "./error-of.js";
import { recordedLifecycle } from "./measure/recorded-lifecycle.js";
import { trappedProxy } from "./thrown-values.js";

/** The most encoded characters a returned value may take. */
const LIMIT = 10_000_000;

/** A shared-state case whose body returns what `fn` returns. */
function caseOf(fn: () => unknown): Case<unknown> {
  return { kind: "sharedState", setup: () => undefined, fn };
}

/** What the check sends back for a body that returns `value`. */
function returnedFor(value: unknown): unknown {
  return runForReturnedValue(caseOf(() => value)).returned;
}

/** What the check sends back for a value it encoded, whatever the encoding holds. */
const ENCODED = expect.objectContaining({ shape: expect.any(String) });

/** An object whose one field throws a `RangeError` when read, as running out of stack does. */
function throwingGetter(): object {
  return Object.defineProperty({}, "kiwi", {
    enumerable: true,
    get: () => {
      throw new RangeError("melon");
    },
  });
}

/** An object that holds itself. */
function circularObject(): object {
  const self: Record<string, unknown> = {};
  self["self"] = self;
  return self;
}

/** A `Map` that holds itself as a key. */
function circularMap(): Map<unknown, unknown> {
  const self = new Map<unknown, unknown>();
  return self.set(self, 1);
}

/** An array nested in `depth` arrays. */
function nestedArray(depth: number): unknown[] {
  let nested: unknown[] = [];
  for (let level = 0; level < depth; level += 1) {
    nested = [nested];
  }
  return nested;
}

/** A value of few objects that stands for 2 ** `doublings` ones, each level holding the next one twice. */
function doubled(doublings: number): unknown {
  let value: unknown = null;
  for (let level = 0; level < doublings; level += 1) {
    value = [value, value];
  }
  return value;
}

describe("runForReturnedValue", () => {
  describe("when the body returns undefined", () => {
    it("sends back null in place of an encoding", () => {
      expect(runForReturnedValue(caseOf(() => undefined))).toStrictEqual({
        status: "ok",
        returned: null,
      });
    });
  });

  describe("when the value cannot be compared", () => {
    it.each([
      { name: "a function", value: () => 1, reason: "function" },
      { name: "a function in an object field", value: { run: () => 1 }, reason: "function" },
      { name: "a function in a Set", value: new Set([() => 1]), reason: "function" },
      { name: "a symbol", value: Symbol("kiwi"), reason: "symbol" },
      { name: "a symbol as a Map key", value: new Map([[Symbol("kiwi"), 1]]), reason: "symbol" },
      { name: "a field keyed by a symbol", value: { [Symbol("kiwi")]: 1 }, reason: "symbol" },
      { name: "an object that holds itself", value: circularObject(), reason: "cycle" },
      { name: "a Map that is its own key", value: circularMap(), reason: "cycle" },
      { name: "an instance with no field", value: new WeakMap(), reason: "object" },
      {
        name: "an instance with no field in a Map value",
        value: new Map([[1, new Error("kiwi")]]),
        reason: "object",
      },
      { name: "a getter that throws", value: [throwingGetter()], reason: "getter" },
      { name: "a Proxy whose trap throws", value: trappedProxy(), reason: "getter" },
    ])("gives the reason $reason for $name", ({ value, reason }) => {
      expect(returnedFor(value)).toBe(reason);
    });
  });

  describe("when an object is met twice without a cycle", () => {
    it("encodes it", () => {
      const shared = { kiwi: 1 };

      expect(returnedFor([shared, shared])).toStrictEqual(ENCODED);
    });
  });

  describe("when the value is large", () => {
    it("encodes a string that takes the limit with its two quotes", () => {
      expect(returnedFor("a".repeat(LIMIT - 2))).toStrictEqual(ENCODED);
    });

    it.each([
      { name: "a string one character past the limit", value: "a".repeat(LIMIT - 1) },
      { name: "a string whose escapes pass the limit", value: "\n".repeat(LIMIT / 2) },
      { name: "a buffer past the limit", value: new ArrayBuffer(LIMIT) },
      { name: "numbers whose digits pass the limit", value: new Float64Array(600_000).fill(1 / 3) },
      { name: "a value that never finishes", value: doubled(60) },
      { name: "a value nested too deep", value: nestedArray(1_000_000) },
    ])("gives the reason size for $name", ({ value }) => {
      expect(returnedFor(value)).toBe("size");
    });
  });

  describe("when the teardown empties the returned object", () => {
    it("encodes the value as the body returned it", () => {
      const rows = [1, 2];
      const emptied = runForReturnedValue({
        ...caseOf(() => rows),
        teardown: () => {
          rows.length = 0;
        },
      });

      expect(rows).toStrictEqual([]);
      expect(emptied.returned).toStrictEqual(returnedFor([1, 2]));
    });
  });

  describe("when the case builds a state per call", () => {
    it("runs setup, the body and teardown once each, on one state", () => {
      const thrown = { setup: null, fn: null, teardown: null };
      const { setup, fn, teardown, log } = recordedLifecycle({ thrown });

      runForReturnedValue<ReturnType<typeof setup>>({ kind: "perCall", setup, fn, teardown });

      expect(log).toStrictEqual(["setup 0", "fn 0", "teardown 0"]);
    });
  });

  describe("when the body returns a promise", () => {
    it("fails the case in phase fn", () => {
      const error = errorOf(() => runForReturnedValue(caseOf(() => Promise.resolve(1))));

      expect(error).toMatchObject({ name: "MeasureError", phase: "fn" });
    });
  });
});
