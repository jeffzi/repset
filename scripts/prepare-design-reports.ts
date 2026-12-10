/**
 * Makes a report set under `scripts/design/reports/` ready to commit: refuses a set that holds an
 * absolute path of the machine that measured it, then formats each plain JSON report with oxfmt,
 * compresses it to `.json.gz` and removes the plain file. A JSON file that is not a repset report,
 * such as a measuring script's marker of an accepted round, stays as it is: the script reads it by
 * that name with `--from`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { isReport } from "../src/report.js";
import { thrownMessage } from "../src/utils.js";
import { REPORTS_DIR } from "./check-coverage-fresh.js";
import { CONSOLE_OUTPUT, runCommand } from "./design/contests/command.js";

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

/** An oxfmt process's exit status (`null` when a signal ended it) and its captured output. */
export interface OxfmtRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Formats `text` as oxfmt formats the file at `path`, without touching that file. */
export type RunOxfmt = (text: string, path: string) => OxfmtRun;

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
 * @returns What oxfmt exited with and printed.
 * @throws Error naming `path` when oxfmt could not be started.
 */
export const realOxfmt: RunOxfmt = (text, path) => {
  const run = spawnSync(
    process.execPath,
    [join(ROOT, "node_modules", "oxfmt", "bin", "oxfmt"), `--stdin-filepath=${path}`],
    { cwd: ROOT, input: text, encoding: "utf8", maxBuffer: OXFMT_MAX_BUFFER },
  );
  if (run.error !== undefined) {
    throw new Error(`oxfmt could not format ${path}`, { cause: run.error });
  }
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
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
    const index = lines.findIndex((line) => ABSOLUTE_PATH.test(line));
    if (index !== -1) {
      throw new Error(
        `${named(path)}:${String(index + 1)} holds an absolute path; remove it before committing`,
      );
    }
  }
}

/**
 * Tells whether the JSON file at `path` is a repset report.
 *
 * @param path - The file.
 * @param named - Names a file of the set in an error.
 * @returns Whether its JSON is a repset report.
 * @throws Error naming the file when it is not JSON.
 */
function isReportFile(path: string, named: (path: string) => string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${named(path)} is not JSON: ${thrownMessage(error)}`, { cause: error });
  }
  return isReport(parsed);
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
 *   JSON file does not parse, or oxfmt rejects a report.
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
        const setDir = join(input.reportsDir, set);
        if (!existsSync(setDir) || !statSync(setDir).isDirectory()) {
          throw new Error(`no report set ${set} in ${input.reportsDir}`);
        }
        const named = (path: string): string => relative(input.reportsDir, path);
        const files = filesIn(setDir);
        refuseAbsolutePaths(files, named);
        const formatted = files
          .filter((path) => path.endsWith(".json") && isReportFile(path, named))
          .map((path) => {
            const run = input.runOxfmt(readFileSync(path, "utf8"), path);
            if (run.status !== 0) {
              throw new Error(`oxfmt rejected ${named(path)}:\n${run.stderr}`);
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
