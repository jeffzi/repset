import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runRounds } from "../../scripts/design/contests/round-series.js";
import type { RoundScript } from "../../scripts/design/contests/round-series.js";
import { capturedRun } from "../round-series.js";
import { temporaryDir } from "../temporary-dir.js";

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
    filesOf: (_measurement, round) => [`round-${String(round)}.txt`],
    filePattern: /^round-(\d+)\.txt$/u,
    headerLines: () => [],
    measure: (_measurement, dir, round) => {
      measured.push(round);
      writeFileSync(join(dir, `round-${String(round)}.txt`), "kiwi\n");
    },
    tablesOf: () => ({ rounds: () => [] }),
    failuresOf: () => failures,
  };
}

describe("runRounds", () => {
  describe("without --rounds", () => {
    it("runs the script's default count of rounds", async () => {
      const measured: number[] = [];

      await capturedRun({}, (input) => runRounds(bananaScript(measured), [], input));

      expect(measured).toStrictEqual([1, 2, 3]);
    });
  });

  describe("with --out a directory that does not exist yet", () => {
    it("keeps the rounds' files there", async () => {
      const out = join(temporaryDir(DIR_PREFIX), "kiwi");

      await capturedRun({}, (input) =>
        runRounds(bananaScript([]), ["--rounds", "1", "--out", out], input),
      );

      expect(readdirSync(out).filter((name) => name.startsWith("round-"))).toStrictEqual([
        "round-1.txt",
      ]);
    });
  });

  describe("when a table between two others prints nothing", () => {
    it("separates the two it prints with one blank line", async () => {
      const script: RoundScript<null, "kiwi" | "empty" | "lime"> = {
        ...bananaScript([]),
        tables: ["kiwi", "empty", "lime"],
        tablesOf: () => ({ kiwi: () => ["kiwi"], empty: () => [], lime: () => ["lime"] }),
      };

      const run = await capturedRun({}, (input) => runRounds(script, ["--rounds", "1"], input));

      expect(run.lines.slice(-3)).toStrictEqual(["kiwi", "", "lime"]);
    });
  });

  describe("with --from", () => {
    it("returns 0 when the script lists a failure in the kept rounds", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const script = bananaScript([], ["round 1: banana failed"]);
      await capturedRun({}, (input) => runRounds(script, ["--out", out], input));

      const kept = await capturedRun({}, (input) => runRounds(script, ["--from", out], input));

      expect(kept.status).toBe(0);
    });
  });
});
