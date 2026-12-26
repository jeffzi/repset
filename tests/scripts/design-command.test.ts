import { describe, expect, it } from "vitest";

import { choiceOption, countOption, runCommand } from "../../scripts/design/contests/command.js";
import { wordsInOrder } from "../words-in-order.js";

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
  it("prints each line the work returns, returning 0", () => {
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

describe("countOption", () => {
  it("throws naming the option, the least count and the value when the value is under it", () => {
    const reading = (): number => countOption("--kiwi", "2", 3);

    expect(reading).toThrow(wordsInOrder("kiwi", 3, 2));
  });
});

describe("choiceOption", () => {
  it.each([
    { problem: "is none of the names", text: "banana", named: "banana" },
    { problem: "is absent", text: undefined, named: "none" },
  ])(
    "throws naming the option, the names and $named when the value $problem",
    ({ text, named }) => {
      const reading = (): string => choiceOption("--kiwi", text, ["apple", "fig"]);

      expect(reading).toThrow(wordsInOrder("kiwi", "apple", "fig", named));
    },
  );
});
