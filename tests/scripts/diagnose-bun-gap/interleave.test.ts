import { describe, expect, it } from "vitest";

import { runDiagnosis } from "../../../scripts/diagnose-bun-gap.js";
import type { ChildRun } from "../../../scripts/diagnose-bun-gap.js";
import { errorOf } from "../../helpers/error-of.js";
import { OUT, STARTING_AFFINITY, harness, header, readings } from "./driver-harness.js";

/** Whether each cycle of `body` ran pinned, in cycle order. */
function pinnedCycles(records: readonly Record<string, unknown>[], body: string): boolean[] {
  return readings(records)
    .filter((reading) => reading["body"] === body && reading["position"] === 0)
    .map(({ pinnedCpu }) => pinnedCpu !== null);
}

/** The sides of each `each` cycle that ran pinned (`pinned` true) or unpinned, by position, in cycle order. */
function sideOrders(records: readonly Record<string, unknown>[], pinned: boolean): unknown[][] {
  const orders = new Map<unknown, unknown[]>();
  for (const reading of readings(records)) {
    if (reading["body"] !== "each" || (reading["pinnedCpu"] !== null) !== pinned) continue;
    const order = orders.get(reading["cycle"]) ?? [];
    order[Number(reading["position"])] = reading["side"];
    orders.set(reading["cycle"], order);
  }
  return [...orders.values()];
}

/** The records of an interleaved run of `cycles` cycles of `sides`, with `extra` arguments. */
function interleavedRun(
  cycles: number,
  sides: string,
  extra: readonly string[] = [],
): Record<string, unknown>[] {
  const { dependencies, records } = harness();
  runDiagnosis(
    ["--cycles", String(cycles), "--sides", sides, "--interleave", ...extra, "--out", OUT],
    dependencies,
  );
  return records();
}

describe("runDiagnosis", () => {
  describe("with --interleave", () => {
    it("runs half the cycles pinned and half unpinned, each cycle alike for both bodies", () => {
      const records = interleavedRun(8, "repset", ["--seed", "1"]);

      const each = pinnedCycles(records, "each");
      expect(pinnedCycles(records, "inlined")).toStrictEqual(each);
      expect(each.filter(Boolean)).toHaveLength(4);
    });

    it("draws a different order from a different seed", () => {
      const first = interleavedRun(32, "repset", ["--seed", "1"]);
      const second = interleavedRun(32, "repset", ["--seed", "2"]);

      expect(pinnedCycles(first, "each")).not.toStrictEqual(pinnedCycles(second, "each"));
    });

    it("without --seed, records the seed it draws and orders the cycles by it", () => {
      const drawn = interleavedRun(32, "repset");
      const given = interleavedRun(32, "repset", ["--seed", "77"]);

      expect(header(drawn)?.["seed"]).toBe(77);
      expect(pinnedCycles(drawn, "each")).toStrictEqual(pinnedCycles(given, "each"));
    });

    it("records that the run interleaved, and its --seed, in the header", () => {
      const records = interleavedRun(2, "repset", ["--seed", "5"]);

      expect(header(records)).toMatchObject({ interleaved: true, seed: 5 });
    });

    it("rounds --cycles up to a multiple of twice the number of sides run", () => {
      const records = interleavedRun(7, "repset,baseline,none");

      expect(header(records)?.["cyclesPerBody"]).toBe(12);
    });

    it.each([true, false])(
      "rotates the sides by each cycle's index among the cycles pinned %s",
      (pinned) => {
        const records = interleavedRun(4, "repset,none", ["--seed", "1"]);

        expect(sideOrders(records, pinned)).toStrictEqual([
          ["repset", "none"],
          ["none", "repset"],
        ]);
      },
    );

    it("pins the k-th pinned cycle to CPU (k mod CPU count)", () => {
      const { dependencies, records } = harness({ environment: { cpuCount: 2 } });

      runDiagnosis(
        ["--cycles", "8", "--sides", "repset", "--interleave", "--seed", "1", "--out", OUT],
        dependencies,
      );

      expect(
        readings(records())
          .map(({ pinnedCpu }) => pinnedCpu)
          .filter((cpu) => cpu !== null),
      ).toStrictEqual([0, 0, 1, 1, 0, 0, 1, 1]);
    });

    it("reads the starting affinity once, then sets it back before each unpinned cycle of each body", () => {
      const { dependencies, records, spawned } = harness();

      runDiagnosis(
        ["--cycles", "4", "--sides", "repset", "--interleave", "--seed", "1", "--out", OUT],
        dependencies,
      );

      expect(spawned.filter(({ command }) => command === "taskset")).toStrictEqual(
        [
          ["-cp", "4242"],
          ...readings(records()).map(({ pinnedCpu }) => [
            "-cp",
            pinnedCpu === null ? STARTING_AFFINITY : JSON.stringify(pinnedCpu),
            "4242",
          ]),
        ].map((args) => ({ command: "taskset", args })),
      );
    });

    it.each<{ failure: string; run: ChildRun }>([
      { failure: "fails", run: { status: 1, stdout: "" } },
      { failure: "prints no affinity list", run: { status: 0, stdout: "banana\n" } },
    ])(
      "stops before the first cycle when reading the starting affinity $failure, naming the process",
      ({ run }) => {
        const { dependencies, records } = harness({
          spawn: (command, args) => (command === "taskset" && args.length === 2 ? run : undefined),
        });

        const error = errorOf(() => {
          runDiagnosis(
            ["--cycles", "2", "--sides", "repset", "--interleave", "--out", OUT],
            dependencies,
          );
        });

        expect(error.message).toContain("4242");
        expect(readings(records())).toStrictEqual([]);
      },
    );

    it("stops when taskset cannot start, naming why", () => {
      const { dependencies } = harness({
        spawn: (command) =>
          command === "taskset"
            ? { status: null, stdout: "", error: new Error("spawn taskset ENOENT") }
            : undefined,
      });

      const error = errorOf(() => {
        runDiagnosis(
          ["--cycles", "2", "--sides", "repset", "--interleave", "--out", OUT],
          dependencies,
        );
      });

      expect(error.message).toContain("spawn taskset ENOENT");
    });

    it("stops when setting the starting affinity back fails, naming the CPU list", () => {
      const { dependencies } = harness({
        spawn: (command, args) =>
          command === "taskset" && args[1] === STARTING_AFFINITY
            ? { status: 1, stdout: "" }
            : undefined,
      });

      const error = errorOf(() => {
        runDiagnosis(
          ["--cycles", "2", "--sides", "repset", "--interleave", "--out", OUT],
          dependencies,
        );
      });

      expect(error.message).toContain(STARTING_AFFINITY);
    });

    it("rejects --pin, naming both options", () => {
      const { dependencies } = harness();

      const error = errorOf(() => {
        runDiagnosis(["--interleave", "--pin", "--out", OUT], dependencies);
      });

      expect(error.message).toContain("--interleave");
      expect(error.message).toContain("--pin");
    });
  });

  describe("--seed", () => {
    it("without --interleave is rejected, naming both options", () => {
      const { dependencies } = harness();

      const error = errorOf(() => {
        runDiagnosis(["--seed", "1", "--out", OUT], dependencies);
      });

      expect(error.message).toContain("--seed");
      expect(error.message).toContain("--interleave");
    });

    it.each(["-1", "1.5", "9007199254740992"])("of %s is rejected, naming the value", (seed) => {
      const { dependencies } = harness();

      const error = errorOf(() => {
        runDiagnosis(["--interleave", `--seed=${seed}`, "--out", OUT], dependencies);
      });

      expect(error.message).toContain(seed);
    });
  });
});
