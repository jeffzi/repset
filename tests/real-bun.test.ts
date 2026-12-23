import { describe, expect, it } from "vitest";

import { findRuntime, type ReturnedValueOutcome } from "../src/children.js";
import {
  isLargeReturned,
  listReturned,
  LOOKUP,
  MEGABYTE_END,
  MEGABYTE_ENDINGS,
  startCheck,
  STREAM_ENDINGS,
  timed,
} from "./child-start.js";
import { failedMatching } from "./fake-children.js";
import { childFixture } from "./fixture-path.js";
import { bunExecutableFound, requiresRealBun, requiresRealBunHere } from "./real-bun.js";
import { KILL_AFTER_MS, SPAWN_TIMEOUT_MS } from "./spawn-limits.js";

/** Unset and `"FALSE"` mean not CI (`"FALSE"` shows the comparison ignores case); `"true"` means CI. */
const CI_VALUES = [
  { ci: undefined, isCi: false },
  { ci: "FALSE", isCi: false },
  { ci: "true", isCi: true },
];

/** Builds a spawn error carrying a Node errno code, as `spawnSync` reports it. */
function spawnError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`spawnSync bun ${code}`), { code });
}

describe("requiresRealBun", () => {
  describe("when Bun is installed and CI is unset", () => {
    it("returns true", () => {
      const required = requiresRealBun(true, undefined);

      expect(required).toBe(true);
    });
  });

  describe("when Bun is missing", () => {
    it.each(CI_VALUES)("with CI=$ci, returns $isCi", ({ ci, isCi }) => {
      const required = requiresRealBun(false, ci);

      expect(required).toBe(isCi);
    });
  });
});

describe("bunExecutableFound", () => {
  describe("when no bun is on PATH", () => {
    it("returns false", () => {
      const result = { error: spawnError("ENOENT") };

      const executable = bunExecutableFound(result);

      expect(executable).toBe(false);
    });
  });

  describe("when the spawn reported no error", () => {
    it("returns true", () => {
      const executable = bunExecutableFound({ error: undefined });

      expect(executable).toBe(true);
    });
  });

  describe("when spawning fails for a reason other than a missing executable", () => {
    it("returns true", () => {
      const result = { error: spawnError("EACCES") };

      const executable = bunExecutableFound(result);

      expect(executable).toBe(true);
    });
  });
});

/** Asks a Bun child for what the case `id` of the child fixture `name` returns. */
async function onBun(id: string, name = "returned.ts"): Promise<ReturnedValueOutcome> {
  return startCheck(await findRuntime("bun", LOOKUP), { file: childFixture(name), id });
}

describe.runIf(requiresRealBunHere())(
  "startReturnedValue on Bun",
  { timeout: SPAWN_TIMEOUT_MS },
  () => {
    it("returns the encoding of what the case returned", async () => {
      const outcome = await onBun("list");

      expect(outcome).toStrictEqual(listReturned());
    });

    it("returns the whole encoding of a value of 12 MB", async () => {
      const outcome = await onBun("large");

      expect(isLargeReturned(outcome)).toBe(true);
    });

    it("fails in phase child for a process that exits before its result", async () => {
      const outcome = await onBun("exit");

      expect(outcome).toStrictEqual(failedMatching("child", expect.stringMatching(/\b3\b/u)));
    });

    it("fails in phase child for an error a timer throws after the body returned", async () => {
      const outcome = await onBun("timer", "uncaught.ts");

      expect(outcome).toStrictEqual(
        failedMatching("child", expect.any(String), expect.stringContaining("melon")),
      );
    });

    it.each(STREAM_ENDINGS)("exits after its result when the case $act", async ({ id }) => {
      const [outcome, elapsed] = await timed(async () => onBun(id, "streams.ts"));

      expect(outcome).toMatchObject({ status: "ok" });
      expect(elapsed).toBeLessThan(KILL_AFTER_MS);
    });

    it.each(MEGABYTE_ENDINGS)("keeps the end of the output when the case $act", async ({ id }) => {
      const outcome = await onBun(id, "streams.ts");

      expect(outcome).toMatchObject({
        status: "ok",
        output: expect.stringContaining(MEGABYTE_END),
      });
    });
  },
);
