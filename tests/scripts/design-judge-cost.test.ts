import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runJudgeCost } from "../../scripts/design/contests/judge-cost.js";
import { builtProject } from "../design-runs/design-series.js";
import { capturedRun, type Machine } from "../design-runs/round-series.js";
import { temporaryDir } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

const DIR_PREFIX = "design-judge-cost-";

const JUDGE_ARGS = ["--repetitions", "10,20", "--rounds", "5"];

/** Whether the judging of a timing call, numbered from 1 over the run, at `repetitions` throws. */
type JudgingFails = (call: number, repetitions: number) => boolean;

/** The seconds a timing call, numbered from 1 over the run, at `repetitions` takes. */
type JudgingSeconds = (call: number, repetitions: number) => number;

/** Runs judge-cost.ts with `args` on `machine`, quiet by default, timing each judging at the seconds `seconds` gives, which throws when `fails` says so; returns its status, its printed lines and errors, and the ratios of each judging it timed. */
async function judged(
  args: readonly string[],
  {
    machine = {},
    fails = () => false,
    seconds = (call, repetitions) => (repetitions / 1000) * (1 + call / 100),
  }: { machine?: Machine; fails?: JudgingFails; seconds?: JudgingSeconds } = {},
) {
  const ratios: number[][] = [];
  const run = await capturedRun(machine, (input) =>
    runJudgeCost(args, {
      timeJudging: (drawn: readonly number[]) => {
        ratios.push([...drawn]);
        machine.afterProcess?.();
        if (fails(ratios.length, drawn.length)) throw new RangeError("banana");
        return seconds(ratios.length, drawn.length);
      },
      ...input,
    }),
  );
  return { ...run, ratios };
}

describe("runJudgeCost", () => {
  it("judges the same ratios in two runs", async () => {
    const first = await judged(JUDGE_ARGS);

    const second = await judged(JUDGE_ARGS);

    expect(second.ratios).toStrictEqual(first.ratios);
  });

  describe("--repetitions", () => {
    it("returns 2 naming a count given twice, timing nothing", async () => {
      const run = await judged(["--repetitions", "10,20,10"]);

      expect({
        status: run.status,
        timings: run.ratios.length,
        named: run.errors.some((text) => text.includes("10,20,10")),
      }).toStrictEqual({ status: 2, timings: 0, named: true });
    });
  });

  describe("--out and --from", () => {
    it.each([
      "banana",
      '{"repetitions":20,"seconds":[0.01]}',
      '{"repetitions":10,"seconds":"banana"}',
      '{"repetitions":10,"seconds":[0.01,"banana"]}',
      '{"repetitions":10,"seconds":[-0.01]}',
      '{"repetitions":10,"seconds":[1e999]}',
    ])("returns 2 naming a kept timing of 10 repetitions that holds %s", async (text) => {
      const out = temporaryDir(DIR_PREFIX);
      await judged([...JUDGE_ARGS, "--out", out]);
      const [file] = readdirSync(out)
        .filter((name) => name.endsWith(".json"))
        .toSorted();
      if (file === undefined) throw new Error(`expected a kept timing in ${out}`);
      writeFileSync(join(out, file), text);

      const kept = await judged(["--from", out]);

      expect({
        status: kept.status,
        named: kept.errors.some((error) => error.includes(file)),
      }).toStrictEqual({ status: 2, named: true });
    });

    it("returns 2 naming a --from directory that keeps no timing", async () => {
      const out = temporaryDir(DIR_PREFIX);
      await judged([...JUDGE_ARGS, "--out", out]);
      for (const name of readdirSync(out).filter((file) => file.endsWith(".json"))) {
        rmSync(join(out, name));
      }

      const kept = await judged(["--from", out]);

      expect({
        status: kept.status,
        named: kept.errors.some((error) => error.includes(out)),
      }).toStrictEqual({ status: 2, named: true });
    });

    it("runs with --resume only the rounds after the last accepted one", async () => {
      const root = builtProject();
      const out = temporaryDir(DIR_PREFIX);
      await judged([...JUDGE_ARGS, "--out", out], {
        machine: { root },
        fails: (call) => call === 5,
      });

      const run = await judged([...JUDGE_ARGS, "--out", out, "--resume"], { machine: { root } });

      expect({ status: run.status, timings: run.ratios.length }).toStrictEqual({
        status: 0,
        timings: 6,
      });
    });
  });

  describe("the timings table", () => {
    it("prints per repetition count, ascending, its timings and their median seconds to 4 decimals", async () => {
      // 1000 repetitions time the odd calls up to 11, 999 the even calls up to 12, each call c
      // taking c² / 100 seconds: medians 0.37 and 0.5, means 0.4767 and 0.6067.
      const run = await judged(
        ["--repetitions", "1000,999", "--rounds", "6", "--table", "timings"],
        { seconds: (call) => call ** 2 / 100 },
      );

      expect(run.lines.slice(2).map((line) => line.trim().split(/\s+/u))).toStrictEqual([
        ["999", "6", "0.5000"],
        ["1000", "6", "0.3700"],
      ]);
    });
  });

  describe("when a judging throws", () => {
    it("returns 2 naming its repetitions", async () => {
      const run = await judged(JUDGE_ARGS, { fails: (_call, repetitions) => repetitions === 20 });

      expect({
        status: run.status,
        named: run.errors.some((text) => wordsInOrder(20).test(text)),
      }).toStrictEqual({ status: 2, named: true });
    });
  });
});
