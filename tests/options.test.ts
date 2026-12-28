import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { DEFAULT_MIN_SAMPLES, DEFAULT_MIN_TIME } from "../src/measure/measure.js";
import {
  ConfigError,
  DEFAULT_INCLUDE,
  DEFAULT_MEASURE,
  DEFAULT_RUNTIMES,
  DEFAULT_TIMEOUT,
  resolveOptions,
  type OptionsInput,
} from "../src/options.js";
import {
  CHROMIUM_ENTRIES,
  chromiumAt,
  NEWEST_MILESTONE,
  OLDEST_MILESTONE,
} from "./chromium-versions.js";
import { expectConfigError, namesWholeNumber } from "./config-error.js";
import { configFixture, fixturePath, ROOT } from "./fixture-path.js";
import { runToEnd } from "./run-to-end.js";
import { SPAWN_TIMEOUT_MS } from "./spawn-limits.js";
import { temporaryProject } from "./temporary-dir.js";

const FIXTURES = fixturePath("config");

const OPTIONS_MODULE = new URL("../src/options.ts", import.meta.url).href;

/** The `minSampleCount` that `config` resolves to in a spawned Node process, through Node's own loader. */
function minSampleCountInNode(config: string): string {
  const script = [
    `const { resolveOptions } = await import(${JSON.stringify(OPTIONS_MODULE)});`,
    `const resolved = await resolveOptions({ cwd: ${JSON.stringify(FIXTURES)}, config: ${JSON.stringify(config)} });`,
    "process.stdout.write(String(resolved.minSampleCount));",
  ].join("\n");
  const run = runToEnd(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd: ROOT,
    timeout: SPAWN_TIMEOUT_MS,
  });
  if (run.status !== 0) throw new Error(`resolving ${config} exited ${run.status}: ${run.stderr}`);
  return run.stdout;
}

/** Resolves `options` from the fixture directory, which holds no `repset.config.*` file. */
async function resolveHere(options: Partial<OptionsInput> = {}): ReturnType<typeof resolveOptions> {
  return resolveOptions({ cwd: FIXTURES, ...options });
}

/** A fresh working directory whose `repset.config.mjs` gives `runtimes`, removed when the test ends. */
function configGivingRuntimes(runtimes: readonly string[]): string {
  return temporaryProject("repset-config-", {
    "repset.config.mjs": `export default { runtimes: ${JSON.stringify(runtimes)} };\n`,
  });
}

/** What a resolution with nothing given yields. */
const DEFAULTS = {
  include: DEFAULT_INCLUDE,
  includeBase: FIXTURES,
  runtimes: DEFAULT_RUNTIMES,
  minTime: DEFAULT_MIN_TIME,
  minSampleCount: DEFAULT_MIN_SAMPLES,
  contestRepetitionCount: undefined,
  debug: false,
  rawSamples: false,
  timeout: DEFAULT_TIMEOUT,
  nodeImport: undefined,
  filter: undefined,
  measure: DEFAULT_MEASURE,
};

describe("resolveOptions", () => {
  describe("when no config is named", () => {
    it("gives the defaults when the working directory holds no config file", async () => {
      const resolved = await resolveHere();

      expect(resolved).toStrictEqual(DEFAULTS);
    });

    it("reads the one config file the working directory holds", async () => {
      const resolved = await resolveOptions({ cwd: configFixture("found") });

      expect(resolved.minSampleCount).toBe(3);
    });

    it("rejects a working directory that holds several config files, naming them", async () => {
      const result = resolveOptions({ cwd: configFixture("several") });

      await expectConfigError(result, ["repset.config.ts", "repset.config.mts"]);
    });
  });

  describe("when a config is named", () => {
    it("rejects a path that holds no file, naming it", async () => {
      const result = resolveHere({ config: "missing.ts" });

      await expectConfigError(result, ["missing.ts"]);
    });

    it("reads a file whose path a raw import would misread", { timeout: SPAWN_TIMEOUT_MS }, () => {
      const minSampleCount = minSampleCountInNode("hash#name.ts");

      expect(minSampleCount).toBe("6");
    });

    it("rejects a config path the file system cannot stat", async () => {
      const result = resolveHere({ config: "apple\0.ts" });

      await expect(result).rejects.toBeInstanceOf(ConfigError);
      await expect(result).rejects.toMatchObject({ cause: { code: "ERR_INVALID_ARG_VALUE" } });
    });
  });

  describe("when the config file throws as it is read", () => {
    it("rejects a top-level throw, naming the file and carrying its message", async () => {
      const result = resolveHere({ config: "top-level-throw.ts" });

      await expectConfigError(result, ["top-level-throw.ts", "banana"]);
    });

    it("rejects a default export whose getter throws, naming the file and carrying its message", async () => {
      const result = resolveHere({ config: "getter-throws.ts" });

      await expectConfigError(result, ["getter-throws.ts", "pear"]);
    });
  });

  describe("when a signal that has not fired is given", () => {
    it("rejects a config file that throws, naming the file and carrying its message", async () => {
      const { signal } = new AbortController();

      const result = resolveOptions({ cwd: FIXTURES, config: "top-level-throw.ts" }, signal);

      await expectConfigError(result, ["top-level-throw.ts", "banana"]);
    });
  });

  describe("when the signal fired before the config file loads", () => {
    it("rejects with the signal's reason", async () => {
      const reason = new Error("banana");

      const resolving = resolveOptions({ cwd: configFixture("found") }, AbortSignal.abort(reason));

      await expect(resolving).rejects.toBe(reason);
    });
  });

  describe("when the default export is not a plain object", () => {
    it.each([{ name: "no-default.ts" }, { name: "default-promise.ts" }])(
      "rejects $name, naming the file",
      async ({ name }) => {
        const result = resolveHere({ config: name });

        await expectConfigError(result, [name]);
      },
    );
  });

  describe("when the config file holds a key that is not an option", () => {
    it("rejects the key, naming it", async () => {
      const result = resolveHere({ config: "unknown-key.ts" });

      await expectConfigError(result, ["banana"]);
    });

    it("treats the key as absent when it holds undefined", async () => {
      const resolved = await resolveHere({ config: "unknown-undefined.ts" });

      expect(resolved).toStrictEqual(DEFAULTS);
    });
  });

  describe("when the config file gives a bad value", () => {
    it.each([
      { name: "include-string.ts", option: "include", shown: "*.bench.ts" },
      { name: "include-number.ts", option: "include", shown: "7" },
      { name: "runtime-unknown.ts", option: "runtimes", shown: "deno" },
      { name: "node-import-number.ts", option: "nodeImport", shown: "5" },
      { name: "debug-string.ts", option: "debug", shown: "yes" },
      { name: "raw-samples-string.ts", option: "rawSamples", shown: "yes" },
      { name: "measure-string.ts", option: "measure", shown: "banana" },
    ])("rejects $name, naming $option and the value", async ({ name, option, shown }) => {
      const result = resolveHere({ config: name });

      await expectConfigError(result, [option, shown]);
    });
  });

  describe("when the caller gives a bad value", () => {
    it("rejects an empty measure list, naming the option", async () => {
      const result = resolveHere({ measure: [] });

      await expectConfigError(result, ["measure"]);
    });

    it.each<{ options: Partial<OptionsInput>; option: string; shown: string }>([
      { options: { runtimes: ["node", "bun", "node"] }, option: "runtimes", shown: "node" },
      { options: { minTime: -1 }, option: "minTime", shown: "-1" },
      { options: { minTime: Number.NaN }, option: "minTime", shown: "NaN" },
      { options: { minSampleCount: 1.5 }, option: "minSampleCount", shown: "1.5" },
      {
        options: { contestRepetitionCount: 0 },
        option: "contestRepetitionCount",
        shown: "0",
      },
      { options: { timeout: 0 }, option: "timeout", shown: "0" },
      { options: { timeout: 2.5 }, option: "timeout", shown: "2.5" },
      { options: { timeout: 2_147_483_648 }, option: "timeout", shown: "2147483648" },
      { options: { filter: "(" }, option: "filter", shown: '"("' },
    ])(
      "rejects $option $shown, naming the option and the value",
      async ({ options, option, shown }) => {
        const result = resolveHere(options);

        await expectConfigError(result, [option, shown]);
      },
    );
  });

  describe("when Chromium milestones are given", () => {
    it("keeps each milestone and plain chromium the caller gives, in the order given", async () => {
      const resolved = await resolveHere({ runtimes: CHROMIUM_ENTRIES });

      expect(resolved.runtimes).toStrictEqual(CHROMIUM_ENTRIES);
    });

    it.each([
      { why: "older than the oldest", milestone: OLDEST_MILESTONE - 1 },
      { why: "newer than the newest", milestone: NEWEST_MILESTONE + 1 },
    ])(
      "rejects a milestone $why supported, naming it, the oldest and the newest",
      async ({ milestone }) => {
        const entry = chromiumAt(milestone);

        const result = resolveOptions({ cwd: configGivingRuntimes([entry]) });

        await expectConfigError(result, [
          entry,
          namesWholeNumber(OLDEST_MILESTONE),
          namesWholeNumber(NEWEST_MILESTONE),
        ]);
      },
    );

    it.each([
      {
        why: "a version that is not a whole number",
        entry: `chromium@${String(OLDEST_MILESTONE)}.0`,
        form: namesWholeNumber(NEWEST_MILESTONE),
      },
      {
        why: "a version with a leading zero",
        entry: `chromium@0${String(OLDEST_MILESTONE)}`,
        form: namesWholeNumber(NEWEST_MILESTONE),
      },
      { why: "a version on node", entry: "node@24", form: '"node"' },
      { why: "a version on webkit", entry: "webkit@27", form: 'write "webkit"' },
    ])(
      "rejects $why, naming the option, the entry and the form to write",
      async ({ entry, form }) => {
        const result = resolveOptions({ cwd: configGivingRuntimes([entry]) });

        await expectConfigError(result, ["runtimes", entry, form]);
      },
    );
  });

  describe("when WebKit is given", () => {
    it.each([
      { why: "alone", runtimes: ["webkit"] },
      { why: "beside others", runtimes: ["chromium", "webkit", "node"] },
    ])("keeps webkit $why, in the order given", async ({ runtimes }) => {
      const resolved = await resolveOptions({ cwd: configGivingRuntimes(runtimes) });

      expect(resolved.runtimes).toStrictEqual(runtimes);
    });
  });

  describe("when the caller gives a boundary value", () => {
    it("accepts a timeout of 1", async () => {
      const resolved = await resolveHere({ timeout: 1 });

      expect(resolved.timeout).toBe(1);
    });
  });

  describe("when an option is given in more than one place", () => {
    it("takes every option the config file gives over the default, a minTime of 0 and the longest timeout among them", async () => {
      const resolved = await resolveHere({ config: "all-options.ts" });

      expect(resolved).toStrictEqual({
        include: ["bench/*.ts"],
        includeBase: FIXTURES,
        runtimes: ["bun", "node"],
        minTime: 0,
        minSampleCount: 1,
        contestRepetitionCount: 1,
        debug: true,
        rawSamples: true,
        timeout: 2_147_483_647,
        nodeImport: { written: "tsx", resolved: "tsx" },
        filter: undefined,
        measure: ["memory", "time"],
      });
    });

    it("takes every option the caller gives over the config file's", async () => {
      const resolved = await resolveHere({
        config: "caller-wins.ts",
        include: ["*.bench.mjs"],
        runtimes: ["node"],
        minTime: 7,
        minSampleCount: 9,
        contestRepetitionCount: 6,
        debug: false,
        rawSamples: false,
        timeout: 200,
        nodeImport: "jiti",
        filter: "^a",
        measure: ["time", "memory"],
      });

      expect(resolved).toStrictEqual({
        include: ["*.bench.mjs"],
        includeBase: FIXTURES,
        runtimes: ["node"],
        minTime: 7,
        minSampleCount: 9,
        contestRepetitionCount: 6,
        debug: false,
        rawSamples: false,
        timeout: 200,
        nodeImport: { written: "jiti", resolved: "jiti" },
        filter: /^a/u,
        measure: ["time", "memory"],
      });
    });
  });

  describe("when a path option is relative", () => {
    it("bases include on the config file's directory", async () => {
      const resolved = await resolveHere({ config: "nested/include.ts" });

      expect(resolved.includeBase).toBe(configFixture("nested"));
    });

    it.each([
      {
        name: "nested/dot-import.ts",
        written: "./loader.mjs",
        resolved: pathToFileURL(configFixture("nested/loader.mjs")).href,
      },
      {
        name: "nested/parent-import.ts",
        written: "../loader.mjs",
        resolved: pathToFileURL(configFixture("loader.mjs")).href,
      },
    ])(
      "resolves the config file's $written to the file URL beside it, keeping it as written",
      async ({ name, written, resolved }) => {
        const options = await resolveHere({ config: name });

        expect(options.nodeImport).toStrictEqual({ written, resolved });
      },
    );

    it("resolves the caller's nodeImport to a file URL in the working directory, not beside the config file, escaping what a URL would misread", async () => {
      const written = "./load#?%er.mjs";

      const resolved = await resolveHere({ config: "nested/include.ts", nodeImport: written });

      expect(resolved.nodeImport).toStrictEqual({
        written,
        resolved: `${pathToFileURL(FIXTURES).href}/load%23%3F%25er.mjs`,
      });
    });
  });

  describe("when nodeImport is an absolute path", () => {
    const written = join(FIXTURES, "hash#hooks.mjs");

    it("turns the caller's path into its file URL, keeping it as written", async () => {
      const resolved = await resolveHere({ nodeImport: written });

      expect(resolved.nodeImport).toStrictEqual({ written, resolved: pathToFileURL(written).href });
    });

    it("turns the config file's path into its file URL, keeping it as written", async () => {
      const cwd = temporaryProject("repset-config-", {
        "repset.config.mjs": `export default { nodeImport: ${JSON.stringify(written)} };\n`,
      });

      const resolved = await resolveOptions({ cwd });

      expect(resolved.nodeImport).toStrictEqual({ written, resolved: pathToFileURL(written).href });
    });
  });
});
