import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, beforeAll, onTestFinished } from "vitest";

function createDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function removeDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

/** A fresh directory named from `prefix`, removed when the test ends. */
export function temporaryDir(prefix: string): string {
  const dir = createDir(prefix);
  onTestFinished(() => {
    removeDir(dir);
  });
  return dir;
}

/** A fresh directory named from `prefix`, holding each of `files` at its relative path, removed when the test ends. */
export function temporaryProject(prefix: string, files: Readonly<Record<string, string>>): string {
  const dir = temporaryDir(prefix);
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return dir;
}

/** The UTF-8 text of `path` under `dir`. */
export function textAt(dir: string, path: string): string {
  return readFileSync(join(dir, path), "utf8");
}

/** A fresh directory named from `prefix`, created before the suite's tests and removed after them. */
export function suiteTemporaryDir(prefix: string): { readonly path: string } {
  let dir = "";
  beforeAll(() => {
    dir = createDir(prefix);
  });
  afterAll(() => {
    removeDir(dir);
  });
  return {
    get path(): string {
      return dir;
    },
  };
}
