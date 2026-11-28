/**
 * How the Bun gap diagnosis sets up each cycle before its sides run: how far the cycle rotates its
 * sides, and the CPU affinity it gives the driver, which every child started afterwards inherits.
 * An interleaved run draws which cycles run pinned from a seed.
 */
import { howItEnded } from "../../src/children.js";
import { valueAt } from "../../src/utils.js";
import type { Dependencies } from "../diagnose-bun-gap.js";
import type { Options } from "./options.js";

/**
 * Runs `taskset -cp` on the driver with `args` before its process id.
 *
 * @param dependencies - The spawner and the driver's process id.
 * @param args - The arguments between `-cp` and the process id: a CPU list to set, or none to read.
 * @param failure - What the error says could not be done.
 * @returns What `taskset` printed.
 * @throws Error starting with `failure` when `taskset` cannot start or fails.
 */
function taskset(dependencies: Dependencies, args: readonly string[], failure: string): string {
  const run = dependencies.spawn("taskset", ["-cp", ...args, String(dependencies.environment.pid)]);
  if (run.error !== undefined) {
    throw new Error(`${failure}: ${run.error.message}`, { cause: run.error });
  }
  if (run.status !== 0) {
    const ended = howItEnded("taskset", {
      kind: "exit",
      code: run.status,
      signal: run.signal ?? null,
    });
    throw new Error(`${failure}: ${ended}`);
  }
  return run.stdout;
}

/**
 * Reads the CPUs the driver may run on, as `taskset` lists them.
 *
 * @param dependencies - The spawner and the driver's process id.
 * @returns The CPU list, such as `0-3`.
 * @throws Error naming the driver's process id when `taskset` cannot start, fails or prints no
 *   CPU list.
 */
function readAffinity(dependencies: Dependencies): string {
  const failure = `cannot read the CPU affinity of the driver, process ${dependencies.environment.pid}`;
  const printed = taskset(dependencies, [], failure);
  const list = /affinity list:\s*(\S+)/u.exec(printed)?.[1];
  if (list === undefined) throw new Error(`${failure}: taskset printed no CPU list`);
  return list;
}

/** How a cycle sets the driver's affinity before it runs each body. */
export type Affinity =
  | { readonly kind: "unchanged" }
  | { readonly kind: "pinned"; readonly cpu: number }
  | { readonly kind: "restored"; readonly cpus: string };

/**
 * Sets the driver's affinity as `affinity` says, so every child it starts afterwards inherits it.
 *
 * @param dependencies - The spawner and the driver's process id.
 * @param affinity - The affinity to set.
 * @returns The CPU the driver is pinned to, or `null` when it is not pinned.
 * @throws Error naming the CPU, or the CPU list, when `taskset` cannot start or fails.
 */
export function applyAffinity(dependencies: Dependencies, affinity: Affinity): number | null {
  if (affinity.kind === "unchanged") return null;
  if (affinity.kind === "restored") {
    taskset(
      dependencies,
      [affinity.cpus],
      `cannot set the driver's affinity back to the CPU list ${affinity.cpus}`,
    );
    return null;
  }
  taskset(dependencies, [String(affinity.cpu)], `cannot pin the driver to CPU ${affinity.cpu}`);
  return affinity.cpu;
}

const UINT64 = (1n << 64n) - 1n;

/**
 * Builds a generator of uniform numbers in [0, 1) that `seed` fully determines: the SplitMix64
 * sequence, which mixes all 64 bits of its state, so seeds that differ only above bit 32 still give
 * different sequences.
 *
 * @param seed - A non-negative safe integer.
 * @returns The generator; each call returns the next number.
 */
function seededRandom(seed: number): () => number {
  let state = BigInt(seed);
  return () => {
    state = (state + 0x9e_37_79_b9_7f_4a_7c_15n) & UINT64;
    let mixed = ((state ^ (state >> 30n)) * 0xbf_58_47_6d_1c_e4_e5_b9n) & UINT64;
    mixed = ((mixed ^ (mixed >> 27n)) * 0x94_d0_49_bb_13_31_11_ebn) & UINT64;
    mixed ^= mixed >> 31n;
    return Number(mixed >> 11n) / 2 ** 53;
  };
}

/** How one cycle runs: how far its sides rotate left, and the affinity it sets. */
export interface CycleSetup {
  readonly rotation: number;
  readonly affinity: Affinity;
}

/**
 * Plans every cycle of an interleaved run: half pinned and half unpinned, in a Fisher-Yates
 * shuffle drawn from `seed`. The k-th cycle of each half rotates its sides by k, so each side holds
 * each position equally often within each half, and the k-th pinned cycle pins CPU k mod `cpuCount`.
 *
 * @param cycles - The cycles per body, a multiple of twice the side count.
 * @param seed - The seed the order is drawn from.
 * @param cpuCount - The CPUs pinned cycles cycle through.
 * @param startingCpus - The CPU list unpinned cycles set the driver's affinity back to.
 * @returns One setup per cycle, in cycle order.
 */
function interleavedSetups(
  cycles: number,
  seed: number,
  cpuCount: number,
  startingCpus: string,
): CycleSetup[] {
  const pinned = Array.from({ length: cycles }, (_unused, cycle) => cycle < cycles / 2);
  const random = seededRandom(seed);
  for (let last = cycles - 1; last > 0; last -= 1) {
    const other = Math.floor(random() * (last + 1));
    [pinned[last], pinned[other]] = [valueAt(pinned, other), valueAt(pinned, last)];
  }
  const seen = { pinned: 0, unpinned: 0 };
  return pinned.map((isPinned) => {
    const half = isPinned ? "pinned" : "unpinned";
    const rotation = seen[half];
    seen[half] += 1;
    return {
      rotation,
      affinity: isPinned
        ? { kind: "pinned", cpu: rotation % cpuCount }
        : { kind: "restored", cpus: startingCpus },
    };
  });
}

/**
 * Plans every cycle of the run.
 *
 * @param dependencies - The spawner, the driver's process id and its CPU count.
 * @param options - The diagnosis's options; an interleaved run's `seed` is the one it orders its
 *   cycles by, and a run that does not interleave has `null`.
 * @returns One setup per cycle, in cycle order: cycle k rotates by k and, with `--pin`, pins CPU
 *   k mod the CPU count; an interleaved run's setups come from {@link interleavedSetups}.
 * @throws Error naming the driver's process id when an interleaved run cannot read its starting
 *   affinity.
 */
export function cycleSetups(dependencies: Dependencies, options: Options): CycleSetup[] {
  const { cpuCount } = dependencies.environment;
  if (options.seed !== null) {
    const startingCpus = readAffinity(dependencies);
    return interleavedSetups(options.cyclesPerBody, options.seed, cpuCount, startingCpus);
  }
  return Array.from({ length: options.cyclesPerBody }, (_unused, cycle) => ({
    rotation: cycle,
    affinity: options.pin ? { kind: "pinned", cpu: cycle % cpuCount } : { kind: "unchanged" },
  }));
}
