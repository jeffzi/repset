import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  parsedKeptLine,
  runChild,
  setAsideUnaccepted,
} from "../../scripts/design/timing/process-rounds.js";
import { property } from "../../src/utils.js";
import { SPAWN_TIMEOUT_MS } from "../helpers/spawn-limits.js";
import { temporaryDir } from "../helpers/temporary-dir.js";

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
