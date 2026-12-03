/** Busy worker processes that load the machine while a series runs, and the stop signals they hear. */
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";

import { thrownMessage } from "../../../src/utils.js";
import {
  runAll,
  type SeriesContext,
  type SeriesPlan,
  type SeriesStart,
  type SeriesWork,
} from "./accepted-runs.js";

/** The signals that stop a series under busy workers. */
const STOP_SIGNALS = ["SIGINT", "SIGTERM"] as const;

type StopSignal = (typeof STOP_SIGNALS)[number];

/** Where a series hears {@link STOP_SIGNALS}, as `process` does. */
export interface SignalSource {
  readonly on: (signal: StopSignal, listener: () => void) => unknown;
  readonly off: (signal: StopSignal, listener: () => void) => unknown;
}

/** Busy worker processes that load the machine while the series runs. */
export interface Workers {
  readonly processIds: readonly number[];
  /** Kills every worker and resolves once each has exited. */
  readonly stop: () => Promise<void>;
}

/** The script each busy worker runs: it spins one core until it is killed. */
const BUSY_LOOP = "for (;;) {}";

/** A started series and the load it runs beside. */
export interface LoadedSeries {
  readonly series: SeriesPlan;
  readonly start: SeriesStart;
  /** How many busy workers run beside every unit; 0 for none. */
  readonly load: number;
  /** Measures each unit and prints, reading the load and the stop through `context`. */
  readonly workOf: (context: SeriesContext) => SeriesWork;
}

/** What holding a series' load needs: how to start the workers and where a signal is heard. */
export interface LoadInput {
  readonly startWorkers: (count: number) => Promise<Workers>;
  /** Where a series under busy workers hears a signal to stop; `process` by default. */
  readonly signals?: SignalSource;
}

/**
 * Runs a started series beside its busy workers, stopping them when it ends, also when a unit fails
 * or measuring throws; under busy workers, a stop signal stops the workers at once and ends the
 * series once the unit in flight returns. The start load of a unit under busy workers is the one
 * read before they started.
 *
 * @param loaded - The series, where it begins, its load and how it measures each unit.
 * @param shared - The clock and the repository every unit shares.
 * @param input - Starts the workers and names where the signals are heard.
 * @returns What {@link runAll} returns; 2 when measuring threw, the workers failed to start or
 *   stop, or a signal stopped the series, each named on the work's error output.
 */
export async function runUnderLoad(
  loaded: LoadedSeries,
  shared: Pick<SeriesContext, "clock" | "root">,
  input: LoadInput,
): Promise<0 | 2> {
  const loadBeforeWorkers = loaded.load > 0 ? shared.clock.load() : undefined;
  const hold = holdLoad(loaded.load, input);
  const stopped = (): boolean => hold.signal() !== undefined;
  const context: SeriesContext = { ...shared, loadBeforeWorkers, stopped };
  const work = loaded.workOf(context);
  const report = (error: unknown): void => {
    work.printError(`${work.program}: ${thrownMessage(error)}`);
  };
  let status: 0 | 2 = 2;
  try {
    await hold.start();
    if (!stopped()) status = await runAll(loaded.series, work, context, loaded.start);
  } catch (error) {
    report(error);
  }
  try {
    await hold.release();
  } catch (error) {
    report(error);
    status = 2;
  }
  const signal = hold.signal();
  if (signal !== undefined) {
    work.printError(`${work.program}: stopped by ${signal}`);
    status = 2;
  }
  return status;
}

/** A series' busy workers and its hold on {@link STOP_SIGNALS} while they run. */
interface LoadHold {
  /** Starts the workers; none when the series runs under no load. */
  readonly start: () => Promise<void>;
  /** The first stop signal heard; `undefined` while none has come, and always under no load. */
  readonly signal: () => StopSignal | undefined;
  /** Stops the workers, rejecting with their stop's error, and stops listening for signals. */
  readonly release: () => Promise<void>;
}

/**
 * Holds `load` busy workers for a series, stopping them at the first stop signal, while the run in
 * flight goes on.
 *
 * @param load - How many workers the series runs beside; 0 listens for no signal.
 * @param input - Starts the workers, and names where the signals are heard.
 * @returns The hold; nothing starts until its `start` is called.
 */
function holdLoad(load: number, input: LoadInput): LoadHold {
  let workers: Workers | undefined;
  let stopping: Promise<void> | undefined;
  const stopWorkers = (): Promise<void> | undefined => {
    if (workers !== undefined) stopping ??= workers.stop();
    return stopping;
  };
  const listener = load > 0 ? listenForStop(input.signals ?? process, stopWorkers) : undefined;
  return {
    start: async () => {
      if (load > 0) workers = await input.startWorkers(load);
    },
    signal: () => listener?.signal(),
    release: async () => {
      try {
        await stopWorkers();
      } finally {
        listener?.close();
      }
    },
  };
}

/** A series' hold on {@link STOP_SIGNALS}. */
interface StopListener {
  /** The first signal heard; `undefined` while none has come. */
  readonly signal: () => StopSignal | undefined;
  readonly close: () => void;
}

/**
 * Listens for {@link STOP_SIGNALS}, stopping the busy workers at the first one heard, while the run
 * in flight goes on.
 *
 * @param signals - Where the signals are heard.
 * @param stopWorkers - Starts stopping the workers, returning the stop under way, or `undefined`
 *   while none has started; the series waits for that same stop later, where its error surfaces.
 * @returns Which signal was heard, and how to stop listening.
 */
function listenForStop(
  signals: SignalSource,
  stopWorkers: () => Promise<void> | undefined,
): StopListener {
  let heard: StopSignal | undefined;
  const listeners = STOP_SIGNALS.map((signal) => {
    const listener = (): void => {
      heard ??= signal;
      void stopWorkers()?.catch(() => undefined);
    };
    signals.on(signal, listener);
    return { signal, listener };
  });
  return {
    signal: () => heard,
    close: () => {
      for (const { signal, listener } of listeners) signals.off(signal, listener);
    },
  };
}

/**
 * Kills `child` and resolves once it has exited.
 *
 * @param child - A worker that started.
 */
async function killed(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => {
      resolve();
    });
  });
  child.kill("SIGKILL");
  await exited;
}

/**
 * Waits until `child` has started.
 *
 * @param child - A process just spawned.
 * @returns The process id once the process has started.
 * @throws The error `child` emitted when it could not start.
 * @throws Error when the process started without a process id.
 */
async function processIdOnceStarted(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      child.off("spawn", onSpawn);
      reject(error);
    };
    const onSpawn = (): void => {
      child.off("error", onError);
      if (child.pid === undefined) reject(new Error("the process started without a process id"));
      else resolve(child.pid);
    };
    child.once("spawn", onSpawn);
    child.once("error", onError);
  });
}

/**
 * Starts `count` busy worker processes, each spinning one core under this Node, one after another.
 *
 * @param count - How many workers to start.
 * @param spawnProcess - Spawns each worker, as `spawn` does.
 * @returns The workers, once each has started; they run until stopped, and `stop` rejects with the
 *   first error a worker emitted, once every worker has exited.
 * @throws Error naming the worker that cannot start, with the spawn error as its cause, once the
 *   workers already started have been killed and have exited.
 */
export async function startWorkers(
  count: number,
  spawnProcess: (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ) => ChildProcess = spawn,
): Promise<Workers> {
  const children: ChildProcess[] = [];
  const processIds: number[] = [];
  const errors: Error[] = [];
  for (let index = 0; index < count; index++) {
    const child = spawnProcess(process.execPath, ["-e", BUSY_LOOP], { stdio: "ignore" });
    let processId: number;
    try {
      processId = await processIdOnceStarted(child);
    } catch (error) {
      await Promise.all(children.map(killed));
      throw new Error(
        `busy worker ${index + 1} of ${count} cannot start: ${thrownMessage(error)}`,
        { cause: error },
      );
    }
    child.on("error", (error) => {
      errors.push(error);
    });
    children.push(child);
    processIds.push(processId);
  }
  return {
    processIds,
    stop: async () => {
      await Promise.all(children.map(killed));
      const [first] = errors;
      if (first !== undefined)
        throw new Error(`a busy worker failed: ${first.message}`, { cause: first });
    },
  };
}
