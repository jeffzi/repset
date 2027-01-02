import type { SpawnSyncReturns } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { requiresRealBunHere } from "../real-bun.js";
import { runToEnd } from "../run-to-end.js";
import { temporaryDir } from "../temporary-dir.js";

const MEASURE_PATH = fileURLToPath(new URL("../../src/measure/measure.ts", import.meta.url));
const STEPPED_CLOCK_PATH = fileURLToPath(new URL("stepped-clock.ts", import.meta.url));

/** Bun starting, then a few real-clock measurements of about 1.25 s each, on a slow CI runner. */
const BUN_TIMEOUT_MS = 60_000;

/** The generated case's own timeout, under {@link BUN_TIMEOUT_MS} so Bun reports a slow case before the spawn is killed. */
const BUN_CASE_TIMEOUT_MS = 50_000;

/** A cheap shared-state benchmark well above the empty body's cost, as script source. */
const SCRIPT_BENCH = `
const values = Array.from({ length: 64 }, (_, index) => index);
let sink = 0;
const setup = () => ({ values });
const fn = (world) => { for (const value of world.values) sink += value; };
`;

/**
 * Runs `bun` with `args` to completion, killing it at {@link BUN_TIMEOUT_MS}.
 *
 * @param args - The arguments to `bun`.
 * @param cwd - The directory Bun starts in.
 * @returns How Bun exited and what it printed.
 * @throws The spawn's own error, as when Bun cannot start or ran past its timeout.
 */
function runBun(args: readonly string[], cwd = process.cwd()): SpawnSyncReturns<string> {
  return runToEnd("bun", args, { cwd, timeout: BUN_TIMEOUT_MS });
}

/**
 * Runs `body` as one `bun test` case with `measure` imported, the benchmark of
 * {@link SCRIPT_BENCH} defined, a stub `gc`, a `loadFailure` object for a factory to throw, and
 * `bun:jsc` mocked by `bunJsc`.
 *
 * @param body - Statements of the async test case; one prints `REPORT ` followed by JSON.
 * @param bunJsc - The source of the factory `bun:jsc` is mocked with.
 * @returns The JSON the test printed after `REPORT `, or `null` when it printed none.
 * @throws Error from the filesystem when the temporary directory or test file cannot be written.
 * @throws SyntaxError when the printed report is not valid JSON.
 * @throws The spawn's own error, as when Bun cannot start or ran past {@link BUN_TIMEOUT_MS}.
 */
function bunTestWithJscMock(body: string, bunJsc: string): unknown {
  const dir = temporaryDir("repset-bun-");
  const file = join(dir, "jsc-mock.test.ts");
  writeFileSync(
    file,
    `
import { mock, test } from "bun:test";
const loadFailure = { name: "durian" };
mock.module("bun:jsc", ${bunJsc});
globalThis.gc = () => {};
test("jsc mock", async () => {
  const { measure } = await import(${JSON.stringify(MEASURE_PATH)});
  ${SCRIPT_BENCH}
${body}
}, ${BUN_CASE_TIMEOUT_MS});
`,
  );

  const child = runBun(["test", file], dir);

  const report = /REPORT (.*)/.exec(`${child.stdout}\n${child.stderr}`)?.[1];
  return JSON.parse(report ?? "null");
}

describe.runIf(requiresRealBunHere())("measure under real Bun", () => {
  it(
    "measures a shared-state benchmark on the real clock without failing",
    () => {
      const script = `
const { measure } = await import(${JSON.stringify(MEASURE_PATH)});
${SCRIPT_BENCH}
await measure({ kind: "sharedState", setup, fn });
`;

      const child = runBun(["--expose-gc", "-e", script]);

      // oxlint-disable-next-line vitest/valid-expect -- Vitest takes a failure message as expect's second argument
      expect(child.status, child.stderr).toBe(0);
    },
    BUN_TIMEOUT_MS,
  );

  it(
    "rejects in phase child with the loader's value as cause when bun:jsc cannot be loaded",
    () => {
      const report = bunTestWithJscMock(
        `
  const error = await measure({ kind: "sharedState", setup, fn }).then(() => null, (e) => e);
  console.log("REPORT " + JSON.stringify({
    phase: error?.phase,
    cause: error?.cause === loadFailure,
  }));
`,
        "() => { throw loadFailure; }",
      );

      expect(report).toStrictEqual({ phase: "child", cause: true });
    },
    BUN_TIMEOUT_MS,
  );

  it(
    "fails a shared-state run at a calibrated count in phase optimized-away on readings whose ratio of medians passes on Node",
    () => {
      const script = `
const { measure } = await import(${JSON.stringify(MEASURE_PATH)});
const { skewedBench, SKEWED_SHARED_STATE_BODY, SKEWED_SHARED_STATE_READ } = await import(${JSON.stringify(STEPPED_CLOCK_PATH)});
const { benchmark, now } = skewedBench("sharedState", SKEWED_SHARED_STATE_BODY, SKEWED_SHARED_STATE_READ);
const error = await measure(benchmark, { now }).then(() => null, (e) => e);
console.log(JSON.stringify({ phase: error?.phase }));
`;

      const child = runBun(["--expose-gc", "-e", script]);

      // oxlint-disable-next-line vitest/valid-expect -- Vitest takes a failure message as expect's second argument
      expect(child.status, child.stderr).toBe(0);
      expect(JSON.parse(child.stdout)).toStrictEqual({ phase: "optimized-away" });
    },
    BUN_TIMEOUT_MS,
  );

  it(
    "passes a one-call shared-state run whose ratio of medians reaches 1.42 while its ratio of means is under it",
    () => {
      const script = `
const { measure } = await import(${JSON.stringify(MEASURE_PATH)});
const { skewedBench, SKEWED_SHARED_STATE_BODY, SKEWED_SHARED_STATE_READ } = await import(${JSON.stringify(STEPPED_CLOCK_PATH)});
const { benchmark, now } = skewedBench("sharedState", SKEWED_SHARED_STATE_BODY, SKEWED_SHARED_STATE_READ);
const result = await measure(benchmark, { now, callsPerSample: 1 });
console.log(JSON.stringify(result.checks));
`;

      const child = runBun(["--expose-gc", "-e", script]);

      // oxlint-disable-next-line vitest/valid-expect -- Vitest takes a failure message as expect's second argument
      expect(child.status, child.stderr).toBe(0);
      expect(JSON.parse(child.stdout)).toStrictEqual({ ratioToEmptyBody: 1.7 });
    },
    BUN_TIMEOUT_MS,
  );
});
