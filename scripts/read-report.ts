import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

import type { Report } from "../src/report.js";
import { isRecord, thrownMessage } from "../src/utils.js";

/**
 * Reads a file's text, decompressing a `.gz` file first.
 *
 * @param path - The file to read.
 * @returns The file's text.
 * @throws Error when the file is missing, unreadable, or a `.gz` file that is not gzip.
 */
export function fileText(path: string): string {
  const bytes = readFileSync(path);
  return (path.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8");
}

const REPORT_SCHEMA: Report["schema"] = 1;

/**
 * Checks that `value` is a report, trusting the rest of its shape once `schema` names the format
 * repset writes.
 *
 * @param value - A parsed JSON document.
 * @returns Whether `value` has repset's `schema` and `results` and `contests` arrays, which narrows
 *   it to `Report`.
 */
export function isReport(value: unknown): value is Report {
  return (
    isRecord(value) &&
    value["schema"] === REPORT_SCHEMA &&
    Array.isArray(value["results"]) &&
    Array.isArray(value["contests"])
  );
}

/**
 * Reads the report one run of the repset command wrote, decompressing a `.gz` file first.
 *
 * @param name - What the run read, which every error names first.
 * @param reportPath - The file the command wrote its report to.
 * @returns The report.
 * @throws Error naming `name` and `reportPath` when the file is missing, unreadable, a `.gz`
 *   file that is not gzip, not JSON, or not a report.
 */
export function readReport(name: string, reportPath: string): Report {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fileText(reportPath));
  } catch (error) {
    throw new Error(`${name}: cannot read the report ${reportPath}: ${thrownMessage(error)}`, {
      cause: error,
    });
  }
  if (!isReport(parsed)) throw new Error(`${name}: ${reportPath} is not a report`);
  return parsed;
}

/**
 * Parses JSON, naming where the text came from when it does not parse.
 *
 * @param text - The text to parse.
 * @param name - What the text is, such as its file's path, which the error names first.
 * @returns The parsed value.
 * @throws Error naming `name`, with the JSON parser's error as its cause, when `text` is not JSON.
 */
export function parsedJson(text: string, name: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${name} is not JSON: ${thrownMessage(error)}`, { cause: error });
  }
}
