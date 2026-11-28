import { describe, expect, it } from "vitest";

import { cpuRecordHooks, type CpuRecordIo } from "../../../scripts/diagnose-bun-gap/cpu-record.js";

const RECORD_FILE = "/records/cpu.jsonl";
const MAIN = process.pid;
const WORKER = process.pid + 1;
const STATE = { values: [3, 1, 2] };

/** Builds a read error carrying a Node errno code, as `readFileSync` and `readdirSync` report it. */
function readError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: no such file`), { code });
}

/** A `/proc` stat line for thread `tid` whose `processor` field is `cpu`. */
function statLine(tid: number, cpu: number): string {
  const beforeCpu = ["S", ...Array.from({ length: 35 }, (_, index) => String(index + 1))];
  const afterCpu = Array.from({ length: 13 }, () => "0");
  return `${tid} (node) ${[...beforeCpu, String(cpu), ...afterCpu].join(" ")}\n`;
}

interface Write {
  readonly path: string;
  readonly text: string;
}

interface FakeProc {
  readonly io: CpuRecordIo;
  readonly reads: string[];
  readonly writes: Write[];
}

/**
 * A fake of this process's `/proc` holding a stat file for each thread in `cpus`, or no `/proc`
 * at all when `cpus` is undefined. `/proc/self` stands for `/proc/<pid>`, as on Linux.
 */
function fakeProc(env: Readonly<Record<string, string>>, cpus?: Map<number, number>): FakeProc {
  const reads: string[] = [];
  const writes: Write[] = [];
  const own = (path: string): string => path.replace(/^\/proc\/self\//, `/proc/${MAIN}/`);
  const cpuOf = (tid: number): number => {
    const cpu = cpus?.get(tid);
    if (cpu === undefined) {
      throw readError("ENOENT");
    }
    return cpu;
  };
  const io: CpuRecordIo = {
    env,
    readText: (path) => {
      reads.push(path);
      const match = /^\/proc\/(\d+)(?:\/task\/(\d+))?\/stat$/.exec(own(path));
      if (match?.[1] !== String(MAIN)) {
        throw readError("ENOENT");
      }
      const tid = Number(match[2] ?? MAIN);
      return statLine(tid, cpuOf(tid));
    },
    listDir: (path) => {
      reads.push(path);
      if (cpus === undefined || own(path) !== `/proc/${MAIN}/task`) {
        throw readError("ENOENT");
      }
      return [...cpus.keys()].map(String);
    },
    appendText: (path, text) => {
      writes.push({ path, text });
    },
  };
  return { io, reads, writes };
}

/** Parses each write as one JSON line, keeping the path it went to. */
function records(writes: readonly Write[]): { path: string; endsLine: boolean; record: unknown }[] {
  return writes.map(({ path, text }) => {
    const record: unknown = JSON.parse(text);
    return { path, endsLine: text.endsWith("\n") && !text.slice(0, -1).includes("\n"), record };
  });
}

describe("cpuRecordHooks", () => {
  it.each([
    { case: "DIAGNOSE_CPU_FILE names a path", env: { DIAGNOSE_CPU_FILE: RECORD_FILE } },
    { case: "DIAGNOSE_CPU_FILE is unset", env: {} },
  ])("returns the state the given setup builds when $case", ({ env }) => {
    const { io } = fakeProc(env, new Map([[MAIN, 2]]));
    const hooks = cpuRecordHooks(() => STATE, io);

    const state = hooks.setup();

    expect(state).toBe(STATE);
  });

  describe("when DIAGNOSE_CPU_FILE names a path", () => {
    it("appends one JSON line of the CPUs read at setup and at teardown", () => {
      const cpus = new Map([[MAIN, 2]]);
      const { io, writes } = fakeProc({ DIAGNOSE_CPU_FILE: RECORD_FILE }, cpus);
      const hooks = cpuRecordHooks(() => STATE, io);

      const state = hooks.setup();
      cpus.set(MAIN, 5).set(WORKER, 7);
      hooks.teardown?.(state);

      expect(records(writes)).toStrictEqual([
        {
          path: RECORD_FILE,
          endsLine: true,
          record: { cpuStart: 2, cpuEnd: 5, threadCpus: [5, 7] },
        },
      ]);
    });

    it("records null for each reading when /proc does not exist", () => {
      const { io, writes } = fakeProc({ DIAGNOSE_CPU_FILE: RECORD_FILE });
      const hooks = cpuRecordHooks(() => STATE, io);

      const state = hooks.setup();
      hooks.teardown?.(state);

      expect(records(writes)).toStrictEqual([
        {
          path: RECORD_FILE,
          endsLine: true,
          record: { cpuStart: null, cpuEnd: null, threadCpus: null },
        },
      ]);
    });
  });

  describe("when DIAGNOSE_CPU_FILE names no path", () => {
    it.each([
      { case: "unset", env: {} },
      { case: "empty", env: { DIAGNOSE_CPU_FILE: "" } },
    ])("reads no /proc file and writes nothing when $case", ({ env }) => {
      const { io, reads, writes } = fakeProc(env, new Map([[MAIN, 2]]));
      const hooks = cpuRecordHooks(() => STATE, io);

      const state = hooks.setup();
      hooks.teardown?.(state);

      expect({ reads, writes }).toStrictEqual({ reads: [], writes: [] });
    });
  });
});
