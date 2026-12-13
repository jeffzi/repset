/**
 * Makes a report set under `scripts/design/reports/` ready to commit: refuses a set that holds an
 * absolute path of the machine that measured it, then formats each plain JSON report with oxfmt,
 * compresses it to `.json.gz` and removes the plain file. A JSON file that is not a repset report,
 * such as a measuring script's marker of an accepted round, stays as it is: the script reads it by
 * that name with `--from`.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";

import { isReport } from "../src/report.js";
import { parsedJson } from "../src/utils.js";
import { REPORTS_DIR } from "./check-coverage-fresh.js";
import { CONSOLE_OUTPUT, runCommand } from "./design/contests/command.js";
import { type CommandRun, howRunEnded, throwSpawnError } from "./timing-checks/accuracy.js";

const ROOT = join(import.meta.dirname, "..");

const USAGE = "usage: prepare-design-reports <set>";

/** Where the gzip header names the system that wrote it (RFC 1952). */
const GZIP_OS_BYTE = 9;

/** The gzip header's "unknown system", the same on every system. */
const GZIP_OS_UNKNOWN = 255;

/** A report can outgrow spawnSync's default buffer of 1 MiB, which would cut its formatted text off. */
const OXFMT_MAX_BUFFER = 1024 * 1024 * 1024;

/**
 * An absolute path: a file URL, a drive letter followed by a separator, or a POSIX path of two
 * segments or more starting a line or following a space, a quote, a bracket, `=`, `,` or `:`. A web
 * address's `//host/` and a relative path's `dir/file` match none of them.
 */
const ABSOLUTE_PATH = /\bfile:\/\/|\b[A-Za-z]:[\\/]|(?:^|[\s"'`([{=,:])\/[\w.@+-]+\//;

const JSON_ESCAPE = /\\(?:[bf"\\/nrt]|u[\dA-Fa-f]{4})/g;

/** The character that starts a terminal color code. */
const ESCAPE_CHARACTER = "\u001B";

/** Formats `text` as oxfmt formats the file at `path`, without touching that file. */
export type RunOxfmt = (text: string, path: string) => CommandRun;

/** Each child directory of `reportsDir` is one set, named by the command's one argument. */
interface PrepareInput {
  readonly reportsDir: string;
  readonly runOxfmt: RunOxfmt;
  readonly output: Parameters<typeof runCommand>[2];
}

/**
 * Runs the project's oxfmt on `text` read from stdin, from the repository root so its config
 * applies.
 *
 * @param text - The text to format.
 * @param path - The file the text belongs to, which picks the parser.
 * @returns How oxfmt ended and what it printed.
 * @throws Error naming `path` and the reason when oxfmt cannot start or prints more than
 *   {@link OXFMT_MAX_BUFFER} bytes.
 */
export const realOxfmt: RunOxfmt = (text, path) => {
  const run = spawnSync(
    process.execPath,
    [join(ROOT, "node_modules", "oxfmt", "bin", "oxfmt"), `--stdin-filepath=${path}`],
    { cwd: ROOT, input: text, encoding: "utf8", maxBuffer: OXFMT_MAX_BUFFER },
  );
  throwSpawnError(`oxfmt on ${path}`, run.error);
  return run;
};

function filesIn(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .toSorted();
}

function textOf(path: string): string {
  const bytes = readFileSync(path);
  return (path.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8");
}

/** `line` with each JSON escape as the character it stands for and each color code as a space. */
function decodedLine(line: string): string {
  const decoded = line.replaceAll(JSON_ESCAPE, (escape) => String(JSON.parse(`"${escape}"`)));
  return stripVTControlCharacters(decoded.replaceAll(ESCAPE_CHARACTER, ` ${ESCAPE_CHARACTER}`));
}

/**
 * Tells whether a line of a file, JSON or not, holds an absolute path.
 *
 * @param line - The line as the file holds it.
 * @returns Whether an absolute path is in the line itself or in its decoded copy.
 */
function holdsAbsolutePath(line: string): boolean {
  // Each copy hides paths the other shows: `\n/home/kiwi` in JSON starts a path only once decoded,
  // and decoding plain text turns the `\n` of `C:\new` into a line break.
  return ABSOLUTE_PATH.test(line) || ABSOLUTE_PATH.test(decodedLine(line));
}

/**
 * Throws naming the first file of `files` and its line that hold an absolute path.
 *
 * @param files - The files to read, a gzip file decompressed.
 * @param named - The name an error gives a file.
 * @throws Error naming `<file>:<line>` for the first absolute path found.
 */
function refuseAbsolutePaths(files: readonly string[], named: (path: string) => string): void {
  for (const path of files) {
    const lines = textOf(path).split(/\r?\n/);
    const index = lines.findIndex((line) => holdsAbsolutePath(line));
    if (index !== -1) {
      throw new Error(
        `${named(path)}:${String(index + 1)} holds an absolute path; remove it before committing`,
      );
    }
  }
}

/**
 * Finds the directory of one report set.
 *
 * @param reportsDir - The directory holding each set as a child directory.
 * @param set - The set's name.
 * @returns The set's directory.
 * @throws Error naming `set` when no directory directly under `reportsDir` has that name, or when
 *   the name holds a `\`, which separates directories on Windows.
 * @throws Error from the filesystem when `reportsDir` cannot be read.
 */
function setDirectory(reportsDir: string, set: string): string {
  // A listing never holds an empty name, `.`, `..` or a name with a `/`, so none of them matches.
  const exists = readdirSync(reportsDir, { withFileTypes: true }).some(
    (entry) => entry.name === set && entry.isDirectory(),
  );
  if (!exists || set.includes("\\")) {
    throw new Error(`no report set "${set}" in ${reportsDir}`);
  }
  return join(reportsDir, set);
}

/** `text` gzip-compressed with no file name, no time and no system in the header. */
function deterministicGzip(text: string): Buffer {
  const bytes = gzipSync(text);
  bytes[GZIP_OS_BYTE] = GZIP_OS_UNKNOWN;
  return bytes;
}

/**
 * Prepares the report set its one argument names, under `input.reportsDir`.
 *
 * Nothing in the set changes unless every file is free of absolute paths and oxfmt formats every
 * plain report.
 *
 * @param args - The command-line arguments: the set's name.
 * @param input - The reports directory, the oxfmt runner and where to print.
 * @returns 0 once every plain report is replaced by its formatted, compressed text; 2 after printing
 *   the error when the arguments do not name one existing set, a file holds an absolute path, a
 *   JSON file does not parse, or oxfmt does not exit 0 on a report.
 */
export function prepareDesignReports(args: readonly string[], input: PrepareInput): 0 | 2 {
  return runCommand(
    {
      name: "prepare-design-reports",
      usage: USAGE,
      parse: (given) => {
        const [set, ...rest] = given;
        if (set === undefined || rest.length > 0) throw new Error("needs one report set");
        return { set };
      },
      work: ({ set }) => {
        const named = (path: string): string => relative(input.reportsDir, path);
        const files = filesIn(setDirectory(input.reportsDir, set));
        refuseAbsolutePaths(files, named);
        const formatted = files
          .filter(
            (path) =>
              path.endsWith(".json") &&
              isReport(parsedJson(readFileSync(path, "utf8"), named(path))),
          )
          .map((path) => {
            const run = input.runOxfmt(readFileSync(path, "utf8"), path);
            if (run.status !== 0) {
              throw new Error(`${howRunEnded(`oxfmt on ${named(path)}`, run)}:\n${run.stderr}`);
            }
            return { path, text: run.stdout };
          });
        for (const { path, text } of formatted) {
          writeFileSync(`${path}.gz`, deterministicGzip(text));
          rmSync(path);
        }
        return formatted.map(({ path }) => `${named(path)}.gz`);
      },
    },
    args,
    input.output,
  );
}

if (import.meta.main) {
  process.exitCode = prepareDesignReports(process.argv.slice(2), {
    reportsDir: join(ROOT, REPORTS_DIR),
    runOxfmt: realOxfmt,
    output: CONSOLE_OUTPUT,
  });
}
