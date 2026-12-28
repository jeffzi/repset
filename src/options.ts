/**
 * Resolves the options a run uses from the caller's options, the config file and the defaults.
 *
 * Every failure is a {@link ConfigError}: the command exits 2 on that class and on nothing else.
 */

import { statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import CHROMIUM_VERSIONS from "./chromium-versions.json" with { type: "json" };
import { DEFAULT_MIN_SAMPLES, DEFAULT_MIN_TIME } from "./measure/measure.js";
import { RUNTIMES, type RuntimeEntry } from "./measure/runtime.js";
import { describe, isCount, isFiniteNumber, property, quotedList, thrownMessage } from "./utils.js";

/** What a run can measure of each case. */
export const MEASURES = ["time", "memory", "retained"] as const;

/** One thing a run can measure of each case. */
export type Measure = (typeof MEASURES)[number];

/** The measures that read heap bytes, each heading its own column, in the order they end a row. */
export const BYTE_MEASURES = ["memory", "retained"] as const satisfies readonly Measure[];

/** One measure that reads heap bytes. */
export type ByteMeasure = (typeof BYTE_MEASURES)[number];

/** The options a config file stores. Each is optional; `undefined` counts as absent. */
export interface Config {
  /** Globs for benchmark files, relative to the config file. `node_modules` is never searched. */
  readonly include?: readonly string[] | undefined;
  /**
   * The runtimes to run on, in this order: `node`, `bun`, `webkit`, `chromium` for the build
   * Playwright pins, or `chromium@<milestone>` for the build repset lists for that Chromium
   * milestone.
   */
  readonly runtimes?: readonly RuntimeEntry[] | undefined;
  /** Timing lasts at least this many milliseconds. */
  readonly minTime?: number | undefined;
  /** Timing takes at least this many samples. */
  readonly minSampleCount?: number | undefined;
  /** How many repetitions each contest runs in; unset leaves the count to the contest's size. */
  readonly contestRepetitionCount?: number | undefined;
  /**
   * Prints each failed case's stack and its child's output to stderr as it fails, and keeps each
   * measurement's `gc` in the report, where it is `null` otherwise; off by default.
   */
  readonly debug?: boolean | undefined;
  /**
   * Lists every sample behind each measurement's statistics in the report, where `rawSamples` is
   * `null` otherwise; off by default.
   */
  readonly rawSamples?: boolean | undefined;
  /** The longest one child may run, in milliseconds; a child that passes it fails its case. */
  readonly timeout?: number | undefined;
  /** A module Node children import first, such as a TypeScript loader. Bun children ignore it. */
  readonly nodeImport?: string | undefined;
  /**
   * What to measure of each case: any of `time`, `memory` and `retained`, each named once.
   * `retained` is the bytes each further call leaves alive.
   */
  readonly measure?: readonly Measure[] | undefined;
}

/**
 * A problem with the setup the person running repset can fix: a config, option or flag that is
 * invalid, a selection that matches no file or case, a runtime that cannot be found or probed, or a
 * report that cannot be written. The command prints its message without a stack and exits 2.
 */
export class ConfigError extends Error {
  override readonly name: string = "ConfigError";
}

/**
 * Builds the `ConfigError` for an operation that threw.
 *
 * @param message - What failed, without the cause.
 * @param error - The thrown value, kept as the error's `cause`.
 * @returns A `ConfigError` reading `<message>: <the thrown value's message>`.
 */
export function failedWith(message: string, error: unknown): ConfigError {
  return new ConfigError(`${message}: ${thrownMessage(error)}`, { cause: error });
}

/** What the caller passes: the options of {@link Config}, plus the ones only a run takes. */
export interface OptionsInput extends Config {
  /** Keeps only the cases whose id this expression, compiled with the `u` flag, matches. */
  readonly filter?: string | undefined;
  /** The config file, relative to `cwd`; `undefined` searches `cwd`. */
  readonly config?: string | undefined;
  /** Where a config file is searched for, and what a relative `config` path resolves against. */
  readonly cwd: string;
}

/** A module Node children import first. */
interface NodeImport {
  /** The value as the config file or the caller wrote it, which the report records. */
  readonly written: string;
  /** The value Node children receive. */
  readonly resolved: string;
}

/** The options a run uses, each one checked and merged. */
export interface ResolvedOptions {
  readonly include: readonly string[];
  /** The directory `include` globs are relative to. */
  readonly includeBase: string;
  /** As the config file or the caller wrote them. */
  readonly runtimes: readonly RuntimeEntry[];
  readonly minTime: number;
  readonly minSampleCount: number;
  /** `undefined` leaves the count of repetitions to each contest's size. */
  readonly contestRepetitionCount?: number | undefined;
  readonly debug: boolean;
  readonly rawSamples: boolean;
  readonly timeout: number;
  readonly nodeImport: NodeImport | undefined;
  readonly filter: RegExp | undefined;
  /** In the order the config file or the caller wrote it. */
  readonly measure: readonly Measure[];
}

// ---------------------------------------------------------------------------
// Config file loading
// ---------------------------------------------------------------------------

type OptionName = keyof Config;

/** The options of {@link Config}, every key present. */
type CheckedConfig = { readonly [K in OptionName]: Config[K] };

/** The config files repset looks for in the directory it starts in, when no option names one. */
export const CONFIG_NAMES: readonly string[] = [
  "repset.config.ts",
  "repset.config.mts",
  "repset.config.js",
  "repset.config.mjs",
];

/** The largest delay a Node timer keeps; a larger one fires after 1 ms. */
export const MAX_TIMEOUT = 2_147_483_647;

/** The patterns that pick the benchmark files when no option sets `include`. */
export const DEFAULT_INCLUDE: readonly string[] = ["**/*.bench.{ts,mts,js,mjs}"];
/** The runtimes a run uses when no option sets `runtimes`. */
export const DEFAULT_RUNTIMES: readonly RuntimeEntry[] = ["node"];

/** The milestones `chromium-versions.json` lists. */
const LISTED_MILESTONES = CHROMIUM_VERSIONS.map(({ milestone }) => milestone);

/** Bounds the `chromium@<milestone>` entries a run accepts: the oldest milestone in `chromium-versions.json`. */
export const OLDEST_CHROMIUM = Math.min(...LISTED_MILESTONES);

/** Bounds the `chromium@<milestone>` entries a run accepts: the newest milestone in `chromium-versions.json`. */
export const NEWEST_CHROMIUM = Math.max(...LISTED_MILESTONES);

/** A milestone as `chromium@<milestone>` writes it: a whole number, with no sign, point or leading 0. */
const MILESTONE = /^[1-9]\d*$/u;
/** How many milliseconds a child may run when no option sets `timeout`. */
export const DEFAULT_TIMEOUT = 600_000;
/** What a run measures when no option sets `measure`. */
export const DEFAULT_MEASURE: readonly Measure[] = ["time"];

/**
 * Whether `path` names a regular file; a missing path or a directory is not an error.
 *
 * @param path - The path to check.
 * @returns `true` for a file, `false` for a missing path or a directory.
 * @throws {@link ConfigError} When the path exists but cannot be read, such as for a permission
 *   error.
 */
export function isFile(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch (error) {
    throw failedWith(`cannot read ${path}`, error);
  }
}

function configPath(options: OptionsInput): string | undefined {
  if (options.config !== undefined) {
    const named = resolve(options.cwd, options.config);
    if (!isFile(named)) throw new ConfigError(`no config file at ${named}`);
    return named;
  }
  const found = CONFIG_NAMES.map((name) => join(options.cwd, name)).filter((path) => isFile(path));
  if (found.length > 1) {
    throw new ConfigError(`found more than one config file: ${found.join(", ")}`);
  }
  return found[0];
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Waits for `loading` until `signal` fires or Node runs out of work, whichever comes first. An
 * import cannot be cancelled, so a load that was given up goes on, and its end is ignored.
 *
 * Node emits `beforeExit` when nothing is left that could settle the load, so a load that is only
 * slow is never given up. Bun keeps waiting on such a load, until `signal` fires.
 *
 * @param loading - The load to wait for.
 * @param signal - The stop signal, or `undefined` when nothing stops the load.
 * @returns What `loading` resolves to.
 * @throws What `loading` rejects with, or the signal's reason when it fires first.
 * @throws {Error} When Node has nothing left to run and `loading` has not settled.
 */
async function loadedOrGivenUp<T>(
  loading: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  const givenUp = Promise.withResolvers<never>();
  const stop = (): void => {
    givenUp.reject(signal?.reason);
  };
  const stall = (): void => {
    givenUp.reject(new Error("a top-level await in it, or in a module it imports, never settles"));
  };
  signal?.addEventListener("abort", stop);
  process.on("beforeExit", stall);
  if (signal?.aborted === true) stop();
  try {
    // Racing subscribes to both promises at once, so neither one's later rejection is unhandled.
    return await Promise.race([givenUp.promise, loading]);
  } finally {
    signal?.removeEventListener("abort", stop);
    process.off("beforeExit", stall);
  }
}

/**
 * Imports the config file and reads the options its default export sets.
 *
 * @param file - The config file, as an absolute path.
 * @param signal - Gives the load up when it fires.
 * @returns The options the file sets, each one known but its value unchecked.
 * @throws {@link ConfigError} When the file fails to import, has not loaded when Node runs out of work,
 *   has no plain-object default export, has a default export whose values cannot be read, or sets
 *   an unknown key.
 * @throws The signal's reason when it fires before the import ends.
 */
async function loadConfig(
  file: string,
  signal: AbortSignal | undefined,
): Promise<Readonly<Record<string, unknown>>> {
  let namespace: unknown;
  try {
    // A file URL, unlike a path, imports a Windows path or a name holding `#` or `?`.
    namespace = await loadedOrGivenUp(import(pathToFileURL(file).href), signal);
  } catch (error) {
    // A stopped load is not a broken config file, so it gets no `ConfigError`.
    signal?.throwIfAborted();
    throw failedWith(`cannot load the config file ${file}`, error);
  }
  const exported = property(namespace, "default");
  if (!isPlainObject(exported)) {
    throw new ConfigError(
      `the config file ${file} must export a plain object as default, got ${describe(exported)}`,
    );
  }
  let entries: [string, unknown][];
  try {
    // Reading every value once here turns a getter that throws into this file's error.
    entries = Object.entries(exported);
  } catch (error) {
    throw failedWith(`cannot read the config file ${file}`, error);
  }
  const known = checkedConfig({});
  for (const [key, value] of entries) {
    if (value !== undefined && !Object.hasOwn(known, key)) {
      throw new ConfigError(`the config file ${file} sets ${key}, which is not an option`);
    }
  }
  return Object.fromEntries(entries);
}

// ---------------------------------------------------------------------------
// Value checks
// ---------------------------------------------------------------------------

function invalid(option: string, rule: string, value: unknown): ConfigError {
  return new ConfigError(`${option} must be ${rule}, got ${describe(value)}`);
}

function checkedInclude(value: unknown): readonly string[] {
  if (!Array.isArray(value)) throw invalid("include", "an array of strings", value);
  const globs: readonly unknown[] = value;
  const index = globs.findIndex((glob) => typeof glob !== "string");
  if (index !== -1) throw invalid("include", "an array of strings", globs[index]);
  return globs.filter((glob) => typeof glob === "string");
}

/**
 * Checks an option that lists at least one `noun`, none twice.
 *
 * @param option - The option, which the errors name.
 * @param noun - What each entry is, which the errors name.
 * @param value - The option's value.
 * @param checkedEntry - Checks one entry, returning it as the list keeps it.
 * @returns The entries, in the order given.
 * @throws {@link ConfigError} When `value` is not an array, is empty, or names an entry twice, and
 *   what `checkedEntry` throws.
 */
function checkedNames<T extends string>(
  option: string,
  noun: string,
  value: unknown,
  checkedEntry: (entry: unknown) => T,
): readonly T[] {
  if (!Array.isArray(value)) throw invalid(option, `an array of ${noun}s`, value);
  const names: readonly unknown[] = value;
  if (names.length === 0) throw new ConfigError(`${option} must name at least one ${noun}, got []`);
  const checked: T[] = [];
  for (const entry of names) {
    const name = checkedEntry(entry);
    if (checked.includes(name)) throw new ConfigError(`${option} names ${describe(name)} twice`);
    checked.push(name);
  }
  return checked;
}

/** What a list of runtime entries may hold, as the errors that refuse one name it. */
export const RUNTIME_ENTRIES = `${quotedList(RUNTIMES, "and")} or "chromium@<milestone>"`;

/**
 * Reads one runtime entry: a runtime's name, or `chromium@<milestone>`.
 *
 * @param option - The option or flag the entry comes from, which the errors name.
 * @param entry - The entry as given.
 * @returns The entry, or `undefined` when it is not a string or names no runtime.
 * @throws {@link ConfigError} When it gives a version to a runtime other than `chromium`, gives
 *   `chromium` a version that is not a whole number, or names a milestone outside the ones repset
 *   lists.
 */
export function runtimeEntry(option: string, entry: unknown): RuntimeEntry | undefined {
  if (typeof entry !== "string") return undefined;
  const runtime = RUNTIMES.find((name) => name === entry);
  if (runtime !== undefined) return runtime;
  const at = entry.indexOf("@");
  if (at === -1) return undefined;
  const named = RUNTIMES.find((name) => name === entry.slice(0, at));
  if (named === undefined) return undefined;
  if (named !== "chromium") {
    throw new ConfigError(
      `${option} gives ${named} a version in ${describe(entry)}, but only chromium takes one: write ${describe(named)}`,
    );
  }
  const written = entry.slice(at + 1);
  if (!MILESTONE.test(written)) {
    throw new ConfigError(
      `${option} must give chromium a milestone as a whole number, such as chromium@${NEWEST_CHROMIUM}, got ${describe(entry)}`,
    );
  }
  const milestone = Number(written);
  if (milestone < OLDEST_CHROMIUM || milestone > NEWEST_CHROMIUM) {
    throw new ConfigError(
      `${option} names ${describe(entry)}, but repset supports Chromium milestones ${OLDEST_CHROMIUM} to ${NEWEST_CHROMIUM}`,
    );
  }
  return `chromium@${milestone}`;
}

function checkedRuntime(entry: unknown): RuntimeEntry {
  const checked = runtimeEntry("runtimes", entry);
  if (checked === undefined) {
    throw invalid("runtimes", `an array of ${RUNTIME_ENTRIES}`, entry);
  }
  return checked;
}

function checkedMinTime(value: unknown): number {
  if (!isFiniteNumber(value) || value < 0) {
    throw invalid("minTime", "a finite number of 0 or more", value);
  }
  return value;
}

function checkedPositiveInteger(option: string, value: unknown): number {
  if (!isCount(value, 1)) {
    throw invalid(option, "an integer of 1 or more", value);
  }
  return value;
}

function checkedTimeout(value: unknown): number {
  if (!isCount(value, 1) || value > MAX_TIMEOUT) {
    throw invalid("timeout", `an integer from 1 to ${MAX_TIMEOUT}`, value);
  }
  return value;
}

function checkedBoolean(option: string, value: unknown): boolean {
  if (typeof value !== "boolean") throw invalid(option, "a boolean", value);
  return value;
}

function checkedString(option: string, value: unknown): string {
  if (typeof value !== "string") throw invalid(option, "a string", value);
  return value;
}

function checkedFilter(value: unknown): RegExp {
  const source = checkedString("filter", value);
  try {
    return new RegExp(source, "u");
  } catch (error) {
    throw failedWith(`filter must be a regular expression, got ${describe(source)}`, error);
  }
}

function given<T>(value: unknown, check: (value: unknown) => T): T | undefined {
  return value === undefined ? undefined : check(value);
}

/**
 * Checks each option `values` holds.
 *
 * @param values - The options as the config file or the caller gave them.
 * @returns Every option, `undefined` for one that `values` does not hold. Its keys are the names a
 *   config file may set, so an option left out here fails to compile and is refused as unknown.
 * @throws {@link ConfigError} When an option is invalid.
 */
function checkedConfig(values: Readonly<Partial<Record<OptionName, unknown>>>): CheckedConfig {
  return {
    include: given(values.include, checkedInclude),
    runtimes: given(values.runtimes, (value) =>
      checkedNames("runtimes", "runtime", value, checkedRuntime),
    ),
    minTime: given(values.minTime, checkedMinTime),
    minSampleCount: given(values.minSampleCount, (value) =>
      checkedPositiveInteger("minSampleCount", value),
    ),
    contestRepetitionCount: given(values.contestRepetitionCount, (value) =>
      checkedPositiveInteger("contestRepetitionCount", value),
    ),
    debug: given(values.debug, (value) => checkedBoolean("debug", value)),
    rawSamples: given(values.rawSamples, (value) => checkedBoolean("rawSamples", value)),
    timeout: given(values.timeout, checkedTimeout),
    nodeImport: given(values.nodeImport, (value) => checkedString("nodeImport", value)),
    measure: given(values.measure, (value) =>
      checkedNames("measure", "measure", value, (entry) => {
        const name = MEASURES.find((known) => known === entry);
        if (name === undefined) {
          throw invalid("measure", `an array of ${quotedList(MEASURES, "and")}`, entry);
        }
        return name;
      }),
    ),
  };
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/**
 * Turns a path into what Node's `--import` accepts. Node parses that argument as a URL, so a bare path
 * breaks on `#`, `?` or `%`, and on a Windows drive letter.
 *
 * @param value - The module, as written.
 * @param base - The directory a relative path is resolved against.
 * @returns The file URL of a value that starts with `./` or `../` or is absolute; any other value
 *   unchanged.
 */
function importSpecifier(value: string, base: string): string {
  const isPath = value.startsWith("./") || value.startsWith("../") || isAbsolute(value);
  return isPath ? pathToFileURL(resolve(base, value)).href : value;
}

function nodeImportFrom(written: string | undefined, base: string): NodeImport | undefined {
  return written === undefined ? undefined : { written, resolved: importSpecifier(written, base) };
}

/**
 * Resolves the options a run uses: a value the caller gives beats the config file's, which beats
 * the default.
 *
 * With no config named, `options.cwd` is searched for `repset.config.ts`, `.mts`, `.js` and
 * `.mjs`. Each value is checked whether the config file or the caller gave it, and a key holding
 * `undefined` counts as absent. `include` is relative to the config file's directory, or to
 * `options.cwd` when no config file was read. A `nodeImport` that starts `./` or `../`, or is an
 * absolute path, becomes a file URL: a relative one is resolved against the config file's directory
 * when the config file gives it, and against `options.cwd` when the caller does. Any other
 * `nodeImport` is kept as written.
 *
 * @param options - The caller's options, the config to read and the working directory.
 * @param signal - Gives up loading the config file when it fires; none by default.
 * @returns The checked and merged options.
 * @throws {@link ConfigError} When the config file is missing, ambiguous, cannot be read though its
 *   path exists, fails to import, has not loaded when Node runs out of work, has no plain-object
 *   default export, has a default export whose values cannot be read, or sets an unknown key, or
 *   when any value is invalid.
 * @throws The signal's reason when it fires before the config file is loaded.
 */
export async function resolveOptions(
  options: OptionsInput,
  signal?: AbortSignal,
): Promise<ResolvedOptions> {
  const file = configPath(options);
  const fromFile: Config = file === undefined ? {} : checkedConfig(await loadConfig(file, signal));
  const caller = checkedConfig(options);
  const includeBase = file === undefined ? options.cwd : dirname(file);
  const merged = <K extends OptionName>(key: K): Config[K] => caller[key] ?? fromFile[key];
  return {
    include: merged("include") ?? DEFAULT_INCLUDE,
    includeBase,
    runtimes: merged("runtimes") ?? DEFAULT_RUNTIMES,
    minTime: merged("minTime") ?? DEFAULT_MIN_TIME,
    minSampleCount: merged("minSampleCount") ?? DEFAULT_MIN_SAMPLES,
    contestRepetitionCount: merged("contestRepetitionCount"),
    debug: merged("debug") ?? false,
    rawSamples: merged("rawSamples") ?? false,
    timeout: merged("timeout") ?? DEFAULT_TIMEOUT,
    nodeImport:
      nodeImportFrom(caller.nodeImport, options.cwd) ??
      nodeImportFrom(fromFile.nodeImport, includeBase),
    filter: given(options.filter, checkedFilter),
    measure: merged("measure") ?? DEFAULT_MEASURE,
  };
}
