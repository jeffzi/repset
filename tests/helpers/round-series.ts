/** Fakes for tests of the design scripts that measure in rounds and keep a header. */
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import type { QuietClock } from "../../scripts/design/contests/accepted-runs.js";

/** A one-minute load under the quiet threshold. */
export const QUIET = 0.5;

/** The machine a fake script runs on: its clock and load, its project root, and what each process does to the load. */
export interface Machine {
  clock?: QuietClock;
  root?: string;
  afterProcess?: () => void;
}

/** The lines of the header a script keeps in `out`, its one `.txt` file. */
export function headerLines(out: string): string[] {
  const names = readdirSync(out).filter((name) => name.endsWith(".txt"));
  const [name] = names;
  if (names.length !== 1 || name === undefined) {
    throw new Error(`expected one header in ${out}, found [${names.join(", ")}]`);
  }
  return readFileSync(join(out, name), "utf8").trimEnd().split("\n");
}

/** The printed `lines` after the header kept in `out`. */
export function afterHeader(lines: readonly string[], out: string): string[] {
  return lines.slice(headerLines(out).length);
}

/** The tables in `lines`, each the run of lines between blank lines. */
export function tablesIn(lines: readonly string[]): string[][] {
  const tables: string[][] = [];
  let table: string[] = [];
  for (const line of [...lines, ""]) {
    if (line.trim() !== "") {
      table.push(line);
    } else if (table.length > 0) {
      tables.push(table);
      table = [];
    }
  }
  return tables;
}

/** A fake machine: its clock, the sleeps it was asked for, and the hook each process calls. */
export interface FakeMachine {
  readonly sleeps: number[];
  readonly clock: QuietClock;
  readonly afterProcess: () => void;
}

/** A machine whose load reads 0.5 at first and after any sleep, and once a process of a round's try runs, that try's end load from `endLoads`, the last one forever. */
export function fakeMachine(endLoads: readonly number[], countsPerRound: number): FakeMachine {
  let load = QUIET;
  let now = 0;
  let processes = 0;
  const sleeps: number[] = [];
  return {
    sleeps,
    clock: {
      load: () => load,
      now: () => now,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        now += ms;
        load = QUIET;
        await Promise.resolve();
      },
    },
    afterProcess: () => {
      const tryIndex = Math.floor(processes / countsPerRound);
      processes += 1;
      load = endLoads[Math.min(tryIndex, endLoads.length - 1)] ?? QUIET;
    },
  };
}

/** The relative paths of every file under `dir`. */
export function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((path) =>
    statSync(join(dir, path)).isFile(),
  );
}

/** Replaces each file directly in `dir` whose name `pattern` matches with its `.gz`, as a published set holds it. */
export function compressMatching(dir: string, pattern: RegExp): void {
  for (const name of readdirSync(dir).filter((entry) => pattern.test(entry))) {
    writeFileSync(join(dir, `${name}.gz`), gzipSync(readFileSync(join(dir, name))));
    rmSync(join(dir, name));
  }
}
