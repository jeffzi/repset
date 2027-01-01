import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";

import {
  BASELINE_CALLS_VAR,
  BASELINE_SAMPLES_VAR,
  baselineName,
  buildState,
} from "../../scripts/timing-checks/accuracy-bodies.js";
import { awaitedPageSpans, countFromEnv } from "../../scripts/timing-checks/accuracy.bench.js";
import {
  baselineMedian,
  baselineSpawn,
  checkCount,
  readPageBaseline,
  runCheck,
} from "../../scripts/timing-checks/accuracy.js";
import type {
  BaselineRun,
  Readers,
  StartOnce,
  Scenario,
} from "../../scripts/timing-checks/accuracy.js";
import type { SamplingReport } from "../../src/measure/measure.js";
import type { BrowserRuntime } from "../../src/measure/runtime.js";
import { browserFound } from "../child-start.js";
import { errorOf } from "../error-of.js";
import { failedOutcome, failureLine, FN_KIWI, found, type StartChild } from "../fake-children.js";
import { READING } from "../repset-reading.js";
import { cpu } from "../run-here.js";
import { SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { wordsInOrder } from "../words-in-order.js";

/** Readers for every scenario: baseline medians of 1000, and repset readings whose timing lasted their `minTime`. */
const READERS: Readers = {
  repset: async () => READING,
  baseline: async () => 1000,
};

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

/** The counts of one sample of one call. */
const ONE_SAMPLE = { callsPerSample: 1, sampleCount: 1 };

/** The once request a baseline run answers. */
const REQUEST = baselineSpawn("inlined", ONE_SAMPLE).request;

/** The calibrated `inlined` scenario of a browser runtime. */
function inlinedOn(runtime: BrowserRuntime): Scenario<BrowserRuntime> {
  return { runtime, countMode: "calibrated", body: "inlined" };
}

/** The outcome of a fake page that printed `median`. */
function printedMedian(median: number | null): Awaited<ReturnType<StartOnce>> {
  return { status: "ok", result: { status: "ok" }, output: `${JSON.stringify({ median })}\n` };
}

describe("baselineMedian", () => {
  describe("when the run ended cleanly", () => {
    it("returns the median it printed", () => {
      const median = baselineMedian(SCENARIO_NAME, CLEAN_RUN, REQUEST);

      expect(median).toBe(1234.5);
    });
  });

  describe("when the run did not end cleanly", () => {
    it("throws naming the scenario and what went wrong on a non-zero exit", () => {
      const run = { ...CLEAN_RUN, status: 1, written: "", stderr: "banana exploded" };

      const error = errorOf(() => baselineMedian(SCENARIO_NAME, run, REQUEST));

      expect(error.message).toContain(SCENARIO_NAME);
      expect(error.message).toMatch(wordsInOrder("banana exploded"));
    });

    it("throws naming the scenario, then the failed phase and its message, on a failed result line", () => {
      const run = { ...CLEAN_RUN, written: failureLine({ ...FN_KIWI, teardownError: null }) };

      const error = errorOf(() => baselineMedian(SCENARIO_NAME, run, REQUEST));

      expect(error.message).toMatch(wordsInOrder(SCENARIO_NAME, FN_KIWI.phase, FN_KIWI.message));
    });

    it("throws naming the scenario on an exit 0 with no result line", () => {
      const run = { ...CLEAN_RUN, written: "" };

      const error = errorOf(() => baselineMedian(SCENARIO_NAME, run, REQUEST));

      expect(error.message).toContain(SCENARIO_NAME);
    });

    it("throws naming the scenario and the output when the output is not JSON", () => {
      const run = { ...CLEAN_RUN, stdout: "banana\n" };

      const error = errorOf(() => baselineMedian(SCENARIO_NAME, run, REQUEST));

      expect(error.message).toMatch(wordsInOrder(SCENARIO_NAME, "banana"));
    });
  });
});

describe.each(["chromium", "webkit"] as const)(
  "readPageBaseline on %s",
  { timeout: SPAWN_TIMEOUT_MS },
  (runtime) => {
    const scenario = inlinedOn(runtime);
    const name = scenarioNameOf(scenario);

    describe("when the page prints a median", () => {
      it("reads a finite median from a real page", async () => {
        const median = await readPageBaseline(await browserFound(runtime), scenario, ONE_SAMPLE);

        expect(Number.isFinite(median)).toBe(true);
      });
    });

    describe("when a real page refuses its sample count", () => {
      it("throws naming the scenario, the count's own variable and its value", async () => {
        const reading = readPageBaseline(await browserFound(runtime), scenario, {
          callsPerSample: 5,
          sampleCount: 0,
        });

        await expect(reading).rejects.toThrow(wordsInOrder(name, BASELINE_SAMPLES_VAR, 0));
      });
    });
  },
);

describe("readPageBaseline on a fake page", () => {
  const scenario = inlinedOn("chromium");
  const name = scenarioNameOf(scenario);

  /** Reads the baseline of one sample of one call from `start`'s page. */
  async function readOneSample(start: StartOnce): Promise<number> {
    return readPageBaseline(found("chromium"), scenario, ONE_SAMPLE, start);
  }

  describe("when the case fails", () => {
    it("throws naming the scenario, the phase and the message", async () => {
      const failing: StartChild = async () => failedOutcome(FN_KIWI.phase, FN_KIWI.message);

      const reading = readOneSample(failing);

      await expect(reading).rejects.toThrow(wordsInOrder(name, FN_KIWI.phase, FN_KIWI.message));
    });
  });

  describe("when the page is stopped", () => {
    it("throws naming the scenario", async () => {
      const stopped: StartOnce = async () => ({
        status: "stopped",
        output: `${JSON.stringify({ median: 1234.5 })}\n`,
      });

      const reading = readOneSample(stopped);

      await expect(reading).rejects.toThrow(name);
    });
  });

  describe("when the page prints no finite median", () => {
    it("throws naming the scenario", async () => {
      const noMedian: StartOnce = async () => printedMedian(null);

      const reading = readOneSample(noMedian);

      await expect(reading).rejects.toThrow(name);
    });
  });
});

describe("readPageBaseline's request", () => {
  /** Reads the baseline of `inlined` on a fake page, and returns the cases the page was asked for. */
  async function casesAskedOf(runtime: BrowserRuntime): Promise<string[]> {
    const asked: string[] = [];
    const start: StartOnce = async (_runtime, request) => {
      asked.push(request.id);
      return printedMedian(1234.5);
    };
    await readPageBaseline(found(runtime), inlinedOn(runtime), ONE_SAMPLE, start);
    return asked;
  }

  // repset times a body inside a case, so the baseline it is compared with must run inside one too.
  it("asks a Chromium page for the body's own baseline case", async () => {
    const asked = await casesAskedOf("chromium");

    expect(asked).toStrictEqual([baselineName("inlined")]);
  });

  // A case's body cannot wait for WebKit's collection, so its reading must come from outside one.
  it("never asks a WebKit page for the body's own baseline case", async () => {
    const asked = await casesAskedOf("webkit");

    expect(asked).toHaveLength(1);
    expect(asked).not.toContain(baselineName("inlined"));
  });
});

describe("awaitedPageSpans", () => {
  it("times every sample after the collection has answered", async () => {
    let calls = 0;
    let callsWhenAsked = Number.NaN;
    let callsWhenAnswered = Number.NaN;
    const collect = async (): Promise<void> => {
      callsWhenAsked = calls;
      await delay(20);
      callsWhenAnswered = calls;
    };

    await awaitedPageSpans(
      () => {
        calls += 1;
      },
      buildState(),
      { calls: 3, samples: 4 },
      collect,
    );

    expect({
      whileCollecting: callsWhenAnswered - callsWhenAsked,
      afterwards: calls - callsWhenAnswered,
    }).toStrictEqual({ whileCollecting: 0, afterwards: 12 });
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

/** A scenario's name, which each line the check prints for it holds. */
function scenarioNameOf({ runtime, countMode, body }: Scenario): string {
  return `${runtime} ${countMode} ${body}`;
}

/** Runs the strict check on a host whose CPUs `cpus` lists, returning each scenario's name and the last line it printed. */
async function outcomesOn(
  readers: Readers,
  cpus: () => readonly { readonly model: string }[],
): Promise<{ names: string[]; lastLines: (string | undefined)[] }> {
  const names: string[] = [];
  const naming: Readers = {
    repset: async (scenario) => {
      const name = scenarioNameOf(scenario);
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

  it("reads the two sides of a pair in the opposite order to the pair before", async () => {
    const read: string[] = [];
    const readers: Readers = {
      repset: async () => {
        read.push("repset");
        return READING;
      },
      baseline: async () => {
        read.push("baseline");
        return 1000;
      },
    };

    await checkWith(readers);

    const readFirst = read.filter((_side, index) => index % 2 === 0);
    expect(readFirst).toStrictEqual(
      readFirst.map((_side, pair) => (pair % 2 === 0 ? "repset" : "baseline")),
    );
  });

  describe("when pairs differ by less than the side with fewer calls per sample can resolve", () => {
    it.each([
      { fewer: "the baseline", baselineCalls: 10, repsetCalls: 1000 },
      { fewer: "repset", baselineCalls: 1000, repsetCalls: 10 },
    ])("returns 0 when that side is $fewer", async ({ baselineCalls, repsetCalls }) => {
      let readings = 0;
      const readers: Readers = {
        repset: async () => {
          // Every second pair reads the baseline first, at the count of the repset reading before it.
          const baselineFirst = readings++ % 2 === 1;
          return baselineFirst
            ? { ...READING, callsPerSample: repsetCalls, median: 1000 + 1e-6 }
            : { ...READING, callsPerSample: baselineCalls };
        },
        baseline: async () => 1000,
      };

      const { status } = await checkWith(readers);

      expect(status).toBe(0);
    });
  });

  it("returns 0 when every calibrated reading's timing lasted exactly its minTime", async () => {
    const readers: Readers = {
      repset: async () => ({ ...READING, timingMs: READING.minTime }),
      baseline: async () => 1000,
    };

    const { status } = await checkWith(readers);

    expect(status).toBe(0);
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
          const name = scenarioNameOf(scenario);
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
          const name = scenarioNameOf(scenario);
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

  describe("when repset reads above the baseline on WebKit's calibrated inlined alone", () => {
    it("returns 1", async () => {
      const slower = scenarioNameOf(inlinedOn("webkit"));
      const readers: Readers = {
        repset: async (scenario) => ({
          ...READING,
          median: scenarioNameOf(scenario) === slower ? 1030 : 1000,
        }),
        baseline: async () => 1000,
      };

      const { status } = await checkWith(readers);

      expect(status).toBe(1);
    });
  });

  describe("when the host lists a CPU", () => {
    it("ends each scenario with its name, the CPU's model and FAIL", async () => {
      const readers: Readers = {
        repset: async () => ({ ...READING, median: 1100 }),
        baseline: async () => 1000,
      };

      const { names, lastLines } = await outcomesOn(readers, () => [cpu("Apple M4")]);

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
