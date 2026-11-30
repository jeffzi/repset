import { describe, expect, it } from "vitest";

import { runGate } from "../../scripts/timing-gate/gate.js";
import type { RunGymrat } from "../../scripts/timing-gate/gate.js";
import { HEAD_CHECKOUT_VAR } from "../../scripts/timing-gate/run.js";
import type { ChildRun } from "../../scripts/timing-gate/run.js";
import { errorOf } from "../helpers/error-of.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

interface MetricVerdict {
  readonly verdict: "improved" | "regressed" | "unstable" | "no-signal";
  readonly change: number | null;
  readonly gating?: boolean;
}

/** A `gymrat compare --format json` document judging one candidate, `head`, on each of `metrics`. */
function compareJson(metrics: Readonly<Record<string, MetricVerdict>>): string {
  return JSON.stringify({
    schema_version: 1,
    metrics: Object.fromEntries(
      Object.entries(metrics).map(([name, { verdict, change, gating = true }]) => [
        name,
        { gating, candidates: [{ label: "head", verdict, delta_pct: change }] },
      ]),
    ),
  });
}

/** A compare that printed its JSON document and exited as `--fail-on regressed` decides from `metrics`. */
function compared(metrics: Readonly<Record<string, MetricVerdict>>): ChildRun {
  const fired = Object.values(metrics).some(
    ({ verdict, gating = true }) => verdict === "regressed" && gating,
  );
  return { status: fired ? 1 : 0, stdout: compareJson(metrics) };
}

interface GymratCall {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/** A gymrat runner that hands back `runs` in turn, recording each call's arguments and environment. */
function gymratRuns(...runs: readonly ChildRun[]): {
  runGymrat: RunGymrat;
  calls: GymratCall[];
} {
  const calls: GymratCall[] = [];
  const runGymrat: RunGymrat = (args, env) => {
    const run = runs[calls.length];
    calls.push({ args, env });
    if (run === undefined) throw new Error(`gymrat ran more than ${String(runs.length)} times`);
    return run;
  };
  return { runGymrat, calls };
}

/** Runs the gate on `main` against `feature`, returning its status, what it printed and gymrat's calls. */
function gateWith(...runs: readonly ChildRun[]): {
  status: 0 | 1;
  printed: string;
  calls: GymratCall[];
} {
  const { runGymrat, calls } = gymratRuns(...runs);
  const printed: string[] = [];
  const status = runGate({
    base: "main",
    head: "feature",
    headCheckout: "/banana/checkout",
    runGymrat,
    print: (text) => {
      printed.push(text);
    },
  });
  return { status, printed: printed.join("\n"), calls };
}

const STEADY = compared({
  "apple#time": { verdict: "no-signal", change: 0.2 },
  "kiwi#time": { verdict: "improved", change: -3.1 },
});

describe("runGate", () => {
  it("runs gymrat's compare of base against head as JSON failing on a regression, with the head checkout in the bench command's variable", () => {
    const { calls } = gateWith(STEADY);

    expect(calls).toStrictEqual([
      {
        args: ["compare", "main", "feature", "--fail-on", "regressed", "--format", "json"],
        env: { [HEAD_CHECKOUT_VAR]: "/banana/checkout" },
      },
    ]);
  });

  describe("when no metric regressed", () => {
    it("returns 0 after one compare", () => {
      const { status, calls } = gateWith(STEADY);

      expect({ status, compares: calls.length }).toStrictEqual({ status: 0, compares: 1 });
    });
  });

  describe("when the first compare has a regressed metric", () => {
    it("returns 1 after a second compare when the same metric regressed in both", () => {
      const { status, calls } = gateWith(
        compared({ "apple#time": { verdict: "regressed", change: 12.5 } }),
        compared({ "apple#time": { verdict: "regressed", change: 8.4 } }),
      );

      expect({ status, compares: calls.length }).toStrictEqual({ status: 1, compares: 2 });
    });

    it("names each metric regressed in both with both runs' changes", () => {
      const { printed } = gateWith(
        compared({
          "apple#time": { verdict: "regressed", change: 12.5 },
          "kiwi#time": { verdict: "regressed", change: 6.1 },
          "plum#time": { verdict: "regressed", change: 4.2 },
        }),
        compared({
          "apple#time": { verdict: "regressed", change: 8.4 },
          "kiwi#time": { verdict: "regressed", change: 5.7 },
          "plum#time": { verdict: "no-signal", change: 0.3 },
        }),
      );

      expect({
        apple: wordsInOrder("apple#time", "12.5", "8.4").test(printed),
        kiwi: wordsInOrder("kiwi#time", "6.1", "5.7").test(printed),
        plum: printed.includes("plum#time"),
      }).toStrictEqual({ apple: true, kiwi: true, plum: false });
    });

    it("names a change with no finite percentage as such", () => {
      const { printed } = gateWith(
        compared({ "apple#time": { verdict: "regressed", change: null } }),
        compared({ "apple#time": { verdict: "regressed", change: 8.4 } }),
      );

      expect(printed).toMatch(wordsInOrder("apple#time", "no finite percentage", "8.4"));
    });

    it.each<{ when: string; second: ChildRun }>([
      {
        when: "the second compare regressed nothing",
        second: compared({ "apple#time": { verdict: "no-signal", change: 0.4 } }),
      },
      {
        when: "the second compare regressed only another metric",
        second: compared({
          "apple#time": { verdict: "no-signal", change: 0.4 },
          "kiwi#time": { verdict: "regressed", change: 7.2 },
        }),
      },
    ])("returns 0 when $when", ({ second }) => {
      const { status } = gateWith(
        compared({
          "apple#time": { verdict: "regressed", change: 12.5 },
          "kiwi#time": { verdict: "no-signal", change: 0.1 },
        }),
        second,
      );

      expect(status).toBe(0);
    });

    it("returns 0 when the only metric regressed in both does not gate", () => {
      const { status } = gateWith(
        compared({
          "apple#time": { verdict: "regressed", change: 12.5 },
          "kiwi#memory": { verdict: "regressed", change: 9.9, gating: false },
        }),
        compared({
          "apple#time": { verdict: "no-signal", change: 0.4 },
          "kiwi#memory": { verdict: "regressed", change: 9.8, gating: false },
        }),
      );

      expect(status).toBe(0);
    });
  });

  describe("when gymrat itself fails", () => {
    const regressed = compared({ "apple#time": { verdict: "regressed", change: 12.5 } });

    it.each<{ when: string; runs: readonly ChildRun[]; named: readonly string[] }>([
      {
        when: "the first compare exits 2",
        runs: [{ status: 2, stdout: "" }],
        named: ["first", "2"],
      },
      {
        when: "the first compare exits 1 without a JSON document",
        runs: [{ status: 1, stdout: "" }],
        named: ["first", "1"],
      },
      {
        when: "the second compare exits 2",
        runs: [regressed, { status: 2, stdout: "" }],
        named: ["second", "2"],
      },
      {
        when: "a compare is killed by a signal",
        runs: [{ status: null, signal: "SIGKILL", stdout: "" }],
        named: ["first", "SIGKILL"],
      },
    ])("throws naming the compare and how it ended when $when", ({ runs, named }) => {
      const error = errorOf(() => gateWith(...runs));

      expect(error.message).toMatch(wordsInOrder(...named));
    });
  });
});
