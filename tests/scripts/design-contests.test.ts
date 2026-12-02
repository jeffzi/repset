import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { analyzeAa, nullWindows, timerFloor } from "../../scripts/design/contests/analyze-aa.js";
import { callOf, type GapCall } from "../../scripts/design/contests/analyze-gaps.js";
import { logRatios, positionRatios } from "../../scripts/design/contests/report.js";
import type {
  CaseMeasurement,
  Contest,
  ContestPair,
  FailedResult,
  MeasuredResult,
  Report,
  Result,
} from "../../src/report.js";
import { measured as measuredChild, runtimeOf } from "../helpers/fake-children.js";
import { ROOT } from "../helpers/fixture-path.js";
import { contender, contest } from "../helpers/report-results.js";
import { temporaryDir } from "../helpers/temporary-dir.js";

const CONTEST = "apple";
const A = `${CONTEST}/a`;
const B = `${CONTEST}/b`;

/** One process of a contender: its repetition, its order in it, and its median. */
interface Process {
  readonly repetition: number;
  readonly order: number;
  readonly median: number;
}

/** The measurement of `process`, timed by a timer of `timerResolutionNs` over `callsPerSample` calls. */
function measurementOf(
  { repetition, order, median }: Process,
  { timerResolutionNs = 41.7, callsPerSample = 2 } = {},
): CaseMeasurement {
  const time = measuredChild(median).time;
  return {
    repetition,
    orderInRepetition: order,
    time: { ...time, sampling: { ...time.sampling, timerResolutionNs, callsPerSample } },
    memory: null,
  };
}

/** Contender `id` of the contest on Node, measured in `processes`, listed in the order given. */
function contenderOf(
  id: string,
  processes: readonly [Process, ...Process[]],
  timer: Parameters<typeof measurementOf>[1] = {},
): MeasuredResult {
  const [first, ...rest] = processes;
  return {
    id,
    name: CONTEST,
    contender: id.slice(CONTEST.length + 1),
    setupPerCall: false,
    params: {},
    file: "fruit.bench.ts",
    runtime: runtimeOf("node"),
    status: "ok",
    error: null,
    time: { unit: "ns/call", median: first.median, resolution: 1 },
    memory: null,
    measurements: [
      measurementOf(first, timer),
      ...rest.map((entry) => measurementOf(entry, timer)),
    ],
  };
}

/** Contender `id`, which failed in the repetition after the one it measured at `median`. */
function failedContender(id: string, median: number): FailedResult {
  return {
    ...contenderOf(id, [{ repetition: 1, order: 1, median }]),
    status: "failed",
    error: { phase: "fn", message: "kiwi", stack: null, teardownError: null, output: "" },
    time: null,
    memory: null,
    measurements: [
      measurementOf({ repetition: 1, order: 1, median }),
      { repetition: 2, orderInRepetition: 1, time: null, memory: null },
    ],
  };
}

/** The two-contender contest entry over `repetitionCount` repetitions, judged by `pairs`. */
function contestOf(repetitionCount: number, pairs: readonly ContestPair[] = []): Contest {
  return contest(CONTEST, repetitionCount, [contender(A, 100), contender(B, 100)], pairs);
}

/** A schema-1 report holding `results` and `contests`. */
function reportOf(results: readonly Result[], contests: readonly Contest[]): Report {
  return {
    schema: 1,
    repset: "0.3.0",
    startedAt: "2026-11-30T09:00:00.000Z",
    interrupted: false,
    options: {
      runtimes: ["node"],
      measure: ["time"],
      files: null,
      filter: null,
      minTime: 1000,
      minSampleCount: 64,
      contestRepetitionCount: null,
      debug: false,
      seed: 1234,
      timeout: 600_000,
      nodeImport: null,
      rawSamples: false,
    },
    host: { os: "darwin", arch: "arm64", cpu: "Apple M4", coreCount: 10 },
    results,
    contests,
  };
}

/** The processes of a contender that ran first in every repetition, at `medians` from repetition 1. */
function firstAt(medians: readonly [number, ...number[]]): [Process, ...Process[]] {
  const [first, ...rest] = medians;
  return [
    { repetition: 1, order: 1, median: first },
    ...rest.map((median, index) => ({ repetition: index + 2, order: 1, median })),
  ];
}

describe("logRatios", () => {
  it("returns ln(median_b / median_a) over the repetitions both contenders ran, in repetition order", () => {
    const a = contenderOf(A, firstAt([100, 200, 400]));
    // b lists repetition 3 before 1, and never ran repetition 2.
    const b = contenderOf(B, [
      { repetition: 3, order: 2, median: 360 },
      { repetition: 1, order: 2, median: 110 },
    ]);
    const entry = contestOf(3);
    const report = reportOf([a, b], [entry]);

    const ratios = logRatios(report, entry, A, B);

    expect(ratios).toStrictEqual([Math.log(110 / 100), Math.log(360 / 400)]);
  });

  it.each([
    { contender: "failed", results: [failedContender(B, 110)] },
    { contender: "absent", results: [] },
  ])("reads a $contender contender as missing", ({ results }) => {
    const a = contenderOf(A, firstAt([100]));
    const entry = contestOf(1);
    const report = reportOf([a, ...results], [entry]);

    const ratios = logRatios(report, entry, A, B);

    expect(ratios).toBeNull();
  });
});

describe("positionRatios", () => {
  it("returns ln(second / first) per repetition by order in the repetition", () => {
    const a = contenderOf(A, [
      { repetition: 1, order: 1, median: 100 },
      { repetition: 2, order: 2, median: 120 },
      { repetition: 3, order: 1, median: 200 },
    ]);
    const b = contenderOf(B, [
      { repetition: 1, order: 2, median: 110 },
      { repetition: 2, order: 1, median: 100 },
      { repetition: 3, order: 2, median: 150 },
    ]);
    const entry = contestOf(3);
    const report = reportOf([a, b], [entry]);

    const ratios = positionRatios(report, entry);

    expect(ratios).toStrictEqual([Math.log(110 / 100), Math.log(120 / 100), Math.log(150 / 200)]);
  });
});

describe("nullWindows", () => {
  it("counts the disjoint windows of the given size, dropping the remainder, and those at p ≤ 0.05", () => {
    // Window 1 agrees in sign (p 2/128); window 2 alternates (p 1); the 15th ratio is left over.
    const ratios = [
      0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.01, -0.02, 0.03, -0.04, 0.05, -0.06, 0.07, 0.08,
    ];

    const windows = nullWindows(ratios, 7);

    expect(windows).toStrictEqual({ windows: 2, reaching: 1 });
  });
});

describe("timerFloor", () => {
  it("returns the timer resolution per call as a share of the median, and 1.25 times it", () => {
    // A 40 ns timer over 4 calls per sample is 10 ns per call, 1 % of a 1000 ns median.
    const timer = { timerResolutionNs: 40, callsPerSample: 4 };
    const a = contenderOf(A, firstAt([1000, 1000]), timer);
    const b = contenderOf(
      B,
      [
        { repetition: 1, order: 2, median: 1000 },
        { repetition: 2, order: 2, median: 1000 },
      ],
      timer,
    );
    const entry = contestOf(2);
    const report = reportOf([a, b], [entry]);

    const floor = timerFloor(report, entry);

    expect(floor.resolution).toBeCloseTo(0.01, 12);
    expect(floor.floor).toBeCloseTo(0.0125, 12);
  });

  it("takes the coarser contender's timer over the smaller headline median", () => {
    // a's timer is 10 ns per call, b's 15 ns; b's headline median, 500 ns, is under every process
    // median, so only the larger step over the smaller headline gives 15 / 500.
    const a = contenderOf(A, firstAt([1000, 1000]), { timerResolutionNs: 40, callsPerSample: 4 });
    const measuredB = contenderOf(
      B,
      [
        { repetition: 1, order: 2, median: 1000 },
        { repetition: 2, order: 2, median: 1000 },
      ],
      { timerResolutionNs: 60, callsPerSample: 4 },
    );
    const b: MeasuredResult = {
      ...measuredB,
      time: { unit: "ns/call", median: 500, resolution: 1 },
    };
    const entry = contestOf(2);
    const report = reportOf([a, b], [entry]);

    const floor = timerFloor(report, entry);

    expect(floor.resolution).toBeCloseTo(0.03, 12);
    expect(floor.floor).toBeCloseTo(0.0375, 12);
  });
});

/** The pair of the contest's two contenders, called with `faster`. */
function pairCalling(faster: string | null): ContestPair {
  return {
    a: A,
    b: B,
    ratio: 1.05,
    interval: [1.01, 1.09],
    p: 0.0156,
    pAdjusted: 0.0156,
    faster,
    tie: faster === null ? "repetitions" : null,
  };
}

describe("callOf", () => {
  it.each<{ contest: string; pair: ContestPair | undefined; call: GapCall }>([
    { contest: "calling the faster contender", pair: pairCalling(A), call: "faster" },
    { contest: "calling the slower contender", pair: pairCalling(B), call: "slower" },
    { contest: "calling a tie", pair: pairCalling(null), call: "tie" },
    { contest: "with no pair", pair: undefined, call: "failed" },
  ])("classifies a contest $contest as $call", ({ pair, call }) => {
    const classified = callOf(pair, A);

    expect(classified).toBe(call);
  });
});

describe("analyze-aa", () => {
  it("sets the joint level over the report's own contests when no cell count is given", () => {
    const report = reportOf([], [contestOf(7), contestOf(7), contestOf(7)]);

    const [header] = analyzeAa([{ path: "kiwi.json", report }], { paths: [], window: 7 });

    expect(header).toBe("# kiwi.json: seed 1234, joint level 1 − 0.05/3");
  });

  it("exits 2 naming a file that is not a repset report", () => {
    const path = join(temporaryDir("design-contests-"), "banana.json");
    writeFileSync(path, JSON.stringify({ banana: 1 }));

    const run = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/design/contests/analyze-aa.ts", path],
      { cwd: ROOT, encoding: "utf8" },
    );

    expect(run.status).toBe(2);
    expect(run.stderr).toContain(path);
  });
});
