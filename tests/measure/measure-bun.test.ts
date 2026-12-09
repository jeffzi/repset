import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { requiresRealBunHere } from "../helpers/real-bun.js";
import { temporaryDir } from "../helpers/temporary-dir.js";
import { STEP_MS } from "./fixtures.js";

const MEASURE_PATH = fileURLToPath(new URL("../../src/measure/measure.ts", import.meta.url));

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
 * @param cwd - The directory Bun starts in, this process's own when omitted.
 * @returns How Bun exited and what it printed.
 * @throws The spawn's own error, as when Bun cannot start or ran past its timeout.
 */
function runBun(args: readonly string[], cwd?: string): SpawnSyncReturns<string> {
  const child = spawnSync("bun", args, {
    ...(cwd === undefined ? {} : { cwd }),
    encoding: "utf8",
    timeout: BUN_TIMEOUT_MS,
  });
  if (child.error !== undefined) throw child.error;
  return child;
}

interface BunTestRun {
  readonly status: number | null;
  /** The JSON the test printed after `REPORT `, or `null` when it printed none. */
  readonly report: unknown;
}

/**
 * Runs `body` as one `bun test` case with `measure` imported, the benchmark of
 * {@link SCRIPT_BENCH} defined, a stub `gc`, a `loadFailure` object for a factory to throw, and
 * `bun:jsc` mocked by `bunJsc`.
 *
 * @param body - Statements of the async test case; one prints `REPORT ` followed by JSON.
 * @param bunJsc - The source of the factory `bun:jsc` is mocked with.
 * @returns How `bun test` exited and the parsed report.
 * @throws Error from the filesystem when the temporary directory or test file cannot be written.
 * @throws SyntaxError when the printed report is not valid JSON.
 * @throws The spawn's own error, as when Bun cannot start or ran past {@link BUN_TIMEOUT_MS}.
 */
function bunTestWithJscMock(body: string, bunJsc: string): BunTestRun {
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
  return { status: child.status, report: JSON.parse(report ?? "null") };
}

describe.runIf(requiresRealBunHere())("measure under real Bun", () => {
  it(
    "measures a shared-state benchmark with bun:jsc loaded, reporting no gc entries",
    () => {
      const script = `
const { measure } = await import(${JSON.stringify(MEASURE_PATH)});
${SCRIPT_BENCH}
const result = await measure({ kind: "sharedState", setup, fn });
console.log(JSON.stringify({
  observesGc: result.gc !== null,
}));
`;

      const child = runBun(["--expose-gc", "-e", script]);

      // oxlint-disable-next-line vitest/valid-expect -- Vitest takes a failure message as expect's second argument
      expect(child.status, child.stderr).toBe(0);
      expect(JSON.parse(child.stdout)).toStrictEqual({
        observesGc: false,
      });
    },
    BUN_TIMEOUT_MS,
  );

  it(
    "rejects in phase child with the loader's value as cause when bun:jsc cannot be loaded",
    () => {
      const bun = bunTestWithJscMock(
        `
  const error = await measure({ kind: "sharedState", setup, fn }).then(() => null, (e) => e);
  console.log("REPORT " + JSON.stringify({
    phase: error?.phase,
    cause: error?.cause === loadFailure,
  }));
`,
        "() => { throw loadFailure; }",
      );

      expect(bun.status).toBe(0);
      expect(bun.report).toStrictEqual({ phase: "child", cause: true });
    },
    BUN_TIMEOUT_MS,
  );

  it(
    "hands the benchmark's own fn to bun:jsc's noInline",
    () => {
      const bun = bunTestWithJscMock(
        `
  await measure({ kind: "sharedState", setup, fn });
  console.log("REPORT " + JSON.stringify({ noInlinedFn: globalThis.noInlined.includes(fn) }));
`,
        "() => { globalThis.noInlined = []; return { noInline: (f) => { globalThis.noInlined.push(f); } }; }",
      );

      expect(bun.status).toBe(0);
      expect(bun.report).toStrictEqual({ noInlinedFn: true });
    },
    BUN_TIMEOUT_MS,
  );

  // The readings of the Node case that passes on its ratio of medians: the body costs 340
  // resolutions a call; once it has run, a read that follows another moves the clock 200
  // resolutions, 300 more every fifth such read.
  it(
    "fails a shared-state run at a calibrated count whose ratio of means is under 1.42 while its ratio of medians reaches it, naming both means",
    () => {
      const script = `
const { measure } = await import(${JSON.stringify(MEASURE_PATH)});
const step = ${String(STEP_MS)};
let time = 1000;
let reads = 0;
let bodyCalls = 0;
let follows = 0;
const now = () => {
  reads += 1;
  if (reads > 1) {
    if (bodyCalls === 0) time += step;
    else {
      follows += 1;
      time += (200 + (follows % 5 === 0 ? 300 : 0)) * step;
    }
  }
  return time;
};
const advance = (ms) => { reads = 0; time += ms; };
const benchmark = {
  kind: "sharedState",
  setup: () => { advance(0); return 0; },
  fn: () => { bodyCalls += 1; advance(340 * step); },
  teardown: () => { advance(0); },
};
const error = await measure(benchmark, { now }).then(() => null, (e) => e);
console.log(JSON.stringify({ phase: error?.phase, message: String(error?.cause?.message) }));
`;

      const child = runBun(["--expose-gc", "-e", script]);

      // oxlint-disable-next-line vitest/valid-expect -- Vitest takes a failure message as expect's second argument
      expect(child.status, child.stderr).toBe(0);
      expect(JSON.parse(child.stdout)).toStrictEqual({
        phase: "optimized-away",
        message: expect.stringMatching(/42500000[^]*32617187\.5|32617187\.5[^]*42500000/),
      });
    },
    BUN_TIMEOUT_MS,
  );
});
