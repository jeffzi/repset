import { beforeEach, vi } from "vitest";

/** The `globalThis` slot every copy of repset registers its cases in. */
export const REGISTRY = Symbol.for("repset.registry");

/** Empties the registry, so the next registration starts a fresh one. */
export function resetRegistry(): void {
  Reflect.deleteProperty(globalThis, REGISTRY);
}

/** Resets the modules and the registry before each test, so each test's fixture import registers its cases anew. */
export function useFreshRegistry(): void {
  beforeEach(() => {
    vi.resetModules();
    resetRegistry();
  });
}
