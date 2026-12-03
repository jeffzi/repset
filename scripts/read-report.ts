import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

import { isReport, type Report } from "../src/report.js";
import { thrownMessage } from "../src/utils.js";

/**
 * Reads the report one run of the repset command wrote, decompressing a `.json.gz` file first.
 *
 * @param name - What the run read, which every error names first.
 * @param reportPath - The file the command wrote its report to.
 * @returns The report.
 * @throws Error naming `name` and `reportPath` when the file is missing, unreadable, a `.json.gz`
 *   file that is not gzip, not JSON, or not a report.
 */
export function readReport(name: string, reportPath: string): Report {
  let parsed: unknown;
  try {
    const bytes = readFileSync(reportPath);
    const text = (reportPath.endsWith(".json.gz") ? gunzipSync(bytes) : bytes).toString("utf8");
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${name}: cannot read the report ${reportPath}: ${thrownMessage(error)}`, {
      cause: error,
    });
  }
  if (!isReport(parsed)) throw new Error(`${name}: ${reportPath} is not a report`);
  return parsed;
}
