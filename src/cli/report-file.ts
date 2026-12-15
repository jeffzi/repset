/** The report file `--output` names: where it goes, and writing it whole while the run goes on. */
import {
  lstatSync,
  mkdirSync,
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

/** The report as a file or stdout holds it: JSON indented by two spaces, and a newline. */
export function reportText(report: Report): string {
  return `${JSON.stringify(report, null, 2)}\n`;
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
    writeFileSync(temporary, reportText(report));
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
