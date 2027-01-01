import { once } from "node:events";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, isAbsolute, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import type { DynamicImport, Import, StaticImport } from "es-module-lexer";

import type { BrowserRuntime } from "../measure/runtime.js";
import { thrownMessage } from "../utils.js";
import { contentType, HTML, JAVASCRIPT, TEXT } from "./content-types.js";
import { applyEdits, columnBefore, type Edit, type Shift } from "./module-edits.js";
import { type ModuleTools, moduleTools } from "./module-tools.js";
import {
  isMissing,
  isUnder,
  packageDir,
  pathOf,
  quotable,
  realOrSelf,
  servedPath,
} from "./served-paths.js";

const LOOPBACK = "127.0.0.1";

/** A `Set`, not a `ReadonlySet`, because `moduleResolve` takes one; nothing adds to it. */
const BROWSER_CONDITIONS = new Set(["browser", "import", "default"]);

const MODULES: ReadonlySet<string> = new Set([".js", ".mjs", ".ts", ".mts"]);

const TYPESCRIPT: ReadonlySet<string> = new Set([".ts", ".mts"]);

const COMMONJS_EXTENSIONS: ReadonlySet<string> = new Set([".cjs", ".cts"]);

/** The `Sec-Fetch-Dest` values of a load that runs JavaScript. */
const SCRIPT_DESTINATIONS: ReadonlySet<string> = new Set(["script", "worker", "sharedworker"]);

/** The `Sec-Fetch-Dest` values of an import with a `type` attribute, which gets the file's text unchanged. */
const TYPED_DESTINATIONS: ReadonlySet<string> = new Set(["json", "style"]);

/** Specifiers the browser loads itself, which the server leaves as written. */
const BROWSER_SCHEMES = /^(?:https?|data|blob):/u;

/** A specifier that names a path or a URL rather than a package. */
const NOT_BARE = /^(?:\.{0,2}\/|[a-z][a-z\d+.-]*:)/iu;

const COMMONJS = /\bmodule\.exports\b|\bexports\.\w|(?<![.\w$])require\s*\(/u;

const COMMONJS_CAUSE = "it is a CommonJS module, and a browser loads only ES modules";

const NOT_JAVASCRIPT_CAUSE = "it is not JavaScript, so a browser cannot import it";

const WEBKIT_CSS_CAUSE = "it is a stylesheet, and WebKit cannot import CSS";

/** The path prefix of the URL that stands for a dynamic import that does not resolve and names no path. */
const UNRESOLVED = "/@unresolved/";

/** Takes a dynamic import's options, and drops the ones that ask for the `css` type. */
const WITHOUT_CSS_TYPE = '((options) => (options?.with?.type === "css" ? undefined : options))';

/** The files a browser imports only with a `type` attribute, by extension: the type, and what the file is. */
const TYPED_IMPORTS: ReadonlyMap<string, { readonly type: string; readonly what: string }> =
  new Map([
    [".css", { type: "css", what: "a stylesheet" }],
    [".json", { type: "json", what: "JSON" }],
  ]);

/** A browser shares `SharedArrayBuffer` and fine timers only with a cross-origin isolated page. */
const ISOLATION = {
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-embedder-policy": "require-corp",
} as const;

export interface PageServerOptions {
  /** The benchmark file the page imports. */
  readonly file: string;
  /** The working directory, whose files the page may fetch. */
  readonly cwd: string;
  /** The browser the page runs in, which decides what it can import. */
  readonly browser: BrowserRuntime;
  /** A module the page imports beside the benchmark file, served wherever it lies. */
  readonly entry?: string | undefined;
  /** What the blank page waits for before it is sent; without it, the page is sent at once. */
  readonly mayLoad?: Promise<unknown> | undefined;
}

/** A server on the loopback address that sends a benchmark file and its imports to a page, unbundled. */
export interface PageServer {
  /** The server's origin, such as `http://127.0.0.1:52100`. */
  readonly origin: string;
  /**
   * Why the server could not send each module the page asked for, in the order it asked: a sentence
   * naming the file (or the specifier as written when it names no file), its importer when it has
   * one, and the cause.
   */
  readonly failures: readonly string[];
  /**
   * The URL the page loads a file from.
   *
   * @param file - The file's path; a link is followed to the real file when it exists.
   * @returns The URL.
   */
  urlOf(file: string): string;
  /**
   * The source position a position in a served module stands for. An import the server rewrote
   * changes its line's length, so a column after it moves.
   *
   * @param url - A URL the page loaded.
   * @param line - The 1-based line in the served module.
   * @param column - The 1-based column in the served module.
   * @returns The source's `file:` URL, line and column, or `undefined` when `url` is not one of this
   *   server's file URLs.
   */
  locate(url: string, line: number, column: number): SourceLocation | undefined;
  /** Stops the server and ends its open connections. */
  close(): Promise<void>;
}

/** A position in a source file, as a stack names it. */
export interface SourceLocation {
  /** The source's `file:` URL. */
  readonly url: string;
  /** The 1-based line. */
  readonly line: number;
  /** The 1-based column. */
  readonly column: number;
}

interface Answer {
  readonly status: number;
  readonly type: string;
  readonly body: string | Uint8Array;
}

/** An import's file, and the query and hash written after it, `""` when it has none. */
interface Resolved {
  readonly target: string;
  readonly suffix: string;
}

/** The URL an import is rewritten to, and the real file it loads, when one answers it. */
interface Rewritten {
  readonly url: string;
  readonly target?: string;
}

type Edited = ReturnType<typeof applyEdits>;

type Access =
  | { readonly kind: "found"; readonly real: string }
  | { readonly kind: "missing" | "refused" };

/**
 * Carries the failing file and its importer so `fail` can record a sentence naming both; the
 * message is the cause.
 */
class LoadError extends Error {
  readonly file: string;
  readonly importer: string | undefined;

  constructor(file: string, importer: string | undefined, cause: string) {
    super(cause);
    this.file = file;
    this.importer = importer;
  }
}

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
function refusalCause(extension: string, browser: BrowserRuntime): string {
  if (lacksCssImport(extension, browser)) return WEBKIT_CSS_CAUSE;
  const typed = TYPED_IMPORTS.get(extension);
  if (typed !== undefined) {
    return `it is ${typed.what}, which a browser imports only with { type: "${typed.type}" }`;
  }
  return COMMONJS_EXTENSIONS.has(extension) ? COMMONJS_CAUSE : NOT_JAVASCRIPT_CAUSE;
}

/**
 * Refuses a static import a browser cannot load as written.
 *
 * @param entry - The import.
 * @param target - The real path of the file it resolves to.
 * @param importer - The real path of the module holding it.
 * @param browser - The browser.
 * @throws LoadError naming `target` and `importer` when `target` is not a `.js`, `.mjs`, `.ts`,
 *   `.mts`, `.json` or `.css` file, is a `.json` or `.css` file and `entry` lacks the matching
 *   `type` attribute, or is a `.css` file and `browser` is WebKit.
 */
function checkStaticTarget(
  entry: StaticImport,
  target: string,
  importer: string,
  browser: BrowserRuntime,
): void {
  const extension = extname(target);
  if (MODULES.has(extension)) return;
  const typed = TYPED_IMPORTS.get(extension);
  const loads = typed !== undefined && hasType(entry, typed.type);
  if (loads && !lacksCssImport(extension, browser)) return;
  throw new LoadError(target, importer, refusalCause(extension, browser));
}

/**
 * Drops the `css` type from a dynamic import's options when the import runs.
 *
 * WebKit rejects an import of that type before it asks for the file, with an error that names neither
 * the file nor its importer. Without the type it asks for the file, whose refusal names both.
 *
 * @param entry - The import.
 * @returns The edits, none when the import has no options.
 */
function cssTypeEdits(entry: DynamicImport): Edit[] {
  const { attributesStart: start, importEnd } = entry;
  if (start === -1) return [];
  const close = importEnd - 1;
  return [
    { start, end: start, text: `${WITHOUT_CSS_TYPE}(` },
    { start: close, end: close, text: ")" },
  ];
}

/**
 * The document the page opens before it imports anything: empty, with an icon of its own, so the
 * browser asks for no `/favicon.ico` and logs no 404 into the page's output.
 */
const PAGE: Answer = {
  status: 200,
  type: HTML,
  body: '<!doctype html><link rel="icon" href="data:,">',
};

function empty(status: number): Answer {
  return { status, type: TEXT, body: "" };
}

/** The state of one server: what it sent, who imported what, and which directories the page may read. */
class Site {
  readonly failures: string[] = [];
  readonly host: string;
  readonly origin: string;
  private readonly tools: ModuleTools;
  private readonly browser: BrowserRuntime;
  private readonly mayLoad: Promise<unknown> | undefined;
  private readonly entry: string | undefined;
  /**
   * The directories the page may read: the working directory, and the package directory of each
   * module the page may load (the benchmark file, the page entry and each file an import resolved to).
   */
  private readonly roots: Set<string>;
  private readonly importers = new Map<string, string>();
  /** Why each dynamic import sent to an `UNRESOLVED` URL fails, at the index its URL ends with. */
  private readonly unresolved: LoadError[] = [];
  /** The places edited in each module sent, by the path the page asked for, which may be a link's. */
  private readonly shifts = new Map<string, readonly Shift[]>();

  constructor(tools: ModuleTools, options: PageServerOptions, port: number) {
    this.tools = tools;
    this.browser = options.browser;
    this.mayLoad = options.mayLoad;
    this.entry = options.entry === undefined ? undefined : realOrSelf(options.entry);
    this.host = `${LOOPBACK}:${String(port)}`;
    this.origin = `http://${this.host}`;
    this.roots = new Set([realOrSelf(options.cwd)]);
    for (const file of [realOrSelf(options.file), this.entry]) {
      if (file !== undefined) this.admit(file);
    }
  }

  urlOf(file: string): string {
    return `${this.origin}${servedPath(realOrSelf(file))}`;
  }

  locate(url: string, line: number, column: number): SourceLocation | undefined {
    const path = this.pathAt(url);
    if (path === undefined) return undefined;
    const file = pathToFileURL(path);
    // The round trip collapses a doubled slash, which a computed import can leave in the URL.
    const shifts = this.shifts.get(fileURLToPath(file)) ?? [];
    return { url: file.href, line, column: columnBefore(shifts, line, column) };
  }

  /**
   * The path of the file a URL names.
   *
   * @param url - Any URL.
   * @returns The path, or `undefined` when `url` is not one of this server's file URLs.
   */
  private pathAt(url: string): string | undefined {
    const parsed = URL.parse(url);
    return parsed?.origin === this.origin ? pathOf(parsed.pathname) : undefined;
  }

  async respond(request: IncomingMessage): Promise<Answer> {
    if (request.headers.host !== this.host) return empty(403);
    const url = request.url ?? "/";
    const { pathname } = new URL(url, this.origin);
    if (pathname === "/") {
      await this.mayLoad;
      return PAGE;
    }
    if (pathname.startsWith(UNRESOLVED)) {
      const error = this.unresolved[Number(pathname.slice(UNRESOLVED.length))];
      return error === undefined ? empty(404) : this.fail(500, error);
    }
    const path = pathOf(url);
    if (path === undefined) return empty(404);
    const destination = request.headers["sec-fetch-dest"];
    if (typeof destination === "string") {
      const { referer } = request.headers;
      if (SCRIPT_DESTINATIONS.has(destination)) return this.module(path, "script", referer);
      if (TYPED_DESTINATIONS.has(destination)) return this.module(path, "typed", referer);
    }
    return this.file(path);
  }

  private access(path: string): Access {
    let real: string;
    try {
      // Not the native variant: it expands a Windows short name (`RUNNER~1`), so its paths would
      // never sit under the roots, which this one gave.
      real = realpathSync(path);
    } catch (error) {
      if (isMissing(error)) return { kind: "missing" };
      throw error;
    }
    const allowed = [...this.roots].some((root) => isUnder(root, real));
    return allowed ? { kind: "found", real } : { kind: "refused" };
  }

  private async file(path: string): Promise<Answer> {
    const access = this.access(path);
    if (access.kind !== "found") return empty(access.kind === "missing" ? 404 : 403);
    return { status: 200, type: contentType(access.real), body: await readFile(access.real) };
  }

  /**
   * Answers a module load, recording a failure when the module cannot be sent.
   *
   * @param path - The path the page asked for.
   * @param kind - `script` for JavaScript, or `typed` for an import with a `type` attribute.
   * @param referer - The URL of the module that asked for it, when the request names one.
   * @returns The module: JavaScript the page can run, or the text of a typed import's file. An
   *   empty answer with an error status when it cannot be sent.
   * @throws Error When {@link source} throws anything but a {@link LoadError}.
   */
  private async module(
    path: string,
    kind: "script" | "typed",
    referer: string | undefined,
  ): Promise<Answer> {
    const noted = this.importers.get(path);
    // Only for the failure to name: what a request says of itself gives no access to a file.
    const importer = noted ?? this.computedImporter(referer);
    let access: Access;
    try {
      access = noted === undefined ? this.access(path) : { kind: "found", real: path };
    } catch (error) {
      return this.fail(500, new LoadError(path, importer, thrownMessage(error)));
    }
    if (access.kind === "refused") {
      const cause = "it lies outside the working directory and every imported package";
      return this.fail(403, new LoadError(path, importer, cause));
    }
    const file = access.kind === "found" ? access.real : path;
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      if (!isMissing(error)) {
        return this.fail(500, new LoadError(file, importer, thrownMessage(error)));
      }
      return this.fail(404, new LoadError(file, importer, "the file does not exist"));
    }
    if (kind === "typed") return { status: 200, type: contentType(file), body: text };
    const extension = extname(file);
    if (!MODULES.has(extension)) {
      return this.fail(500, new LoadError(file, importer, refusalCause(extension, this.browser)));
    }
    try {
      const { code, shifts } = this.source(file, text, importer);
      this.shifts.set(normalize(path), shifts);
      return { status: 200, type: JAVASCRIPT, body: code };
    } catch (error) {
      if (!(error instanceof LoadError)) throw error;
      return this.fail(500, error);
    }
  }

  /**
   * The module to name as the importer of a load no import recorded, such as a computed import's.
   *
   * @param referer - The URL of the module that asked for the load, when the request names one.
   * @returns The module's path, or `undefined` when there is no `referer`, it is not one of this
   *   server's file URLs, or it names the page entry.
   */
  private computedImporter(referer: string | undefined): string | undefined {
    const path = referer === undefined ? undefined : this.pathAt(referer);
    return path === this.entry ? undefined : path;
  }

  private fail(status: number, error: LoadError): Answer {
    const from = error.importer === undefined ? "" : `, imported from ${error.importer}`;
    this.failures.push(`cannot load ${error.file}${from}: ${error.message}`);
    return empty(status);
  }

  /**
   * The module the page gets for a file: its types removed, and the imports the server answers
   * rewritten to its URLs.
   *
   * Lets the page read the package directory of each file imported.
   *
   * @param file - The module's real path.
   * @param text - The file's text.
   * @param importer - The module that asked for it, for a failure to name.
   * @returns The JavaScript to send, and the places edited in it.
   * @throws LoadError when the types cannot be removed or the code cannot be parsed, when the module
   *   is CommonJS, when an import is refused, or when an imported file's package directory cannot be
   *   found.
   */
  private source(file: string, text: string, importer: string | undefined): Edited {
    let code: string;
    let imports: readonly Import[];
    let hasModuleSyntax: boolean;
    try {
      code = TYPESCRIPT.has(extname(file)) ? this.tools.strip(text) : text;
      [imports, , , hasModuleSyntax] = this.tools.parse(code, file);
    } catch (error) {
      throw new LoadError(file, importer, thrownMessage(error));
    }
    if (!hasModuleSyntax && COMMONJS.test(code)) {
      throw new LoadError(file, importer, COMMONJS_CAUSE);
    }
    const { edits, targets } = this.importEdits(file, imports);
    // Only a module that is sent lets the page read its imports' package directories.
    for (const target of targets) {
      try {
        this.admit(target);
      } catch (error) {
        throw new LoadError(target, file, thrownMessage(error));
      }
    }
    return applyEdits(code, edits);
  }

  /**
   * The edits that make the page load a module's imports from this server.
   *
   * Records who imports each file, and each failure to answer with an `UNRESOLVED` URL.
   *
   * @param file - The module's real path.
   * @param imports - The module's imports.
   * @returns The edits, and the real files the rewritten imports load.
   * @throws LoadError when an import is refused.
   */
  private importEdits(
    file: string,
    imports: readonly Import[],
  ): { readonly edits: readonly Edit[]; readonly targets: readonly string[] } {
    const edits: Edit[] = [];
    const targets: string[] = [];
    for (const entry of imports) {
      if (entry.type === "dynamic" && this.browser === "webkit") edits.push(...cssTypeEdits(entry));
      const rewritten = this.rewritten(file, entry);
      if (rewritten === undefined) continue;
      const { url, target } = rewritten;
      if (target !== undefined) targets.push(target);
      // A dynamic import's span holds its quotes; a static one's holds only the specifier.
      const written = entry.type === "dynamic" ? JSON.stringify(url) : url;
      edits.push({ start: entry.start, end: entry.end, text: written });
    }
    return { edits, targets };
  }

  /**
   * What one import of a module is rewritten to.
   *
   * Records who imports the file, or the failure an `UNRESOLVED` URL stands for.
   *
   * @param file - The importing module's real path.
   * @param entry - The import.
   * @returns The rewrite, or `undefined` when the import stays as written: `import.meta`, a computed
   *   or glob specifier, a URL the browser loads itself, or a dynamic import that does not resolve
   *   but names a relative path.
   * @throws LoadError when a static import does not resolve or the browser cannot load its file, or
   *   when a file URL that does not resolve names no path.
   */
  private rewritten(file: string, entry: Import): Rewritten | undefined {
    if (entry.type === "import-meta" || entry.specifier === undefined) return undefined;
    if (BROWSER_SCHEMES.test(entry.specifier)) return undefined;
    if (entry.type === "dynamic" && entry.glob) return undefined;
    let resolved: Resolved;
    try {
      resolved = this.resolve(entry.specifier, file);
    } catch (error) {
      const { target: named, suffix } = this.namedFile(entry.specifier, file);
      const failure = new LoadError(named, file, thrownMessage(error));
      if (entry.type !== "dynamic") throw failure;
      // A guarded import may never run, so only the page's own request for it fails, naming `file`.
      if (!isAbsolute(named)) {
        // The page would ask for no such name, so it gets a URL to ask for instead, with the name
        // in its query for the browser's own message to quote.
        const index = this.unresolved.push(failure) - 1;
        return { url: `${this.origin}${UNRESOLVED}${String(index)}?${named}` };
      }
      this.noteImporter(named, file);
      // The browser resolves a relative path to this server itself, but no absolute path or `file:` URL.
      if (entry.specifier.startsWith(".")) return undefined;
      return { url: `${this.origin}${servedPath(named)}${quotable(suffix)}` };
    }
    if (entry.type !== "dynamic") checkStaticTarget(entry, resolved.target, file, this.browser);
    const { target, suffix } = resolved;
    this.noteImporter(target, file);
    return { url: `${this.urlOf(target)}${quotable(suffix)}`, target };
  }

  /**
   * Lets the page read every file under the package directory of `file`.
   *
   * @param file - A real path.
   * @throws Error when a `package.json` above `file` exists but cannot be resolved.
   */
  private admit(file: string): void {
    this.roots.add(packageDir(file));
  }

  private noteImporter(target: string, importer: string): void {
    if (!this.importers.has(target)) this.importers.set(target, importer);
  }

  /**
   * The real file `specifier` resolves to from `importer`, as Node resolves it for a browser, and
   * the query and hash it names, which tell the browser two imports of one file apart.
   */
  private resolve(specifier: string, importer: string): Resolved {
    const url = this.tools.moduleResolve(specifier, pathToFileURL(importer), BROWSER_CONDITIONS);
    if (url.protocol === "node:")
      throw new Error("it is a Node built-in, which a browser cannot load");
    if (url.protocol !== "file:")
      throw new Error(`it resolves to ${url.href}, which the server cannot send`);
    return { target: realpathSync(fileURLToPath(url)), suffix: `${url.search}${url.hash}` };
  }

  /**
   * The file an import that does not resolve names, for a failure to name it.
   *
   * @param specifier - The import's specifier, as written.
   * @param importer - The real path of the module holding the import.
   * @returns The path `specifier` names from `importer`, with its query and hash, or `specifier`
   *   itself as the target when it names a package or a URL that is not a file.
   * @throws LoadError naming `specifier` and `importer` when its file URL names no path, such as
   *   one holding an encoded slash.
   */
  private namedFile(specifier: string, importer: string): Resolved {
    if (!NOT_BARE.test(specifier)) return { target: specifier, suffix: "" };
    const url = new URL(specifier, pathToFileURL(importer));
    if (url.protocol !== "file:") return { target: specifier, suffix: "" };
    try {
      return { target: fileURLToPath(url), suffix: `${url.search}${url.hash}` };
    } catch (error) {
      throw new LoadError(specifier, importer, thrownMessage(error));
    }
  }
}

/** Answers one request; an error the site throws becomes a 500 naming it, so no request goes unanswered. */
async function answer(
  site: Site,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  let reply: Answer;
  try {
    reply = await site.respond(request);
  } catch (error) {
    reply = { status: 500, type: TEXT, body: thrownMessage(error) };
  }
  response.writeHead(reply.status, { "content-type": reply.type, ...ISOLATION });
  response.end(reply.body);
}

/**
 * Starts a page server on a free port of the loopback address.
 *
 * @param options - The benchmark file, the working directory, the browser the page runs in, the
 *   page entry, and what the blank page waits for before it is sent.
 * @returns The running server.
 * @throws Error when the lexer, the resolver or the port cannot be loaded or opened, or when the
 *   `package.json` of the benchmark file or the entry exists but cannot be resolved; no server is
 *   left listening then.
 */
export async function startPageServer(options: PageServerOptions): Promise<PageServer> {
  const tools = await moduleTools();
  const server = createServer();
  server.listen(0, LOOPBACK);
  await once(server, "listening");
  let site: Site;
  try {
    const address: AddressInfo | string | null = server.address();
    if (address === null || typeof address === "string")
      throw new Error("the page server has no port");
    site = new Site(tools, options, address.port);
  } catch (error) {
    await stop(server);
    throw error;
  }
  server.on("request", (request: IncomingMessage, response: ServerResponse) => {
    void answer(site, request, response);
  });
  return {
    origin: site.origin,
    failures: site.failures,
    urlOf: (file) => site.urlOf(file),
    locate: (url, line, column) => site.locate(url, line, column),
    close: async () => stop(server),
  };
}

/** Closes `server` and ends its open connections. */
async function stop(server: Server): Promise<void> {
  const closed = promisify(server.close.bind(server))();
  server.closeAllConnections();
  await closed;
}
