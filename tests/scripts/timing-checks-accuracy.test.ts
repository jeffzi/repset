import { writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  BASELINE_CALLS_VAR,
  BASELINE_SAMPLES_VAR,
  baselineName,
} from "../../scripts/timing-checks/accuracy-bodies.js";
import { countFromEnv } from "../../scripts/timing-checks/accuracy.bench.js";
import {
  baselineMedian,
  baselineSpawn,
  checkCount,
  readRepsetRun,
  repsetEnv,
  repsetReading,
  runCheck,
  throwSpawnError,
} from "../../scripts/timing-checks/accuracy.js";
import type {
  BaselineRun,
  Readers,
  RunEnd,
  Scenario,
} from "../../scripts/timing-checks/accuracy.js";
import { roundLines } from "../../scripts/timing-checks/round-lines.js";
import { judgeScenario } from "../../scripts/timing-checks/verdict.js";
import type { Pairs } from "../../scripts/timing-checks/verdict.js";
import type { SamplingReport } from "../../src/measure/measure.js";
import type { Report } from "../../src/report.js";
import { RESULT_FD } from "../../src/result-fd.js";
import { valueAt } from "../../src/utils.js";
import { errorOf } from "../error-of.js";
import { failureLine, FN_KIWI } from "../fake-children.js";
import { ROOT } from "../fixture-path.js";
import { failed, flatStats, measured, reportOf } from "../report-results.js";
import { READING } from "../repset-reading.js";
import { cpu } from "../run-here.js";
import { runToEnd } from "../run-to-end.js";
import { temporaryDir } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

/** Readers for every scenario: baseline medians of 1000, and repset readings whose timing lasted their `minTime`. */
const READERS: Readers = {
  repset: () => READING,
  baseline: () => 1000,
};

/** A round whose repset medians sit `differences` (ns) above baselines of 1000. */
function pairsOf(differences: readonly number[]): Pairs {
  return {
    baseline: differences.map(() => 1000),
    repset: differences.map((difference) => 1000 + difference),
    perCallResolutions: differences.map(() => 4),
  };
}

const REPSET_HIGHER = pairsOf(Array.from({ length: 12 }, () => 100));

/** A confirmation round callback that fails the test when the scenario takes it. */
function noConfirmation(): Pairs {
  throw new Error("the confirmation round was taken");
}

describe("judgeScenario", () => {
  it("passes a first round that is not significant without a confirmation round", () => {
    const notSignificant = pairsOf([100, 100, 100, 100, 100, 100, 100, -90, -90, -90, -90, -90]);

    const verdict = judgeScenario(notSignificant, noConfirmation);

    expect(verdict.passed).toBe(true);
  });

  it("reports the first round's gap as the medians' difference over the baseline median", () => {
    // Repset medians 1050 against 1000, while the mean paired difference is about 196 ns.
    const skewed = pairsOf([50, 50, 50, 50, 50, 50, 50, 400, 400, 400, 400, 400]);

    const verdict = judgeScenario(skewed, () => skewed);

    expect(verdict.first.gap).toBeCloseTo(0.05, 10);
  });

  it("reports the first round's exact sign-flip p over the paired differences", () => {
    // Four of the 4096 sign flips reach the observed |sum| of 1050; a sign test would give 26/4096.
    const mostlyHigher = pairsOf([100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, -50]);

    const verdict = judgeScenario(mostlyHigher, () => mostlyHigher);

    expect(verdict.first.pValue).toBe(4 / 4096);
  });

  describe("when every pair differs by a millionth of its per-call resolution or less", () => {
    it("reads p 1 at exactly the limit", () => {
      const nearTies: Pairs = {
        baseline: Array.from({ length: 12 }, () => 0),
        repset: Array.from({ length: 12 }, () => 4e-6),
        perCallResolutions: Array.from({ length: 12 }, () => 4),
      };

      const verdict = judgeScenario(nearTies, noConfirmation);

      expect(verdict.first.pValue).toBe(1);
    });
  });

  describe("when every pair differs by just over a millionth of its per-call resolution", () => {
    it("fails a confirmed round", () => {
      const justOver: Pairs = {
        baseline: Array.from({ length: 12 }, () => 0),
        repset: Array.from({ length: 12 }, () => 4.1e-6),
        perCallResolutions: Array.from({ length: 12 }, () => 4),
      };

      const verdict = judgeScenario(justOver, () => justOver);

      expect(verdict.passed).toBe(false);
    });
  });

  it.each([
    { arrays: "a shorter repset", repset: 11, resolutions: 12 },
    { arrays: "more per-call resolutions", repset: 12, resolutions: 13 },
  ])("throws a RangeError naming each length for $arrays", ({ repset, resolutions }) => {
    const unpaired: Pairs = {
      baseline: Array.from({ length: 12 }, () => 1000),
      repset: Array.from({ length: repset }, () => 1100),
      perCallResolutions: Array.from({ length: resolutions }, () => 4),
    };

    const error = errorOf(() => judgeScenario(unpaired, noConfirmation));

    expect(error).toBeInstanceOf(RangeError);
    expect(error.message).toMatch(wordsInOrder(12, repset, resolutions));
  });

  describe("when a significant first round is not confirmed", () => {
    it.each([
      {
        confirmation: "not significant, same direction",
        differences: [100, 100, 100, 100, 100, 100, 100, -90, -90, -90, -90, -90],
      },
      {
        confirmation: "significant, opposite direction",
        differences: Array.from({ length: 12 }, () => -100),
      },
    ])("passes with a confirmation round $confirmation", ({ differences }) => {
      const verdict = judgeScenario(REPSET_HIGHER, () => pairsOf(differences));

      expect(verdict.passed).toBe(true);
    });
  });
});

/** The name a baseline run's errors start with. */
const SCENARIO_NAME = "node fixed each";

/** A baseline run that ended cleanly: exit 0, an ok result line and a median of 1234.5 ns on stdout. */
const CLEAN_RUN: BaselineRun = {
  status: 0,
  signal: null,
  written: `${JSON.stringify({ status: "ok" })}\n`,
  stdout: `${JSON.stringify({ median: 1234.5 })}\n`,
  stderr: "",
};

/** The once request a baseline run answers. */
const REQUEST = baselineSpawn("inlined", { callsPerSample: 1, sampleCount: 1 }).request;

describe("baselineMedian", () => {
  describe("when the run ended cleanly", () => {
    it("returns the median it printed", () => {
      const median = baselineMedian(SCENARIO_NAME, CLEAN_RUN, REQUEST);

      expect(median).toBe(1234.5);
    });
  });

  describe("when the run did not end cleanly", () => {
    it.each<{ ending: string; run: BaselineRun; inserted: readonly string[] }>([
      {
        ending: "a non-zero exit",
        run: { ...CLEAN_RUN, status: 1, written: "", stderr: "banana exploded" },
        inserted: ["banana exploded"],
      },
      {
        ending: "a failed result line",
        run: { ...CLEAN_RUN, written: failureLine({ ...FN_KIWI, teardownError: null }) },
        inserted: [FN_KIWI.phase, FN_KIWI.message],
      },
    ])("throws naming the scenario and what went wrong on $ending", ({ run, inserted }) => {
      const error = errorOf(() => baselineMedian(SCENARIO_NAME, run, REQUEST));

      expect(error.message).toContain(SCENARIO_NAME);
      expect(error.message).toMatch(wordsInOrder(...inserted));
    });

    it.each<{ ending: string; run: BaselineRun }>([
      {
        ending: "an exit 0 with no result line",
        run: { ...CLEAN_RUN, written: "" },
      },
      {
        ending: "stdout that is not JSON",
        run: { ...CLEAN_RUN, stdout: "banana\n" },
      },
      {
        ending: "stdout holding no median",
        run: { ...CLEAN_RUN, stdout: `${JSON.stringify({ mean: 1234.5 })}\n` },
      },
    ])("throws naming the scenario on $ending", ({ run }) => {
      const error = errorOf(() => baselineMedian(SCENARIO_NAME, run, REQUEST));

      expect(error.message).toContain(SCENARIO_NAME);
    });
  });
});

/** Runs the inlined baseline case once in the built child, as the check does, with `env` over its own. */
function runBaseline(env: NodeJS.ProcessEnv): BaselineRun {
  const spawned = baselineSpawn("inlined", { callsPerSample: 1, sampleCount: 1 });
  const run = runToEnd(
    process.execPath,
    ["--expose-gc", "--import", "tsx", join(ROOT, "dist", "child.js"), JSON.stringify(REQUEST)],
    {
      cwd: ROOT,
      env: { ...spawned.env, ...env },
      stdio: ["ignore", ...Array.from({ length: RESULT_FD }, () => "pipe" as const)],
    },
  );
  return {
    status: run.status,
    signal: run.signal,
    written: run.output[RESULT_FD] ?? "",
    stdout: run.stdout,
    stderr: run.stderr,
  };
}

describe("the baseline case", () => {
  describe("when a count is not decimal digits", () => {
    it.each([
      { count: "calls per sample", variable: BASELINE_CALLS_VAR },
      { count: "sample count", variable: BASELINE_SAMPLES_VAR },
    ])("fails naming the variable and its value for the $count", ({ variable }) => {
      const run = runBaseline({ [variable]: "0x10" });

      const error = errorOf(() => baselineMedian(SCENARIO_NAME, run, REQUEST));

      expect(error.message).toMatch(wordsInOrder(variable, "0x10"));
    });
  });
});

describe("countFromEnv", () => {
  describe("when the variable names a whole number of 1 or more", () => {
    it("returns it", () => {
      vi.stubEnv(BASELINE_CALLS_VAR, "64");

      const count = countFromEnv(BASELINE_CALLS_VAR);

      expect(count).toBe(64);
    });
  });

  describe.each([
    { value: undefined, shown: "undefined" },
    { value: "0x10", shown: "0x10" },
    { value: "0", shown: "0" },
  ])("when the variable is $shown", ({ value, shown }) => {
    it("throws naming the variable and its value", () => {
      vi.stubEnv(BASELINE_CALLS_VAR, value);

      const error = errorOf(() => countFromEnv(BASELINE_CALLS_VAR));

      expect(error.message).toMatch(wordsInOrder(BASELINE_CALLS_VAR, shown));
    });
  });
});

/** How a process sampled, at `callsPerSample` calls, fixed or calibrated. */
function samplingAt(callsPerSample: number, callsPerSampleFixed: boolean): SamplingReport {
  return {
    timerResolutionNs: 41.67,
    callsPerSample,
    callsPerSampleFixed,
    warmupSampleCount: 8,
    timingAttemptCount: 1,
    timingMs: 100,
  };
}

describe("checkCount", () => {
  describe.each([
    { countMode: "one-call", callsPerSample: 1, fixed: true },
    { countMode: "calibrated", callsPerSample: 512, fixed: false },
  ] as const)(
    "when a $countMode scenario reports $callsPerSample calls, fixed $fixed",
    ({ countMode, callsPerSample, fixed }) => {
      it("returns without throwing", () => {
        const scenario: Scenario = { runtime: "node", countMode, body: "each" };

        const check = (): void => {
          checkCount(SCENARIO_NAME, scenario, samplingAt(callsPerSample, fixed));
        };

        expect(check).not.toThrow();
      });
    },
  );

  describe.each([
    { countMode: "one-call", callsPerSample: 1, fixed: false },
    { countMode: "one-call", callsPerSample: 2, fixed: true },
    { countMode: "calibrated", callsPerSample: 512, fixed: true },
  ] as const)(
    "when a $countMode scenario reports $callsPerSample calls, fixed $fixed",
    ({ countMode, callsPerSample, fixed }) => {
      it("throws naming the scenario and the count", () => {
        const scenario: Scenario = { runtime: "node", countMode, body: "each" };

        const error = errorOf(() => {
          checkCount(SCENARIO_NAME, scenario, samplingAt(callsPerSample, fixed));
        });

        expect(error.message).toMatch(wordsInOrder(SCENARIO_NAME, String(callsPerSample)));
      });
    },
  );
});

describe("throwSpawnError", () => {
  describe("when the command printed past spawnSync's buffer", () => {
    it("names the subject without saying it could not start", () => {
      const overflow = Object.assign(new Error("spawnSync node ENOBUFS"), { code: "ENOBUFS" });

      const error = errorOf(() => {
        throwSpawnError("repset", overflow);
      });

      expect(error.message).toMatch(/^repset /u);
      expect(error.message).not.toMatch(/spawnSync node ENOBUFS/u);
    });
  });

  describe("when the command could not start", () => {
    it("names the subject and the spawn error", () => {
      const missing = Object.assign(new Error("spawnSync banana ENOENT"), { code: "ENOENT" });

      const error = errorOf(() => {
        throwSpawnError("repset", missing);
      });

      expect(error.message).toMatch(wordsInOrder("repset", "spawnSync banana ENOENT"));
    });
  });

  describe("when the spawn reported no error", () => {
    it("returns without throwing", () => {
      expect(() => {
        throwSpawnError("repset", undefined);
      }).not.toThrow();
    });
  });
});

describe("baselineSpawn", () => {
  it("asks for the body's baseline case with each count in its own variable", () => {
    const { request, env } = baselineSpawn("inlined", { callsPerSample: 7, sampleCount: 64 });

    expect(request.id).toBe(baselineName("inlined"));
    expect(isAbsolute(request.file)).toBe(true);
    expect(env[BASELINE_CALLS_VAR]).toBe("7");
    expect(env[BASELINE_SAMPLES_VAR]).toBe("64");
  });
});

describe("repsetEnv", () => {
  it("copies the inherited environment without REPSET_CALLS_PER_SAMPLE", () => {
    vi.stubEnv("REPSET_CALLS_PER_SAMPLE", "1");
    vi.stubEnv("REPSET_ENV_FRUIT", "kiwi");

    const env = repsetEnv();

    expect(env).not.toHaveProperty("REPSET_CALLS_PER_SAMPLE");
    expect(env["REPSET_ENV_FRUIT"]).toBe("kiwi");
  });

  it("sets REPSET_CALLS_PER_SAMPLE to the fixed count over the inherited value", () => {
    vi.stubEnv("REPSET_CALLS_PER_SAMPLE", "1");
    vi.stubEnv("REPSET_ENV_FRUIT", "kiwi");

    const env = repsetEnv(4);

    expect(env["REPSET_CALLS_PER_SAMPLE"]).toBe("4");
    expect(env["REPSET_ENV_FRUIT"]).toBe("kiwi");
  });
});

/** Runs the check, returning its status and everything it printed. */
function checkWith(readers: Readers): { status: 0 | 1; printed: string[] } {
  const printed: string[] = [];
  const status = runCheck(readers, (text) => {
    printed.push(text);
  });
  return { status, printed };
}

/** Runs the strict check on a host whose CPUs `cpus` lists, returning each scenario's name and the last line it printed. */
function outcomesOn(
  readers: Readers,
  cpus: () => readonly { readonly model: string }[],
): { names: string[]; lastLines: (string | undefined)[] } {
  const names: string[] = [];
  const naming: Readers = {
    repset: (scenario) => {
      const name = `${scenario.runtime} ${scenario.countMode} ${scenario.body}`;
      if (!names.includes(name)) names.push(name);
      return readers.repset(scenario);
    },
    baseline: readers.baseline,
  };
  const printed: string[] = [];
  runCheck(
    naming,
    (text) => {
      printed.push(text);
    },
    cpus,
  );
  return { names, lastLines: printed.map((text) => text.split("\n").at(-1)) };
}

describe("runCheck", () => {
  describe("when every scenario passes", () => {
    it("returns 0", () => {
      const { status } = checkWith(READERS);

      expect(status).toBe(0);
    });
  });

  describe("when a calibrated reading's timing lasted under its minTime", () => {
    it("returns 1", () => {
      const readers: Readers = {
        repset: () => ({ ...READING, timingMs: READING.minTime - 1 }),
        baseline: () => 1000,
      };

      const { status } = checkWith(readers);

      expect(status).toBe(1);
    });

    it("names the round, the pair's place in it, the timing to one decimal and the minTime", () => {
      let calls = 0;
      const readers: Readers = {
        repset: (scenario) => {
          const calibrated = scenario.countMode === "calibrated";
          // The first calibrated scenario's confirmation round reads its fifth pair under the minTime.
          const timingMs = calibrated && calls++ === 16 ? 987.64 : READING.timingMs;
          return { ...READING, median: 1100, timingMs };
        },
        baseline: () => 1000,
      };

      const { printed } = checkWith(readers);

      const lines = printed.flatMap((text) => text.split("\n"));
      expect(lines.filter((line) => /\bminTime\b/u.test(line))).toStrictEqual([
        expect.stringMatching(wordsInOrder("confirmation", 5, "987.6", READING.minTime)),
      ]);
    });
  });

  describe("when repset reads higher than the baseline in every pair", () => {
    it("names the scenario and each side's median in the first pair line of each round", () => {
      const baseline = 1000.987_654_321;
      const firstRepset = 1100.123_456_789;
      const confirmationRepset = 1200.456_789_123;
      const names: string[] = [];
      let calls = 0;
      const readers: Readers = {
        repset: (scenario) => {
          const name = `${scenario.runtime} ${scenario.countMode} ${scenario.body}`;
          if (!names.includes(name)) names.push(name);
          const median = calls++ % 24 < 12 ? firstRepset : confirmationRepset;
          return { ...READING, median };
        },
        baseline: () => baseline,
      };
      const firstPair = (name: string, round: string, repset: number): unknown =>
        expect.stringMatching(wordsInOrder(name, round, 1, "baseline", baseline, "repset", repset));

      const { printed } = checkWith(readers);

      const firstPairs = printed.map((text) =>
        text.split("\n").filter((line) => /\bpair 1:/u.test(line)),
      );
      expect(firstPairs).toStrictEqual(
        names.map((name) => [
          firstPair(name, "first", firstRepset),
          firstPair(name, "confirmation", confirmationRepset),
        ]),
      );
    });

    it("names each calibrated scenario with the shortest timing among both rounds' readings, to one decimal", () => {
      const calibrated: string[] = [];
      const calls = new Map<string, number>();
      const readers: Readers = {
        repset: (scenario) => {
          const name = `${scenario.runtime} ${scenario.countMode} ${scenario.body}`;
          if (scenario.countMode === "calibrated" && !calibrated.includes(name))
            calibrated.push(name);
          const call = calls.get(name) ?? 0;
          calls.set(name, call + 1);
          // The confirmation round's sixth reading is the shortest, 1001.26 ms plus the scenario's place.
          const timingMs = call === 17 ? 1001.26 + calibrated.indexOf(name) : 1050 - call;
          return { ...READING, median: 1100, timingMs };
        },
        baseline: () => 1000,
      };

      const { printed } = checkWith(readers);

      const lines = printed.flatMap((text) => text.split("\n"));
      expect(lines.filter((line) => /\bshortest\b/u.test(line))).toStrictEqual(
        calibrated.map((name, index) =>
          expect.stringMatching(wordsInOrder(name, `${1001 + index}.3`)),
        ),
      );
    });
  });

  describe("when repset reads above the baseline on one runtime", () => {
    it("returns 1", () => {
      const readers: Readers = {
        repset: ({ runtime }) => ({ ...READING, median: runtime === "bun" ? 1030 : 1000 }),
        baseline: () => 1000,
      };

      const { status } = checkWith(readers);

      expect(status).toBe(1);
    });
  });

  describe("when the host lists a CPU", () => {
    it("ends each scenario with its name, the first listed CPU's model and FAIL", () => {
      const readers: Readers = {
        repset: () => ({ ...READING, median: 1100 }),
        baseline: () => 1000,
      };

      const { names, lastLines } = outcomesOn(readers, () => [cpu("Apple M4"), cpu("Banana")]);

      expect(lastLines).toStrictEqual(
        names.map((name) => expect.stringMatching(wordsInOrder(name, "Apple M4", "FAIL"))),
      );
    });
  });

  describe("when the host lists no CPU", () => {
    it("names the CPU unknown", () => {
      const { names, lastLines } = outcomesOn(READERS, () => []);

      expect(lastLines).toStrictEqual(
        names.map((name) => expect.stringMatching(wordsInOrder(name, "unknown", "pass"))),
      );
    });
  });
});

/** Writes `report` to a report file in a fresh directory, returning its path. */
function reportFile(report: Report): string {
  const path = join(temporaryDir("check-timing-accuracy-"), "report.json");
  writeFileSync(path, JSON.stringify(report));
  return path;
}

/** A repset check that accepts every result. */
function acceptAll(): void {
  // Every result passes.
}

const EXITED_0: RunEnd = { status: 0, signal: null };

const EXITED_1: RunEnd = { status: 1, signal: null };

describe("repsetReading", () => {
  describe("when the run exited 0 with one timed result", () => {
    it("returns the result's median and sampling, with the report's minTime", () => {
      const result = measured("kiwi", "node", flatStats(1234.5));
      const sampling = result.measurements[0].time?.sampling;
      const path = reportFile({
        ...reportOf([result]),
        options: { ...reportOf([]).options, minTime: 250 },
      });

      const reading = repsetReading("kiwi", EXITED_0, path, acceptAll);

      expect(reading).toStrictEqual({
        median: 1234.5,
        callsPerSample: sampling?.callsPerSample,
        sampleCount: 64,
        timerResolutionNs: sampling?.timerResolutionNs,
        timingMs: sampling?.timingMs,
        minTime: 250,
      });
    });
  });

  describe("when the run exited 1", () => {
    it("names the case's phase and message when the report holds a failed result", () => {
      const path = reportFile(reportOf([failed("kiwi", "setup", "banana split")]));

      const error = errorOf(() => repsetReading("kiwi", EXITED_1, path, acceptAll));

      expect(error.message).toMatch(wordsInOrder("kiwi", "setup", "banana split"));
    });

    it("says how the command ended when it left no report", () => {
      const path = join(temporaryDir("check-timing-accuracy-"), "missing.json");

      const error = errorOf(() => repsetReading("kiwi", EXITED_1, path, acceptAll));

      expect(error.message).toMatch(wordsInOrder("kiwi", 1));
    });
  });

  describe("when a signal killed the run", () => {
    it("names the signal even when the report holds a failed result", () => {
      const path = reportFile(reportOf([failed("kiwi", "setup", "banana split")]));

      const error = errorOf(() =>
        repsetReading("kiwi", { status: null, signal: "SIGKILL" }, path, acceptAll),
      );

      expect(error.message).toMatch(wordsInOrder("kiwi", "SIGKILL"));
    });
  });

  describe("when the run exited 0", () => {
    it.each([
      { holding: "no result", results: [] },
      {
        holding: "two results",
        results: [measured("kiwi", "node", flatStats(1)), measured("fig", "node", flatStats(1))],
      },
    ])("throws naming the count when the report holds $holding", ({ results }) => {
      const path = reportFile(reportOf(results));

      const error = errorOf(() => repsetReading("kiwi", EXITED_0, path, acceptAll));

      expect(error.message).toMatch(wordsInOrder("kiwi", String(results.length)));
    });

    it("names the case's phase and message when its one result failed", () => {
      const path = reportFile(reportOf([failed("kiwi", "fn", "banana split")]));

      const error = errorOf(() => repsetReading("kiwi", EXITED_0, path, acceptAll));

      expect(error.message).toMatch(wordsInOrder("kiwi", "fn", "banana split"));
    });

    it("throws naming the case when its one result holds no time", () => {
      const path = reportFile(reportOf([measured("kiwi", "node", null)]));

      const error = errorOf(() => repsetReading("kiwi", EXITED_0, path, acceptAll));

      expect(error.message).toMatch(/\bkiwi\b/u);
    });
  });
});

describe("readRepsetRun", () => {
  it("reads the built command's one result at the fixed count", () => {
    const file = join(temporaryDir("check-timing-accuracy-"), "fruit.bench.ts");
    writeFileSync(
      file,
      [
        `import { bench } from ${JSON.stringify(join(ROOT, "dist", "index.js"))};`,
        "const values = Array.from({ length: 200 }, (_, index) => (index * 7919) % 101);",
        "bench('kiwi', () => values.toSorted((left, right) => left - right));",
      ].join("\n"),
    );

    const reading = readRepsetRun(
      "kiwi",
      [file, "--filter", "^kiwi$", "--min-time", "1", "--min-sample-count", "1"],
      acceptAll,
      3,
    );

    expect(reading.callsPerSample).toBe(3);
  });
});

describe("roundLines", () => {
  describe("when a confirmation round was taken", () => {
    it("gives each round's summary then its pair lines in order", () => {
      // Differences of 50 ns seven times and 400 ns five times: 2 of the 4096 sign flips reach their sum.
      const first: Pairs = {
        baseline: Array.from({ length: 12 }, (_, index) => 1000 + index),
        repset: Array.from({ length: 12 }, (_, index) => 1000 + index + (index < 7 ? 50 : 400)),
        perCallResolutions: Array.from({ length: 12 }, () => 4),
      };
      // Differences of 100 ns eleven times and -50 ns once: 4 of the 4096 sign flips reach their sum.
      const confirmation: Pairs = {
        baseline: Array.from({ length: 12 }, (_, index) => 2000 + index),
        repset: Array.from({ length: 12 }, (_, index) => 2000 + index + (index < 11 ? 100 : -50)),
        perCallResolutions: Array.from({ length: 12 }, () => 4),
      };
      const verdict = judgeScenario(first, () => confirmation);
      const pairLines = (round: string, { baseline, repset }: Pairs): unknown[] =>
        baseline.map((median, index) =>
          expect.stringMatching(
            wordsInOrder("kiwi", round, index + 1, "plum", median, "fig", valueAt(repset, index)),
          ),
        );
      const summary = (round: string, ...figures: readonly string[]): unknown =>
        expect.stringMatching(wordsInOrder("kiwi", round, ...figures));

      const lines = roundLines("kiwi", verdict, [first, confirmation], {
        baseline: "plum",
        repset: "fig",
      });

      // Each summary's figures: both medians, the gap, the mean difference in ns then in percent, and p.
      expect(lines).toStrictEqual([
        summary("first", "plum 1005.5", "fig 1055.5", "4.97", "195.83", "19.48", "0.0005"),
        ...pairLines("first", first),
        summary("confirmation", "plum 2005.5", "fig 2104.5", "4.94", "87.50", "4.36", "0.0010"),
        ...pairLines("confirmation", confirmation),
      ]);
    });
  });

  it.each([
    { direction: "higher", near: 1050, far: 1400, relative: "(+19.58%)" },
    { direction: "lower", near: 950, far: 600, relative: "(-19.58%)" },
  ])(
    "prints the round's mean paired difference relative to its baseline median as a signed percent with repset $direction",
    ({ near, far, relative }) => {
      // Seven pairs 50 ns apart and five 400 ns apart: a mean difference of about 196 ns.
      const round: Pairs = {
        baseline: Array.from({ length: 12 }, () => 1000),
        repset: Array.from({ length: 12 }, (_, index) => (index < 7 ? near : far)),
        perCallResolutions: Array.from({ length: 12 }, () => 4),
      };
      const verdict = judgeScenario(round, () => round);

      const [summary] = roundLines("kiwi", verdict, [round], {
        baseline: "baseline",
        repset: "repset",
      });

      expect(summary).toContain(relative);
    },
  );

  describe("when a confirmation round was taken but the verdict holds no confirmation", () => {
    it("throws naming the scenario", () => {
      const round = pairsOf([100, 100, 100, 100, 100, 100, 100, -90, -90, -90, -90, -90]);
      const verdict = judgeScenario(round, noConfirmation);

      const error = errorOf(() =>
        roundLines("kiwi", verdict, [round, round], { baseline: "baseline", repset: "repset" }),
      );

      expect(error.message).toMatch(/\bkiwi\b/u);
    });
  });
});
