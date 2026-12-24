import { vi } from "vitest";

/** Stubs each entry of `globals` on `globalThis` until the running test ends. */
export function stubGlobals(globals: Readonly<Record<string, unknown>>): void {
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
}
