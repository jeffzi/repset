import { describe, expect, it } from "vitest";

import { failedResult } from "../src/child-protocol.js";
import { compareReturnedValues } from "../src/returned-value-comparison.js";
import { runForReturnedValue, type ReturnedValueResult } from "../src/returned-value.js";

/** The result of a contender whose body returns `value`, as the parent reads it from JSON. */
function resultOf(value: unknown): ReturnedValueResult {
  const result = runForReturnedValue({
    kind: "sharedState",
    setup: () => undefined,
    fn: () => value,
  });
  return JSON.parse(JSON.stringify(result));
}

/** The result of a contender whose check process failed. */
const FAILED = failedResult("child", new Error("melon"));

/** The outcome for contenders whose bodies return `values`, with one state for every call. */
function checkOf(...values: unknown[]): string | null {
  return compareReturnedValues(values.map(resultOf), false).resultCheck;
}

class Point {
  readonly x: number;
  readonly y: number;

  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
}

/** The bytes 1, 2 and 3, seen through a view that starts `offset` bytes into its buffer. */
function viewAt(offset: number): DataView {
  const bytes = new Uint8Array(offset + 3);
  bytes.set([1, 2, 3], offset);
  return new DataView(bytes.buffer, offset);
}

/** An object with a field that enumeration skips. */
function withHiddenField(): object {
  return Object.defineProperty({ kiwi: 1 }, "melon", { enumerable: false, value: 2 });
}

/** A Map whose every value sits under a key of its own, all the keys with equal content. */
function underEqualKeys(...values: unknown[]): Map<object, unknown> {
  return new Map(values.map((value) => [{ id: 1 }, value]));
}

const SHARED = { kiwi: 1 };

/** A number the tolerance takes for 1, which only an exact comparison tells apart from it. */
const NEAR = 1 + 1e-12;

describe("compareReturnedValues", () => {
  describe("when two contenders return equal values", () => {
    it.each([
      { name: "numbers a relative 1e-9 apart", left: 1e9, right: 1e9 + 1 },
      { name: "negative numbers a relative 1e-9 apart", left: -1e9, right: -1e9 - 1 },
      { name: "numbers under 1 an absolute 1e-9 apart", left: 0, right: 1e-9 },
      { name: "NaN", left: Number.NaN, right: Number.NaN },
      { name: "0 and -0", left: 0, right: -0 },
      { name: "infinities", left: -Infinity, right: -Infinity },
      { name: "strings with a lone surrogate", left: "\uD800", right: "\uD800" },
      { name: "bigints", left: 2n ** 70n, right: 2n ** 70n },
      { name: "null", left: null, right: null },
      { name: "a typed array and an array", left: new Float64Array([1, 2]), right: [1, 2] },
      { name: "a bigint typed array and an array", left: new BigInt64Array([1n]), right: [1n] },
      { name: "arrays of near numbers", left: [1], right: [NEAR] },
      { name: "fields in another order", left: { kiwi: 1, fig: 2 }, right: { fig: 2, kiwi: 1 } },
      { name: "objects of near numbers", left: { kiwi: 1 }, right: { kiwi: NEAR } },
      { name: "an instance and a plain object", left: new Point(1, 2), right: { x: 1, y: 2 } },
      { name: "empty plain objects", left: {}, right: Object.create(null) },
      { name: "a field enumeration skips", left: withHiddenField(), right: { kiwi: 1 } },
      {
        name: "one object twice and two copies",
        left: [SHARED, SHARED],
        right: [{ ...SHARED }, { ...SHARED }],
      },
      {
        name: "Map entries in another order",
        left: new Map([
          [1, "a"],
          [2, "b"],
        ]),
        right: new Map([
          [2, "b"],
          [1, "a"],
        ]),
      },
      {
        name: "Map values of near numbers",
        left: new Map([["kiwi", 1]]),
        right: new Map([["kiwi", NEAR]]),
      },
      {
        name: "Map entries in another order under keys with equal content",
        left: new Map([
          [{ id: 1 }, 9.999999999999],
          [{ id: 1 }, 2],
        ]),
        right: new Map([
          [{ id: 1 }, 2],
          [{ id: 1 }, 10],
        ]),
      },
      {
        name: "pairs under keys with equal content, their first numbers near",
        left: underEqualKeys([1, 5], [NEAR, 2]),
        right: underEqualKeys([NEAR, 5], [1, 2]),
      },
      {
        name: "pairs under keys with equal content, inserted in another order",
        left: underEqualKeys([0, 3], [1.6e-9, 1], [0.8e-9, 2]),
        right: underEqualKeys([1.6e-9, 1], [0.8e-9, 2], [0, 3]),
      },
      {
        name: "pairs under keys with equal content, one near two others",
        left: underEqualKeys([0.5e-9, 0], [0.6e-9, -0.9e-9]),
        right: underEqualKeys([0, 0], [0.1e-9, 0.5e-9]),
      },
      {
        name: "Maps with such keys under keys with equal content",
        left: underEqualKeys(
          [1, underEqualKeys([1, 5], [NEAR, 2]), 7],
          [NEAR, underEqualKeys([1, 6], [NEAR, 3]), 8],
        ),
        right: underEqualKeys(
          [NEAR, underEqualKeys([1, 2], [NEAR, 5]), 7],
          [1, underEqualKeys([1, 3], [NEAR, 6]), 8],
        ),
      },
      {
        name: "such Maps after other values of a Map",
        left: new Map<string, unknown>([
          ["fig", [3, 4]],
          ["kiwi", underEqualKeys([1, 5], [NEAR, 2])],
        ]),
        right: new Map<string, unknown>([
          ["fig", [3, 4]],
          ["kiwi", underEqualKeys([NEAR, 5], [1, 2])],
        ]),
      },
      {
        name: "such Maps after numbers in a Set, in a field",
        left: { fig: new Set([1, 2]), kiwi: underEqualKeys([1, 5], [NEAR, 2]) },
        right: { fig: new Set([1, 2]), kiwi: underEqualKeys([NEAR, 5], [1, 2]) },
      },
      {
        name: "such Maps inside each other, between other numbers",
        left: [
          7,
          new Map([
            ...underEqualKeys(
              [NEAR, underEqualKeys([1, 5], [NEAR, 2])],
              [1, underEqualKeys([1, 6], [NEAR, 3])],
            ),
            [{ id: 2 }, 9],
          ]),
        ],
        right: [
          7,
          new Map([
            ...underEqualKeys(
              [1, underEqualKeys([NEAR, 5], [1, 2])],
              [NEAR, underEqualKeys([NEAR, 6], [1, 3])],
            ),
            [{ id: 2 }, 9],
          ]),
        ],
      },
      {
        name: "Set members in another order",
        left: new Set([["b"], ["a"]]),
        right: new Set([["a"], ["b"]]),
      },
      {
        name: "near Set numbers whose text sorts apart",
        left: new Set([9.999999999999, 2]),
        right: new Set([10, 2]),
      },
      {
        name: "a Set of NaN and a number",
        left: new Set([Number.NaN, 1]),
        right: new Set([1, Number.NaN]),
      },
      { name: "dates", left: new Date(5), right: new Date(5) },
      { name: "invalid dates", left: new Date(Number.NaN), right: new Date(Number.NaN) },
      { name: "regular expressions", left: /kiwi/gu, right: /kiwi/gu },
      {
        name: "buffers",
        left: new Uint8Array([1, 2]).buffer,
        right: new Uint8Array([1, 2]).buffer,
      },
      { name: "views at other offsets", left: viewAt(0), right: viewAt(2) },
    ])("calls $name the same", ({ left, right }) => {
      expect(checkOf(left, right)).toBe("same");
    });
  });

  describe("when two contenders return different values", () => {
    it.each([
      { name: "numbers past the relative 1e-9", left: 1e9, right: 1e9 + 2 },
      { name: "numbers past the absolute 1e-9", left: 0, right: 2e-9 },
      { name: "NaN and a number", left: Number.NaN, right: 0 },
      { name: "an infinity and a number", left: Infinity, right: 1 },
      { name: "opposite infinities", left: Infinity, right: -Infinity },
      { name: "a number and a string", left: 1, right: "1" },
      { name: "a number and a bigint", left: 1, right: 1n },
      { name: "a number and a boolean", left: 1, right: true },
      { name: "a bigint and a string", left: 1n, right: "1" },
      { name: "null and undefined", left: [null], right: [undefined] },
      { name: "booleans", left: true, right: false },
      { name: "bigints", left: 1n, right: 2n },
      { name: "strings", left: "kiwi", right: "fig" },
      { name: "strings that split elsewhere", left: ["a", "b"], right: ['a","b'] },
      { name: "strings with other lone surrogates", left: "\uD800", right: "\uD801" },
      { name: "arrays of other lengths", left: [1, 2], right: [1, 2, 3] },
      { name: "arrays in another order", left: [1, 2], right: [2, 1] },
      { name: "an array and a Set", left: [1], right: new Set([1]) },
      { name: "an array and an object with its indices", left: [1], right: { 0: 1 } },
      { name: "a Set and an object that spells one", left: new Set([1]), right: { set: [1] } },
      { name: "an undefined field and a missing one", left: { kiwi: undefined }, right: {} },
      { name: "field names", left: { kiwi: 1 }, right: { fig: 1 } },
      { name: "Map keys", left: new Map([["kiwi", 1]]), right: new Map([["fig", 1]]) },
      { name: "Map values", left: new Map([["kiwi", 1]]), right: new Map([["kiwi", 2]]) },
      {
        name: "one pair of several under keys with equal content",
        left: underEqualKeys([1, 2], [1, 3]),
        right: underEqualKeys([1, 2], [1, 4]),
      },
      {
        name: "a number before the pairs under keys with equal content",
        left: [1, underEqualKeys([1, 2], [1, 3])],
        right: [2, underEqualKeys([1, 2], [1, 3])],
      },
      {
        name: "a number after the pairs under keys with equal content",
        left: [underEqualKeys([1, 2], [1, 3]), 1],
        right: [underEqualKeys([1, 2], [1, 3]), 2],
      },
      {
        name: "pairs swapped between two keys",
        left: new Map([
          ["fig", [1, 2]],
          ["kiwi", [3, 4]],
        ]),
        right: new Map([
          ["fig", [3, 4]],
          ["kiwi", [1, 2]],
        ]),
      },
      {
        name: "pairs swapped between two values of other content, under keys with equal content",
        left: underEqualKeys([[], 1, 2], [[null], 3, 4]),
        right: underEqualKeys([[], 3, 4], [[null], 1, 2]),
      },
      { name: "near numbers as Map keys", left: new Map([[1, 1]]), right: new Map([[NEAR, 1]]) },
      {
        name: "near numbers inside a Map key",
        left: new Map([[[1], 1]]),
        right: new Map([[[NEAR], 1]]),
      },
      {
        name: "near numbers inside a Set member",
        left: new Set([{ kiwi: 1 }]),
        right: new Set([{ kiwi: NEAR }]),
      },
      {
        name: "near numbers in a Set of Sets",
        left: new Set([new Set([1])]),
        right: new Set([new Set([NEAR])]),
      },
      {
        name: "near numbers as the values of a Map in a Set",
        left: new Set([new Map([["kiwi", 1]])]),
        right: new Set([new Map([["kiwi", NEAR]])]),
      },
      {
        name: "a Set of two near numbers and one of either",
        left: new Set([1, NEAR]),
        right: new Set([1]),
      },
      { name: "dates 1 ms apart", left: new Date(1.7e12), right: new Date(1.7e12 + 1) },
      { name: "patterns", left: /kiwi/u, right: /fig/u },
      { name: "pattern flags", left: /kiwi/u, right: /kiwi/gu },
      {
        name: "buffers",
        left: new Uint8Array([1, 2]).buffer,
        right: new Uint8Array([1, 3]).buffer,
      },
      { name: "views", left: viewAt(0), right: new DataView(new ArrayBuffer(3)) },
      { name: "a buffer and a view of it", left: viewAt(0).buffer, right: viewAt(0) },
      { name: "undefined and a value", left: undefined, right: null },
      { name: "undefined and a value that cannot be compared", left: undefined, right: () => 1 },
    ])("tells $name apart", ({ left, right }) => {
      expect(checkOf(left, right)).toBe("different");
    });
  });

  describe("when each value is near the next and the ends are apart", () => {
    it.each([
      { name: "between them", values: [1, 1 + 0.8e-9, 1 + 1.6e-9] },
      { name: "first", values: [1 + 0.8e-9, 1, 1 + 1.6e-9] },
    ])("is different with the middle value $name", ({ values }) => {
      expect(checkOf(...values)).toBe("different");
    });
  });

  describe("when the values hold many unordered members", () => {
    it("compares them without pairing every two", () => {
      const members = Array.from({ length: 100_000 }, (_, id) => ({ id }));

      expect(checkOf(new Set(members), new Set(members.toReversed()))).toBe("same");
    });
  });

  describe("when a result could not be compared", () => {
    it("is skipped and gives each contender's reason", () => {
      const results = [resultOf(1), resultOf(() => 1), FAILED, resultOf(1)];

      expect(compareReturnedValues(results, false)).toStrictEqual({
        resultCheck: "skipped",
        notCompared: [null, "function", "process", null],
      });
    });

    it("is different when two others differ, and still gives the reasons", () => {
      const results = [resultOf(1), FAILED, resultOf(2)];

      expect(compareReturnedValues(results, false)).toStrictEqual({
        resultCheck: "different",
        notCompared: [null, "process", null],
      });
    });

    it("is skipped when the only results are undefined", () => {
      const results = [resultOf(undefined), resultOf(undefined), FAILED];

      expect(compareReturnedValues(results, false).resultCheck).toBe("skipped");
    });
  });

  describe("when no check applies", () => {
    it.each([
      { name: "every contender returns undefined", values: [undefined, undefined], perCall: false },
      { name: "one contender is left", values: [1], perCall: false },
      { name: "setupPerCall leaves one contender", values: [undefined, 1], perCall: true },
    ])("gives no outcome when $name", ({ values, perCall }) => {
      expect(compareReturnedValues(values.map(resultOf), perCall)).toStrictEqual({
        resultCheck: null,
        notCompared: values.map(() => null),
      });
    });
  });

  describe("with setupPerCall, when one contender returns undefined", () => {
    it.each([
      { others: "agree", values: [1, 1], expected: "same" },
      { others: "differ", values: [1, 2], expected: "different" },
    ])("compares the others, which $others", ({ values, expected }) => {
      const results = [undefined, ...values].map(resultOf);

      expect(compareReturnedValues(results, true).resultCheck).toBe(expected);
    });
  });
});
