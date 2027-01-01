import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { temporaryProject } from "../temporary-dir.js";

/** A directory name holding every character a URL path encodes differently from a file path. */
export const AWKWARD_DIR = "a b#c%d'e é";

export const EMPTY_MODULE = "export {};\n";

/** A fresh project holding `files`, at its real path, since the server names files by the real path. */
export function project(files: Readonly<Record<string, string>>): string {
  return realpathSync(temporaryProject("repset-page-", files));
}

/** A fresh project holding `files`, with the path of its `entry.js`. */
export function projectEntry(files: Readonly<Record<string, string>>): {
  dir: string;
  entry: string;
} {
  const dir = project(files);
  return { dir, entry: join(dir, "entry.js") };
}

/** A working directory, a benchmark file's directory, a linked package and a file outside all three, each apart. */
export function spreadProject(): string {
  const root = project({
    "cwd/notes.txt": "cwd",
    "bench/entry.js": 'import "fruit";\n',
    "bench/sibling.txt": "bench",
    "store/fruit/package.json": JSON.stringify({
      name: "fruit",
      type: "module",
      exports: "./dist/index.js",
    }),
    "store/fruit/dist/index.js": EMPTY_MODULE,
    "store/fruit/assets/seed.txt": "fruit",
    "outside/secret.txt": "secret",
  });
  mkdirSync(join(root, "bench/node_modules"));
  symlinkSync(join(root, "store/fruit"), join(root, "bench/node_modules/fruit"), "junction");
  symlinkSync(join(root, "outside/secret.txt"), join(root, "bench/escape.txt"));
  return root;
}
