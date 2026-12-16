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
  readChromiumBaseline,
  runCheck,
} from "../../scripts/timing-checks/accuracy.js";
import type {
  BaselineRun,
  Readers,
  StartOnce,
  Scenario,
} from "../../scripts/timing-checks/accuracy.js";
import { roundLines } from "../../scripts/timing-checks/round-lines.js";
import { judgeScenario } from "../../scripts/timing-checks/verdict.js";
import type { Pairs } from "../../scripts/timing-checks/verdict.js";
import { findRuntime, type FoundRuntime } from "../../src/children.js";
import type { SamplingReport } from "../../src/measure/measure.js";
import { RESULT_FD } from "../../src/result-fd.js";
import { valueAt } from "../../src/utils.js";
import { errorOf } from "../error-of.js";
import { failedOutcome, failureLine, FN_KIWI, found, type StartChild } from "../fake-children.js";
import { ROOT } from "../fixture-path.js";
import { READING } from "../repset-reading.js";
import { cpu } from "../run-here.js";
import { runToEnd } from "../run-to-end.js";
import { KILL_AFTER_MS, SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { wordsInOrder } from "../words-in-order.js";

/** Readers for every scenario: baseline medians of 1000, and repset readings whose timing lasted their `minTime`. */
const READERS: Readers = {
  repset: async () => READING,
  baseline: async () => 1000,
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

    expect(verdict.rounds[0]?.summary.gap).toBeCloseTo(0.05, 10);
  });

  it("reports the first round's exact sign-flip p over the paired differences", () => {
    // Four of the 4096 sign flips reach the observed |sum| of 1050; a sign test would give 26/4096.
    const mostlyHigher = pairsOf([100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, -50]);

    const verdict = judgeScenario(mostlyHigher, () => mostlyHigher);

    expect(verdict.rounds[0]?.summary.pValue).toBe(4 / 4096);
  });

  describe("when every pair differs by a millionth of its per-call resolution or less", () => {
    it("reads p 1 at exactly the limit", () => {
      const nearTies: Pairs = {
        baseline: Array.from({ length: 12 }, () => 0),
        repset: Array.from({ length: 12 }, () => 4e-6),
        perCallResolutions: Array.from({ length: 12 }, () => 4),
      };

      const verdict = judgeScenario(nearTies, noConfirmation);

      expect(verdict.rounds[0]?.summary.pValue).toBe(1);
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

describe("the baseline case", { timeout: SPAWN_TIMEOUT_MS }, () => {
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

/** A calibrated Chromium scenario, whose errors start with `chromium calibrated inlined`. */
const CHROMIUM_INLINED: Scenario = {
  runtime: "chromium",
  countMode: "calibrated",
  body: "inlined",
};

const CHROMIUM_NAME = "chromium calibrated inlined";

let chromium: FoundRuntime | undefined;

/** Playwright's Chromium build as the lookup finds it, looked up once per file. */
async function chromiumFound(): Promise<FoundRuntime> {
  chromium ??= await findRuntime("chromium", { timeout: KILL_AFTER_MS });
  return chromium;
}

describe("readChromiumBaseline", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the page prints a median", () => {
    it("returns it", async () => {
      const median = await readChromiumBaseline(await chromiumFound(), CHROMIUM_INLINED, {
        callsPerSample: 1,
        sampleCount: 1,
      });

      expect(Number.isFinite(median)).toBe(true);
    });
  });

  it.each([
    { count: "calls per sample", variable: BASELINE_CALLS_VAR, callsPerSample: 0, sampleCount: 5 },
    { count: "sample count", variable: BASELINE_SAMPLES_VAR, callsPerSample: 5, sampleCount: 0 },
  ])(
    "hands the page the $count in its own variable",
    async ({ variable, callsPerSample, sampleCount }) => {
      const reading = readChromiumBaseline(await chromiumFound(), CHROMIUM_INLINED, {
        callsPerSample,
        sampleCount,
      });

      await expect(reading).rejects.toThrow(wordsInOrder(variable, 0));
    },
  );

  describe("when the case fails", () => {
    it("throws naming the scenario, the phase and the message", async () => {
      const failing: StartChild = async () => failedOutcome(FN_KIWI.phase, FN_KIWI.message);

      const reading = readChromiumBaseline(
        found("chromium"),
        CHROMIUM_INLINED,
        { callsPerSample: 1, sampleCount: 1 },
        failing,
      );

      await expect(reading).rejects.toThrow(
        wordsInOrder(CHROMIUM_NAME, FN_KIWI.phase, FN_KIWI.message),
      );
    });
  });

  describe("when the page runs past its timeout", () => {
    it("throws naming the scenario and the timeout", async () => {
      const timesOut: StartChild = async (_runtime, _request, options) => {
        if (!Number.isFinite(options.timeout)) throw new Error("no timeout bounds the page");
        return failedOutcome(
          "child",
          `the page ran past its timeout of ${String(options.timeout)} ms`,
        );
      };

      const reading = readChromiumBaseline(
        found("chromium"),
        CHROMIUM_INLINED,
        { callsPerSample: 1, sampleCount: 1 },
        timesOut,
      );

      await expect(reading).rejects.toThrow(wordsInOrder(CHROMIUM_NAME, "child", "timeout"));
    });
  });

  describe("when the page is stopped", () => {
    it("throws naming the scenario and the stop", async () => {
      const stopped: StartOnce = async () => ({ status: "stopped", output: "" });

      const reading = readChromiumBaseline(
        found("chromium"),
        CHROMIUM_INLINED,
        { callsPerSample: 1, sampleCount: 1 },
        stopped,
      );

      await expect(reading).rejects.toThrow(wordsInOrder(CHROMIUM_NAME, "stopped"));
    });
  });

  describe("when the page prints no finite median", () => {
    it("throws naming the scenario", async () => {
      const noMedian: StartOnce = async () => ({
        status: "ok",
        result: { status: "ok" },
        output: `${JSON.stringify({ median: null })}\n`,
      });

      const reading = readChromiumBaseline(
        found("chromium"),
        CHROMIUM_INLINED,
        { callsPerSample: 1, sampleCount: 1 },
        noMedian,
      );

      await expect(reading).rejects.toThrow(CHROMIUM_NAME);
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
    { countMode: "one-call", callsPerSample: 1, fixed: false, reported: "1 calibrated" },
    { countMode: "one-call", callsPerSample: 2, fixed: true, reported: "2 fixed" },
    { countMode: "calibrated", callsPerSample: 512, fixed: true, reported: "512 fixed" },
  ] as const)(
    "when a $countMode scenario reports a count of $reported",
    ({ countMode, callsPerSample, fixed, reported }) => {
      it("throws naming the scenario and the count", () => {
        const scenario: Scenario = { runtime: "node", countMode, body: "each" };

        const error = errorOf(() => {
          checkCount(SCENARIO_NAME, scenario, samplingAt(callsPerSample, fixed));
        });

        expect(error.message).toMatch(wordsInOrder(SCENARIO_NAME, reported));
      });
    },
  );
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

/** Runs the check, returning its status and everything it printed. */
async function checkWith(readers: Readers): Promise<{ status: 0 | 1; printed: string[] }> {
  const printed: string[] = [];
  const status = await runCheck(readers, (text) => {
    printed.push(text);
  });
  return { status, printed };
}

/** Runs the strict check on a host whose CPUs `cpus` lists, returning each scenario's name and the last line it printed. */
async function outcomesOn(
  readers: Readers,
  cpus: () => readonly { readonly model: string }[],
): Promise<{ names: string[]; lastLines: (string | undefined)[] }> {
  const names: string[] = [];
  const naming: Readers = {
    repset: async (scenario) => {
      const name = `${scenario.runtime} ${scenario.countMode} ${scenario.body}`;
      if (!names.includes(name)) names.push(name);
      return readers.repset(scenario);
    },
    baseline: readers.baseline,
  };
  const printed: string[] = [];
  await runCheck(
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
    it("returns 0", async () => {
      const { status } = await checkWith(READERS);

      expect(status).toBe(0);
    });
  });

  it("hands each baseline the counts of the repset reading taken just before it", async () => {
    let readings = 0;
    let latest = 0;
    const mismatches: string[] = [];
    const readers: Readers = {
      repset: async () => {
        readings += 1;
        latest = readings;
        return { ...READING, callsPerSample: readings, sampleCount: readings * 10 };
      },
      baseline: async (_scenario, counts) => {
        if (counts.callsPerSample !== latest || counts.sampleCount !== latest * 10) {
          mismatches.push(`${String(counts.callsPerSample)} after reading ${String(latest)}`);
        }
        return 1000;
      },
    };

    await checkWith(readers);

    expect(mismatches).toStrictEqual([]);
  });

  describe("when a calibrated reading's timing lasted under its minTime", () => {
    it("returns 1", async () => {
      const readers: Readers = {
        repset: async () => ({ ...READING, timingMs: READING.minTime - 1 }),
        baseline: async () => 1000,
      };

      const { status } = await checkWith(readers);

      expect(status).toBe(1);
    });

    it("names the round, the pair's place in it, the timing to one decimal and the minTime", async () => {
      let calls = 0;
      const readers: Readers = {
        repset: async (scenario) => {
          const calibrated = scenario.countMode === "calibrated";
          // The first calibrated scenario's confirmation round reads its fifth pair under the minTime.
          const timingMs = calibrated && calls++ === 16 ? 987.64 : READING.timingMs;
          return { ...READING, median: 1100, timingMs };
        },
        baseline: async () => 1000,
      };

      const { printed } = await checkWith(readers);

      const lines = printed.flatMap((text) => text.split("\n"));
      expect(lines.filter((line) => /\bminTime\b/u.test(line))).toStrictEqual([
        expect.stringMatching(wordsInOrder("confirmation", 5, "987.6", READING.minTime)),
      ]);
    });
  });

  describe("when repset reads higher than the baseline in every pair", () => {
    it("names the scenario and each side's median in the first pair line of each round", async () => {
      const baseline = 1000.987_654_321;
      const firstRepset = 1100.123_456_789;
      const confirmationRepset = 1200.456_789_123;
      const names: string[] = [];
      let calls = 0;
      const readers: Readers = {
        repset: async (scenario) => {
          const name = `${scenario.runtime} ${scenario.countMode} ${scenario.body}`;
          if (!names.includes(name)) names.push(name);
          const median = calls++ % 24 < 12 ? firstRepset : confirmationRepset;
          return { ...READING, median };
        },
        baseline: async () => baseline,
      };
      const firstPair = (name: string, round: string, repset: number): unknown =>
        expect.stringMatching(wordsInOrder(name, round, 1, "baseline", baseline, "repset", repset));

      const { printed } = await checkWith(readers);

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

    it("names each calibrated scenario with the shortest timing among both rounds' readings, to one decimal", async () => {
      const calibrated: string[] = [];
      const calls = new Map<string, number>();
      const readers: Readers = {
        repset: async (scenario) => {
          const name = `${scenario.runtime} ${scenario.countMode} ${scenario.body}`;
          if (scenario.countMode === "calibrated" && !calibrated.includes(name))
            calibrated.push(name);
          const call = calls.get(name) ?? 0;
          calls.set(name, call + 1);
          // The confirmation round's sixth reading is the shortest, 1001.26 ms plus the scenario's place.
          const timingMs = call === 17 ? 1001.26 + calibrated.indexOf(name) : 1050 - call;
          return { ...READING, median: 1100, timingMs };
        },
        baseline: async () => 1000,
      };

      const { printed } = await checkWith(readers);

      const lines = printed.flatMap((text) => text.split("\n"));
      expect(lines.filter((line) => /\bshortest\b/u.test(line))).toStrictEqual(
        calibrated.map((name, index) =>
          expect.stringMatching(wordsInOrder(name, `${1001 + index}.3`)),
        ),
      );
    });
  });

  describe("when repset reads above the baseline on one runtime", () => {
    it("returns 1", async () => {
      const readers: Readers = {
        repset: async ({ runtime }) => ({ ...READING, median: runtime === "bun" ? 1030 : 1000 }),
        baseline: async () => 1000,
      };

      const { status } = await checkWith(readers);

      expect(status).toBe(1);
    });
  });

  describe("when the host lists a CPU", () => {
    it("ends each scenario with its name, the first listed CPU's model and FAIL", async () => {
      const readers: Readers = {
        repset: async () => ({ ...READING, median: 1100 }),
        baseline: async () => 1000,
      };

      const { names, lastLines } = await outcomesOn(readers, () => [
        cpu("Apple M4"),
        cpu("Banana"),
      ]);

      expect(lastLines).toStrictEqual(
        names.map((name) => expect.stringMatching(wordsInOrder(name, "Apple M4", "FAIL"))),
      );
    });
  });

  describe("when the host lists no CPU", () => {
    it("names the CPU unknown", async () => {
      const { names, lastLines } = await outcomesOn(READERS, () => []);

      expect(lastLines).toStrictEqual(
        names.map((name) => expect.stringMatching(wordsInOrder(name, "unknown", "pass"))),
      );
    });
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

      const lines = roundLines("kiwi", verdict.rounds, {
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

      const [summary] = roundLines("kiwi", verdict.rounds, {
        baseline: "baseline",
        repset: "repset",
      });

      expect(summary).toContain(relative);
    },
  );
});
