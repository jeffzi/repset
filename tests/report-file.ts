import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Report } from "../src/report.js";
import { isRecord } from "../src/utils.js";
import { temporaryProject } from "./temporary-dir.js";

/** Whether `value` is a non-null object. */
function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/** Whether `value` is a schema-1 report document, checked on the keys the tests read. */
function isReport(value: unknown): value is Report {
  if (!isRecord(value)) return false;
  return (
    value["schema"] === 1 &&
    isObject(value["options"]) &&
    isObject(value["host"]) &&
    Array.isArray(value["results"]) &&
    Array.isArray(value["contests"]) &&
    typeof value["interrupted"] === "boolean"
  );
}

/** The schema-1 report `text` holds as JSON; the error for a document that is not one names `source`. */
export function parseReport(text: string, source: string): Report {
  const parsed: unknown = JSON.parse(text);
  if (!isReport(parsed)) throw new Error(`${source} does not hold a schema-1 report`);
  return parsed;
}

/** The schema-1 report stored as JSON in the file at `path`. */
export function reportAt(path: string): Report {
  return parseReport(readFileSync(path, "utf8"), path);
}

/** The path of a fresh file `report.json` holding `report` as JSON. */
export function reportFile(report: Report): string {
  const dir = temporaryProject("repset-report-", { "report.json": JSON.stringify(report) });
  return join(dir, "report.json");
}
