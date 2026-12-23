import { describe, expect, it } from "vitest";

import type { ChildRequest, MeasureRequest } from "../src/child-protocol.js";
import {
  checkResult,
  checkReturnedValue,
  readResult,
  readReturnedValue,
} from "../src/child-result.js";
import { runForReturnedValue } from "../src/returned-value.js";
import { errorOf } from "./error-of.js";
import {
  failureLine,
  FN_KIWI,
  MELON,
  MEMORY_ONLY,
  type MeasureKinds,
  measureRequest,
  TIME_AND_RETAINED,
  TIME_ONLY,
} from "./fake-children.js";

/** A list request; `readResult` reads only its mode. */
const LIST: ChildRequest = { mode: "list", file: "fruit.bench.ts" };

/** A once request; `readResult` reads only its mode. */
const ONCE: ChildRequest = { mode: "once", file: "fruit.bench.ts", id: "apple" };

/** A measure request asking for `asked`. */
function measuring(asked: MeasureKinds = TIME_ONLY): MeasureRequest {
  return measureRequest("fruit.bench.ts", "apple", asked);
}

/** Listed cases as the parent accepts them: `contender` is `null` for a plain benchmark and the key for a contender. */
const LISTED_APPLE = { id: "apple", setupPerCall: false, name: "apple", contender: null } as const;

/** A listed contender of the benchmark `sort`. */
const LISTED_QUICK = {
  id: "sort/quick",
  setupPerCall: false,
  name: "sort",
  contender: "quick",
} as const;

/** The result line of a listing whose one case is `listedCase`. */
function listingLine(listedCase: object): string {
  return `${JSON.stringify({ status: "ok", cases: [listedCase] })}\n`;
}

/** The collections a measurement on Node reports, as the child writes them. */
const NODE_GC = {
  collectionCount: 3,
  durationMs: 0.5,
  maxDurationMs: 0.25,
  nodeMinorCollectionCount: 2,
  nodeMajorCollectionCount: 1,
} as const;

/** A `time` block, complete in every field, with the given `gc`. */
function timeBlock(gc: object | null): object {
  return {
    stats: { min: 1, p25: 1, median: 1, p75: 1, p99: 1, max: 1, mean: 1, sampleCount: 8 },
    sampling: {
      timerResolutionNs: 1,
      callsPerSample: 1,
      warmupSampleCount: 1,
      timingAttemptCount: 1,
      timingMs: 5,
      callsPerSampleFixed: false,
    },
    checks: { ratioToEmptyBody: 1 },
    gc,
    rawSamples: null,
  };
}

/** Statistics complete in every field, as a `memory` block holds them. */
const MEMORY_STATS = {
  min: 40,
  p25: 40,
  median: 40,
  p75: 40,
  p99: 40,
  max: 40,
  mean: 40,
  sampleCount: 21,
} as const;

/** A `memory` block, complete in every field, with the given `stats`. */
function bytesBlock(stats: object | null): object {
  return { stats, sampling: { callsPerSample: 64 }, rawSamples: null };
}

/** The result line of a measurement with the given `status` and fields. */
function measuredLine(status: string, fields: object): string {
  return `${JSON.stringify({ status, ...fields })}\n`;
}

describe("readResult", () => {
  describe("when the line answers its request", () => {
    it.each([
      {
        why: "a listing",
        written: listingLine(LISTED_APPLE),
        request: LIST,
        expected: { status: "ok", cases: [LISTED_APPLE] },
      },
      {
        why: "a listing of a contender",
        written: listingLine(LISTED_QUICK),
        request: LIST,
        expected: { status: "ok", cases: [LISTED_QUICK] },
      },
      {
        why: "the child's own failure with no stack",
        written: failureLine({ phase: "load", message: "kiwi", stack: null, teardownError: null }),
        request: ONCE,
        expected: {
          status: "failed",
          error: { phase: "load", message: "kiwi", stack: null, teardownError: null },
        },
      },
      {
        why: "the child's own failure with a stack whose cleanup teardown failed too",
        written: failureLine({ ...FN_KIWI, teardownError: MELON }),
        request: ONCE,
        expected: { status: "failed", error: { ...FN_KIWI, teardownError: MELON } },
      },
    ])("returns $why", ({ written, request, expected }) => {
      const result = readResult(written, request);

      expect(result).toStrictEqual(expected);
    });

    it.each([
      {
        why: "a time block holding its collections and a null memory for a request asking time alone",
        fields: { time: timeBlock(NODE_GC), memory: null, retained: null },
        asked: TIME_ONLY,
      },
      {
        why: "a null time and a memory block for a request asking memory alone",
        fields: { time: null, memory: bytesBlock(MEMORY_STATS), retained: null },
        asked: MEMORY_ONLY,
      },
      {
        why: "a memory block whose statistics are null, no pair having been clean",
        fields: { time: null, memory: bytesBlock(null), retained: null },
        asked: MEMORY_ONLY,
      },
      {
        why: "a null time and a null memory for a request asking memory alone, as on Bun",
        fields: { time: null, memory: null, retained: null },
        asked: MEMORY_ONLY,
      },
      {
        why: "a time block and a retained block for a request asking time and retained",
        fields: { time: timeBlock(null), memory: null, retained: bytesBlock(MEMORY_STATS) },
        asked: TIME_AND_RETAINED,
      },
      {
        why: "a time block and a null retained for a request asking time and retained, as on Bun",
        fields: { time: timeBlock(null), memory: null, retained: null },
        asked: TIME_AND_RETAINED,
      },
    ])("returns a measurement with $why", ({ fields, asked }) => {
      const result = readResult(measuredLine("ok", fields), measuring(asked));

      expect(result).toStrictEqual({ status: "ok", ...fields });
    });
  });

  describe("when the line is not a usable result", () => {
    it.each([
      {
        why: "a line with no newline that is a listing without its last character",
        written: `${listingLine(LISTED_APPLE).trimEnd()} `,
        request: LIST,
      },
      { why: "a listing for a once request", written: listingLine(LISTED_APPLE), request: ONCE },
      {
        why: "a listing whose case has no name",
        written: listingLine({ ...LISTED_APPLE, name: undefined }),
        request: LIST,
      },
      {
        why: "a listing whose case's contender is a number",
        written: listingLine({ ...LISTED_APPLE, contender: 7 }),
        request: LIST,
      },
      {
        why: "a failure with no message",
        written: failureLine({ phase: "fn", stack: null, teardownError: null }),
        request: ONCE,
      },
      { why: "a failure with no teardownError", written: failureLine(FN_KIWI), request: ONCE },
      {
        why: "a failure in a phase named like an inherited object property",
        written: failureLine({ ...FN_KIWI, phase: "toString", teardownError: null }),
        request: ONCE,
      },
      {
        why: "a measurement whose collections lack the major count",
        written: measuredLine("ok", {
          time: timeBlock({ ...NODE_GC, nodeMajorCollectionCount: undefined }),
          memory: null,
          retained: null,
        }),
        request: measuring(),
      },
      {
        why: "a failure whose teardownError has no stack",
        written: failureLine({ ...FN_KIWI, teardownError: { message: "melon" } }),
        request: ONCE,
      },
    ])("returns what is wrong for $why", ({ written, request }) => {
      const result = readResult(written, request);

      expect(result).toStrictEqual(expect.any(String));
    });

    it.each([
      {
        why: "a null time for a request asking time",
        fields: { time: null, memory: null, retained: null },
        asked: TIME_ONLY,
      },
      {
        why: "a time block for a request not asking time",
        fields: { time: timeBlock(null), memory: bytesBlock(MEMORY_STATS), retained: null },
        asked: MEMORY_ONLY,
      },
      {
        why: "a memory block for a request not asking memory",
        fields: { time: timeBlock(null), memory: bytesBlock(MEMORY_STATS), retained: null },
        asked: TIME_ONLY,
      },
      {
        why: "no memory at all for a request asking memory",
        fields: { time: null, memory: undefined, retained: null },
        asked: MEMORY_ONLY,
      },
      {
        why: "a memory block holding raw samples",
        fields: {
          time: null,
          memory: { ...bytesBlock(MEMORY_STATS), rawSamples: [] },
          retained: null,
        },
        asked: MEMORY_ONLY,
      },
      {
        why: "a memory block with no calls per sample",
        fields: {
          time: null,
          memory: { stats: MEMORY_STATS, sampling: {}, rawSamples: null },
          retained: null,
        },
        asked: MEMORY_ONLY,
      },
      {
        why: "a memory block whose statistics lack the sample count",
        fields: {
          time: null,
          memory: bytesBlock({ ...MEMORY_STATS, sampleCount: undefined }),
          retained: null,
        },
        asked: MEMORY_ONLY,
      },
      {
        why: "a retained block for a request not asking it",
        fields: { time: timeBlock(null), memory: null, retained: bytesBlock(MEMORY_STATS) },
        asked: TIME_ONLY,
      },
      {
        why: "a retained block whose statistics are null",
        fields: { time: timeBlock(null), memory: null, retained: bytesBlock(null) },
        asked: TIME_AND_RETAINED,
      },
    ])("returns what is wrong for $why", ({ fields, asked }) => {
      const result = readResult(measuredLine("ok", fields), measuring(asked));

      expect(result).toStrictEqual(expect.any(String));
    });

    it("names the measure request when the measurement's status is neither ok nor failed", () => {
      const written = measuredLine("pear", {
        time: timeBlock(null),
        memory: null,
        retained: null,
      });

      const result = readResult(written, measuring());

      expect(result).toStrictEqual(expect.stringMatching(/\bmeasure\b/u));
    });

    it("carries the parse error of a line that is not JSON", () => {
      const parseError = errorOf(() => JSON.parse("banana"));

      const result = readResult("banana\n", LIST);

      expect(result).toStrictEqual(expect.stringContaining(parseError.message));
    });

    it("counts the lines of a child that wrote more than one", () => {
      const line = listingLine(LISTED_APPLE);

      const result = readResult(`${line}${line}`, LIST);

      expect(result).toStrictEqual(expect.stringMatching(/\b2\b/u));
    });

    it("quotes the first 200 characters of a line that does not answer its request", () => {
      const written = `${JSON.stringify({ status: "ok", pear: "x".repeat(300) })}\n`;

      const result = readResult(written, LIST);

      expect(result).toStrictEqual(expect.stringMatching(/\{"status":"ok","pear":"x{177}$/u));
    });
  });
});

describe("checkResult", () => {
  describe("when JSON cannot quote the value", () => {
    it.each([
      { label: "a bigint", value: 7n, quoted: "7n" },
      { label: "a function", value: () => 1, quoted: "a function" },
    ])("names $label", ({ value, quoted }) => {
      const result = checkResult(value, ONCE);

      expect(result).toStrictEqual(expect.stringMatching(new RegExp(`: ${quoted}$`, "u")));
    });
  });
});

/** The result of a case whose body returns `value`, as the parent parses it. */
function returnedResult(value: unknown): unknown {
  const result = runForReturnedValue({
    kind: "sharedState",
    setup: () => undefined,
    fn: () => value,
  });
  return JSON.parse(JSON.stringify(result));
}

/** A value of every kind an encoding holds, with a 0 in each place that stands for no number. */
const EVERY_KIND = [
  [null, true, false, undefined, 0, Number.NaN, Infinity, -Infinity, -1.5e300, 70n, [], {}],
  ["", "0", 'a"0', "0\\", "[0,0]", "\uD800", "\n", "€"],
  { 0: 0, 'a"0': [0], undefined: 0 },
  new Map<unknown, unknown>([
    [0, 0],
    [
      [0, { kiwi: 0 }],
      [0, 0],
    ],
    [new Set([0]), "0"],
  ]),
  new Set<unknown>([0, 1.5, [0], new Map([[0, 0]]), "0"]),
  [new Date(0), new Date(Number.NaN), /0"0/gu, new Map(), new Set()],
  [new Uint8Array([0, 0]).buffer, new DataView(new ArrayBuffer(2)), new Float64Array([0, 0])],
];

/** Arrays nested far deeper than a stack of calls goes, around one number. */
const DEEP_SHAPE = `${"[".repeat(1_000_000)}0${"]".repeat(1_000_000)}`;

/** The encoding of four numbers in one array, with `fields` in place of its own. */
function fourNumbers(fields: object = {}): object {
  return { shape: "[0,0,0,0]", numbers: [1, 2, 3, 4], ...fields };
}

/** The encoding of the one number 1 with `shape` in place of its own. */
function shaped(shape: string): object {
  return { shape, numbers: [1] };
}

describe("checkReturnedValue", () => {
  describe("when the value answers the request", () => {
    it.each([
      { why: "null for undefined", value: { status: "ok", returned: null } },
      { why: "a reason", value: { status: "ok", returned: "size" } },
      { why: "an encoding of every kind of value", value: returnedResult(EVERY_KIND) },
      {
        why: "an encoding nested a million deep",
        value: { status: "ok", returned: shaped(DEEP_SHAPE) },
      },
      {
        why: "a failure",
        value: { status: "failed", error: { ...FN_KIWI, teardownError: MELON } },
      },
    ])("returns $why", ({ value }) => {
      const result = checkReturnedValue(value);

      expect(result).toStrictEqual(value);
    });
  });

  describe("when the value holds neither an encoding nor a reason", () => {
    it.each([
      { why: "no returned field", returned: undefined },
      { why: "an unknown reason", returned: "banana" },
      { why: "a reason named like an inherited object property", returned: "toString" },
      { why: "a number", returned: 1 },
      { why: "a shape that is not text", returned: fourNumbers({ shape: 0 }) },
      { why: "numbers that are no array", returned: fourNumbers({ numbers: "1234" }) },
      { why: "fewer numbers than the shape has", returned: fourNumbers({ numbers: [1, 2, 3] }) },
      {
        why: "more numbers than the shape has",
        returned: fourNumbers({ numbers: [1, 2, 3, 4, 5] }),
      },
      { why: "a null number", returned: fourNumbers({ numbers: [1, 2, 3, null] }) },
      { why: "an infinite number", returned: fourNumbers({ numbers: [1, 2, 3, Infinity] }) },
      { why: "an unknown name", returned: fourNumbers({ numbers: [1, 2, 3, "banana"] }) },
    ])("returns what is wrong for $why", ({ returned }) => {
      const result = checkReturnedValue({ status: "ok", returned });

      expect(result).toStrictEqual(expect.any(String));
    });

    it.each([
      { why: "empty", shape: "" },
      { why: "cut short", shape: "[0" },
      { why: "closed twice", shape: "[0]]" },
      { why: "closed by the other bracket", shape: "[0}" },
      { why: "two values", shape: "0,null" },
      { why: "a list with a trailing comma", shape: "[0,]" },
      { why: "a string that does not end", shape: '[0,"kiwi]' },
      { why: "a string with an unknown escape", shape: String.raw`[0,"\k"]` },
      { why: "a bare number other than 0", shape: "[0,1]" },
      { why: "an unknown tag", shape: '[0,{"banana":[]}]' },
      { why: "a tag with the wrong content", shape: '[0,{"date":[]}]' },
      { why: "an exact number with more digits than it needs", shape: '[0,{"exact":"1.50"}]' },
      { why: "a bigint that is not hexadecimal", shape: '[0,{"bigint":"fig"}]' },
      { why: "a date that is no number", shape: '[0,{"date":"banana"}]' },
      { why: "a date between two milliseconds", shape: '[0,{"date":"1e-7"}]' },
      { why: "an object with a key alone", shape: '[0,{"object":["kiwi"]}]' },
      { why: "an object whose key is no string", shape: '{"object":[null,0]}' },
      { why: "a Map with a key alone", shape: '[0,{"map":[null]}]' },
      { why: "a number inside a Map key", shape: '{"map":[[0],null]}' },
      { why: "a number inside a composite Set member", shape: '{"set":[[0]]}' },
      { why: "a byte in place of a number", shape: '{"buffer":[0]}' },
      { why: "a byte past 255", shape: '[0,{"view":[256]}]' },
    ])("returns what is wrong for a shape that is $why", ({ shape }) => {
      const result = checkReturnedValue({ status: "ok", returned: shaped(shape) });

      expect(result).toStrictEqual(expect.any(String));
    });

    it.each([
      { why: "text", returned: fourNumbers({ shape: "banana".repeat(1_000_000) }) },
      {
        why: "a list",
        returned: fourNumbers({ numbers: Array.from({ length: 100_000 }, () => 7) }),
      },
    ])("quotes a bounded part of a result with too much $why", ({ returned }) => {
      const result = checkReturnedValue({ status: "ok", returned });

      expect(result).toStrictEqual(expect.stringContaining('{"status":"ok","returned":{"shape":"'));
      expect(JSON.stringify(result).length).toBeLessThan(1000);
    });
  });
});

describe("readReturnedValue", () => {
  it("returns the result of a line that answers the request", () => {
    const result = readReturnedValue(`${JSON.stringify(returnedResult([1, "kiwi"]))}\n`);

    expect(result).toStrictEqual(returnedResult([1, "kiwi"]));
  });

  it("returns what is wrong with a line that was cut short", () => {
    const result = readReturnedValue('{"status":"ok","returned":null}');

    expect(result).toStrictEqual(expect.any(String));
  });

  it("quotes the first 200 characters of a line that does not answer the request", () => {
    const written = `${JSON.stringify({ status: "ok", pear: "x".repeat(300) })}\n`;

    const result = readReturnedValue(written);

    expect(result).toStrictEqual(expect.stringMatching(/\{"status":"ok","pear":"x{177}$/u));
  });
});
