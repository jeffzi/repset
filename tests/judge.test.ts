import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  contestOf,
  hodgesLehmann,
  holm,
  isTimed,
  logRatios as judgedLogRatios,
  signedRankInterval,
  signedRankP,
  type TimedResult,
} from "../src/judge.js";
import type { ContestPair, FailedResult, MeasuredResult } from "../src/report.js";
import { isRecord } from "../src/utils.js";
import { errorOf } from "./error-of.js";
import { memoryOf } from "./fake-children.js";
import { fixturePath } from "./fixture-path.js";
import { repeated } from "./repeated.js";
import {
  bytesPerCall,
  contender,
  contenderBase,
  contenderOver,
  contest as contestEntry,
  failedContender,
  processesAt,
  processesOf,
} from "./report-results.js";
import { span } from "./span.js";
import { wordsInOrder } from "./words-in-order.js";

const CONTEST = "concat";

/** Contender `key`, timed in repetition `i + 1` at `medians[i]`, its headline at `resolution` or `nsPerCall`'s default. */
function timed(key: string, medians: readonly number[], resolution?: number): MeasuredResult {
  const [first, ...rest] = medians;
  if (first === undefined) throw new RangeError("a timed contender needs one repetition");
  return contenderOver(CONTEST, key, processesAt(1, [first, ...rest]), { resolution });
}

/** Contender `key`, timed at `median` in each repetition of `repetitions`. */
function timedOver(key: string, repetitions: readonly number[], median: number): MeasuredResult {
  const [first, ...rest] = repetitions;
  if (first === undefined) throw new RangeError("a timed contender needs one repetition");
  return contenderOver(
    CONTEST,
    key,
    processesOf([[first, median], ...rest.map((repetition) => [repetition, median] as const)]),
  );
}

/** Contender `key` as the judge's timed result, measured in one process per `[repetition, median]` entry, in the order given. */
function timedResult(key: string, entries: Parameters<typeof processesOf>[0]): TimedResult {
  const result = contenderOver(CONTEST, key, processesOf(entries));
  if (!isTimed(result)) throw new RangeError("contenderOver times every process");
  return result;
}

/** Contender `key`, measured in repetition 1 for its memory alone, `bytes` per call. */
function memoryOnly(key: string, bytes: number): MeasuredResult {
  return {
    ...contenderBase(CONTEST, key),
    status: "ok",
    error: null,
    time: null,
    memory: bytesPerCall(bytes),
    retained: null,
    measurements: [
      {
        repetition: 1,
        orderInRepetition: 1,
        time: null,
        memory: memoryOf(bytes),
        retained: null,
      },
    ],
  };
}

/** Contender `key`, timed at `medians` in the repetitions before the one it failed in. */
function failed(key: string, medians: readonly number[]): FailedResult {
  const [first, ...rest] = medians;
  return failedContender(CONTEST, key, first === undefined ? [] : processesAt(1, [first, ...rest]));
}

/** The contest of one timed contender per key of `byKey`, in key order, each at its key's entry of `resolutions`. */
function judgedOf(
  byKey: Readonly<Record<string, readonly number[]>>,
  resolutions: Readonly<Record<string, number | undefined>> = {},
): ReturnType<typeof contestOf> {
  const [first, ...rest] = Object.entries(byKey).map(([key, medians]) =>
    timed(key, medians, resolutions[key]),
  );
  if (first === undefined) throw new RangeError("a contest needs one contender");
  return contestOf([first, ...rest]);
}

/** The per-repetition `ln(b / a)` of two contenders' per-repetition medians. */
function logRatios(a: readonly number[], b: readonly number[]): number[] {
  return a.map((median, repetition) => Math.log((b[repetition] ?? Number.NaN) / median));
}

/** A matcher for a number equal to `value` up to rounding. */
function near(value: number): unknown {
  return expect.closeTo(value, 10);
}

/** The exact interval of `differences` at `level`, as ratios, each end matched up to rounding. */
function ratioInterval(differences: readonly number[], level: number): unknown[] {
  return signedRankInterval(differences, level).map((end) => near(Math.exp(end)));
}

/** `pairs` sorted by their first contender, then their second. */
function byContenders<T extends Pick<ContestPair, "a" | "b">>(pairs: readonly T[]): T[] {
  return pairs.toSorted((left, right) =>
    `${left.a} ${left.b}`.localeCompare(`${right.a} ${right.b}`),
  );
}

/** Per-repetition medians where `plus` is proven faster than `join` and `loop` is told apart from neither. */
const TIED = {
  join: repeated(200, 8),
  loop: [50, 250, 50, 250, 50, 250, 50, 250],
  plus: repeated(100, 8),
};

/** Per-repetition medians of a three-contender contest whose three pairs are each proven. */
const THREE_PROVEN = {
  plus: repeated(100, 8),
  loop: [95, 160, 140, 155, 145, 150, 165, 135],
  join: [190, 200, 210, 220, 195, 205, 215, 230],
};

/** The pairs of `THREE_PROVEN`, the faster contender first. */
const THREE_PROVEN_PAIRS = [
  ["plus", "loop"],
  ["plus", "join"],
  ["loop", "join"],
] as const;

const THREE_PROVEN_DIFFERENCES = THREE_PROVEN_PAIRS.map(([a, b]) =>
  logRatios(THREE_PROVEN[a], THREE_PROVEN[b]),
);

interface FixtureInterval {
  readonly level: number;
  readonly low: number;
  readonly high: number;
}

/** One fixture case: its differences beside the exact p and the Walsh-average estimate and interval. */
interface FixtureCase {
  readonly name: string;
  readonly differences: readonly number[];
  readonly p: number;
  readonly estimate: number;
  readonly interval: FixtureInterval;
}

/** Whether `value` is a number. */
function isNumber(value: unknown): value is number {
  return typeof value === "number";
}

/** Whether `value` is an array of numbers. */
function isNumbers(value: unknown): value is readonly number[] {
  return Array.isArray(value) && value.every(isNumber);
}

/** Whether `value` is an object whose every listed field passes its check. */
function hasFields(value: unknown, checks: Record<string, (field: unknown) => boolean>): boolean {
  return isRecord(value) && Object.entries(checks).every(([key, check]) => check(value[key]));
}

/** Whether `value` is a fixture interval: its level and both ends. */
function isInterval(value: unknown): value is FixtureInterval {
  return hasFields(value, { level: isNumber, low: isNumber, high: isNumber });
}

/** Whether `value` is a fixture case, its every field of the right type. */
function isCase(value: unknown): value is FixtureCase {
  return hasFields(value, {
    name: (field) => typeof field === "string",
    differences: isNumbers,
    p: isNumber,
    estimate: isNumber,
    interval: isInterval,
  });
}

/** The cases of `tests/fixtures/signed-rank.json`. */
function fixtureCases(): readonly FixtureCase[] {
  const parsed: unknown = JSON.parse(readFileSync(fixturePath("signed-rank.json"), "utf8"));
  const cases = isRecord(parsed) ? parsed["cases"] : undefined;
  if (!Array.isArray(cases) || !cases.every(isCase)) {
    throw new Error("tests/fixtures/signed-rank.json holds no signed-rank cases");
  }
  return cases;
}

const CASES = fixtureCases();

/** Decimal digits to which the scipy fixture values must match. */
const FIXTURE_DIGITS = 12;

/** Decimal digits to which Holm-adjusted p-values must match. */
const HOLM_DIGITS = 15;

/** The fixture case called `name`; throws when the fixture holds none. */
function caseNamed(name: string): FixtureCase {
  const named = CASES.find((fixture) => fixture.name === name);
  if (named === undefined) throw new Error(`tests/fixtures/signed-rank.json has no case "${name}"`);
  return named;
}

/** Asserts `actual` lies within a relative 1e-10 of `expected`. */
function expectRelativelyClose(actual: number, expected: number): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1e-10 * Math.abs(expected));
}

describe("contestOf", () => {
  /** The contest `concat` over 5 repetitions, `loop` at 100 ns before `join` at 300 ns, not judged. */
  const NOT_JUDGED_CONCAT = contestEntry(
    "concat",
    5,
    [contender("concat/loop", 100), contender("concat/join", 300)],
    [],
  );

  describe("when a contender is told apart from neither of a proven pair", () => {
    it("ranks each contender 1 plus the contenders proven faster than it", () => {
      const contest = judgedOf(TIED);

      expect(
        Object.fromEntries(contest.contenders.map(({ id, rank }) => [id, rank])),
      ).toStrictEqual({ "concat/plus": 1, "concat/loop": 1, "concat/join": 2 });
    });

    it("gives each contender its ratio to the first", () => {
      const contest = judgedOf(TIED);

      expect(
        Object.fromEntries(contest.contenders.map(({ id, ratio }) => [id, ratio])),
      ).toStrictEqual({
        "concat/plus": 1,
        "concat/loop": near(Math.exp(hodgesLehmann(logRatios(TIED.plus, TIED.loop)))),
        "concat/join": near(Math.exp(hodgesLehmann(logRatios(TIED.plus, TIED.join)))),
      });
    });
  });

  it("lists pairs by their first contender's place in the ranking, then their second's", () => {
    // Emitted slowest first; eight repetitions prove all six pairs, ranking a, b, c, d.
    const contest = judgedOf({
      d: repeated(400, 8),
      c: repeated(300, 8),
      b: repeated(200, 8),
      a: repeated(100, 8),
    });

    expect(contest.pairs.map((pair) => [pair.a, pair.b])).toStrictEqual([
      ["concat/a", "concat/b"],
      ["concat/a", "concat/c"],
      ["concat/a", "concat/d"],
      ["concat/b", "concat/c"],
      ["concat/b", "concat/d"],
      ["concat/c", "concat/d"],
    ]);
  });

  it("sorts a contender proven faster ahead of one with a lower median", () => {
    const resolution = 0.000_041_7;

    const contest = judgedOf(
      {
        x: [11, 11, 11, 11, 110, 110, 110, 95],
        y: [10, 10, 10, 10, 100, 100, 100, 100],
      },
      { x: resolution, y: resolution },
    );

    expect(
      contest.contenders.map(({ id, time, rank }) => ({ id, median: time?.median, rank })),
    ).toStrictEqual([
      { id: "concat/y", median: 55, rank: 1 },
      { id: "concat/x", median: 53, rank: 2 },
    ]);
  });

  it("adjusts each pair's p by Holm's over the contest's pairs", () => {
    const pValues = THREE_PROVEN_DIFFERENCES.map((differences) => signedRankP(differences));
    const adjusted = holm(pValues);

    const contest = judgedOf(THREE_PROVEN);

    expect(
      byContenders(contest.pairs).map(({ a, b, p, pAdjusted }) => ({ a, b, p, pAdjusted })),
    ).toStrictEqual(
      byContenders(
        THREE_PROVEN_PAIRS.map(([a, b], index) => ({
          a: `concat/${a}`,
          b: `concat/${b}`,
          p: near(pValues[index] ?? Number.NaN),
          pAdjusted: near(adjusted[index] ?? Number.NaN),
        })),
      ),
    );
  });

  it("widens each pair's interval to 1 − 0.05 / pairs", () => {
    const contest = judgedOf(THREE_PROVEN);

    expect(
      byContenders(contest.pairs).map(({ a, b, interval }) => ({ a, b, interval })),
    ).toStrictEqual(
      byContenders(
        THREE_PROVEN_PAIRS.map(([a, b], index) => ({
          a: `concat/${a}`,
          b: `concat/${b}`,
          interval: ratioInterval(THREE_PROVEN_DIFFERENCES[index] ?? [], 1 - 0.05 / 3),
        })),
      ),
    );
  });

  it.each([
    {
      title: "ties on repetitions when they do not reach the significance bar",
      loop: [500, 2000, 500, 2000, 500, 2000, 500],
      faster: null,
      tie: "repetitions",
    },
    {
      title:
        "ties on the timer when the proven ratio is within 1.25 resolutions per call of 1, as a share of the smaller median",
      loop: repeated(1026, 7),
      faster: null,
      tie: "timer",
    },
    {
      title: "names the first contender faster when its proven ratio passes the timer limit",
      loop: repeated(1030, 7),
      faster: "concat/join",
      tie: null,
    },
    {
      title: "names the second contender faster when its proven ratio passes the timer limit",
      loop: repeated(970, 7),
      faster: "concat/loop",
      tie: null,
    },
    {
      title: "ties on the timer within the second contender's resolution per call, the larger",
      loop: repeated(1030, 7),
      resolutions: { loop: 41.7 },
      faster: null,
      tie: "timer",
    },
    {
      title: "ties on the timer within the first contender's resolution per call, the larger",
      loop: repeated(1030, 7),
      resolutions: { join: 41.7 },
      faster: null,
      tie: "timer",
    },
  ])("$title", ({ loop, resolutions, faster, tie }) => {
    const contest = judgedOf({ join: repeated(1000, 7), loop }, resolutions);

    expect(contest.pairs.map((pair) => ({ faster: pair.faster, tie: pair.tie }))).toStrictEqual([
      { faster, tie },
    ]);
  });

  it("ties pairs whose p clears the bar only before the Holm adjustment", () => {
    const contest = judgedOf({
      join: repeated(1000, 7),
      loop: [...repeated(1500, 6), 990],
      plus: [...repeated(2250, 6), 980],
    });

    expect(
      byContenders(contest.pairs).map(({ p, faster, tie }) => ({
        clearsTheBar: p <= 0.05,
        faster,
        tie,
      })),
    ).toStrictEqual(repeated({ clearsTheBar: true, faster: null, tie: "repetitions" }, 3));
  });

  describe("when one repetition of a steady gap reads the same gap the other way", () => {
    it.each([
      { scale: "at the same medians", swapped: [100, 80] },
      { scale: "at twice the medians", swapped: [200, 160] },
    ] as const)("ranks it level with the others $scale", ({ swapped: [join, loop] }) => {
      const contest = judgedOf({
        join: [...repeated(80, 6), join],
        loop: [...repeated(100, 6), loop],
      });

      // Seven equal ranks: 8 of the 128 sign assignments hold at most one negative.
      expect(contest.pairs.map(({ p, faster, tie }) => ({ p, faster, tie }))).toStrictEqual([
        { p: 16 / 128, faster: null, tie: "repetitions" },
      ]);
    });

    it.each([
      { first: "faster", keys: ["join", "loop"] },
      { first: "slower", keys: ["loop", "join"] },
    ] as const)(
      "gives the same p and winner when the $first contender is listed first",
      ({ keys }) => {
        const medians = {
          join: [...repeated(80_000, 9), 100_000],
          loop: [...repeated(100_000, 9), 80_000],
        };

        const contest = contestOf([
          timed(keys[0], medians[keys[0]]),
          timed(keys[1], medians[keys[1]]),
        ]);

        // Ten equal ranks: 11 of the 1024 sign assignments hold at most one negative.
        expect(contest.pairs.map(({ p, faster }) => ({ p, faster }))).toStrictEqual([
          { p: 22 / 1024, faster: "concat/join" },
        ]);
      },
    );
  });

  describe("when a contender's median was 0 in one repetition", () => {
    it("holds the medians, sorted, with no rank, ratio or pair", () => {
      const contest = judgedOf({ join: repeated(300, 7), loop: [100, 100, 0, 100, 100, 100, 100] });

      expect(contest).toStrictEqual({ ...NOT_JUDGED_CONCAT, repetitionCount: 7 });
    });
  });

  describe("when three contenders ran about the fewest repetitions a verdict needs", () => {
    it.each([
      { repetitions: 6, pairs: 0 },
      { repetitions: 7, pairs: 3 },
    ])("judges $pairs pairs over $repetitions repetitions", ({ repetitions, pairs }) => {
      const contest = judgedOf({
        join: repeated(100, repetitions),
        loop: repeated(200, repetitions),
        plus: repeated(300, repetitions),
      });

      expect(contest.pairs).toHaveLength(pairs);
    });
  });

  describe("when timed contenders ran different repetitions", () => {
    it.each([
      { why: "the first ran one the second did not", join: span(1, 8), loop: span(1, 7) },
      { why: "each ran one the other did not", join: span(1, 8), loop: span(2, 9) },
    ])("throws a RangeError naming both when $why", ({ join, loop }) => {
      const error = errorOf(() =>
        contestOf([timedOver("join", join, 100), timedOver("loop", loop, 200)]),
      );

      expect(error).toBeInstanceOf(RangeError);
      expect(error.message).toMatch(wordsInOrder("concat/join", "concat/loop"));
    });

    it("returns the contest not judged when too few repetitions ran", () => {
      const contest = contestOf([
        timedOver("join", span(1, 5), 300),
        timedOver("loop", span(1, 4), 100),
      ]);

      expect(contest).toStrictEqual(NOT_JUDGED_CONCAT);
    });
  });

  describe("when the contenders were not timed", () => {
    it("keeps them in results order with their memory and no time, ratio, rank or pair", () => {
      const contest = contestOf([memoryOnly("loop", 40), memoryOnly("join", 80)]);

      expect(contest).toStrictEqual(
        contestEntry(
          "concat",
          1,
          [
            { ...contender("concat/loop", null), memory: bytesPerCall(40) },
            { ...contender("concat/join", null), memory: bytesPerCall(80) },
          ],
          [],
        ),
      );
    });
  });

  describe("when a contender fails", () => {
    it("judges the rest among themselves, listing it last with no median, rank or ratio", () => {
      const join = [100, 102, 98, 101, 99, 100];
      const plus = [200, 210, 190, 205, 195, 220];
      const differences = logRatios(join, plus);
      const ratio = near(Math.exp(hodgesLehmann(differences)));
      const p = signedRankP(differences);

      const contest = contestOf([timed("join", join), failed("loop", [17]), timed("plus", plus)]);

      expect(contest).toStrictEqual({
        ...contestEntry("concat", 6, [], []),
        contenders: [
          contender("concat/join", 100, 1, 1),
          { ...contender("concat/plus", 202.5), ratio, rank: 2 },
          contender("concat/loop", null),
        ],
        pairs: [
          {
            a: "concat/join",
            b: "concat/plus",
            ratio,
            interval: ratioInterval(differences, 0.95),
            p: near(p),
            pAdjusted: near(holm([p])[0] ?? Number.NaN),
            faster: "concat/join",
            tie: null,
          },
        ],
      });
    });

    it("leaves the contest not judged when fewer than two never failed, the failed ones in results order", () => {
      const contest = contestOf([
        failed("loop", []),
        failed("join", [100]),
        timed("plus", repeated(200, 8)),
      ]);

      expect(contest.contenders.map(({ id, ratio, rank }) => ({ id, ratio, rank }))).toStrictEqual([
        { id: "concat/plus", ratio: null, rank: null },
        { id: "concat/loop", ratio: null, rank: null },
        { id: "concat/join", ratio: null, rank: null },
      ]);
    });
  });
});

describe("logRatios", () => {
  it("returns ln(median_b / median_a) per repetition, in repetition order", () => {
    const a = timedResult("a", [
      [2, 200],
      [3, 400],
      [1, 100],
    ]);
    const b = timedResult("b", [
      [3, 360],
      [1, 110],
      [2, 220],
    ]);

    const ratios = judgedLogRatios(a, b);

    expect(ratios).toStrictEqual([Math.log(110 / 100), Math.log(220 / 200), -Math.log(400 / 360)]);
  });
});

describe("signedRankP", () => {
  describe("when no difference is nonzero", () => {
    it("gives 1", () => {
      const p = signedRankP([0, 0]);

      expect(p).toBe(1);
    });
  });

  describe("when both tails of a central rank sum exceed half", () => {
    it("caps p at 1", () => {
      const p = signedRankP([1, 2, -3]);

      expect(p).toBe(1);
    });
  });

  it("gives a pair of equal magnitudes their average rank", () => {
    // Ranks 1, 2, 3.5, 3.5, 5, 6 and 7, the negative ones summing to 7: 19 of the 128 sign
    // assignments sum to 7 or less.
    const p = signedRankP([1, 2, -3, -3, 4, 5, 6]);

    expect(p).toBe(38 / 128);
  });

  it.each(["untied, n = 54", "zeros, n = 12"])("agrees with scipy on %s", (name) => {
    const { differences, p: expected } = caseNamed(name);

    const p = signedRankP(differences);

    expectRelativelyClose(p, expected);
  });

  it("gives the same p when every sign flips, past the count where tail sums round", () => {
    const differences = Array.from({ length: 60 }, (_, index) =>
      index % 3 === 2 ? -(index + 1) : index + 1,
    );
    const flipped = differences.map((difference) => -difference);

    const p = signedRankP(flipped);

    expect(p).toBe(signedRankP(differences));
  });
});

describe("hodgesLehmann", () => {
  it("agrees with the fixture on 12 differences, some of them zero", () => {
    const { differences, estimate: expected } = caseNamed("zeros, n = 12");

    const estimate = hodgesLehmann(differences);

    expect(estimate).toBeCloseTo(expected, FIXTURE_DIGITS);
  });
});

describe("signedRankInterval", () => {
  describe("when too few differences reach the level", () => {
    it("throws a RangeError naming the level and the count", () => {
      const error = errorOf(() => signedRankInterval([0.1, 0.2], 0.95));

      expect(error).toBeInstanceOf(RangeError);
      expect(error.message).toMatch(wordsInOrder(0.95, 2));
    });
  });

  it.each(CASES.filter(({ name }) => name !== "ties, n = 10" && name !== "untied, n = 54"))(
    "agrees with the fixture on $name at level $interval.level",
    ({ differences, interval: { level, low, high } }) => {
      const interval = signedRankInterval(differences, level);

      expect(interval).toStrictEqual([
        expect.closeTo(low, FIXTURE_DIGITS),
        expect.closeTo(high, FIXTURE_DIGITS),
      ]);
    },
  );
});

describe("holm", () => {
  it("returns the Holm-adjusted p values in input order", () => {
    const adjusted = holm([0.04, 0.01, 0.03]);

    expect(adjusted).toStrictEqual([
      expect.closeTo(0.06, HOLM_DIGITS),
      expect.closeTo(0.03, HOLM_DIGITS),
      expect.closeTo(0.06, HOLM_DIGITS),
    ]);
  });

  it("caps adjusted values at 1", () => {
    const adjusted = holm([0.7, 0.6]);

    expect(adjusted).toStrictEqual([1, 1]);
  });
});
