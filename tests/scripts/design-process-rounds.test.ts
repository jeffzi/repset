import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  checkRounds,
  distinctListOf,
  keptLinesIn,
  parsedKeptLine,
  runChild,
  spawnedChild,
  runtimesOf,
  setAsideUnaccepted,
} from "../../scripts/design/timing/process-rounds.js";
import { property } from "../../src/utils.js";
import { errorOf } from "../error-of.js";
import { SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { temporaryDir } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

const DIR_PREFIX = "design-process-rounds-";

/** Reads the line's `name` as its identity, `undefined` when it holds no string `name`. */
function nameOf(value: unknown): { name: string } | undefined {
  const name = property(value, "name");
  return typeof name === "string" ? { name } : undefined;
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

      const error = errorOf(() => keptLinesIn(dir, /\.jsonl$/u, () => ({}), "kept"));

      expect(error.message).toContain(dir);
    });
  });
});

describe("distinctListOf", () => {
  describe("when an entry repeats", () => {
    it("throws naming the option", () => {
      expect(() => distinctListOf("kiwi", "a,a", /^[a-z]$/u, "letters")).toThrow(
        wordsInOrder("kiwi"),
      );
    });
  });
});

describe("checkRounds", () => {
  it("accepts no --rounds", () => {
    expect(() => {
      checkRounds(undefined);
    }).not.toThrow();
  });
});

describe("setAsideUnaccepted", () => {
  it("leaves a directory that does not exist uncreated", () => {
    const dir = join(temporaryDir(DIR_PREFIX), "banana");

    setAsideUnaccepted(dir);

    expect(existsSync(dir)).toBe(false);
  });
});

describe("runChild", () => {
  it("runs a bun child on the bun executable", { timeout: SPAWN_TIMEOUT_MS }, async () => {
    const script = join(temporaryDir(DIR_PREFIX), "runtime.mjs");
    writeFileSync(script, 'process.exit(typeof Bun === "undefined" ? 1 : 0);\n');

    const end = await runChild("bun", [script], "banana");

    expect(end).toStrictEqual({ status: 0, signal: null });
  });
});

describe("spawnedChild", () => {
  it("rejects naming the process and the spawn error when the program cannot start", async () => {
    const run = spawnedChild(join(temporaryDir(DIR_PREFIX), "kiwi"), [], "banana");

    await expect(run).rejects.toThrow(wordsInOrder("banana", "kiwi", "ENOENT"));
  });
});
