import { describe, expect, it } from "vitest";

import { runDiagnosis } from "../../../scripts/diagnose-bun-gap.js";
import { errorOf } from "../../helpers/error-of.js";
import { wordsInOrder } from "../../helpers/words-in-order.js";
import { CASE_CPUS, OUT, harness } from "./driver-harness.js";

describe("runDiagnosis", () => {
  describe("CPU records", () => {
    it("points each recording process at its own file, inside a directory it removes after the reading", () => {
      const { dependencies, created, removed } = harness();

      runDiagnosis(
        ["--cycles", "1", "--sides", "repset,child-baseline", "--out", OUT],
        dependencies,
      );

      expect({ created: created.length, removed }).toStrictEqual({ created: 8, removed: created });
    });

    it.each<{ failure: string; text: string | undefined }>([
      { failure: "appends no record", text: undefined },
      {
        failure: "appends two records",
        text: `${JSON.stringify(CASE_CPUS)}\n${JSON.stringify(CASE_CPUS)}\n`,
      },
      { failure: "appends a record that does not parse", text: "{\n" },
      {
        failure: "appends a record whose threadCpus is no list",
        text: `${JSON.stringify({ ...CASE_CPUS, threadCpus: 7 })}\n`,
      },
    ])("stops at a measuring child that $failure, naming the side, body and cycle", ({ text }) => {
      const { dependencies } = harness({
        caseCpus: (run) => (run === 3 ? text : `${JSON.stringify(CASE_CPUS)}\n`),
      });

      const error = errorOf(() => {
        runDiagnosis(
          ["--cycles", "2", "--sides", "repset-child-direct", "--out", OUT],
          dependencies,
        );
      });

      expect(error.message).toMatch(wordsInOrder("repset-child-direct", "inlined", "cycle", 1));
    });
  });
});
