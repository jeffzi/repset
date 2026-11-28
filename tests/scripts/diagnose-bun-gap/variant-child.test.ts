import { describe, expect, it } from "vitest";

import { lastCpu, threadCpus } from "../../../scripts/diagnose-bun-gap/cpu-record.js";

const PID = 1234;

/** A `/proc/<pid>/stat` line for `PID` whose command name is `name` and whose `processor` field is `cpu`. */
function statLine(name: string, cpu: string): string {
  const beforeCpu = ["R", ...Array.from({ length: 35 }, (_, index) => String(index + 1))];
  const afterCpu = Array.from({ length: 13 }, () => "0");
  return `${PID} (${name}) ${[...beforeCpu, cpu, ...afterCpu].join(" ")}\n`;
}

/** Builds a read error carrying a Node errno code, as `readFileSync` reports it. */
function readError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: cannot open /proc/${PID}/stat`), { code });
}

/** A reader that holds only `/proc/<PID>/stat` with `text`, and fails with ENOENT for any other path. */
function procWith(text: string): (path: string) => string {
  return (path) => {
    if (path !== `/proc/${PID}/stat`) {
      throw readError("ENOENT");
    }
    return text;
  };
}

describe("lastCpu", () => {
  describe("when the stat line is well formed", () => {
    it.each([
      { case: "a plain command name", name: "node" },
      { case: "a command name with spaces and parentheses", name: "my (odd) 7 name)" },
    ])("returns the processor field after $case", ({ name }) => {
      const read = procWith(statLine(name, "5"));

      const cpu = lastCpu(PID, read);

      expect(cpu).toBe(5);
    });
  });

  describe("when the stat file is missing", () => {
    it("returns null", () => {
      const read = procWith(statLine("node", "5"));

      const cpu = lastCpu(PID + 1, read);

      expect(cpu).toBeNull();
    });
  });

  describe("when the stat line is malformed", () => {
    it.each([
      { case: "too few fields after the command name", line: `${PID} (node) R 1 2 3\n` },
      { case: "a negative processor field", line: statLine("node", "-1") },
      { case: "a non-integer processor field", line: statLine("node", "2.5") },
      { case: "no command name", line: statLine("node", "5").replaceAll(/[()]/g, "") },
    ])("throws naming the line it read, with $case", ({ line }) => {
      const read = procWith(line);

      const act = (): number | null => lastCpu(PID, read);

      expect(act).toThrow(line.trim());
    });
  });

  describe("when reading fails for another reason", () => {
    it("propagates the read error", () => {
      const denied = readError("EACCES");
      const read = (): string => {
        throw denied;
      };

      const act = (): number | null => lastCpu(PID, read);

      expect(act).toThrow(denied);
    });
  });
});

const TASK_DIR = "/proc/self/task";

/** A reader over `/proc/self/task/<threadId>/stat` for each thread in `cpus`, failing with ENOENT elsewhere. */
function tasksWith(cpus: Readonly<Record<string, string>>): (path: string) => string {
  return (path) => {
    const threadId = Object.keys(cpus).find((key) => path === `${TASK_DIR}/${key}/stat`);
    if (threadId === undefined) {
      throw readError("ENOENT");
    }
    return statLine("node", cpus[threadId] ?? "");
  };
}

/** A lister that holds only `/proc/self/task` with `threadIds`, and fails with ENOENT for any other path. */
function taskDirWith(threadIds: readonly string[]): (path: string) => readonly string[] {
  return (path) => {
    if (path !== TASK_DIR) {
      throw readError("ENOENT");
    }
    return threadIds;
  };
}

describe("threadCpus", () => {
  describe("when every listed thread has a stat file", () => {
    it("returns each thread's processor field in listing order", () => {
      const read = tasksWith({ "1234": "3", "1240": "0", "1251": "6" });
      const list = taskDirWith(["1234", "1240", "1251"]);

      const cpus = threadCpus(read, list);

      expect(cpus).toStrictEqual([3, 0, 6]);
    });
  });

  describe("when a thread ends between the listing and its stat read", () => {
    it("skips that thread", () => {
      const read = tasksWith({ "1234": "3", "1251": "6" });
      const list = taskDirWith(["1234", "1240", "1251"]);

      const cpus = threadCpus(read, list);

      expect(cpus).toStrictEqual([3, 6]);
    });
  });

  describe("when /proc/self/task does not exist", () => {
    it("returns null", () => {
      const read = tasksWith({});
      const noProc = (): readonly string[] => {
        throw readError("ENOENT");
      };

      const cpus = threadCpus(read, noProc);

      expect(cpus).toBeNull();
    });
  });

  describe("when a read fails for a reason other than a missing file", () => {
    const denied = readError("EACCES");
    const deny = (): never => {
      throw denied;
    };

    it.each([
      { case: "listing the threads", read: tasksWith({ "1234": "3" }), list: deny },
      { case: "reading a thread's stat file", read: deny, list: taskDirWith(["1234"]) },
    ])("propagates the error from $case", ({ read, list }) => {
      const act = (): readonly number[] | null => threadCpus(read, list);

      expect(act).toThrow(denied);
    });
  });
});
