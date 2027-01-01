import type { DynamicImport, Import } from "es-module-lexer";

import type { Edit } from "./module-edits.js";

/** Takes a dynamic import's options, and drops the ones that ask for the `css` type. */
const WITHOUT_CSS_TYPE = '((options) => (options?.with?.type === "css" ? undefined : options))';

/**
 * The start of a template literal that marks it as a specifier the page's browser loads as written:
 * a relative path, or a URL the browser loads itself.
 */
const LOADED_AS_WRITTEN = /^(?:\.\.?\/|(?:https?|data|blob):)/u;

/** A module's `#!` line and the blank space after it, which no code may come before. */
const HASHBANG = /^\uFEFF?#!.*\s*/u;

/**
 * Drops the `css` type from a dynamic import's options when the import runs.
 *
 * WebKit rejects an import of that type before it asks for the file, with an error that names neither
 * the file nor its importer. Without the type it asks for the file, whose refusal names both.
 *
 * @param entry - The import.
 * @returns The edits, none when the import has no options.
 */
export function cssTypeEdits(entry: DynamicImport): Edit[] {
  const { attributesStart: start, importEnd } = entry;
  if (start === -1) return [];
  const close = importEnd - 1;
  return [
    { start, end: start, text: `${WITHOUT_CSS_TYPE}(` },
    { start: close, end: close, text: ")" },
  ];
}

/** Whether only running `entry` tells what it loads, and its text does not show that the browser can load it. */
function isComputed(entry: Import): entry is DynamicImport {
  if (entry.type !== "dynamic") return false;
  if (entry.specifier === undefined) return true;
  // The lexer writes each substitution of a template literal as a `*`.
  const [beforeSubstitution = ""] = entry.specifier.split("*", 1);
  return entry.glob && !LOADED_AS_WRITTEN.test(beforeSubstitution);
}

/**
 * The function a module passes its computed specifiers through.
 *
 * It returns a specifier the browser loads as written, and a value that is neither a string nor a
 * `URL`, untouched. It asks the server for the URL of any other, once, and the request is
 * synchronous so that the import runs in its own place in the module.
 *
 * It is a declaration, so a module in an import cycle can use it before its own code runs. It reads
 * every global from `globalThis`, since the module may declare a `URL` of its own.
 *
 * @param name - The function's name.
 * @param question - The URL to ask, to which the encoded specifier is added.
 * @returns The function, on one line.
 */
function resolverCode(name: string, question: string): string {
  return [
    `function ${name}(specifier) {`,
    "const { URL, XMLHttpRequest, URLSearchParams } = globalThis;",
    'const isText = typeof specifier === "string";',
    "if (!isText && !(specifier instanceof URL)) return specifier;",
    "const text = isText ? specifier : specifier.href;",
    // A path the server itself gave, such as the `pathname` of a module's URL, loads as it is.
    String.raw`if (/^(?:\.\.?|\/@fs|\/@unc)\//.test(text)) return specifier;`,
    `const urls = (${name}.urls ??= { __proto__: null });`,
    "if (urls[text] !== undefined) return urls[text];",
    "if (/^(?:https?|data|blob):$/.test(URL.parse(text)?.protocol)) return specifier;",
    "const request = new XMLHttpRequest();",
    `request.open("GET", ${JSON.stringify(question)} + new URLSearchParams({ specifier: text }), false);`,
    "request.send();",
    "return request.status === 200 ? (urls[text] = request.responseText) : specifier;",
    "}",
  ].join(" ");
}

/**
 * Makes a module's computed dynamic imports load what a quoted import of the same specifier loads.
 *
 * @param code - The module's code.
 * @param imports - The module's imports.
 * @param question - The URL that answers with the URL to load a specifier from, once `specifier` is
 *   added to its query.
 * @returns The edits, none when every dynamic import is quoted or starts as a specifier the browser
 *   loads as written.
 */
export function computedImportEdits(
  code: string,
  imports: readonly Import[],
  question: string,
): Edit[] {
  const computed = imports.filter(isComputed);
  if (computed.length === 0) return [];
  let name = "repsetResolve";
  while (code.includes(name)) name += "_";
  const top = HASHBANG.exec(code)?.[0].length ?? 0;
  return [
    { start: top, end: top, text: resolverCode(name, question) },
    ...computed.flatMap(({ start, end }) => [
      { start, end: start, text: `${name}(` },
      { start: end, end, text: ")" },
    ]),
  ];
}
