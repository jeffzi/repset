import { onTestFinished } from "vitest";

import {
  startChild as startBuiltChild,
  startReturnedValue as startBuiltReturnedValue,
} from "../dist/children.js";
import type { ChildRequest } from "../src/child-protocol.js";
import {
  findRuntime,
  type FoundRuntime,
  type Outcome,
  type ReturnedValueOutcome,
  startChild,
  type StartOptions,
  startReturnedValue,
} from "../src/children.js";
import type { ReturnedValueRequest } from "../src/returned-value.js";
import { namesWholeNumber } from "./config-error.js";
import { KILL_AFTER_MS } from "./spawn-limits.js";

/** How a runtime lookup is bounded when its probe must not be killed. */
export const LOOKUP = { timeout: KILL_AFTER_MS } as const;

export const NODE: FoundRuntime = {
  runtime: "node",
  executable: process.execPath,
  version: process.versions.node,
};

export const STOP_AFTER_MS = 300;

/** The `timeout` of a child that must be killed. */
export const SHORT_TIMEOUT_MS = 1000;

/** Matches `SHORT_TIMEOUT_MS` as a whole number. */
export const NAMES_SHORT_TIMEOUT = namesWholeNumber(SHORT_TIMEOUT_MS);

export const OUTPUT_TAIL_BYTES = 16 * 1024;

/** A signal that aborts `STOP_AFTER_MS` from now. */
export function stopSoon(): AbortSignal {
  const controller = new AbortController();
  setTimeout(() => {
    controller.abort();
  }, STOP_AFTER_MS);
  return controller.signal;
}

/** Runs `start` and returns what it resolved to with the milliseconds it took. */
export async function timed<T>(start: () => Promise<T>): Promise<[T, number]> {
  const started = performance.now();
  const outcome = await start();
  return [outcome, performance.now() - started];
}

/** Runs `request` in a Node child started from the built child entry, importing `nodeImport` first when given. */
export async function onBuiltNode(request: ChildRequest, nodeImport?: string): Promise<Outcome> {
  return startBuiltChild(NODE, request, { timeout: KILL_AFTER_MS, nodeImport });
}

/** Runs `request` on `runtime` from `entry`, killed after `KILL_AFTER_MS` and importing nothing unless `options` says otherwise. */
export async function startFrom<R extends ChildRequest>(
  runtime: FoundRuntime,
  entry: string,
  request: R,
  options: Partial<StartOptions> = {},
): Promise<Outcome<R["mode"]>> {
  return startChild(runtime, request, {
    timeout: KILL_AFTER_MS,
    nodeImport: undefined,
    entry,
    ...options,
  });
}

/** Asks `runtime` for what the requested case returns, killed after `KILL_AFTER_MS` unless `options` says otherwise. */
export async function startCheck(
  runtime: FoundRuntime,
  request: ReturnedValueRequest,
  options: Partial<StartOptions> = {},
): Promise<ReturnedValueOutcome> {
  return startReturnedValue(runtime, request, {
    timeout: KILL_AFTER_MS,
    nodeImport: "tsx",
    ...options,
  });
}

/** Asks a Node child for what the requested case returns, from the built `dist/children.js`, importing `nodeImport` first when given. */
export async function onBuiltNodeCheck(
  request: ReturnedValueRequest,
  nodeImport?: string,
): Promise<ReturnedValueOutcome> {
  return startBuiltReturnedValue(NODE, request, { timeout: KILL_AFTER_MS, nodeImport });
}

/** The cases of the `streams.ts` child fixture that stop their stdout from ever reporting its end. */
export const STREAM_ENDINGS = [
  { act: "replaced stdout's write with one that never calls back", id: "replaces-write" },
  { act: "replaced stdout's end with one that never calls back", id: "replaces-end" },
  { act: "ended stdout", id: "ends-stdout" },
] as const;

/** The cases of the `streams.ts` child fixture that print more than a pipe holds. */
export const MEGABYTE_ENDINGS = [
  { act: "left stdout open", id: "prints-a-megabyte" },
  { act: "ended stdout", id: "ends-with-a-megabyte" },
] as const;

/** The end of what those cases print on stdout, which their stderr never prints. */
export const MEGABYTE_END = `${"o".repeat(3)}last\n`;

/** The outcome of the `list` case of a `returned.ts` fixture, its output matching `output`. */
export function listReturned(output: unknown = ""): object {
  return {
    status: "ok",
    result: {
      status: "ok",
      returned: { shape: '[0,0,"kiwi"]', numbers: [1, 0.5] },
    },
    output,
  };
}

/** The outcome of a case whose result holds `returned` in place of an encoding. */
export function returnedInstead(returned: string | null): object {
  return { status: "ok", result: { status: "ok", returned }, output: "" };
}

/** Whether `outcome` holds the whole encoding of the `large` case of a `returned.ts` fixture, without printing it. */
export function isLargeReturned(outcome: ReturnedValueOutcome): boolean {
  const returned = outcome.status === "ok" ? outcome.result.returned : null;
  return (
    returned !== null &&
    typeof returned === "object" &&
    returned.shape === JSON.stringify("€".repeat(4_000_000))
  );
}

/** Makes this process report `platform` and `arch` until the test ends. */
export function runOn(platform: NodeJS.Platform, arch: NodeJS.Architecture): void {
  const saved = {
    platform: Object.getOwnPropertyDescriptor(process, "platform"),
    arch: Object.getOwnPropertyDescriptor(process, "arch"),
  };
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  Object.defineProperty(process, "arch", { value: arch, configurable: true });
  onTestFinished(() => {
    if (saved.platform !== undefined) Object.defineProperty(process, "platform", saved.platform);
    if (saved.arch !== undefined) Object.defineProperty(process, "arch", saved.arch);
  });
}

const found = new Map<string, FoundRuntime>();

/** The Chromium entry `entry` as the lookup finds it, looked up once per file. */
export async function chromiumFound(
  entry: Parameters<typeof findRuntime>[0] = "chromium",
): Promise<FoundRuntime> {
  const cached = found.get(entry);
  if (cached !== undefined) return cached;
  const looked = await findRuntime(entry, LOOKUP);
  found.set(entry, looked);
  return looked;
}
