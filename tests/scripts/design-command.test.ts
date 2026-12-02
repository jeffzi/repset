import { describe, expect, it } from "vitest";

import { countFrom, runCommand } from "../../scripts/design/contests/command.js";

/** Runs a `banana` command doing `work` on `args`, which it rejects unless empty, recording its output. */
function bananaRun(work: () => readonly string[], args: readonly string[] = []) {
  const lines: string[] = [];
  const errors: string[] = [];
  const status = runCommand(
    {
      name: "banana",
      usage: "usage: banana",
      parse: (given) => {
        if (given.length > 0) throw new Error(`unknown ${given.join(" ")}`);
        return {};
      },
      work,
    },
    args,
    { line: (text) => lines.push(text), error: (text) => errors.push(text) },
  );
  return { status, lines, errors };
}

describe("runCommand", () => {
  it("prints each line the work returns and returns 0", () => {
    const run = bananaRun(() => ["kiwi", "apple"]);

    expect(run).toStrictEqual({ status: 0, lines: ["kiwi", "apple"], errors: [] });
  });

  it("returns 2 naming the command, then the usage, when the arguments are not valid", () => {
    const run = bananaRun(() => ["kiwi"], ["--fig"]);

    expect(run).toStrictEqual({
      status: 2,
      lines: [],
      errors: ["banana: unknown --fig\nusage: banana"],
    });
  });

  it("returns 2 naming the command when the work throws", () => {
    const run = bananaRun(() => {
      throw new Error("no kiwi");
    });

    expect(run).toStrictEqual({ status: 2, lines: [], errors: ["banana: no kiwi"] });
  });

  it("prints an error that already names the command as it is", () => {
    const run = bananaRun(() => {
      throw new Error("banana: no kiwi");
    });

    expect(run.errors).toStrictEqual(["banana: no kiwi"]);
  });
});

describe("countFrom", () => {
  it.each([
    { text: "1", least: undefined, expected: 1 },
    { text: "0", least: undefined, expected: undefined },
    { text: "0", least: 0, expected: 0 },
  ])("reads $text at a least count of $least as $expected", ({ text, least, expected }) => {
    const count = countFrom(text, least);

    expect(count).toBe(expected);
  });
});
