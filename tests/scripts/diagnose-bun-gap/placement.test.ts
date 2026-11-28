import { describe, expect, it } from "vitest";

import type { Header, Reading, Run } from "../../../scripts/diagnose-bun-gap/parse-input.js";
import {
  clears,
  countByCutOff,
  effects,
  exclusions,
  fastMode,
  isInformative,
  outcome,
  report,
} from "../../../scripts/diagnose-bun-gap/placement.js";
import { binomialBounds } from "../../../scripts/diagnose-bun-gap/statistics.js";
import { wordsInOrder } from "../../helpers/words-in-order.js";

const SIDES = [
  "repset",
  "baseline",
  "none",
  "child-baseline",
  "child-baseline-again",
  "repset-child-direct",
] as const;
const PER_CONDITION = 174;
const FAST = 1300;
const SLOW = 1400;
const OUTLIER = 2100;

type Side = (typeof SIDES)[number];
type Body = Reading["body"];
type Condition = "pinned" | "unpinned";
type Cell = `${Side} ${Body} ${Condition}`;

interface JobOptions {
  slow?: Partial<Record<Cell, number>>;
  outliers?: Partial<Record<Cell, number>>;
  fast?: Partial<Record<Body, number>>;
  header?: Partial<Header>;
  file?: string;
}

/** A header for a finished interleaved EPYC 7763 job on Bun 1.4.4, with `overrides` applied. */
function header(overrides: Partial<Header> = {}): Header {
  return {
    kind: "header",
    cpuModel: "AMD EPYC 7763 64-Core Processor",
    cpuCount: 4,
    kernel: "6.8.0",
    sysVendor: "Microsoft Corporation",
    productName: "Virtual Machine",
    bunVersion: "1.4.4",
    nodeVersion: "26.1.0",
    commit: "abc123",
    runId: "7",
    runAttempt: "1",
    pinned: false,
    interleaved: true,
    seed: 1,
    cyclesPerBody: 2 * PER_CONDITION,
    sides: [...SIDES],
    sampleCounts: { each: 64, inlined: 64 },
    job: 0,
    ...overrides,
  };
}

/** An unpinned fast reading of the `each` body on the repset side, with `overrides` applied. */
function reading(overrides: Partial<Reading> = {}): Reading {
  return {
    kind: "reading",
    cycle: 0,
    position: 0,
    body: "each",
    side: "repset",
    median: FAST,
    sampleCount: 64,
    firstHalfMedian: FAST,
    secondHalfMedian: FAST,
    p75: FAST,
    p99: FAST,
    cpuStart: 0,
    cpuEnd: 0,
    threadCpus: [0],
    pinnedCpu: null,
    time: "2026-11-25T10:00:00.000Z",
    ...overrides,
  };
}

/** The median of the `index`-th reading of a cell: slow ones first, then outliers, then fast. */
function medianAt(index: number, slow: number, outliers: number, fast: number): number {
  if (index < slow) {
    return SLOW;
  }
  return index < slow + outliers ? OUTLIER : fast;
}

/** A finished job: 174 readings per side, body and condition, the given counts slow or outliers. */
function job(options: JobOptions = {}): Run {
  const conditions = ["pinned", "unpinned"] as const;
  const readings = conditions.flatMap((condition, half) =>
    Array.from({ length: PER_CONDITION }, (_, index) =>
      (["each", "inlined"] as const).flatMap((body) =>
        SIDES.map((side, position) => {
          const cell: Cell = `${side} ${body} ${condition}`;
          const pinnedCpu = condition === "pinned" ? index % 4 : null;
          const median = medianAt(
            index,
            options.slow?.[cell] ?? 0,
            options.outliers?.[cell] ?? 0,
            options.fast?.[body] ?? FAST,
          );
          const cpu = pinnedCpu ?? 0;
          return reading({
            cycle: half * PER_CONDITION + index,
            position,
            body,
            side,
            median,
            pinnedCpu,
            cpuStart: cpu,
            cpuEnd: cpu,
            threadCpus: [cpu],
          });
        }),
      ),
    ).flat(),
  );
  return {
    file: options.file ?? "runs/job-0.jsonl",
    cloud: "github",
    header: header(options.header),
    readings,
  };
}

/** Three finished jobs sharing `options`, each with its own file and job number. */
function jobs(options: JobOptions = {}): Run[] {
  return [0, 1, 2].map((index) =>
    job({
      ...options,
      file: `runs/job-${index}.jsonl`,
      header: { ...options.header, job: index },
    }),
  );
}

/** A share in percent with two decimals, as the report prints it. */
function percent(share: number): string {
  return (share * 100).toFixed(2);
}

describe("binomialBounds", () => {
  it("returns the one-sided 99% exact bounds of a share between 0 and 1", () => {
    const bounds = binomialBounds(61, 174);

    expect(bounds.low).toBeCloseTo(0.267_846, 5);
    expect(bounds.high).toBeCloseTo(0.440_302, 5);
  });

  it("bounds a share of 0 from 0 up to its exact upper bound", () => {
    const bounds = binomialBounds(0, 174);

    expect(bounds.low).toBe(0);
    expect(bounds.high).toBeCloseTo(0.026_119, 5);
  });

  it("bounds a share of 1 from its exact lower bound up to 1", () => {
    const bounds = binomialBounds(174, 174);

    expect(bounds.low).toBeCloseTo(0.973_881, 5);
    expect(bounds.high).toBe(1);
  });
});

describe("countByCutOff", () => {
  it("counts under 1345 ns fast, 1345 up to 2000 ns slow, and 2000 ns or more outliers", () => {
    const counts = countByCutOff([1344.9, 1345, 1999.9, 2000]);

    expect(counts).toStrictEqual({ fast: 1, slow: 2, outliers: 1 });
  });
});

describe("fastMode", () => {
  it("returns the 10 ns floor bin holding the most fast readings, slow readings left out", () => {
    const readings = [1291, 1299, 1300, SLOW, SLOW, SLOW].map((median) => reading({ median }));

    const mode = fastMode(readings, "each");

    expect(mode).toBe(1290);
  });

  it("pools every side and condition of the given body only", () => {
    const readings = [
      ...[1281, 1282, 1283].map((median) => reading({ side: "none", pinnedCpu: 0, median })),
      ...[1291, 1292].map((median) => reading({ side: "repset", pinnedCpu: 1, median })),
      ...[1293, 1294].map((median) => reading({ side: "none", median })),
      ...[1301, 1302, 1303].map((median) => reading({ side: "repset", median })),
      ...[1305, 1306, 1307, 1308, 1309].map((median) => reading({ body: "inlined", median })),
    ];

    const mode = fastMode(readings, "each");

    expect(mode).toBe(1290);
  });

  it("takes the lowest bin on a tie", () => {
    const readings = [1301, 1291].map((median) => reading({ median }));

    const mode = fastMode(readings, "each");

    expect(mode).toBe(1290);
  });
});

describe("exclusions", () => {
  it("excludes a job with a body that has no fast reading, naming the fast mode", () => {
    const allSlow = Object.fromEntries(
      SIDES.flatMap((side) =>
        (["pinned", "unpinned"] as const).map((condition) => [
          `${side} inlined ${condition}`,
          PER_CONDITION,
        ]),
      ),
    );
    const run = job({ slow: allSlow });

    const reasons = exclusions(run);

    expect(reasons).toContain("fast mode outside 1280-1320 ns");
  });

  it.each([
    { case: "a finished EPYC 7763 job on Bun 1.4.4", options: {} },
    { case: "a fast mode at 1280 ns", options: { fast: { each: 1280 } } },
    { case: "a fast mode at 1320 ns", options: { fast: { inlined: 1329 } } },
    {
      case: "A/A copies whose shares differ at p above 0.05",
      options: {
        slow: { "child-baseline each unpinned": 10, "child-baseline-again each unpinned": 20 },
      },
    },
  ])("counts $case", ({ options }) => {
    const reasons = exclusions(job(options));

    expect(reasons).toStrictEqual([]);
  });

  it.each([
    {
      case: "another CPU model",
      options: { header: { cpuModel: "AMD EPYC 9V74" } },
      reason: "not EPYC 7763",
    },
    { case: "no CPU model", options: { header: { cpuModel: null } }, reason: "not EPYC 7763" },
    {
      case: "a fast mode under 1280 ns",
      options: { fast: { each: 1279 } },
      reason: "fast mode outside 1280-1320 ns",
    },
    {
      case: "a fast mode over 1320 ns",
      options: { fast: { inlined: 1330 } },
      reason: "fast mode outside 1280-1320 ns",
    },
    {
      case: "another Bun version",
      options: { header: { bunVersion: "1.4.5" } },
      reason: "Bun version not 1.4.4",
    },
    {
      case: "A/A copies differing at p under 0.05 on each unpinned",
      options: {
        slow: { "child-baseline each unpinned": 10, "child-baseline-again each unpinned": 21 },
      },
      reason: "A/A control failed",
    },
    {
      case: "A/A copies differing at p under 0.05 on inlined pinned",
      options: {
        slow: { "child-baseline inlined pinned": 21, "child-baseline-again inlined pinned": 10 },
      },
      reason: "A/A control failed",
    },
  ] satisfies { case: string; options: JobOptions; reason: string }[])(
    "excludes a job with $case",
    ({ options, reason }) => {
      const reasons = exclusions(job(options));

      expect(reasons).toStrictEqual([reason]);
    },
  );

  it("excludes a job one reading short of finished", () => {
    const finished = job();

    const reasons = exclusions({ ...finished, readings: finished.readings.slice(1) });

    expect(reasons).toStrictEqual(["not finished"]);
  });

  it("lists every reason a job fails, in rule order", () => {
    const reasons = exclusions(job({ header: { cpuModel: "AMD EPYC 9V74", bunVersion: "1.4.5" } }));

    expect(reasons).toStrictEqual(["not EPYC 7763", "Bun version not 1.4.4"]);
  });
});

describe("isInformative", () => {
  it.each([
    {
      case: "17 of 174 unpinned slow on one side",
      cell: "none each unpinned",
      slow: 17,
      expected: true,
    },
    {
      case: "16 of 174 unpinned slow on one side",
      cell: "none each unpinned",
      slow: 16,
      expected: false,
    },
    { case: "slow readings only when pinned", cell: "none each pinned", slow: 40, expected: false },
  ] satisfies { case: string; cell: Cell; slow: number; expected: boolean }[])(
    "returns $expected with $case",
    ({ cell, slow, expected }) => {
      const informative = isInformative(job({ slow: { [cell]: slow } }), "each");

      expect(informative).toBe(expected);
    },
  );
});

describe("effects", () => {
  it.each([
    { pinned: 25, unpinned: 10, expected: [{ side: "none", direction: "pinned slower" }] },
    { pinned: 10, unpinned: 25, expected: [{ side: "none", direction: "pinned faster" }] },
    { pinned: 24, unpinned: 10, expected: [] },
  ])(
    "finds $expected.length Effect for $pinned pinned against $unpinned unpinned slow",
    ({ pinned, unpinned, expected }) => {
      const run = job({ slow: { "none each pinned": pinned, "none each unpinned": unpinned } });

      const found = effects(run, "each");

      expect(found).toStrictEqual(expected);
    },
  );
});

describe("clears", () => {
  it.each([
    { pinned: 2, expected: true },
    { pinned: 3, expected: false },
  ])("returns $expected with $pinned of 174 pinned slow on one side", ({ pinned, expected }) => {
    const run = job({ slow: { "repset each unpinned": 40, "none each pinned": pinned } });

    const cleared = clears([run], "each");

    expect(cleared).toBe(expected);
  });

  it("leaves out a counting job that is not informative", () => {
    const informative = job({ slow: { "repset each unpinned": 40 } });
    const quiet = job({ file: "runs/job-1.jsonl", slow: { "none each pinned": 50 } });

    const cleared = clears([informative, quiet], "each");

    expect(cleared).toBe(true);
  });

  it("does not clear when one informative job keeps a pinned share too high", () => {
    const clear = job({ slow: { "repset each unpinned": 40 } });
    const high = job({
      file: "runs/job-1.jsonl",
      slow: { "repset each unpinned": 40, "none each pinned": 3 },
    });

    const cleared = clears([clear, high], "each");

    expect(cleared).toBe(false);
  });

  it("does not clear without an informative counting job", () => {
    const cleared = clears([job()], "each");

    expect(cleared).toBe(false);
  });
});

const NO_EFFECT: JobOptions["slow"] = {
  "repset each unpinned": 40,
  "repset each pinned": 40,
  "repset inlined unpinned": 40,
  "repset inlined pinned": 40,
};

describe("outcome", () => {
  it.each([
    {
      number: 1,
      case: "pinning clears both bodies",
      slow: { "repset each unpinned": 40, "repset inlined unpinned": 40 },
    },
    {
      number: 2,
      case: "pinning clears inlined only",
      slow: { "repset each unpinned": 40, "repset each pinned": 40, "repset inlined unpinned": 40 },
    },
    { number: 3, case: "no side shows an Effect on either informative body", slow: NO_EFFECT },
    {
      number: 5,
      case: "an Effect clears neither body",
      slow: { ...NO_EFFECT, "repset each unpinned": 80, "repset each pinned": 30 },
    },
    {
      number: 5,
      case: "pinning clears each only",
      slow: {
        "repset each unpinned": 40,
        "repset inlined unpinned": 40,
        "repset inlined pinned": 40,
      },
    },
  ] satisfies { number: number; case: string; slow: JobOptions["slow"] }[])(
    "returns outcome $number when $case in every counting job",
    ({ number, slow }) => {
      const result = outcome(jobs({ slow }));

      expect(result).toStrictEqual({ kind: "outcome", number });
    },
  );

  it.each([
    { case: "one job lacks the Effect the others show", pinned: 40 },
    { case: "one job shows the Effect in the other direction", pinned: 80 },
  ])("returns outcome 4 when $case", ({ pinned }) => {
    const agreeing = { ...NO_EFFECT, "repset each pinned": 0 };
    const agreed = jobs({ slow: agreeing }).slice(0, 2);
    const third = job({
      file: "runs/job-2.jsonl",
      header: { job: 2 },
      slow: { ...agreeing, "repset each pinned": pinned },
    });

    const result = outcome([...agreed, third]);

    expect(result).toStrictEqual({ kind: "outcome", number: 4 });
  });

  it("returns outcome 4 when the Effect behind a clearing differs between jobs", () => {
    const clearing = { "repset each unpinned": 40, "repset inlined unpinned": 40 };
    const shown = jobs({ slow: clearing }).slice(0, 2);
    const lacking = job({
      file: "runs/job-2.jsonl",
      header: { job: 2 },
      slow: { ...clearing, "repset each unpinned": 5 },
    });

    const result = outcome([...shown, lacking]);

    expect(result).toStrictEqual({ kind: "outcome", number: 4 });
  });

  it("is inconclusive with fewer than 3 counting jobs", () => {
    const counting = jobs({ slow: NO_EFFECT }).slice(0, 2);
    const excluded = job({
      file: "runs/job-2.jsonl",
      slow: NO_EFFECT,
      header: { bunVersion: "1.4.5" },
    });

    const result = outcome([...counting, excluded]);

    expect(result).toStrictEqual({ kind: "inconclusive", reason: "fewer than 3 counting jobs" });
  });

  it("is inconclusive when a body has no informative counting job", () => {
    const result = outcome(
      jobs({ slow: { "repset inlined unpinned": 40, "repset inlined pinned": 40 } }),
    );

    expect(result).toStrictEqual({
      kind: "inconclusive",
      reason: "a body with no informative counting job",
    });
  });

  it("leaves a job that does not count out of the Effects", () => {
    const excluded = job({
      file: "runs/job-3.jsonl",
      header: { bunVersion: "1.4.5" },
      slow: { ...NO_EFFECT, "repset each pinned": 0 },
    });

    const result = outcome([...jobs({ slow: NO_EFFECT }), excluded]);

    expect(result).toStrictEqual({ kind: "outcome", number: 3 });
  });
});

describe("report", () => {
  it("prints fast, slow and outlier counts with the slow share and its bounds per cell", () => {
    const run = job({
      slow: { "repset each unpinned": 40 },
      outliers: { "repset each unpinned": 2 },
    });
    const bounds = binomialBounds(40, 172);

    const text = report([run]);

    expect(text).toMatch(
      wordsInOrder(
        "each",
        "unpinned",
        "repset",
        132,
        40,
        2,
        percent(40 / 172),
        percent(bounds.low),
        percent(bounds.high),
      ),
    );
  });

  it("prints D as repset's slow share minus child-baseline's, in points", () => {
    const run = job({ slow: { "repset each unpinned": 20, "child-baseline each unpinned": 40 } });

    const text = report([run]);

    expect(text).toMatch(/\beach\b.*\bunpinned\b.*\bD\b.*-11\.49\b/u);
  });

  it("lists each job with whether it counts and every reason it does not", () => {
    const counting = job({ file: "runs/job-0.jsonl" });
    const excluded = job({
      file: "runs/job-1.jsonl",
      header: { cpuModel: "AMD EPYC 9V74", bunVersion: "1.4.5" },
    });

    const text = report([counting, excluded]);

    expect(text).toMatch(wordsInOrder("runs/job-0.jsonl", "counts"));
    expect(text).toMatch(
      wordsInOrder("runs/job-1.jsonl", "not EPYC 7763", "Bun version not 1.4.4"),
    );
  });

  it("prints each job's run, job number, CPU model, Bun version and interleaving", () => {
    const run = job({ header: { runId: "4242", job: 3, interleaved: true } });

    const text = report([run]);

    expect(text).toMatch(
      wordsInOrder(
        "runs/job-0.jsonl",
        "run 4242",
        "job 3",
        "AMD EPYC 7763 64-Core Processor",
        "Bun 1.4.4",
        "interleaved yes",
      ),
    );
  });

  it("prints a per-body section for EPYC 7763 jobs only", () => {
    const epyc = job({ file: "runs/job-0.jsonl" });
    const other = job({ file: "runs/job-1.jsonl", header: { cpuModel: "AMD EPYC 9V74" } });

    const text = report([epyc, other]);

    expect({
      epyc: text.includes("== job runs/job-0.jsonl"),
      other: text.includes("== job runs/job-1.jsonl"),
    }).toStrictEqual({ epyc: true, other: false });
  });

  it("prints per job and body whether it is informative and each Effect's direction", () => {
    const run = job({
      slow: {
        "none each unpinned": 40,
        "none each pinned": 40,
        "repset each pinned": 25,
        "repset each unpinned": 10,
      },
    });

    const text = report([run]);

    expect(text).toMatch(wordsInOrder("each", "informative", "yes", "repset", "pinned slower"));
    expect(text).toMatch(wordsInOrder("inlined", "informative", "no"));
  });

  it("prints per body the Effects that count and whether pinning clears it", () => {
    const runs = jobs({
      slow: {
        "none each unpinned": 40,
        "none each pinned": 40,
        "repset each pinned": 25,
        "repset each unpinned": 10,
        "none inlined unpinned": 40,
      },
    });

    const text = report(runs);

    expect(text).toMatch(
      wordsInOrder("each", "counting Effects", "repset", "pinned slower", "clears", "no"),
    );
    expect(text).toMatch(
      wordsInOrder("inlined", "counting Effects", "none", "pinned faster", "clears", "yes"),
    );
  });

  it("prints the number of counting jobs and the inconclusive reason", () => {
    const counting = jobs({ slow: NO_EFFECT }).slice(0, 2);

    const text = report(counting);

    expect(text).toMatch(wordsInOrder("counting", "jobs", 2));
    expect(text).toMatch(wordsInOrder("outcome", "inconclusive", "fewer than 3 counting jobs"));
  });

  it("prints the outcome's number when one matches", () => {
    const text = report(jobs({ slow: NO_EFFECT }));

    expect(text).toMatch(/^outcome: 3 \(/mu);
  });

  it("prints per condition the slow share by start CPU, CPU changes and threads on several CPUs", () => {
    const run: Run = {
      file: "runs/job-0.jsonl",
      cloud: "github",
      header: header(),
      readings: [
        reading({ cpuStart: 1, cpuEnd: 3, median: SLOW, threadCpus: [1, 3] }),
        reading({ cpuStart: 1, cpuEnd: 1, threadCpus: [1, 1] }),
        reading({ cpuStart: 1, cpuEnd: 1, body: "inlined" }),
        reading({ cpuStart: 1, cpuEnd: 1, side: "none" }),
        reading({ cpuStart: 2, cpuEnd: 2, median: SLOW }),
        reading({ pinnedCpu: 0, cpuStart: 0, cpuEnd: 2, median: SLOW, threadCpus: [0, 2] }),
      ],
    };

    const text = report([run]);

    expect(text).toMatch(wordsInOrder("unpinned", "start CPU", 1, "1/4", "25.00"));
    expect(text).toMatch(wordsInOrder("unpinned", "start CPU", 2, "1/1", "100.00"));
    expect(text).toMatch(wordsInOrder("pinned", "start CPU", 0, "1/1", "100.00"));
    expect(text).toMatch(wordsInOrder("unpinned", "CPU changed", 1));
    expect(text).toMatch(wordsInOrder("unpinned", "threads on several CPUs", 1));
  });

  it("prints the start CPU lines in CPU order, an unknown start CPU first", () => {
    const run: Run = {
      file: "runs/job-0.jsonl",
      cloud: "github",
      header: header(),
      readings: [
        reading({ cpuStart: 3, cpuEnd: 3 }),
        reading({ cpuStart: null, cpuEnd: null }),
        reading({ cpuStart: 1, cpuEnd: 1 }),
      ],
    };

    const text = report([run]);

    expect(text).toMatch(
      /unpinned start CPU unknown:[^]*unpinned start CPU 1:[^]*unpinned start CPU 3:/u,
    );
  });
});
