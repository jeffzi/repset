/**
 * Runs the contest scripts as commands: reads their counts, prints their lines and reports their
 * errors in one shape.
 */
import { countFrom } from "../../../src/cli/command-line.js";
import {
  isProcessRuntime,
  PROCESS_RUNTIMES,
  type ProcessRuntime,
} from "../../../src/measure/runtime.js";
import { quotedList, thrownMessage } from "../../../src/utils.js";

/**
 * The longest line the design records' Markdown holds in a code block: the line length
 * `.markdownlint-cli2.jsonc` gives MD013.
 */
export const MARKDOWN_WIDTH = 100;

/**
 * Reads a command-line option's count of `least` or more.
 *
 * @param option - The option the value belongs to, which the error names.
 * @param text - The value.
 * @param least - The smallest count accepted.
 * @returns The count.
 * @throws Error naming `option`, `text` and `least` when `text` is not decimal digits naming a safe
 *   integer of `least` or more.
 */
export function countOption(option: string, text: string, least = 1): number {
  const count = countFrom(text, least);
  if (count === undefined) {
    throw new Error(`${option} needs a whole number of ${String(least)} or more, got ${text}`);
  }
  return count;
}

/**
 * Reads a command-line option's list of different values, separated by commas.
 *
 * @param option - The option the list belongs to, which the error names.
 * @param text - The list.
 * @param read - Reads one entry, throwing an error when it is not valid.
 * @returns The values, in the order given.
 * @throws Error naming `option` and `text` when two entries read the same value, or the error
 *   `read` throws.
 */
export function distinctOption<Value>(
  option: string,
  text: string,
  read: (entry: string) => Value,
): Value[] {
  const values = text.split(",").map((entry) => read(entry));
  if (new Set(values).size !== values.length) {
    throw new Error(`${option} names one twice: ${text}`);
  }
  return values;
}

/**
 * Reads a command-line option's one runtime that runs in a process.
 *
 * @param option - The option the value belongs to, which the error names.
 * @param text - The value.
 * @returns The runtime.
 * @throws Error naming `option` and `text`, and listing the runtimes, when `text` is none of them.
 */
export function processRuntimeOption(option: string, text: string): ProcessRuntime {
  if (!isProcessRuntime(text)) {
    throw new Error(`${option} needs ${quotedList(PROCESS_RUNTIMES, "or")}, got ${text}`);
  }
  return text;
}

/**
 * Reads `--table`.
 *
 * @param text - The name given.
 * @param names - The script's table names.
 * @returns The name, as one of `names`.
 * @throws Error listing `names` and naming `text` when `text` is none of them.
 */
export function tableOption<Name extends string>(text: string, names: readonly Name[]): Name {
  const found = names.find((name) => name === text);
  if (found === undefined) throw new Error(`--table needs ${quotedList(names, "or")}, got ${text}`);
  return found;
}

/**
 * Checks `--wait-quiet` against `--load`.
 *
 * @param waitQuiet - Whether `--wait-quiet` is given.
 * @param load - The busy workers `--load` asks for.
 * @throws Error naming the options when `--wait-quiet` comes with a `--load` above 0.
 */
export function checkQuietOptions(waitQuiet: boolean, load: number): void {
  if (load > 0 && waitQuiet) {
    throw new Error("--load above 0 refuses --wait-quiet, whose wait would read the workers' load");
  }
}

/** A command that prints lines, as {@link runCommand} runs it. */
interface LineCommand<Options> {
  /** The command's name, which starts every error unless the error's message already starts with it. */
  readonly name: string;
  /** The usage line, printed after the error when the arguments are not valid. */
  readonly usage: string;
  /** Turns the arguments into the options, throwing an error saying what is wrong with them. */
  readonly parse: (args: readonly string[]) => Options;
  /** Turns the options into the lines to print, throwing an error saying what went wrong. */
  readonly work: (options: Options) => readonly string[];
}

/** Where a command prints: each line of its output, and its error text. */
interface CommandOutput {
  readonly line: (text: string) => void;
  readonly error: (text: string) => void;
}

/**
 * Runs a command that prints lines: parses its arguments, then prints the lines its work returns.
 *
 * @param command - The command to run.
 * @param args - The command's arguments.
 * @param output - Where the lines and the error go.
 * @returns 0 once every line is printed, or 2 after printing the error, `<name>: <message>`,
 *   followed by the usage line when the arguments are not valid.
 */
export function runCommand<Options>(
  command: LineCommand<Options>,
  args: readonly string[],
  output: CommandOutput,
): 0 | 2 {
  const named = (error: unknown): string => {
    const message = thrownMessage(error);
    return message.startsWith(`${command.name}: `) ? message : `${command.name}: ${message}`;
  };
  let options: Options;
  try {
    options = command.parse(args);
  } catch (error) {
    output.error(`${named(error)}\n${command.usage}`);
    return 2;
  }
  let lines: readonly string[];
  try {
    lines = command.work(options);
  } catch (error) {
    output.error(named(error));
    return 2;
  }
  for (const line of lines) output.line(line);
  return 0;
}

/** Prints a command's lines to stdout and its error to stderr. */
export const CONSOLE_OUTPUT: CommandOutput = {
  line: (text) => {
    console.log(text);
  },
  error: (text) => {
    console.error(text);
  },
};
