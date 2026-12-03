import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runJudgeCost } from "../../scripts/design/contests/judge-cost.js";
import { builtProject, fakeClock } from "../helpers/design-series.js";
import {
  afterHeader,
  fakeMachine,
  filesUnder,
  headerLines,
  type Machine,
  QUIET,
} from "../helpers/round-series.js";
import { temporaryDir, temporaryProject } from "../helpers/temporary-dir.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

const DIR_PREFIX = "design-judge-cost-";

const JUDGE_ARGS = ["--repetitions", "10,20", "--rounds", "5"];

/** Whether the judging of a timing call, numbered from 1 over the run, at `repetitions` throws. */
type JudgingFails = (call: number, repetitions: number) => boolean;

/** Runs judge-cost.ts with `args` on `machine`, quiet by default, timing each judging, which throws when `fails` says so; returns its status, its printed lines and errors, and the ratios of each judging it timed. */
async function judged(
  args: readonly string[],
  { machine = {}, fails = () => false }: { machine?: Machine; fails?: JudgingFails } = {},
) {
  const ratios: number[][] = [];
  const lines: string[] = [];
  const errors: string[] = [];
  const status = await runJudgeCost(args, {
    timeJudging: (drawn: readonly number[]) => {
      ratios.push([...drawn]);
      machine.afterProcess?.();
      if (fails(ratios.length, drawn.length)) throw new RangeError("banana");
      return (drawn.length / 1000) * (1 + ratios.length / 100);
    },
    clock: machine.clock ?? fakeClock([QUIET]).clock,
    ...(machine.root === undefined ? {} : { root: machine.root }),
    output: {
      line: (text: string) => lines.push(...text.split("\n")),
      error: (text: string) => errors.push(text),
    },
  });
  return { status, lines, errors, ratios };
}

/** Runs judge-cost.ts at `repetitions` over five rounds into a fresh --out, then `extra`, on a machine whose rounds end at `endLoads`. */
async function loadedJudging(
  endLoads: readonly number[],
  extra: readonly string[],
  { repetitions = [10, 20], root }: { repetitions?: readonly number[]; root?: string } = {},
) {
  const machine = fakeMachine(endLoads, repetitions.length);
  const out = temporaryDir(DIR_PREFIX);
  const args = ["--repetitions", repetitions.join(","), "--rounds", "5", "--out", out, ...extra];
  const run = await judged(args, {
    machine: {
      clock: machine.clock,
      afterProcess: machine.afterProcess,
      ...(root === undefined ? {} : { root }),
    },
  });
  return { ...run, out, sleeps: machine.sleeps };
}

describe("runJudgeCost", () => {
  it("returns 0 once it has printed the table", async () => {
    const run = await judged(JUDGE_ARGS);

    expect({ status: run.status, printed: run.lines.length > 0, errors: run.errors }).toStrictEqual(
      { status: 0, printed: true, errors: [] },
    );
  });

  describe("--seed", () => {
    it("judges the same ratios in two runs given one seed", async () => {
      const first = await judged([...JUDGE_ARGS, "--seed", "3"]);

      const second = await judged([...JUDGE_ARGS, "--seed", "3"]);

      expect(second.ratios).toStrictEqual(first.ratios);
    });

    it("judges other ratios given another seed", async () => {
      const first = await judged([...JUDGE_ARGS, "--seed", "3"]);

      const second = await judged([...JUDGE_ARGS, "--seed", "4"]);

      expect(second.ratios).not.toStrictEqual(first.ratios);
    });

    it("judges without --seed the ratios seed 7 draws", async () => {
      const seeded = await judged([...JUDGE_ARGS, "--seed", "7"]);

      const unseeded = await judged(JUDGE_ARGS);

      expect(unseeded.ratios).toStrictEqual(seeded.ratios);
    });

    it("returns 2 naming a seed that is not a whole number, timing nothing", async () => {
      const run = await judged([...JUDGE_ARGS, "--seed", "banana"]);

      expect({
        status: run.status,
        timings: run.ratios.length,
        named: run.errors.some((text) => text.includes("banana")),
      }).toStrictEqual({ status: 2, timings: 0, named: true });
    });
  });

  describe("the header", () => {
    it("is printed at the head of the output as kept in --out", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await judged([...JUDGE_ARGS, "--out", out]);

      const header = headerLines(out);
      expect(run.lines.slice(0, header.length)).toStrictEqual(header);
    });

    it("names seed 7 when no --seed is given", async () => {
      const out = temporaryDir(DIR_PREFIX);

      await judged([...JUDGE_ARGS, "--out", out]);

      expect(headerLines(out).some((line) => wordsInOrder("seed", 7).test(line))).toBe(true);
    });
  });

  describe("--out and --from", () => {
    it("prints from the kept timings the same lines, timing nothing", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const measuredRun = await judged([...JUDGE_ARGS, "--out", out]);

      const kept = await judged(["--from", out]);

      expect({
        status: kept.status,
        timings: kept.ratios.length,
        lines: kept.lines,
      }).toStrictEqual({ status: 0, timings: 0, lines: measuredRun.lines });
    });

    it("returns 2 naming an --out that already holds a file, timing nothing", async () => {
      const out = temporaryProject(DIR_PREFIX, { "banana.txt": "{}" });

      const run = await judged([...JUDGE_ARGS, "--out", out]);

      expect({
        status: run.status,
        timings: run.ratios.length,
        named: run.errors.some((text) => text.includes(out)),
      }).toStrictEqual({ status: 2, timings: 0, named: true });
    });

    it.each([
      "banana",
      '{"repetitions":20,"seconds":[0.01]}',
      '{"repetitions":10,"seconds":[]}',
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

  describe("--table", () => {
    it("prints given timings the same lines as without it", async () => {
      const wholeOut = temporaryDir(DIR_PREFIX);
      const tableOut = temporaryDir(DIR_PREFIX);
      const whole = await judged([...JUDGE_ARGS, "--out", wholeOut]);

      const table = await judged([...JUDGE_ARGS, "--out", tableOut, "--table", "timings"]);

      expect({ status: table.status, lines: afterHeader(table.lines, tableOut) }).toStrictEqual({
        status: 0,
        lines: afterHeader(whole.lines, wholeOut),
      });
    });

    it("returns 2 listing the table names when it names no table, timing nothing", async () => {
      const run = await judged([...JUDGE_ARGS, "--table", "banana"]);

      expect({
        status: run.status,
        timings: run.ratios.length,
        listed: run.errors.some((text) => text.includes("timings")),
      }).toStrictEqual({ status: 2, timings: 0, listed: true });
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

  describe("with --wait-quiet", () => {
    it("returns 2 naming the round and the load when the wait runs out at 2.0 or above, timing nothing", async () => {
      const run = await judged([...JUDGE_ARGS, "--wait-quiet"], {
        machine: { clock: fakeClock([5]).clock },
      });

      expect({
        status: run.status,
        timings: run.ratios.length,
        named: run.errors.some(
          (text) => wordsInOrder("round", 1).test(text) && text.includes("5.00"),
        ),
      }).toStrictEqual({ status: 2, timings: 0, named: true });
    });

    it("starts the round the wait gave up on given --allow-loaded too", async () => {
      const run = await judged([...JUDGE_ARGS, "--wait-quiet", "--allow-loaded"], {
        machine: { clock: fakeClock([5]).clock },
      });

      expect({ status: run.status, timings: run.ratios.length }).toStrictEqual({
        status: 0,
        timings: 10,
      });
    });

    describe("when a round ends with the load at 2.0", () => {
      it("runs the round again after a new wait", async () => {
        const run = await loadedJudging([2, QUIET], ["--wait-quiet"]);

        expect({
          status: run.status,
          waited: run.sleeps.length > 0,
          timings: run.ratios.length,
        }).toStrictEqual({ status: 0, waited: true, timings: 12 });
      });

      it("lists the rejected round with its start and end load after the header", async () => {
        const run = await loadedJudging([2, QUIET], ["--wait-quiet"]);

        expect(
          afterHeader(run.lines, run.out).some((line) =>
            wordsInOrder(1, "0.50", "2.00").test(line),
          ),
        ).toBe(true);
      });

      it("prints from the kept files the same lines, rejected round included", async () => {
        const run = await loadedJudging([2, QUIET], ["--wait-quiet"]);

        const kept = await judged(["--from", run.out]);

        expect({ status: kept.status, lines: kept.lines }).toStrictEqual({
          status: 0,
          lines: run.lines,
        });
      });
    });

    describe("when a round is rejected on its third try", () => {
      it("lists it as lost with each try's start and end load", async () => {
        const lost = wordsInOrder("lost", 1, "0.50", "5.00", "0.50", "6.00", "0.50", "7.00");

        const run = await loadedJudging([5, 6, 7, QUIET], ["--wait-quiet"]);

        expect(lost.test(afterHeader(run.lines, run.out).join(" "))).toBe(true);
      });

      it("runs a further round in its place", async () => {
        const run = await loadedJudging([5, 6, 7, QUIET], ["--wait-quiet"]);

        expect({ status: run.status, timings: run.ratios.length }).toStrictEqual({
          status: 0,
          timings: 16,
        });
      });
    });

    it("returns 2 when 15 tries leave five rounds short, naming the accepted rounds and the rounds asked", async () => {
      const run = await loadedJudging([QUIET, 5], ["--wait-quiet"]);

      expect({
        status: run.status,
        timings: run.ratios.length,
        named: run.errors.some((text) => wordsInOrder(1, "of", 5).test(text)),
      }).toStrictEqual({ status: 2, timings: 30, named: true });
    });

    it("prints and keeps no line longer than 100 characters when rounds were rejected and lost", async () => {
      const run = await loadedJudging([5, 6, 7, 2.5, QUIET], ["--wait-quiet"], {
        repetitions: [10, 200, 800, 3200],
      });

      expect(
        [...run.lines, ...headerLines(run.out)].filter((line) => line.length > 100),
      ).toStrictEqual([]);
    });

    it("keeps no absolute path in any file under --out", async () => {
      const root = builtProject();

      const run = await loadedJudging([2, QUIET], ["--wait-quiet"], { root });

      expect(
        filesUnder(run.out).filter((path) => {
          const text = readFileSync(join(run.out, path), "utf8");
          return text.includes(run.out) || text.includes(root);
        }),
      ).toStrictEqual([]);
    });
  });

  it("rejects no round that ends with the load at 5.00 given --wait-quiet and --allow-loaded", async () => {
    const run = await loadedJudging([5], ["--wait-quiet", "--allow-loaded"]);

    expect({
      status: run.status,
      timings: run.ratios.length,
      rejected: readdirSync(run.out).includes("rejected"),
    }).toStrictEqual({ status: 0, timings: 10, rejected: false });
  });

  it("returns 2 naming --allow-loaded and --wait-quiet when --allow-loaded comes alone, timing nothing", async () => {
    const run = await judged([...JUDGE_ARGS, "--allow-loaded"]);

    expect({
      status: run.status,
      timings: run.ratios.length,
      named: run.errors.some((text) =>
        ["--allow-loaded", "--wait-quiet"].every((option) =>
          (text.split("\nusage: ")[0] ?? "").includes(option),
        ),
      ),
    }).toStrictEqual({ status: 2, timings: 0, named: true });
  });
});
