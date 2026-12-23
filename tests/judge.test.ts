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
import type { ReturnedValueResult } from "../src/returned-value.js";
import { errorOf } from "./error-of.js";
import { failedOutcome, memoryOf, returnedOutcome } from "./fake-children.js";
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

/** What each contender's check process answered, by case id: that its body returned its key's entry of `values`. */
function returned(values: Readonly<Record<string, unknown>>): Map<string, ReturnedValueResult> {
  return new Map(
    Object.entries(values).flatMap(([key, value]) => {
      const outcome = returnedOutcome(value);
      return outcome.status === "ok" ? [[`${CONTEST}/${key}`, outcome.result]] : [];
    }),
  );
}

/** The outcome of `contest`'s check, each contender's reason by its id, and how many pairs were judged. */
function checkIn(contest: ReturnType<typeof contestOf>): object {
  return {
    resultCheck: contest.resultCheck,
    notCompared: Object.fromEntries(
      contest.contenders.map(({ id, notCompared }) => [id, notCompared]),
    ),
    pairs: contest.pairs.length,
  };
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

    it("sorts contenders of equal rank by median", () => {
      const contest = judgedOf(TIED);

      expect(contest.contenders.map(({ id, time }) => [id, time?.median])).toStrictEqual([
        ["concat/plus", 100],
        ["concat/loop", 150],
        ["concat/join", 200],
      ]);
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
      why: "whose repetitions do not reach the significance bar",
      loop: [500, 2000, 500, 2000, 500, 2000, 500],
      faster: null,
      tie: "repetitions",
    },
    {
      why: "proven within 1.25 resolutions per call of 1, as a share of the smaller median",
      loop: repeated(1026, 7),
      faster: null,
      tie: "timer",
    },
    {
      why: "proven beyond it",
      loop: repeated(1030, 7),
      faster: "concat/join",
      tie: null,
    },
    {
      why: "proven beyond it the other way",
      loop: repeated(970, 7),
      faster: "concat/loop",
      tie: null,
    },
    {
      why: "proven within the larger of both contenders' resolutions per call, here the second's",
      loop: repeated(1030, 7),
      resolutions: { loop: 41.7 },
      faster: null,
      tie: "timer",
    },
    {
      why: "proven within the larger of both contenders' resolutions per call, here the first's",
      loop: repeated(1030, 7),
      resolutions: { join: 41.7 },
      faster: null,
      tie: "timer",
    },
  ])(
    "names $faster faster and $tie as the tie for a ratio $why",
    ({ loop, resolutions, faster, tie }) => {
      const contest = judgedOf({ join: repeated(1000, 7), loop }, resolutions);

      expect(contest.pairs.map((pair) => ({ faster: pair.faster, tie: pair.tie }))).toStrictEqual([
        { faster, tie },
      ]);
    },
  );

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
      { why: "the second ran one the first did not", join: span(1, 7), loop: span(1, 8) },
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

  describe("when the contenders returned different results", () => {
    it.each([
      { why: "enough repetitions for a verdict", loop: repeated(100, 7) },
      { why: "too few repetitions for a verdict", loop: repeated(100, 5) },
      { why: "a median of 0 in one repetition", loop: [100, 100, 0, 100, 100, 100, 100] },
    ])("holds the medians, sorted, with no rank, ratio or pair after $why", ({ loop }) => {
      const contest = contestOf(
        [timed("join", repeated(300, loop.length)), timed("loop", loop)],
        returned({ join: 1, loop: 2 }),
      );

      expect(contest).toStrictEqual({
        ...NOT_JUDGED_CONCAT,
        repetitionCount: loop.length,
        resultCheck: "different",
      });
    });
  });

  describe("when the contenders did not return different results", () => {
    const JUDGED = { join: repeated(100, 7), loop: repeated(300, 7) };

    it.each<{ why: string; values: Record<string, unknown>; resultCheck: string | null }>([
      { why: "they returned the same", values: { join: 1, loop: 1 }, resultCheck: "same" },
      {
        why: "every one returned undefined",
        values: { join: undefined, loop: undefined },
        resultCheck: null,
      },
    ])("judges the contest when $why", ({ values, resultCheck }) => {
      const contest = contestOf(
        [timed("join", JUDGED.join), timed("loop", JUDGED.loop)],
        returned(values),
      );

      expect(checkIn(contest)).toStrictEqual({
        resultCheck,
        notCompared: { "concat/join": null, "concat/loop": null },
        pairs: 1,
      });
    });

    it("judges the contest when a result could not be compared, giving that contender's reason after the sort", () => {
      const checks = returned({ loop: 1, join: () => 1 });
      checks.set("concat/plus", failedOutcome("child", "kiwi"));

      const contest = contestOf(
        [
          timed("join", repeated(300, 8)),
          timed("plus", repeated(200, 8)),
          timed("loop", repeated(100, 8)),
        ],
        checks,
      );

      expect(checkIn(contest)).toStrictEqual({
        resultCheck: "skipped",
        notCompared: { "concat/loop": null, "concat/plus": "process", "concat/join": "function" },
        pairs: 3,
      });
    });
  });

  describe("when a contender failed while it was measured", () => {
    it.each<{ why: string; loop: unknown }>([
      { why: "had returned another result", loop: 2 },
      { why: "had returned a result that cannot be compared", loop: () => 1 },
    ])("compares the others without it when it $why", ({ loop }) => {
      const contest = contestOf(
        [timed("join", repeated(100, 7)), failed("loop", [17]), timed("plus", repeated(300, 7))],
        returned({ join: 1, loop, plus: 1 }),
      );

      expect(checkIn(contest)).toStrictEqual({
        resultCheck: "same",
        notCompared: { "concat/join": null, "concat/loop": null, "concat/plus": null },
        pairs: 1,
      });
    });
  });

  describe("when one contender returned undefined and the others the same", () => {
    it.each([
      { setupPerCall: false, resultCheck: "different" },
      { setupPerCall: true, resultCheck: "same" },
    ])("is $resultCheck with a setupPerCall of $setupPerCall", ({ setupPerCall, resultCheck }) => {
      const timedAt = (key: string): MeasuredResult => ({
        ...timed(key, repeated(100, 8)),
        setupPerCall,
      });

      const contest = contestOf(
        [timedAt("join"), timedAt("loop"), timedAt("plus")],
        returned({ join: 1, loop: undefined, plus: 1 }),
      );

      expect(contest.resultCheck).toBe(resultCheck);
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

    expect(ratios).toStrictEqual([Math.log(110 / 100), Math.log(220 / 200), Math.log(360 / 400)]);
  });
});
