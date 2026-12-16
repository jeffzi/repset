import { realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { isRecord } from "../utils.js";

/** The path prefix of every file URL, which leaves the rest of the server's paths free. */
const FILES = "/@fs";

/**
 * The path prefix of every file URL whose file has a host, a Windows UNC path. The host is the
 * first segment after it, so a path that starts with `//` is never read as a host.
 */
const HOSTED_FILES = "/@unc";

/**
 * The file path of a file URL path of the server.
 *
 * @param urlPath - A URL path, or a path with a query, that may hold a file URL of the server.
 * @returns The file's path, or `undefined` when `urlPath` holds none, or none this platform reads.
 */
export function pathOf(urlPath: string): string | undefined {
  const { pathname } = new URL(urlPath, "http://localhost");
  let fileUrl: string;
  if (pathname.startsWith(`${FILES}/`)) {
    fileUrl = `file://${pathname.slice(FILES.length)}`;
  } else if (pathname.startsWith(`${HOSTED_FILES}/`)) {
    fileUrl = `file://${pathname.slice(HOSTED_FILES.length + 1)}`;
  } else {
    return undefined;
  }
  try {
    return fileURLToPath(fileUrl);
  } catch {
    return undefined;
  }
}

/**
 * Percent-encodes each apostrophe and backslash, so the text reads as written inside a
 * single-quoted specifier: an apostrophe would end it, and a backslash would start an escape.
 *
 * @param text - Part of a URL.
 * @returns The text, encoded.
 */
export function quotable(text: string): string {
  return text.replaceAll("'", "%27").replaceAll("\\", "%5C");
}

/**
 * The URL path of `file`, `quotable` so it can stand in a single-quoted specifier.
 *
 * @param file - An absolute path. A Windows UNC path keeps its host in the URL path.
 * @returns The URL path `pathOf` turns back into `file`.
 */
export function servedPath(file: string): string {
  const { host, pathname } = pathToFileURL(file);
  const prefix = host === "" ? FILES : `${HOSTED_FILES}/${host}`;
  return quotable(`${prefix}${pathname}`);
}

/**
 * The real path of `path`, or `path` itself when it cannot be resolved for any reason; the server's
 * own `realpath` of a requested file reports the cause.
 */
export function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Whether `path` is `root` or lies inside it. */
export function isUnder(root: string, path: string): boolean {
  const rest = relative(root, path);
  return rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}

/**
 * The directory of the nearest `package.json` above `file`.
 *
 * @param file - A real path.
 * @returns The directory, or the file's own directory when no folder above holds a `package.json`.
 * @throws Error when a `package.json` exists but cannot be resolved, such as a link to itself, so
 *   that no folder above it is taken for the package directory.
 */
export function packageDir(file: string): string {
  let dir = dirname(file);
  for (;;) {
    try {
      realpathSync(join(dir, "package.json"));
      return dir;
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    const parent = dirname(dir);
    if (parent === dir) return dirname(file);
    dir = parent;
  }
}

/** Whether `error` says a path or one of its parents does not exist. */
export function isMissing(error: unknown): boolean {
  const code = isRecord(error) ? error["code"] : undefined;
  return code === "ENOENT" || code === "ENOTDIR";
}
