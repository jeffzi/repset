import { extname } from "node:path";

import type { StaticImport } from "es-module-lexer";

import type { BrowserRuntime } from "../measure/runtime.js";

/** The extensions of the files the server sends as JavaScript. */
export const MODULES: ReadonlySet<string> = new Set([".js", ".mjs", ".ts", ".mts"]);

const COMMONJS_EXTENSIONS: ReadonlySet<string> = new Set([".cjs", ".cts"]);

export const COMMONJS_CAUSE = "it is a CommonJS module, and a browser loads only ES modules";

const NOT_JAVASCRIPT_CAUSE = "it is not JavaScript, so a browser cannot import it";

const WEBKIT_CSS_CAUSE = "it is a stylesheet, and WebKit cannot import CSS";

/** The files a browser imports only with a `type` attribute, by extension: the type, and what the file is. */
const TYPED_IMPORTS: ReadonlyMap<string, { readonly type: string; readonly what: string }> =
  new Map([
    [".css", { type: "css", what: "a stylesheet" }],
    [".json", { type: "json", what: "JSON" }],
  ]);

function hasType(entry: StaticImport, type: string): boolean {
  return entry.attributes?.some(([key, value]) => key === "type" && value === type) ?? false;
}

/** Whether `extension` is `.css` and `browser` cannot import a stylesheet, even with `type: "css"`. */
function lacksCssImport(extension: string, browser: BrowserRuntime): boolean {
  return extension === ".css" && browser === "webkit";
}

/**
 * Why a browser cannot import a file as JavaScript.
 *
 * @param extension - The file's extension, one not in `MODULES`.
 * @param browser - The browser.
 * @returns The cause, naming the `type` attribute the import lacks when one would make it load.
 */
export function refusalCause(extension: string, browser: BrowserRuntime): string {
  if (lacksCssImport(extension, browser)) return WEBKIT_CSS_CAUSE;
  const typed = TYPED_IMPORTS.get(extension);
  if (typed !== undefined) {
    return `it is ${typed.what}, which a browser imports only with { type: "${typed.type}" }`;
  }
  return COMMONJS_EXTENSIONS.has(extension) ? COMMONJS_CAUSE : NOT_JAVASCRIPT_CAUSE;
}

/**
 * Why a browser cannot load a static import as written.
 *
 * @param entry - The import.
 * @param target - The path of the file it resolves to.
 * @param browser - The browser.
 * @returns The cause when `target` is not a `.js`, `.mjs`, `.ts`, `.mts`, `.json` or `.css` file, is a
 *   `.json` or `.css` file and `entry` lacks the matching `type` attribute, or is a `.css` file and
 *   `browser` is WebKit; `undefined` when the browser can load it.
 */
export function staticRefusal(
  entry: StaticImport,
  target: string,
  browser: BrowserRuntime,
): string | undefined {
  const extension = extname(target);
  if (MODULES.has(extension)) return undefined;
  const typed = TYPED_IMPORTS.get(extension);
  const loads = typed !== undefined && hasType(entry, typed.type);
  if (loads && !lacksCssImport(extension, browser)) return undefined;
  return refusalCause(extension, browser);
}
