import { once } from "node:events";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { extname, isAbsolute, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import type { Import } from "es-module-lexer";

import type { BrowserRuntime } from "../measure/runtime.js";
import { thrownMessage } from "../utils.js";
import { contentType, HTML, JAVASCRIPT, TEXT } from "./content-types.js";
import { computedImportEdits, cssTypeEdits } from "./dynamic-imports.js";
import { COMMONJS_CAUSE, MODULES, refusalCause, staticRefusal } from "./import-refusals.js";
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

const TYPESCRIPT: ReadonlySet<string> = new Set([".ts", ".mts"]);

/** `script` for a load that runs JavaScript, `typed` for an import with a `type` attribute. */
type ModuleKind = "script" | "typed";

/** The `Sec-Fetch-Dest` values of a module load, and the kind each one asks for. */
const MODULE_DESTINATIONS: ReadonlyMap<string, ModuleKind> = new Map([
  ["script", "script"],
  ["worker", "script"],
  ["sharedworker", "script"],
  ["json", "typed"],
  ["style", "typed"],
]);

/** Specifiers the browser loads itself, which the server leaves as written. */
const BROWSER_SCHEMES = /^(?:https?|data|blob):/u;

/** A specifier that names a path or a URL rather than a package. */
const NOT_BARE = /^(?:\.{0,2}\/|[a-z][a-z\d+.-]*:)/iu;

const COMMONJS = /\bmodule\.exports\b|\bexports\.\w|(?<![.\w$])require\s*\(/u;

/** The path prefix of the URL that stands for a dynamic import that does not resolve and names no path. */
const UNRESOLVED = "/@unresolved/";

/** The path of the URL a module asks where to load a computed import's specifier from. */
const RESOLVE = "/@resolve";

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
   * naming the file, its importer when it has one, and the cause. When the import names no file, the
   * sentence names the specifier as written, or the URL when the page asked for that.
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
  | { readonly kind: "missing" }
  | { readonly kind: "refused" };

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
  /** The first module found to import each file, for a failure to name. */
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
      if (file !== undefined) this.roots.add(packageDir(file));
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

  /**
   * Answers one request of the page: for the blank page, an `UNRESOLVED` URL, where to load a
   * computed import from, or a file.
   *
   * Refuses a request whose `host` header is not the server's, and records why a module cannot be
   * sent.
   *
   * @param request - The request.
   * @returns The answer.
   * @throws Error When the request's URL does not parse, or when `mayLoad` or {@link load} rejects.
   */
  async respond(request: IncomingMessage): Promise<Answer> {
    if (request.headers.host !== this.host) return empty(403);
    const url = request.url ?? "/";
    const { pathname, searchParams } = new URL(url, this.origin);
    if (pathname === "/") {
      await this.mayLoad;
      return PAGE;
    }
    if (pathname.startsWith(UNRESOLVED)) {
      const error = this.unresolved[Number(pathname.slice(UNRESOLVED.length))];
      return error === undefined ? empty(404) : this.fail(500, error);
    }
    if (pathname === RESOLVE) return this.resolution(searchParams);
    return this.load(url, request.headers);
  }

  /** Answers a module that asks where to load a computed specifier from with the URL, as text. */
  private resolution(query: URLSearchParams): Answer {
    const importer = pathOf(query.get("importer") ?? "");
    if (importer === undefined) return empty(404);
    const body = this.computedUrl(query.get("specifier") ?? "", importer);
    return { status: 200, type: TEXT, body };
  }

  /** Answers a request for a file: as a module when the page imports it, and as it is otherwise. */
  private async load(url: string, headers: IncomingHttpHeaders): Promise<Answer> {
    const path = pathOf(url);
    const { referer, "sec-fetch-dest": destination } = headers;
    const kind = typeof destination === "string" ? MODULE_DESTINATIONS.get(destination) : undefined;
    if (kind === undefined) return path === undefined ? empty(404) : this.file(path);
    if (path !== undefined) return this.module(path, kind, referer);
    const importer = this.computedImporter(referer);
    return this.fail(404, new LoadError(`${this.origin}${url}`, importer, "it names no file"));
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
    kind: ModuleKind,
    referer: string | undefined,
  ): Promise<Answer> {
    // Only for a failure to name: neither source of it gives the page access to a file.
    const importer = this.importers.get(path) ?? this.computedImporter(referer);
    let access: Access;
    try {
      access = this.access(path);
    } catch (error) {
      return this.fail(500, new LoadError(path, importer, thrownMessage(error)));
    }
    if (access.kind === "missing") {
      return this.fail(404, new LoadError(path, importer, "the file does not exist"));
    }
    if (access.kind === "refused") {
      const cause = "it lies outside the working directory and every imported package";
      return this.fail(403, new LoadError(path, importer, cause));
    }
    const file = access.real;
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      return this.fail(500, new LoadError(file, importer, thrownMessage(error)));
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
   * Records who imports each file, and lets the page read the file's package directory.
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
    const { edits, targets } = this.importEdits(file, code, imports);
    const packageDirs = targets.map((target) => {
      try {
        return packageDir(target);
      } catch (error) {
        throw new LoadError(target, file, thrownMessage(error));
      }
    });
    // Only a module that is sent lets the page read the package directories of its imports.
    for (const dir of packageDirs) this.roots.add(dir);
    for (const target of targets) this.noteImporter(target, file);
    return applyEdits(code, edits);
  }

  /**
   * The edits that make the page load a module's imports from this server.
   *
   * Records who imports each missing file, and each failure to answer with an `UNRESOLVED` URL.
   *
   * @param file - The module's real path.
   * @param code - The module's code, its types removed.
   * @param imports - The module's imports.
   * @returns The edits, and the real files the rewritten imports load.
   * @throws LoadError when an import is refused.
   */
  private importEdits(
    file: string,
    code: string,
    imports: readonly Import[],
  ): { readonly edits: readonly Edit[]; readonly targets: readonly string[] } {
    const question = `${this.origin}${RESOLVE}?importer=${encodeURIComponent(servedPath(file))}&`;
    const edits: Edit[] = computedImportEdits(code, imports, question);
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
   * Records who imports a missing file, or the failure an `UNRESOLVED` URL stands for.
   *
   * @param file - The importing module's real path.
   * @param entry - The import.
   * @returns The rewrite, or `undefined` when there is none: `import.meta`, a URL the browser loads
   *   itself, a dynamic import that does not resolve but names a relative path, or a computed or
   *   glob specifier, which only {@link computedImportEdits} changes.
   * @throws LoadError when a static import does not resolve or the browser cannot load its file.
   */
  private rewritten(file: string, entry: Import): Rewritten | undefined {
    if (entry.type === "import-meta" || entry.specifier === undefined) return undefined;
    if (BROWSER_SCHEMES.test(entry.specifier)) return undefined;
    if (entry.type === "dynamic" && entry.glob) return undefined;
    let resolved: Resolved;
    try {
      resolved = this.resolve(entry.specifier, file);
    } catch (error) {
      return this.rewrittenUnresolved(file, entry, entry.specifier, thrownMessage(error));
    }
    const { target, suffix } = resolved;
    if (entry.type !== "dynamic") {
      const cause = staticRefusal(entry, target, this.browser);
      if (cause !== undefined) throw new LoadError(target, file, cause);
    }
    return { url: `${this.urlOf(target)}${quotable(suffix)}`, target };
  }

  /**
   * What an import that does not resolve is rewritten to, so that a dynamic one fails only when it
   * runs.
   *
   * Records who imports a missing file, or the failure an `UNRESOLVED` URL stands for.
   *
   * @param file - The importing module's real path.
   * @param entry - The import.
   * @param specifier - The import's specifier, as written.
   * @param cause - Why it does not resolve.
   * @returns The rewrite, or `undefined` when a dynamic import names a relative path.
   * @throws LoadError when the import is static.
   */
  private rewrittenUnresolved(
    file: string,
    entry: Import,
    specifier: string,
    cause: string,
  ): Rewritten | undefined {
    const named = this.namedFile(specifier, file);
    const failure = new LoadError(named?.target ?? specifier, file, cause);
    if (entry.type !== "dynamic") throw failure;
    // A guarded import may never run, so only the page's own request for it fails, naming `file`.
    if (named === undefined) return { url: this.unresolvedUrl(failure) };
    this.noteImporter(named.target, file);
    // The browser resolves a relative path to this server itself, but no absolute path or `file:` URL.
    if (specifier.startsWith(".")) return undefined;
    return { url: this.urlOfNamed(named) };
  }

  /**
   * The URL the page loads a computed import from: when the specifier resolves, the one a quoted
   * import of it gets.
   *
   * Records no importer and lets the page read no directory, so a specifier the page computed gives
   * it no file it could not read.
   *
   * @param specifier - The specifier, as the page computed it.
   * @param importer - The path of the module holding the import.
   * @returns The URL, an `UNRESOLVED` one when the specifier does not resolve and names no file. A
   *   file that does not exist or that the page cannot read still gets its URL, whose answer fails.
   */
  private computedUrl(specifier: string, importer: string): string {
    try {
      const { target, suffix } = this.resolve(specifier, importer);
      return `${this.urlOf(target)}${quotable(suffix)}`;
    } catch (error) {
      const named = this.namedFile(specifier, importer);
      if (named !== undefined) return this.urlOfNamed(named);
      return this.unresolvedUrl(new LoadError(specifier, importer, thrownMessage(error)));
    }
  }

  /** The URL of a file that an import names but that may not exist. */
  private urlOfNamed({ target, suffix }: Resolved): string {
    return `${this.origin}${servedPath(target)}${quotable(suffix)}`;
  }

  /**
   * A URL to ask for in place of an import that names no file the server can find.
   *
   * @param failure - Why the import fails.
   * @returns The URL, whose answer records `failure`. Its query holds the name, for the browser's own
   *   message to quote.
   */
  private unresolvedUrl(failure: LoadError): string {
    const index = this.unresolved.push(failure) - 1;
    return `${this.origin}${UNRESOLVED}${String(index)}?${failure.file}`;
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
   * @returns The path `specifier` names from `importer`, with its query and hash, or `undefined`
   *   when it names a package, a URL that is not a file, a malformed URL or one no path can have,
   *   such as one holding an encoded slash.
   */
  private namedFile(specifier: string, importer: string): Resolved | undefined {
    if (!NOT_BARE.test(specifier)) return undefined;
    // The drive of a Windows path, such as `C:`, would parse as a scheme.
    const isDrivePath = isAbsolute(specifier) && !specifier.startsWith("/");
    const written = isDrivePath ? `file:///${specifier}` : specifier;
    const url = URL.parse(written, pathToFileURL(importer));
    if (url?.protocol !== "file:") return undefined;
    try {
      return { target: fileURLToPath(url), suffix: `${url.search}${url.hash}` };
    } catch {
      return undefined;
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
