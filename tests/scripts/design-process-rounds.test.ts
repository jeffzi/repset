import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";

import { describe, expect, it } from "vitest";

import {
  checkRounds,
  childRunner,
  errorOf as processErrorOf,
  inRoundOrder,
  keepRound,
  keptLinesIn,
  parsedKeptLine,
  roundMarkerFile,
  runtimesOf,
  setAsideUnaccepted,
} from "../../scripts/design/timing/process-rounds.js";
import type { findRuntime } from "../../src/children.js";
import { entryRuntime } from "../../src/measure/runtime.js";
import { property } from "../../src/utils.js";
import { errorOf } from "../error-of.js";
import { requiresRealBunHere } from "../real-bun.js";
import { SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { temporaryDir } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

const DIR_PREFIX = "design-process-rounds-";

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

describe("runtimesOf", () => {
  it.each([
    { problem: "an unknown runtime", text: "node,banana" },
    { problem: "a runtime named twice", text: "node,node" },
  ])("throws naming --runtime for $problem", ({ text }) => {
    expect(() => runtimesOf(text)).toThrow(wordsInOrder("runtime"));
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
      writeFileSync(join(dir, roundMarkerFile(1)), "");

      const lines = keptLinesIn(dir, /\.jsonl$/u, roundOf, "kept");

      expect(lines).toStrictEqual([{ round: 1 }]);
    });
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

  it("leaves a directory that does not exist uncreated", () => {
    const dir = join(temporaryDir(DIR_PREFIX), "banana");

    setAsideUnaccepted(dir);

    expect(existsSync(dir)).toBe(false);
  });
});

describe("keepRound", () => {
  describe("when the directory holds lines of a round that was never accepted", () => {
    it("moves them to rejected/ and keeps only the new line", async () => {
      const dir = temporaryDir(DIR_PREFIX);
      const name = "banana.jsonl";
      writeFileSync(join(dir, name), '{"round":1,"try":"old"}\n');

      await keepRound(
        { dir, round: 1, processes: [{}] },
        {
          root: dir,
          runProcess: () => ({ status: 0, signal: null }),
          lineOf: () => ({ round: 1, try: "new" }),
          fileOf: () => name,
        },
      );

      expect({
        rejected: readFileSync(join(dir, "rejected", name), "utf8"),
        kept: readFileSync(join(dir, name), "utf8"),
      }).toStrictEqual({
        rejected: '{"round":1,"try":"old"}\n',
        kept: '{"round":1,"try":"new"}\n',
      });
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
function lookupOnce(executable: string): typeof findRuntime {
  let looked = false;
  return async (entry) => {
    if (looked) throw new Error("looked up twice");
    looked = true;
    return { entry, runtime: entryRuntime(entry), executable, version: "1.0.0" };
  };
}

describe("childRunner", { timeout: SPAWN_TIMEOUT_MS }, () => {
  it.runIf(requiresRealBunHere())("runs a bun child on the bun executable", async () => {
    const script = join(temporaryDir(DIR_PREFIX), "runtime.mjs");
    writeFileSync(script, 'process.exit(typeof Bun === "undefined" ? 1 : 0);\n');

    const end = await childRunner()("bun", [script], "banana");

    expect(end).toStrictEqual({ status: 0, signal: null });
  });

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
