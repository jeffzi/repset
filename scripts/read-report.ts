import { readFileSync } from "node:fs";

import { isReport, type Report } from "../src/report.js";
import { thrownMessage } from "../src/utils.js";

/**
 * Reads the report one run of the repset command wrote.
 *
 * @param name - What the run read, which every error names first.
 * @param reportPath - The file the command wrote its report to.
 * @returns The report.
 * @throws Error naming `name` and `reportPath` when the file is missing, unreadable, not JSON, or
 *   not a report.
 */
export function readReport(name: string, reportPath: string): Report {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(reportPath, "utf8"));
  } catch (error) {
    throw new Error(`${name}: cannot read the report ${reportPath}: ${thrownMessage(error)}`, {
      cause: error,
    });
  }
  if (!isReport(parsed)) throw new Error(`${name}: ${reportPath} is not a report`);
  return parsed;
}
