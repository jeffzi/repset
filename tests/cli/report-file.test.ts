import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { reportPieces, writeReportOrFail } from "../../src/cli/report-file.js";
import type { Report } from "../../src/report.js";
import { measured as measuredChild } from "../fake-children.js";
import {
  contenderBase,
  failed,
  flatStats,
  judgedContest,
  measured,
  reportOf,
} from "../report-results.js";
import { temporaryProject } from "../temporary-dir.js";

/** The characters a piece may hold: far under the limit of one string, and under one {@link large} measurement. */
const MAX_PIECE = 1_000_000;

/** The report's whole indented JSON and a newline, which its pieces must join to. */
function wholeText(report: Report): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

/** A report of one contender measured once, whose raw samples alone take more than {@link MAX_PIECE} characters. */
function large(): Report {
  const { time } = measuredChild(4656);
  const rawSamples = Array.from({ length: 100_000 }, (_, index) => index + 0.25);
  return reportOf([
    {
      ...measured("concat/join", "node", null),
      ...contenderBase("concat", "join"),
      measurements: [
        {
          repetition: 1,
          orderInRepetition: 1,
          time: { ...time, rawSamples },
          memory: null,
          retained: null,
        },
      ],
    },
  ]);
}

/** `report` with `extra` keys around those of its options. */
function withOptions(report: Report, extra: object): Report {
  return { ...report, options: { ...extra, ...report.options } };
}

describe("reportPieces", () => {
  it.each([
    { holding: "empty arrays and objects", report: reportOf([]) },
    {
      holding: "nulls and nested values",
      report: reportOf(
        [measured("apple", "node", flatStats(3)), failed("banana", "fn", 'kiwi\n"plum"')],
        { contests: [judgedContest("concat", 8, ["join", "loop"])] },
      ),
    },
    {
      holding: "keys whose value is undefined",
      report: withOptions(reportOf([]), {
        apple: undefined,
        pear: { kiwi: undefined },
        fig: { plum: 1, melon: undefined },
      }),
    },
    {
      holding: "arrays that mix plain and nested values",
      report: withOptions(reportOf([]), { apple: [1, [], {}, [2, null], { kiwi: ["pear\nfig"] }] }),
    },
  ])(
    "joins to the report's whole indented JSON and a newline when it holds $holding",
    ({ report }) => {
      const text = [...reportPieces(report)].join("");

      expect(text).toBe(wholeText(report));
    },
  );

  it("cuts one contender's measurement into pieces that join to the whole text", () => {
    const report = large();

    const pieces = [...reportPieces(report)];

    expect({
      whole: pieces.join("") === wholeText(report),
      short: pieces.every((piece) => piece.length <= MAX_PIECE),
    }).toStrictEqual({ whole: true, short: true });
  });
});

describe("writeReportOrFail", () => {
  it.each([
    { piece: "the first piece", before: reportOf([]), key: "schema", written: false },
    { piece: "a later piece", before: large(), key: "contests", written: true },
  ])(
    "keeps the previous report and no temporary file when $piece fails",
    ({ before, key, written }) => {
      const dir = temporaryProject("repset-report-", { "report.json": "previous" });
      const path = join(dir, "report.json");
      let writtenAtFailure = false;
      const failing = Object.defineProperty({ ...before }, key, {
        enumerable: true,
        get: (): never => {
          writtenAtFailure = readdirSync(dir).some(
            (name) => name !== "report.json" && statSync(join(dir, name)).size > 0,
          );
          throw new Error("kiwi");
        },
      });

      expect(() => {
        writeReportOrFail(path, "report.json", failing);
      }).toThrow(/report\.json.*kiwi/u);

      expect({
        writtenAtFailure,
        text: readFileSync(path, "utf8"),
        entries: readdirSync(dir),
      }).toStrictEqual({ writtenAtFailure: written, text: "previous", entries: ["report.json"] });
    },
  );
});
