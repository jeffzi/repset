import { once } from "node:events";
import { realpath as realpathCallback, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import type { Import, StaticImport } from "es-module-lexer";

import { nextTurn, thrownMessage } from "../utils.js";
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

/**
 * The real path of a file, by the same walk as `realpathSync`. The native `fs/promises` version
 * also expands a Windows short name (`RUNNER~1`), so its paths would never sit under the roots
 * `realpathSync` gave.
 */
const realpath = promisify(realpathCallback);

/** The most turns `close` waits for the event loop to release the listening handle. */
const MAX_CLOSE_TURNS = 1000;

const LOOPBACK = "127.0.0.1";

/** A `Set`, not a `ReadonlySet`, because `moduleResolve` takes one; nothing adds to it. */
const BROWSER_CONDITIONS = new Set(["browser", "import", "default"]);

const MODULES: ReadonlySet<string> = new Set([".js", ".mjs", ".ts", ".mts"]);

const TYPESCRIPT: ReadonlySet<string> = new Set([".ts", ".mts"]);

const COMMONJS_EXTENSIONS: ReadonlySet<string> = new Set([".cjs", ".cts"]);

/** The `Sec-Fetch-Dest` values of a module load; anything else, a `fetch` included, gets the file's bytes. */
const MODULE_DESTINATIONS: ReadonlySet<string> = new Set(["script", "worker", "sharedworker"]);

/** Specifiers the browser loads itself, which the server leaves as written. */
const BROWSER_SCHEMES = /^(?:https?|data|blob):/u;

/** A specifier that names a path or a URL rather than a package. */
const NOT_BARE = /^(?:\.{0,2}\/|[a-z][a-z\d+.-]*:)/iu;

const COMMONJS = /\bmodule\.exports\b|\bexports\.\w|(?<![.\w$])require\s*\(/u;

const COMMONJS_CAUSE = "it is a CommonJS module, and a browser loads only ES modules";

const NOT_JAVASCRIPT_CAUSE = "it is not JavaScript, so a browser cannot import it";

/** The files a browser imports only with a `type` attribute, by extension: the type, and what the file is. */
const TYPED_IMPORTS: ReadonlyMap<string, { readonly type: string; readonly what: string }> =
  new Map([
    [".css", { type: "css", what: "a stylesheet" }],
    [".json", { type: "json", what: "JSON" }],
  ]);

const TEXT = "text/plain; charset=utf-8";

const JAVASCRIPT = "text/javascript; charset=utf-8";

const HTML = "text/html; charset=utf-8";

const JSON_TYPE = "application/json";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": HTML,
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": JAVASCRIPT,
  ".json": JSON_TYPE,
  ".mjs": JAVASCRIPT,
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": TEXT,
  ".wasm": "application/wasm",
  ".webp": "image/webp",
};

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
  /** A module the page imports beside the benchmark file, served wherever it lies. */
  readonly entry?: string | undefined;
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
  /**
   * Stops the server and ends its open connections. It resolves once the process's count of
   * listening servers drops, or after `MAX_CLOSE_TURNS` turns of the event loop, which happens when
   * another server starts listening meanwhile.
   */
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

/** An import the server rewrote, on one line of the module it sent. */
interface Shift {
  /** The 0-based line. */
  readonly line: number;
  /** The 0-based column where the rewritten specifier starts in the sent module. */
  readonly start: number;
  /** The 0-based column just past it in the sent module. */
  readonly end: number;
  /** How many characters longer the rewritten specifier is than the one written. */
  readonly delta: number;
}

interface Answer {
  readonly status: number;
  readonly type: string;
  readonly body: string | Uint8Array;
}

/** An import's real file, and the query and hash written after it, `""` when it has none. */
interface Resolved {
  readonly target: string;
  readonly suffix: string;
}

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

/**
 * The number of TCP server handles the event loop holds; `close` compares it before and after to
 * tell when its own handle is released.
 */
function listeningServers(): number {
  return process.getActiveResourcesInfo().filter((resource) => resource === "TCPServerWrap").length;
}

function hasType(entry: StaticImport, type: string): boolean {
  return entry.attributes?.some(([key, value]) => key === "type" && value === type) ?? false;
}

/** Why a browser cannot import a file whose `extension` is neither `.json` nor in `MODULES`. */
function refusalCause(extension: string): string {
  return COMMONJS_EXTENSIONS.has(extension) ? COMMONJS_CAUSE : NOT_JAVASCRIPT_CAUSE;
}

/**
 * Refuses a static import a browser cannot load as written.
 *
 * @param entry - The import.
 * @param target - The real path of the file it resolves to.
 * @param importer - The real path of the module holding it.
 * @throws LoadError naming `target` and `importer` when `target` is not a `.js`, `.mjs`, `.ts`,
 *   `.mts`, `.json` or `.css` file, or is a `.json` or `.css` file and `entry` lacks the matching
 *   `type` attribute.
 */
function checkStaticTarget(entry: StaticImport, target: string, importer: string): void {
  const extension = extname(target);
  if (MODULES.has(extension)) return;
  const typed = TYPED_IMPORTS.get(extension);
  if (typed === undefined) throw new LoadError(target, importer, refusalCause(extension));
  if (hasType(entry, typed.type)) return;
  throw new LoadError(
    target,
    importer,
    `it is ${typed.what}, which a browser imports only with { type: "${typed.type}" }`,
  );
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
  /**
   * The directories the page may read: the working directory, and the package directory of each
   * module the page may load (the benchmark file, the page entry and each file an import resolved to).
   */
  private readonly roots: Set<string>;
  private readonly importers = new Map<string, string>();
  /** The imports rewritten in each module sent, by the module's path. */
  private readonly shifts = new Map<string, readonly Shift[]>();

  constructor(tools: ModuleTools, options: PageServerOptions, port: number) {
    this.tools = tools;
    this.host = `${LOOPBACK}:${String(port)}`;
    this.origin = `http://${this.host}`;
    this.roots = new Set([realOrSelf(options.cwd)]);
    for (const file of [options.file, options.entry]) {
      if (file !== undefined) this.admit(realOrSelf(file));
    }
  }

  urlOf(file: string): string {
    return `${this.origin}${servedPath(realOrSelf(file))}`;
  }

  private sourceOf(url: string): string | undefined {
    if (!URL.canParse(url)) return undefined;
    const parsed = new URL(url);
    if (parsed.origin !== this.origin) return undefined;
    const path = pathOf(parsed.pathname);
    return path === undefined ? undefined : pathToFileURL(path).href;
  }

  locate(url: string, line: number, column: number): SourceLocation | undefined {
    const source = this.sourceOf(url);
    if (source === undefined) return undefined;
    const shifts = this.shifts.get(fileURLToPath(source)) ?? [];
    const row = line - 1;
    const col = column - 1;
    let moved = 0;
    for (const shift of shifts) {
      if (shift.line !== row || shift.start >= col) continue;
      // A column inside a rewritten specifier stands for the start of the one written.
      moved += shift.end <= col ? shift.delta : col - shift.start;
    }
    return { url: source, line, column: column - moved };
  }

  async respond(request: IncomingMessage): Promise<Answer> {
    if (request.headers.host !== this.host) return empty(403);
    const url = request.url ?? "/";
    if (new URL(url, this.origin).pathname === "/") return PAGE;
    const path = pathOf(url);
    if (path === undefined) return empty(404);
    const destination = request.headers["sec-fetch-dest"];
    if (typeof destination === "string" && MODULE_DESTINATIONS.has(destination))
      return this.module(path);
    return this.file(path);
  }

  private async access(path: string): Promise<Access> {
    let real: string;
    try {
      real = await realpath(path);
    } catch (error) {
      if (isMissing(error)) return { kind: "missing" };
      throw error;
    }
    const allowed = [...this.roots].some((root) => isUnder(root, real));
    return allowed ? { kind: "found", real } : { kind: "refused" };
  }

  private async file(path: string): Promise<Answer> {
    const access = await this.access(path);
    if (access.kind !== "found") return empty(access.kind === "missing" ? 404 : 403);
    const type = CONTENT_TYPES[extname(access.real)] ?? "application/octet-stream";
    return { status: 200, type, body: await readFile(access.real) };
  }

  private async module(path: string): Promise<Answer> {
    const importer = this.importers.get(path);
    const known = importer !== undefined;
    let access: Access;
    try {
      access = known ? { kind: "found", real: path } : await this.access(path);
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
    const extension = extname(file);
    if (extension === ".json") return { status: 200, type: JSON_TYPE, body: text };
    if (!MODULES.has(extension)) {
      return this.fail(500, new LoadError(file, importer, refusalCause(extension)));
    }
    try {
      return { status: 200, type: JAVASCRIPT, body: this.source(file, text) };
    } catch (error) {
      if (!(error instanceof LoadError)) throw error;
      return this.fail(500, error);
    }
  }

  private fail(status: number, error: LoadError): Answer {
    const from = error.importer === undefined ? "" : `, imported from ${error.importer}`;
    this.failures.push(`cannot load ${error.file}${from}: ${error.message}`);
    return empty(status);
  }

  /** The module the page gets for `file`: its types removed and each import a URL of this server. */
  private source(file: string, text: string): string {
    const importer = this.importers.get(file);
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
    let output = "";
    let end = 0;
    let line = 0;
    const shifts: Shift[] = [];
    const targets: string[] = [];
    for (const entry of imports) {
      const resolved = this.importTarget(file, entry);
      if (resolved === undefined) continue;
      targets.push(resolved.target);
      const url = `${this.urlOf(resolved.target)}${quotable(resolved.suffix)}`;
      // A dynamic import's span holds its quotes; a static one's holds only the specifier.
      const written = entry.type === "dynamic" ? JSON.stringify(url) : url;
      const between = code.slice(end, entry.start);
      line += between.split("\n").length - 1;
      output += between;
      const start = output.length - (output.lastIndexOf("\n") + 1);
      shifts.push({
        line,
        start,
        end: start + written.length,
        delta: written.length - (entry.end - entry.start),
      });
      output += written;
      end = entry.end;
    }
    // Only a module that is sent lets the page read its imports' package directories.
    for (const target of targets) {
      try {
        this.admit(target);
      } catch (error) {
        throw new LoadError(target, file, thrownMessage(error));
      }
    }
    this.shifts.set(file, shifts);
    return output + code.slice(end);
  }

  /** The file and query an import of `file` is rewritten to, or `undefined` when it stays. */
  private importTarget(file: string, entry: Import): Resolved | undefined {
    if (entry.type === "import-meta" || entry.specifier === undefined) return undefined;
    if (BROWSER_SCHEMES.test(entry.specifier)) return undefined;
    if (entry.type === "dynamic" && entry.glob) return undefined;
    let resolved: Resolved;
    try {
      resolved = this.resolve(entry.specifier, file);
    } catch (error) {
      if (entry.type !== "dynamic") {
        throw new LoadError(this.namedFile(entry.specifier, file), file, thrownMessage(error));
      }
      // A guarded import may never run, so only the page's own request for it fails, naming `file`.
      if (NOT_BARE.test(entry.specifier))
        this.noteImporter(this.namedFile(entry.specifier, file), file);
      return undefined;
    }
    if (entry.type !== "dynamic") checkStaticTarget(entry, resolved.target, file);
    this.noteImporter(resolved.target, file);
    return resolved;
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
   * The path an import names, for a failure to name the file it could not load.
   *
   * @param specifier - The import's specifier, as written.
   * @param importer - The real path of the module holding the import.
   * @returns The path `specifier` names from `importer`, or `specifier` itself when it names a
   *   package or a URL that is not a file.
   * @throws LoadError naming `specifier` and `importer` when its file URL names no path, such as
   *   one holding an encoded slash.
   */
  private namedFile(specifier: string, importer: string): string {
    if (!NOT_BARE.test(specifier)) return specifier;
    const url = new URL(specifier, pathToFileURL(importer));
    if (url.protocol !== "file:") return specifier;
    try {
      return fileURLToPath(url);
    } catch (error) {
      throw new LoadError(specifier, importer, thrownMessage(error));
    }
  }
}

function send(response: ServerResponse, reply: Answer): void {
  response.writeHead(reply.status, { "content-type": reply.type, ...ISOLATION });
  response.end(reply.body);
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
  send(response, reply);
}

/**
 * Starts a page server on a free port of the loopback address.
 *
 * @param options - The benchmark file and the working directory.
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

/** Closes `server` and ends its open connections, as `PageServer.close` says. */
async function stop(server: Server): Promise<void> {
  const closed = promisify(server.close.bind(server))();
  const listening = listeningServers();
  server.closeAllConnections();
  await closed;
  // The close callback runs before the event loop releases the listening handle. On POSIX the
  // loop releases it in the turn's close phase; on Windows only once the socket's pending
  // accepts come back cancelled, which can take several turns.
  for (let turn = 0; turn < MAX_CLOSE_TURNS && listeningServers() >= listening; turn += 1)
    await nextTurn();
}
