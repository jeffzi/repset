import { existsSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";

import { describe, expect, it } from "vitest";

import {
  checkRounds,
  childRunner,
  errorOf as processErrorOf,
  inRoundOrder,
  keepRound,
  keptLinesIn,
  markRound,
  measureNamed,
  parsedKeptLine,
  setAsideUnaccepted,
} from "../../scripts/design/timing/process-rounds.js";
import { entryRuntime } from "../../src/measure/runtime.js";
import { property } from "../../src/utils.js";
import { errorOf } from "../error-of.js";
import type { FindRuntime } from "../fake-children.js";
import { jsonLinesOf } from "../round-series.js";
import { SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { temporaryDir } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

const DIR_PREFIX = "design-process-rounds-";

/** Whether `name` is the one measure the stand-in script takes. */
function isFruit(name: string): name is "apple" {
  return name === "apple";
}

/** Reads the line's `name` as its identity, `undefined` when it holds no string `name`. */
function nameOf(value: unknown): { name: string } | undefined {
  const name = property(value, "name");
  return typeof name === "string" ? { name } : undefined;
}

/** Reads the line's `round`, `undefined` when it holds no number `round`. */
function roundOf(text: string): { round: number } | undefined {
  const round = property(JSON.parse(text), "round");
  return typeof round === "number" ? { round } : undefined;
}

/** Reads the line's `count` as its outcome, `undefined` when it holds no number `count`. */
function countOf(value: unknown): { count: number } | undefined {
  const count = property(value, "count");
  return typeof count === "number" ? { count } : undefined;
}

describe("parsedKeptLine", () => {
  it("joins what the line names with what it holds", () => {
    const line = parsedKeptLine('{"name":"banana","count":3}', nameOf, countOf);

    expect(line).toStrictEqual({ name: "banana", count: 3 });
  });

  it.each([
    { problem: "is not JSON", text: "banana" },
    { problem: "names nothing", text: '{"count":3}' },
    { problem: "holds nothing", text: '{"name":"banana"}' },
  ])("returns undefined for a line that $problem", ({ text }) => {
    const line = parsedKeptLine(text, nameOf, countOf);

    expect(line).toBeUndefined();
  });
});

describe("inRoundOrder", () => {
  it.each([
    { parity: "odd", round: 3, order: ["apple", "banana", "cherry"] },
    { parity: "even", round: 2, order: ["cherry", "banana", "apple"] },
  ])("puts the items of an $parity round in order $order", ({ round, order }) => {
    const items = inRoundOrder(["apple", "banana", "cherry"], round);

    expect(items).toStrictEqual(order);
  });
});

describe("keptLinesIn", () => {
  describe("when the directory holds no matching file", () => {
    it("throws naming the directory", () => {
      const dir = temporaryDir(DIR_PREFIX);
      writeFileSync(join(dir, "banana.txt"), "kiwi\n");

      const error = errorOf(() => keptLinesIn(dir, /\.jsonl$/u, () => ({ round: 1 }), "kept"));

      expect(error.message).toContain(dir);
    });
  });

  describe("when a round has no marker", () => {
    it("reads only the lines of marked rounds", () => {
      const dir = temporaryDir(DIR_PREFIX);
      writeFileSync(join(dir, "banana.jsonl"), '{"round":1}\n{"round":2}\n');
      markRound(dir, 1, 1);

      const lines = keptLinesIn(dir, /\.jsonl$/u, roundOf, "kept");

      expect(lines).toStrictEqual([{ round: 1 }]);
    });
  });
});

describe("measureNamed", () => {
  it.each([
    { problem: "names no measure of the script", text: "banana", named: "banana" },
    { problem: "is absent", text: undefined, named: "none" },
  ])("throws naming --measure and $named when it $problem", ({ text, named }) => {
    const reading = (): string => measureNamed(text, isFruit, ["apple"]);

    expect(reading).toThrow(wordsInOrder("measure", named));
  });
});

describe("checkRounds", () => {
  it.each([undefined, "100"])("accepts --rounds of %s", (rounds) => {
    expect(() => {
      checkRounds(rounds);
    }).not.toThrow();
  });

  it("throws naming --rounds over 100", () => {
    const checking = (): void => {
      checkRounds("101");
    };

    expect(checking).toThrow(wordsInOrder("rounds", 101));
  });
});

describe("errorOf", () => {
  const places = { root: join(sep, "apple"), dir: join(sep, "fig") };

  it.each([
    {
      place: "the directory",
      named: join(places.dir, "kiwi.json"),
      cut: join("<out>", "kiwi.json"),
    },
    {
      place: "a path under the root",
      named: join(places.root, "src", "kiwi.ts"),
      cut: join("src", "kiwi.ts"),
    },
    { place: "the bare root", named: places.root, cut: "." },
  ])("cuts $place out of the error a process wrote", ({ named, cut }) => {
    const error = processErrorOf({ error: `banana ${named}` }, { status: 1, signal: null }, places);

    expect(error).toBe(`banana ${cut}`);
  });
});

describe("setAsideUnaccepted", () => {
  it("throws naming the file and the line that is not JSON", () => {
    const dir = temporaryDir(DIR_PREFIX);
    writeFileSync(join(dir, "banana.jsonl"), '{"round":1}\n{"round":\n');

    const error = errorOf(() => {
      setAsideUnaccepted(dir);
    });

    expect(error.message).toMatch(wordsInOrder("banana.jsonl", "line 2"));
  });

  it("moves an unmarked round's lines to rejected/, removing the file it empties", () => {
    const dir = temporaryDir(DIR_PREFIX);
    writeFileSync(join(dir, "banana.jsonl"), '{"round":1}\n');

    setAsideUnaccepted(dir);

    expect({
      kept: existsSync(join(dir, "banana.jsonl")),
      rejected: jsonLinesOf(join(dir, "rejected", "banana.jsonl")),
    }).toStrictEqual({ kept: false, rejected: [{ round: 1 }] });
  });

  it("keeps a marked round's lines in a file that also held an unmarked round's", () => {
    const dir = temporaryDir(DIR_PREFIX);
    writeFileSync(join(dir, "banana.jsonl"), '{"round":1}\n{"round":2}\n');
    markRound(dir, 1, 1);

    setAsideUnaccepted(dir);

    expect({
      kept: jsonLinesOf(join(dir, "banana.jsonl")),
      rejected: jsonLinesOf(join(dir, "rejected", "banana.jsonl")),
    }).toStrictEqual({ kept: [{ round: 1 }], rejected: [{ round: 2 }] });
  });

  it("leaves a directory that does not exist uncreated", () => {
    const dir = join(temporaryDir(DIR_PREFIX), "banana");

    setAsideUnaccepted(dir);

    expect(existsSync(dir)).toBe(false);
  });
});

describe("keepRound", () => {
  /** Runs round 1's processes `apple` and `banana` into `dir`, each exiting with `status`, keeping each one's name and exit status. */
  async function keepFruit(dir: string, status: number): Promise<void> {
    await keepRound(
      { dir, round: 1, processes: [{ name: "apple" }, { name: "banana" }] },
      {
        root: dir,
        runProcess: () => ({ status, signal: null }),
        lineOf: ({ name }, end) => ({ round: 1, name, status: end.status }),
        fileOf: () => "fruit.jsonl",
      },
    );
  }

  it("runs every later process after one exits 1, keeping a line for each", async () => {
    const dir = temporaryDir(DIR_PREFIX);

    await keepFruit(dir, 1);

    expect(jsonLinesOf(join(dir, "fruit.jsonl"))).toStrictEqual([
      { round: 1, name: "apple", status: 1 },
      { round: 1, name: "banana", status: 1 },
    ]);
  });

  it("moves the lines an unaccepted try left to rejected/ before it runs", async () => {
    const dir = temporaryDir(DIR_PREFIX);
    writeFileSync(join(dir, "fruit.jsonl"), '{"round":1,"name":"kiwi"}\n');

    await keepFruit(dir, 0);

    expect({
      kept: jsonLinesOf(join(dir, "fruit.jsonl")),
      rejected: jsonLinesOf(join(dir, "rejected", "fruit.jsonl")),
    }).toStrictEqual({
      kept: [
        { round: 1, name: "apple", status: 0 },
        { round: 1, name: "banana", status: 0 },
      ],
      rejected: [{ round: 1, name: "kiwi" }],
    });
  });
});

/** A script under a fresh directory that exits 0. */
function exitingScript(): string {
  const script = join(temporaryDir(DIR_PREFIX), "exits.mjs");
  writeFileSync(script, "process.exit(0);\n");
  return script;
}

/** A runtime lookup that finds the runtime at `executable` on its first call and throws on any later one. */
function lookupOnce(executable: string): FindRuntime {
  let looked = false;
  return async (runtime) => {
    if (looked) throw new Error("looked up twice");
    looked = true;
    return { runtime: entryRuntime(runtime), executable, version: "1.0.0" };
  };
}

describe("childRunner", { timeout: SPAWN_TIMEOUT_MS }, () => {
  it("runs a node child on the executable the lookup finds, not on the current process's", async () => {
    const missing = join(temporaryDir(DIR_PREFIX), "kiwi");
    const run = childRunner(lookupOnce(missing));

    const end = run("node", [exitingScript()], "banana");

    await expect(end).rejects.toThrow(/banana/u);
  });

  it("runs a second child on the first child's lookup, looking the runtime up once", async () => {
    const run = childRunner(lookupOnce(process.execPath));
    const script = exitingScript();
    await run("node", [script], "apple");

    const end = await run("node", [script], "banana");

    expect(end).toStrictEqual({ status: 0, signal: null });
  });
});
