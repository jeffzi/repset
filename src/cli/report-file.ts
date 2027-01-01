/** The report file `--output` names: where it goes, and writing it whole while the run goes on. */
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
  type Stats,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

import { ConfigError, failedWith } from "../options.js";
import type { Report } from "../report.js";
import type { RunInput } from "../run.js";
import { property } from "../utils.js";

/** The characters a piece of a report gathers before it is written, so a short report takes one write. */
const PIECE_LENGTH = 65_536;

/** How many items of a list of plain values, such as raw samples, one part of the JSON holds. */
const PLAIN_ITEMS = 1000;

/**
 * Cuts the JSON of `value` into parts, which joined give what `JSON.stringify(value, null, 2)`
 * does. It reads each object value, and each item of a list that holds objects, only once the parts
 * before it are taken.
 *
 * @param value - A JSON value, whose objects may hold keys that are `undefined`: those are left out.
 * @param newline - A newline and the indent of the line `value` starts on.
 * @yields {string} The next part.
 */
function* jsonParts(value: unknown, newline: string): Generator<string, void, undefined> {
  if (isPlain(value)) yield JSON.stringify(value ?? null);
  else if (Array.isArray(value)) yield* listParts(value, newline);
  else yield* objectParts(value, newline);
}

/** Whether `value` holds no other value. */
function isPlain(value: unknown): value is string | number | boolean | null | undefined {
  return typeof value !== "object" || value === null;
}

/**
 * Cuts the JSON of a list into parts, many items in one when all of them are plain.
 *
 * @param items - The list's items.
 * @param newline - A newline and the indent of the line the list starts on.
 * @yields {string} The next part.
 */
function* listParts(
  items: readonly unknown[],
  newline: string,
): Generator<string, void, undefined> {
  if (items.length === 0) {
    yield "[]";
    return;
  }
  const inner = `${newline}  `;
  const plain = items.every(isPlain);
  const step = plain ? PLAIN_ITEMS : 1;
  for (let start = 0; start < items.length; start += step) {
    yield `${start === 0 ? "[" : ","}${inner}`;
    if (plain) {
      const taken = items.slice(start, start + step);
      yield taken.map((item) => JSON.stringify(item ?? null)).join(`,${inner}`);
    } else {
      yield* jsonParts(items[start], inner);
    }
  }
  yield `${newline}]`;
}

/**
 * Cuts the JSON of an object into parts, leaving out the keys that are `undefined`.
 *
 * @param value - The object.
 * @param newline - A newline and the indent of the line the object starts on.
 * @yields {string} The next part.
 */
function* objectParts(value: object, newline: string): Generator<string, void, undefined> {
  const inner = `${newline}  `;
  let empty = true;
  for (const key of Object.keys(value)) {
    const item = property(value, key);
    if (item === undefined) continue;
    yield `${empty ? "{" : ","}${inner}${JSON.stringify(key)}: `;
    yield* jsonParts(item, inner);
    empty = false;
  }
  yield empty ? "{}" : `${newline}}`;
}

/**
 * Cuts the report as a file or stdout holds it, JSON indented by two spaces and a newline, into
 * pieces to write one after the other: a report with raw samples can be longer than the longest
 * string the runtime can hold, so never join them.
 *
 * @param report - The report to write.
 * @yields {string} The next piece, made only once the one before it is taken.
 */
export function* reportPieces(report: Report): Generator<string, void, undefined> {
  let piece = "";
  for (const part of jsonParts(report, "\n")) {
    piece += part;
    if (piece.length >= PIECE_LENGTH) {
      yield piece;
      piece = "";
    }
  }
  yield `${piece}\n`;
}

/** What the command says first when the report file `shown` cannot be written. */
function cannotWrite(shown: string): string {
  return `cannot write the report to ${shown}`;
}

/**
 * Finds the file to write the report to. A symbolic link gives its target, as renaming a temporary
 * file over the link itself would replace the link.
 *
 * @param path - The report file as `--output` names it, as an absolute path.
 * @param shown - The report file as error messages show it.
 * @returns `path` with every symbolic link followed when something is there, and `path` itself when
 *   nothing is.
 * @throws {ConfigError} When `path` cannot be read, is a link whose target cannot be found, or
 *   leads to something that is neither a file nor a directory, such as a FIFO or a device. A
 *   directory is left for the first write to fail on.
 */
export function reportTarget(path: string, shown: string): string {
  let target: string;
  let found: Stats;
  try {
    if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return path;
    target = realpathSync(path);
    found = statSync(target);
  } catch (error) {
    throw failedWith(cannotWrite(shown), error);
  }
  if (!found.isFile() && !found.isDirectory()) {
    throw new ConfigError(`${cannotWrite(shown)}: it is not a regular file`);
  }
  return target;
}

/**
 * Writes `report` to `path` through a temporary file in the same directory renamed over it, so
 * the file always holds a whole report, creating the directory first when it is missing.
 *
 * @param path - The report file, as an absolute path.
 * @param report - The report to write.
 * @throws {Error} The error creating the directory or writing or renaming the file; the temporary
 *   file is removed first.
 */
function writeReport(path: string, report: Report): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${String(process.pid)}.tmp`;
  try {
    const file = openSync(temporary, "w");
    try {
      for (const piece of reportPieces(report)) writeFileSync(file, piece);
    } finally {
      closeSync(file);
    }
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/**
 * Writes `report` to `path` as {@link writeReport} does, turning any failure into the error the
 * command prints.
 *
 * @param path - The report file, as an absolute path.
 * @param shown - The report file as error messages show it.
 * @param report - The report to write.
 * @throws {ConfigError} When creating the directory or writing or renaming the file fails, its
 *   message naming `shown` and the failure.
 */
export function writeReportOrFail(path: string, shown: string, report: Report): void {
  try {
    writeReport(path, report);
  } catch (error) {
    throw failedWith(cannotWrite(shown), error);
  }
}

/**
 * The callbacks that write the report while the run goes on, when `--output` names a file. Each
 * writes `interrupted` as `true`, so that the file reads as partial when the command is killed
 * before the caller writes the finished report over it.
 *
 * @param path - The report file, as an absolute path.
 * @param shown - The report file as error messages show it.
 * @returns `onSelected`, which writes the report's head and throws when that write fails, and
 *   `onResult`, which rewrites the report with each new result and the contest entries finished so
 *   far once `onSelected` ran and ignores a failed write: the caller writes the report once more
 *   when the run ends, which repairs the file or reports the failure.
 * @throws {ConfigError} From `onSelected`, when writing the report's head fails.
 */
export function reportWrites(
  path: string,
  shown: string,
): Pick<RunInput, "onSelected" | "onResult"> {
  let current: Report | undefined;
  return {
    onSelected: (head) => {
      current = { ...head, interrupted: true };
      writeReportOrFail(path, shown, current);
    },
    onResult: (result, contests) => {
      if (current === undefined) return;
      current = { ...current, results: [...current.results, result], contests };
      try {
        writeReport(path, current);
      } catch {
        // The run goes on: the write when the run ends either repairs the file or reports the
        // failure, so a failure here has nothing left to tell.
      }
    },
  };
}
