import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The repository root, where the tests start processes from. */
export const ROOT = fileURLToPath(new URL("../", import.meta.url));

const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));

/** The absolute path of `dir` under `tests/fixtures/`, or of the entry `names` give inside it. */
export function fixturePath(dir: string, ...names: readonly string[]): string {
  return join(FIXTURES, dir, ...names);
}

/** The absolute path of the child fixture `name`. */
export function childFixture(name: string): string {
  return fixturePath("child", name);
}

/** The absolute path of the page fixture `name`. */
export function pageFixture(name: string): string {
  return fixturePath("page", name);
}

/** The absolute path of the children fixture `name`. */
export function childrenFixture(name: string): string {
  return fixturePath("children", name);
}

/** The absolute path of the config fixture `name`. */
export function configFixture(name: string): string {
  return fixturePath("config", name);
}

/** The absolute path of the discovery fixture `name`. */
export function discoveryFixture(name: string): string {
  return fixturePath("discovery", name);
}
