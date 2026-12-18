import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import {
  blockWrites,
  clearShellEnv,
  command,
  FILES,
  linesOf,
  measuresAll,
  naming,
  starter,
  startsNoCase,
  unblockWrites,
  workspace,
} from "../command-harness.js";
import { APPLE, contender, listingStarter, measuredOutcome } from "../fake-children.js";
import { reportAt } from "../report-file.js";
import { POSIX } from "../spawn-limits.js";

describe("main", () => {
  describe("when --output names a file", () => {
    beforeEach(() => {
      clearShellEnv();
    });

    it("writes the report once listing passed and again after every result", async () => {
      const dir = workspace();
      const report = join(dir, "report.json");
      const writtenAtStart: number[] = [];
      const readsReport = starter((request, runtime, options) => {
        writtenAtStart.push(reportAt(report).results.length);
        return measuresAll(runtime, request, options);
      });

      await command(dir, ["--runtime", "node,bun", ...FILES, "--output", "report.json"], {
        startChild: readsReport,
      });

      expect({ writtenAtStart, atEnd: reportAt(report).results.length }).toStrictEqual({
        writtenAtStart: [0, 1, 2, 3],
        atEnd: 4,
      });
    });

    it("holds a contest's entry once its last result is written", async () => {
      const dir = workspace();
      const report = join(dir, "report.json");
      const written: number[][] = [];
      const readsReport = listingStarter(
        [contender("join"), contender("loop"), APPLE],
        (request) => {
          if (request.id === APPLE.id) {
            const { results, contests } = reportAt(report);
            written.push([results.length, contests.length]);
          }
          return measuredOutcome(4656);
        },
      );

      await command(
        dir,
        ["sort.bench.ts", "--contest-repetition-count", "2", "--output", "report.json"],
        { startChild: readsReport },
      );

      expect(written).toStrictEqual([[2, 1]]);
    });

    it("holds interrupted true from the first write until the run ends, then its real value", async () => {
      const dir = workspace();
      const report = join(dir, "report.json");
      const interruptedAtStart: boolean[] = [];
      const readsReport = starter((request, runtime, options) => {
        interruptedAtStart.push(reportAt(report).interrupted);
        return measuresAll(runtime, request, options);
      });

      await command(dir, [...FILES, "--output", "report.json"], { startChild: readsReport });

      expect({ interruptedAtStart, atEnd: reportAt(report).interrupted }).toStrictEqual({
        interruptedAtStart: [true, true],
        atEnd: false,
      });
    });

    it.runIf(POSIX)("writes the target of a symbolic link, keeping the link", async () => {
      const dir = workspace();
      const target = join(dir, "kept/report.json");
      const link = join(dir, "links/report.json");
      mkdirSync(join(dir, "kept"));
      mkdirSync(join(dir, "links"));
      writeFileSync(target, "");
      symlinkSync("../kept/report.json", link);

      const { code } = await command(dir, [...FILES, "--output", "links/report.json"]);

      expect({
        code,
        linked: lstatSync(link).isSymbolicLink(),
        results: reportAt(target).results.length,
      }).toStrictEqual({ code: 0, linked: true, results: 2 });
    });

    it.runIf(POSIX).each([
      {
        why: "a FIFO",
        place: (path: string): void => {
          execFileSync("mkfifo", [path]);
        },
      },
      {
        why: "a link to nothing",
        place: (path: string): void => {
          symlinkSync("banana.json", path);
        },
      },
    ])("exits 2 with no case run, leaving $why in place", async ({ place }) => {
      const dir = workspace();
      const path = join(dir, "report.json");
      place(path);
      const before = { inode: lstatSync(path).ino, entries: readdirSync(dir) };

      const { code, stderr } = await command(dir, ["sort.bench.ts", "--output", "report.json"], {
        startChild: startsNoCase,
      });

      expect({
        code,
        error: linesOf(stderr).at(-1),
        after: { inode: lstatSync(path).ino, entries: readdirSync(dir) },
      }).toStrictEqual({ code: 2, error: naming("report.json"), after: before });
    });

    it("exits 2 with no case run, leaving no temporary file, when the first write fails", async () => {
      const dir = workspace();
      blockWrites(join(dir, "out/report.json"));

      const { code } = await command(dir, ["sort.bench.ts", "--output", "out/report.json"], {
        startChild: startsNoCase,
      });

      expect({ code, left: readdirSync(join(dir, "out")) }).toStrictEqual({
        code: 2,
        left: ["report.json"],
      });
    });

    it("keeps running past a failed write, saying nothing once a later write repairs it", async () => {
      const dir = workspace();
      const report = join(dir, "out/report.json");
      let started = 0;
      let writtenAtLastStart = 0;
      const failsOneWrite = starter((request, runtime, options) => {
        started += 1;
        if (started === 2) blockWrites(report);
        if (started === 3) unblockWrites(report);
        if (started === 4) writtenAtLastStart = reportAt(report).results.length;
        return measuresAll(runtime, request, options);
      });

      const { code, stderr } = await command(
        dir,
        ["--runtime", "node,bun", ...FILES, "--output", "out/report.json"],
        { startChild: failsOneWrite },
      );

      expect({
        code,
        writtenAtLastStart,
        results: reportAt(report).results.length,
        mentioned: stderr.includes("report.json"),
      }).toStrictEqual({
        code: 0,
        writtenAtLastStart: 3,
        results: 4,
        mentioned: false,
      });
    });

    it("exits 1 reporting a failed last write on stderr", async () => {
      const dir = workspace();
      const report = join(dir, "out/report.json");
      const blocksLastWrites = starter((request, runtime, options) => {
        if (request.id === "parse/fast") blockWrites(report);
        return measuresAll(runtime, request, options);
      });

      const { code, stderr } = await command(dir, [...FILES, "--output", "out/report.json"], {
        startChild: blocksLastWrites,
      });

      expect({ code, mentioned: stderr.includes("report.json") }).toStrictEqual({
        code: 1,
        mentioned: true,
      });
    });
  });
});
