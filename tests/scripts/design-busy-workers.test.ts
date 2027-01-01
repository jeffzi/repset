import { ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { startWorkers, type Workers } from "../../scripts/design/contests/busy-workers.js";
import { isAlive } from "../design-runs/design-series.js";
import { temporaryDir } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

/** Starts three workers whose second spawns a missing executable, recording every child spawned. */
async function startWithSecondMissing(spawned: ChildProcess[]): Promise<Workers> {
  const missing = join(temporaryDir("design-busy-workers-"), "banana");
  return startWorkers(3, (command, args, options) => {
    const child = spawn(spawned.length === 1 ? missing : command, args, options);
    spawned.push(child);
    return child;
  });
}

describe("startWorkers", () => {
  describe("when a worker starts without a process id", () => {
    it("rejects naming the worker out of those asked for", async () => {
      const workers = startWorkers(2, () => {
        const child = new ChildProcess();
        setImmediate(() => child.emit("spawn"));
        return child;
      });

      await expect(workers).rejects.toThrow(wordsInOrder(1, 2));
    });
  });

  describe("when a worker emits an error once started", () => {
    it("rejects the stop naming the error, with it as the cause", async () => {
      const spawned: ChildProcess[] = [];
      const workers = await startWorkers(1, (command, args, options) => {
        const child = spawn(command, args, options);
        spawned.push(child);
        return child;
      });
      const error = new Error("banana");
      for (const child of spawned) child.emit("error", error);

      const stop = workers.stop();

      await expect(stop).rejects.toMatchObject({
        cause: error,
        message: expect.stringMatching(wordsInOrder("banana")),
      });
    });
  });

  describe("when a worker has already exited", () => {
    it("stops the others", async () => {
      const spawned: ChildProcess[] = [];
      const workers = await startWorkers(2, (command, args, options) => {
        const child = spawn(command, args, options);
        spawned.push(child);
        return child;
      });
      const [first] = spawned;
      if (first === undefined) throw new Error("expected a worker");
      const exited = new Promise((resolve) => first.once("exit", resolve));
      first.kill("SIGKILL");
      await exited;

      await workers.stop();

      expect(workers.processIds.filter(isAlive)).toStrictEqual([]);
    });
  });

  describe("when a worker cannot start", () => {
    it("rejects naming the worker and the spawn error, with that error as the cause", async () => {
      const workers = startWithSecondMissing([]);

      await expect(workers).rejects.toMatchObject({
        cause: { code: "ENOENT" },
        message: expect.stringMatching(wordsInOrder(2, 3, "banana", "ENOENT")),
      });
    });

    it("stops the workers already started before rejecting", async () => {
      const spawned: ChildProcess[] = [];

      await startWithSecondMissing(spawned).catch(() => undefined);

      expect({
        spawned: spawned.length,
        alive: spawned.filter((child) => child.pid !== undefined && isAlive(child.pid)).length,
      }).toStrictEqual({ spawned: 2, alive: 0 });
    });
  });
});
