import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { gunzipSync } from "node:zlib";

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

/** A fresh directory named from `prefix`, holding `content` at `path` as an executable file, removed when the test ends. */
export function temporaryExecutable(prefix: string, path: string, content: string): string {
  const dir = temporaryProject(prefix, { [path]: content });
  chmodSync(join(dir, path), 0o755);
  return dir;
}

/** The UTF-8 text of `path` under `dir`. */
export function textAt(dir: string, path: string): string {
  return readFileSync(join(dir, path), "utf8");
}

/** Every file under `dir` by its path inside it, a gzip file read decompressed. */
export function textsIn(dir: string): Record<string, string> {
  const texts: Record<string, string> = {};
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const bytes = readFileSync(path);
    texts[relative(dir, path)] = (path.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString(
      "utf8",
    );
  }
  return texts;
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
