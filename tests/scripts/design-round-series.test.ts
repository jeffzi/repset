import { EventEmitter } from "node:events";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { triesOf } from "../../scripts/design/contests/count-tables.js";
import { runRounds } from "../../scripts/design/contests/round-series.js";
import type { RoundScript } from "../../scripts/design/contests/round-series.js";
import { builtProject, idleWorkers } from "../design-series.js";
import { capturedRun, errorNames, fakeMachine, headerLines, QUIET } from "../round-series.js";
import { temporaryDir, temporaryProject } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

const DIR_PREFIX = "design-round-series-";

/** A script of 3 rounds by default that writes one file per round, pushing each round it measures to `measured`, and lists `failures`. */
function bananaScript(
  measured: number[],
  failures: readonly string[] = [],
): RoundScript<null, "rounds"> {
  return {
    program: "banana.ts",
    usage: "usage: banana.ts",
    defaultRounds: "3",
    options: [],
    measurementOf: () => null,
    tables: ["rounds"],
    filesOf: (_measurement, round) => [`round-${String(round)}.dat`],
    filePattern: /^round-(\d+)\.dat$/u,
    headerLines: () => [],
    measure: (_measurement, dir, round) => {
      measured.push(round);
      writeFileSync(join(dir, `round-${String(round)}.dat`), "kiwi\n");
    },
    tablesOf: () => ({ rounds: () => [] }),
    failuresOf: () => failures,
  };
}

/** The banana script with three tables, `kiwi`, an empty one and `lime`, each printing its own name. */
function threeTables(): RoundScript<null, "kiwi" | "empty" | "lime"> {
  return {
    ...bananaScript([]),
    tables: ["kiwi", "empty", "lime"],
    tablesOf: () => ({ kiwi: () => ["kiwi"], empty: () => [], lime: () => ["lime"] }),
  };
}

/** Runs three banana rounds into a fresh --out, then `extra`, on a machine whose rounds end at `endLoads`; returns the errors printed and the header kept there. */
async function loadedRounds(
  endLoads: readonly number[],
  extra: readonly string[],
): Promise<{ errors: string[]; header: string[] }> {
  const out = temporaryDir(DIR_PREFIX);
  const machine = fakeMachine(endLoads, 1);
  const script: RoundScript<null, "rounds"> = {
    ...bananaScript([]),
    measure: (_measurement, dir, round) => {
      machine.afterProcess();
      writeFileSync(join(dir, `round-${String(round)}.dat`), "kiwi\n");
    },
  };

  const { errors } = await capturedRun({ clock: machine.clock }, (input) =>
    runRounds(script, ["--out", out, ...extra], input),
  );
  return { errors, header: headerLines(out) };
}

describe("runRounds", () => {
  describe("without --rounds", () => {
    it("runs the script's default count of rounds", async () => {
      const measured: number[] = [];

      await capturedRun({}, (input) => runRounds(bananaScript(measured), [], input));

      expect(measured).toStrictEqual([1, 2, 3]);
    });
  });

  describe.each([
    { problem: "--resume comes without --out", given: ["--resume"], named: "--out" },
    {
      problem: "--from comes with a measuring option",
      given: ["--from", "banana", "--rounds", "7"],
      named: "--rounds",
    },
  ])("when $problem", ({ given, named }) => {
    it(`returns 2 naming ${named} before any round`, async () => {
      const measured: number[] = [];

      const run = await capturedRun({}, (input) => runRounds(bananaScript(measured), given, input));

      expect({
        status: run.status,
        measured,
        named: run.errors.some((text) => text.includes(named)),
      }).toStrictEqual({ status: 2, measured: [], named: true });
    });
  });

  describe("with --table", () => {
    it("prints that table alone, with no header and no blank line before it", async () => {
      const run = await capturedRun({}, (input) =>
        runRounds(threeTables(), ["--rounds", "1", "--table", "lime"], input),
      );

      expect(run.lines).toStrictEqual(["lime"]);
    });
  });

  describe("without --table", () => {
    it("prints the header kept in --out first, then each table that has lines, one blank line apart", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await capturedRun({}, (input) =>
        runRounds(threeTables(), ["--rounds", "1", "--out", out], input),
      );

      expect(run.lines).toStrictEqual([...headerLines(out), "", "kiwi", "", "lime"]);
    });
  });

  describe("when --out already holds a file of no series", () => {
    it("returns 2 naming the directory before any round", async () => {
      const out = temporaryProject(DIR_PREFIX, { "banana.txt": "{}" });
      const measured: number[] = [];

      const run = await capturedRun({}, (input) =>
        runRounds(bananaScript(measured), ["--out", out], input),
      );

      expect({
        status: run.status,
        measured,
        named: run.errors.some((text) => text.includes(out)),
      }).toStrictEqual({ status: 2, measured: [], named: true });
    });
  });

  describe("the header", () => {
    it("names per round how its quiet wait ended and its start and end load, rounded down", async () => {
      const { header } = await loadedRounds([1.5, 2.996], ["--wait-quiet"]);

      expect(
        header.filter((line) =>
          wordsInOrder("round", 2, "try", 1, "quiet at", "1.50", "1.50", "2.99").test(line),
        ),
      ).toHaveLength(1);
    });

    it.each([
      { how: "no quiet wait", extra: [], says: ["no quiet wait"] },
      { how: "--wait-quiet", extra: ["--wait-quiet"], says: ["rejected when"] },
    ])("says how rounds are judged by their end load, given $how", async ({ extra, says }) => {
      const { header } = await loadedRounds([0.5], extra);

      expect(header.filter((line) => wordsInOrder(...says).test(line))).toHaveLength(1);
    });
  });

  describe("with --out a directory that does not exist yet", () => {
    it("keeps the rounds' files there", async () => {
      const out = join(temporaryDir(DIR_PREFIX), "kiwi");

      await capturedRun({}, (input) =>
        runRounds(bananaScript([]), ["--rounds", "1", "--out", out], input),
      );

      expect(readdirSync(out).filter((name) => name.startsWith("round-"))).toStrictEqual([
        "round-1.dat",
      ]);
    });
  });

  describe("when a round is rejected on its third try", () => {
    it("names it in an error with each try's start and end load", async () => {
      const { errors } = await loadedRounds([5, 6, 7, QUIET], ["--wait-quiet"]);

      const lost = wordsInOrder("round", 1, "0.50/5.00", "0.50/6.00", "0.50/7.00");
      expect(errors.some((text) => lost.test(text))).toBe(true);
    });
  });

  describe("with --resume", () => {
    it("runs only the rounds after the last accepted one", async () => {
      const root = builtProject();
      const args = ["--out", temporaryDir(DIR_PREFIX)];
      const interrupted: RoundScript<null, "rounds"> = {
        ...bananaScript([]),
        measure: (_measurement, dir, round) => {
          if (round === 2) throw new Error("banana");
          writeFileSync(join(dir, `round-${String(round)}.dat`), "kiwi\n");
        },
      };
      await capturedRun({ root }, (input) => runRounds(interrupted, args, input));
      const measured: number[] = [];

      const run = await capturedRun({ root }, (input) =>
        runRounds(bananaScript(measured), [...args, "--resume"], input),
      );

      expect({ status: run.status, measured }).toStrictEqual({ status: 0, measured: [2, 3] });
    });
  });

  describe("when the script lists a failure", () => {
    const failing = bananaScript([], ["round 1: banana failed"]);

    it("returns 2 naming it in the rounds it measured", async () => {
      const run = await capturedRun({}, (input) => runRounds(failing, [], input));

      expect({
        status: run.status,
        named: errorNames(run.errors, "round 1: banana failed"),
      }).toStrictEqual({ status: 2, named: true });
    });

    it("returns 0 naming it in the rounds --from keeps", async () => {
      const out = temporaryDir(DIR_PREFIX);
      await capturedRun({}, (input) => runRounds(failing, ["--out", out], input));

      const kept = await capturedRun({}, (input) => runRounds(failing, ["--from", out], input));

      expect({
        status: kept.status,
        named: errorNames(kept.errors, "round 1: banana failed"),
      }).toStrictEqual({ status: 0, named: true });
    });
  });

  describe("when a signal stops the series during a round", () => {
    it("marks that round's try as stopped in the header, so triesOf leaves it out", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const signals = new EventEmitter();
      const script: RoundScript<null, "rounds"> = {
        ...bananaScript([]),
        takesLoad: true,
        measure: (_measurement, dir, round) => {
          writeFileSync(join(dir, `round-${String(round)}.dat`), "kiwi\n");
          if (round === 2) signals.emit("SIGINT");
        },
      };

      await capturedRun({}, (input) =>
        runRounds(script, ["--rounds", "3", "--load", "2", "--out", out], {
          ...input,
          signals,
          startWorkers: idleWorkers,
        }),
      );

      const header = readFileSync(join(out, "header.txt"), "utf8");
      expect({
        stopped: header
          .split("\n")
          .filter((line) => line.startsWith("# round 2, try"))
          .map((line) => line.endsWith(", stopped")),
        tries: triesOf(header).map(({ round }) => round),
      }).toStrictEqual({ stopped: [true], tries: [1] });
    });
  });
});
