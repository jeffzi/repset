import { join } from "node:path";

import { onTestFinished, vi } from "vitest";

import { startChild as startBuiltChild } from "../dist/children.js";
import type { ChildRequest } from "../src/child-protocol.js";
import {
  findRuntime,
  type FoundRuntime,
  type Outcome,
  startChild,
  type StartOptions,
} from "../src/children.js";
import { namesWholeNumber } from "./config-error.js";
import { KILL_AFTER_MS } from "./spawn-limits.js";
import { temporaryDir } from "./temporary-dir.js";

/** How a runtime lookup is bounded when its probe must not be killed. */
export const LOOKUP = { timeout: KILL_AFTER_MS } as const;

export const NODE: FoundRuntime = {
  entry: "node",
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

/** Points the home directory at a fresh empty directory, returning where repset installs builds under it. */
export function emptyHome(): string {
  const home = temporaryDir("repset-home-");
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  return join(home, ".cache", "puppeteer");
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
