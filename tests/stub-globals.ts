import { vi } from "vitest";

/** The globals of a WebKit page, told apart from a Chromium page's by its navigator's vendor alone. */
export const WEBKIT_GLOBALS = {
  process: undefined,
  navigator: { vendor: "Apple Computer, Inc." },
};

/** Stubs each entry of `globals` on `globalThis` until the running test ends. */
export function stubGlobals(globals: Readonly<Record<string, unknown>>): void {
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
}
