/** The `repset` command line: its flags, its help, and what it asks the command for. */
import { createHelpConfig } from "@jeffzi/epaulettes";
import { Option, Command as Parser } from "commander";

import { DEFAULT_MIN_SAMPLES, DEFAULT_MIN_TIME } from "../measure/measure.js";
import { RUNTIMES, type RuntimeEntry } from "../measure/runtime.js";
import {
  CONFIG_NAMES,
  ConfigError,
  DEFAULT_INCLUDE,
  DEFAULT_MEASURE,
  DEFAULT_RUNTIMES,
  DEFAULT_TIMEOUT,
  MEASURES,
  NEWEST_CHROMIUM,
  OLDEST_CHROMIUM,
  type OptionsInput,
  runtimeEntry,
} from "../options.js";
import { describe, isCount, quotedList } from "../utils.js";
import type { Colors, Output } from "./command.js";
import { paint } from "./terminal-text.js";

/** Like `Omit`, but `K` must be a key of `T`, so a misspelled or removed key fails to compile. */
export type StrictOmit<T, K extends keyof T> = Omit<T, K>;

/** Decimal digits with an optional fraction: `Number` alone reads `""` as 0 and accepts `1e3`. */
const DECIMAL = /^\d+(?:\.\d+)?$/;

/** The environment variable that fixes the calls per sample of every measuring child of a run. */
export const CALLS_PER_SAMPLE = "REPSET_CALLS_PER_SAMPLE";

/** The `--output` value that sends the report to stdout instead of a file. */
export const OUTPUT_STDOUT = "-";

const DESCRIPTION =
  "Benchmarks the cases in the given files, or in every file the config's include patterns " +
  `match (default: ${DEFAULT_INCLUDE.join(", ")}).`;

/**
 * Every flag but help and version, with its help line and the flags it cannot be given with, by
 * name without the leading dashes, in the order the help lists them.
 */
const OPTIONS: readonly (readonly [flags: string, help: string, conflicts?: readonly string[]])[] =
  [
    ["--filter <regex>", "Run only the cases whose id matches this regular expression"],
    [
      "--runtime <list>",
      `Runtimes to run on, comma-separated, in this order: ${RUNTIMES.join(", ")}, or ` +
        `chromium@<milestone> for a Chromium milestone from ${OLDEST_CHROMIUM} to ${NEWEST_CHROMIUM} ` +
        `(default: ${DEFAULT_RUNTIMES.join(",")})`,
    ],
    [
      "--measure <list>",
      `What to measure of each case, comma-separated, any of: ${MEASURES.join(", ")} ` +
        `(default: ${DEFAULT_MEASURE.join(",")})`,
    ],
    [
      "--min-time <ms>",
      `Time each case for at least this many milliseconds (default: ${DEFAULT_MIN_TIME})`,
    ],
    [
      "--min-sample-count <n>",
      `Take at least this many samples of each case (default: ${DEFAULT_MIN_SAMPLES})`,
    ],
    [
      "--contest-repetition-count <n>",
      "Run each contest in this many repetitions (default: by contest size)",
    ],
    [
      "--timeout <ms>",
      "Fail a case that takes longer than this many milliseconds on one runtime " +
        `(default: ${DEFAULT_TIMEOUT})`,
    ],
    ["--node-import <module>", "Load this module before each benchmark file on Node"],
    [
      "-o, --output <file>",
      `Write the JSON report to <file>; "${OUTPUT_STDOUT}" writes it to stdout and the table to stderr`,
    ],
    ["--list", "List the selected case ids without running them", ["once", "output"]],
    [
      "--once",
      "Run each selected case once on each runtime, without timing, to check it works",
      ["output"],
    ],
    ["--config <file>", `Use this config file instead of looking for ${CONFIG_NAMES.join(", ")}`],
    ["--no-color", "Turn off color, even on a terminal"],
    ["-d, --debug", "Show debugging output"],
  ];

/** The README's common commands; keep them in step with it. */
const EXAMPLES: readonly (readonly [string, string])[] = [
  ["repset benchmarks/sort.bench.ts", "Run only the cases in that file"],
  ["repset --filter '^sort/'", "Run the cases whose id starts with sort/"],
  ["repset --runtime node,bun", "Run every case on Node, then on Bun"],
  ["repset --runtime chromium", "Run every case in a headless Chromium page"],
  ["repset --measure time,memory", "Measure each case's time and memory"],
  ["repset -o report.json", "Also write the JSON report to report.json"],
  ["repset --once", "Run every case once, without timing, to check it works"],
  ["repset -d", "Print each failed case's stack and its process's output"],
];

/** The project's repository on GitHub, which the help and the crash report link to. */
export const REPOSITORY = "https://github.com/jeffzi/repset";

const README = `${REPOSITORY}#readme`;

interface CommandInput extends StrictOmit<OptionsInput, "cwd"> {
  readonly files: readonly string[] | undefined;
}

export interface Command {
  readonly mode: "run" | "list" | "once";
  readonly input: CommandInput;
  /** The `--output` value as written: a file relative to the working directory, or `-` for stdout. */
  readonly output: string | undefined;
  /** The calls per sample `REPSET_CALLS_PER_SAMPLE` fixes for a run, or `undefined` when unset. */
  readonly callsPerSample: number | undefined;
}

/**
 * Reads the value of a number flag.
 *
 * @param flag - The flag's name, without the leading dashes, which the error names.
 * @param text - The flag's value, or `undefined` when the flag is absent.
 * @returns The number, or `undefined` when the flag is absent.
 * @throws {@link ConfigError} When `text` is not decimal digits with an optional fraction.
 */
function decimal(flag: string, text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  if (!DECIMAL.test(text)) {
    throw new ConfigError(`--${flag} must be a decimal number, got ${describe(text)}`);
  }
  return Number(text);
}

/**
 * Reads a count of `least` or more from text.
 *
 * @param text - The text to read.
 * @param least - The smallest count accepted.
 * @returns The number when `text` is decimal digits naming a safe integer of `least` or more;
 *   otherwise `undefined`.
 */
export function countFrom(text: string, least = 1): number | undefined {
  if (!/^\d+$/u.test(text)) return undefined;
  const value = Number(text);
  return isCount(value, least) ? value : undefined;
}

/**
 * The calls per sample the environment fixes.
 *
 * @param text - The value of `REPSET_CALLS_PER_SAMPLE`, or `undefined` when it is unset.
 * @returns The count, or `undefined` when the variable is unset, which leaves the count to each
 *   measuring child.
 * @throws {ConfigError} When the value, the empty string included, is not decimal digits naming a
 *   safe integer of 1 or more.
 */
function fixedCallsPerSample(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const count = countFrom(text);
  if (count === undefined) {
    throw new ConfigError(
      `${CALLS_PER_SAMPLE} must be a whole number of 1 or more, got ${describe(text)}`,
    );
  }
  return count;
}

/**
 * Reads the names of a comma-separated flag list.
 *
 * @param flag - The flag's name, without the leading dashes, which the error names.
 * @param accepted - Every name the flag accepts.
 * @param text - The comma-separated list, or `undefined` when the flag is absent.
 * @returns The names in the order given, or `undefined` when the flag is absent.
 * @throws {@link ConfigError} When an entry of the list is not a name the flag accepts.
 */
function nameList<T extends string>(
  flag: string,
  accepted: readonly T[],
  text: string | undefined,
): T[] | undefined {
  if (text === undefined) return undefined;
  const entries = text.split(",");
  const names = entries.flatMap((entry) => accepted.filter((name) => name === entry));
  if (names.length !== entries.length) {
    throw new ConfigError(
      `--${flag} must list ${quotedList(accepted, "and")}, got ${describe(text)}`,
    );
  }
  return names;
}

/**
 * Reads the runtime entries of `--runtime`.
 *
 * @param text - The comma-separated list, or `undefined` when the flag is absent.
 * @returns The entries in the order given, or `undefined` when the flag is absent.
 * @throws {@link ConfigError} When an entry names no runtime, gives a version to a runtime other
 *   than chromium, or gives chromium a milestone that is not a whole number or that repset does not
 *   list.
 */
function runtimeList(text: string | undefined): RuntimeEntry[] | undefined {
  if (text === undefined) return undefined;
  return text.split(",").map((entry) => {
    const checked = runtimeEntry("--runtime", entry);
    if (checked === undefined) {
      throw new ConfigError(
        `--runtime must list ${quotedList(RUNTIMES, "and")} or "chromium@<milestone>", got ${describe(text)}`,
      );
    }
    return checked;
  });
}

/** The help's closing text: the examples, then where the README lives. */
function helpEpilogue(color: boolean): string {
  const width = Math.max(...EXAMPLES.map(([example]) => example.length));
  const examples = EXAMPLES.map(([example, what]) => `  ${example.padEnd(width)}  ${what}`);
  const heading = paint("bold", "Examples:", color);
  return ["", heading, ...examples, "", `Documentation: ${README}`].join("\n");
}

/**
 * Builds the command-line parser.
 *
 * @param version - The version `--version` prints.
 * @param stdout - The stream the help and the version go to.
 * @param colors - Whether each stream shows color.
 * @returns The parser, with no arguments parsed yet. Its help and version go to `stdout`, styled
 *   when that stream shows color. It prints no error and never exits the process: it throws
 *   instead.
 */
export function commandLine(version: string, stdout: Output, colors: Colors): Parser {
  const parser = new Parser("repset").description(DESCRIPTION).argument("[file...]");
  for (const [flags, description, conflicts = []] of OPTIONS) {
    parser.addOption(new Option(flags, description).conflicts([...conflicts]));
  }
  return parser
    .helpOption("-h, --help", "Print this help")
    .version(version, "--version", "Print the version")
    .addHelpText("after", helpEpilogue(colors.stdout))
    .configureHelp(createHelpConfig())
    .configureOutput({
      writeOut: (text) => {
        stdout.write(text);
      },
      // A usage error reaches stderr through the ConfigError the exit override throws.
      outputError: () => undefined,
      getOutHasColors: () => colors.stdout,
    })
    .exitOverride((error) => {
      if (error.exitCode === 0) throw error;
      throw new ConfigError(error.message.replace(/^error: /u, ""), { cause: error });
    });
}

/**
 * Whether the command line asks for no color, read as the parser reads it: `--no-color` before a
 * `--` terminator, and not as the value a value flag takes, alone or at the end of a group of short
 * flags such as `-do`. It is read before the command line is checked, so a usage error honors it
 * too.
 *
 * @param args - The command's arguments.
 * @returns Whether `--no-color` is given.
 */
export function noColorGiven(args: readonly string[]): boolean {
  const options = commandLine("", { write: () => true }, { stdout: false, stderr: false }).options;
  const flagsOf = (required: boolean): ReadonlySet<string> =>
    new Set(
      options
        .filter((option) => option.required === required)
        .flatMap(({ short, long }) => [short, long])
        .filter((flag): flag is string => flag !== undefined),
    );
  const takesValue = flagsOf(true);
  const takesNone = flagsOf(false);
  const remaining = args[Symbol.iterator]();
  for (const arg of remaining) {
    let read = arg;
    // The parser takes the flags of a group that need no value off its front one at a time, then
    // reads what is left as an argument of its own: `-do` ends as `-o`, while `-od` gives `-o` the
    // value `d`.
    while (/^-[^-]./u.test(read) && takesNone.has(read.slice(0, 2))) read = `-${read.slice(2)}`;
    if (read === "--") return false;
    if (read === "--no-color") return true;
    if (takesValue.has(read)) remaining.next();
  }
  return false;
}

/**
 * Reads the command line and `REPSET_CALLS_PER_SAMPLE`.
 *
 * @param args - The command's arguments.
 * @param parser - The parser {@link commandLine} built.
 * @returns What the command line and the environment ask for.
 * @throws {CommanderError} With exit code 0 once `--help` or `--version` printed, before any other
 *   check.
 * @throws {ConfigError} When a flag is unknown, missing its value or holding a value that is not a
 *   decimal number where one is due, when two flags conflict, when an entry of `--runtime` is not a
 *   runtime, when an entry of `--measure` is not a measure, or when `REPSET_CALLS_PER_SAMPLE` holds
 *   a bad value.
 */
export function parseCommand(args: readonly string[], parser: Parser): Command {
  parser.parse(args, { from: "user" });
  const values = parser.opts<Record<string, unknown>>();
  const text = (key: string): string | undefined => {
    const value = values[key];
    return typeof value === "string" ? value : undefined;
  };
  let mode: Command["mode"] = "run";
  if (values["list"] === true) mode = "list";
  if (values["once"] === true) mode = "once";
  return {
    mode,
    input: {
      files: parser.args.length > 0 ? parser.args : undefined,
      filter: text("filter"),
      runtimes: runtimeList(text("runtime")),
      minTime: decimal("min-time", text("minTime")),
      minSampleCount: decimal("min-sample-count", text("minSampleCount")),
      contestRepetitionCount: decimal("contest-repetition-count", text("contestRepetitionCount")),
      debug: values["debug"] === true ? true : undefined,
      timeout: decimal("timeout", text("timeout")),
      nodeImport: text("nodeImport"),
      config: text("config"),
      measure: nameList("measure", MEASURES, text("measure")),
    },
    output: text("output"),
    callsPerSample: fixedCallsPerSample(process.env[CALLS_PER_SAMPLE]),
  };
}
