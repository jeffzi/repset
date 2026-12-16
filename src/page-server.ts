import { realpath as realpathCallback, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import type { Import, StaticImport } from "es-module-lexer";

import { type ModuleTools, moduleTools } from "./module-tools.js";
import { isRecord, nextTurn, thrownMessage } from "./utils.js";

/**
 * The real path of a file, by the same walk as `realpathSync`. The native `fs/promises` version
 * also expands a Windows short name (`RUNNER~1`), so its paths would never sit under the roots
 * `realpathSync` gave.
 */
const realpath = promisify(realpathCallback);

/** The most turns `close` waits for the event loop to release the listening handle. */
const MAX_CLOSE_TURNS = 1000;

/** The path prefix of every file URL, which leaves the rest of the server's paths free. */
const FILES = "/@fs";

const LOOPBACK = "127.0.0.1";

/** A `Set`, not a `ReadonlySet`, because `moduleResolve` takes one; nothing adds to it. */
const BROWSER_CONDITIONS = new Set(["browser", "import", "default"]);

const MODULES: ReadonlySet<string> = new Set([".js", ".mjs", ".ts", ".mts"]);

const TYPESCRIPT: ReadonlySet<string> = new Set([".ts", ".mts"]);

/** The `Sec-Fetch-Dest` values of a module load; anything else, a `fetch` included, gets the file's bytes. */
const MODULE_DESTINATIONS: ReadonlySet<string> = new Set(["script", "worker", "sharedworker"]);

/** Specifiers the browser loads itself, which the server leaves as written. */
const BROWSER_SCHEMES = /^(?:https?|data|blob):/u;

/** A specifier that names a path or a URL rather than a package. */
const NOT_BARE = /^(?:\.{0,2}\/|[a-z][a-z\d+.-]*:)/iu;

const COMMONJS = /\bmodule\.exports\b|\bexports\.\w|(?<![.\w$])require\s*\(/u;

const COMMONJS_CAUSE = "it is a CommonJS module, and a browser loads only ES modules";

const NOT_JAVASCRIPT_CAUSE = "it is not JavaScript, so a browser cannot import it";

const TEXT = "text/plain; charset=utf-8";

const JAVASCRIPT = "text/javascript; charset=utf-8";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": JAVASCRIPT,
  ".json": "application/json",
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

/** Why the page could not load a module. */
export interface LoadFailure {
  /** The absolute path of the file that failed, or the specifier as written when it names no file. */
  readonly file: string;
  /** The absolute path of the module that imported it, `undefined` for the benchmark file. */
  readonly importer: string | undefined;
  /** A sentence naming the file, its importer and the cause. */
  readonly message: string;
}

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
  /** Each module the page asked for and the server could not send, in the order it asked. */
  readonly failures: readonly LoadFailure[];
  /**
   * The URL the page loads a file from.
   *
   * @param file - The file's path; a link is followed to the real file when it exists.
   * @returns The URL.
   */
  urlOf(file: string): string;
  /**
   * The `file:` URL of the source a served URL stands for.
   *
   * @param url - A URL the page loaded.
   * @returns The source's `file:` URL, or `undefined` when `url` is not one of this server's file URLs.
   */
  sourceOf(url: string): string | undefined;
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
  /** Stops the server and ends its open connections; it resolves once the port is released. */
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

type Access =
  | { readonly kind: "found"; readonly real: string }
  | { readonly kind: "missing" | "refused" };

/** A module or one of its imports that cannot load. */
class LoadError extends Error {
  readonly file: string;
  readonly importer: string | undefined;

  constructor(file: string, importer: string | undefined, cause: string) {
    super(cause);
    this.file = file;
    this.importer = importer;
  }
}

/** The path of the URL path a file URL of the server holds, or `undefined` when it holds none. */
function pathOf(urlPath: string): string | undefined {
  const { pathname } = new URL(urlPath, "http://localhost");
  if (!pathname.startsWith(`${FILES}/`)) return undefined;
  try {
    return fileURLToPath(`file://${pathname.slice(FILES.length)}`);
  } catch {
    return undefined;
  }
}

/** The URL path of `file`, with an apostrophe encoded, since it would end a single-quoted specifier. */
function servedPath(file: string): string {
  return `${FILES}${pathToFileURL(file).pathname.replaceAll("'", "%27")}`;
}

/** How many listening servers the process holds. */
function listeningServers(): number {
  return process.getActiveResourcesInfo().filter((resource) => resource === "TCPServerWrap").length;
}

/** The real path of `path`, or `path` itself when it does not exist. */
function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function isUnder(root: string, path: string): boolean {
  const rest = relative(root, path);
  return rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}

/** The directory of the nearest `package.json` above `file`, or the file's own directory when none is. */
function packageDir(file: string): string {
  let dir = dirname(file);
  for (let parent = dirname(dir); ; dir = parent, parent = dirname(dir)) {
    try {
      realpathSync(join(dir, "package.json"));
      return dir;
    } catch {
      if (parent === dir) return dirname(file);
    }
  }
}

function isMissing(error: unknown): boolean {
  const code = isRecord(error) ? error["code"] : undefined;
  return code === "ENOENT" || code === "ENOTDIR";
}

function isJsonImport(entry: StaticImport): boolean {
  return entry.attributes?.some(([key, value]) => key === "type" && value === "json") ?? false;
}

/** Throws when a static import of `target` from `importer` names a file a browser cannot import as written. */
function checkStaticTarget(entry: StaticImport, target: string, importer: string): void {
  const extension = extname(target);
  if (MODULES.has(extension)) return;
  if (extension === ".json") {
    if (isJsonImport(entry)) return;
    throw new LoadError(
      target,
      importer,
      'it is JSON, which a browser imports only with { type: "json" }',
    );
  }
  if (extension === ".cjs") throw new LoadError(target, importer, COMMONJS_CAUSE);
  throw new LoadError(target, importer, NOT_JAVASCRIPT_CAUSE);
}

/**
 * The document the page opens before it imports anything: empty, with an icon of its own, so the
 * browser asks for no `/favicon.ico` and logs no 404 into the page's output.
 */
const PAGE: Answer = {
  status: 200,
  type: CONTENT_TYPES[".html"] ?? TEXT,
  body: '<!doctype html><link rel="icon" href="data:,">',
};

function empty(status: number): Answer {
  return { status, type: TEXT, body: "" };
}

/** The state of one server: what it sent, who imported what, and which directories the page may read. */
class Site {
  readonly failures: LoadFailure[] = [];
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

  sourceOf(url: string): string | undefined {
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
    let moved = 0;
    for (const shift of shifts) {
      if (shift.line !== line - 1 || shift.start >= column - 1) continue;
      // A column inside a rewritten specifier stands for the start of the one written.
      moved += shift.end <= column - 1 ? shift.delta : column - 1 - shift.start;
    }
    return { url: source, line, column: column - moved };
  }

  async respond(request: IncomingMessage): Promise<Answer> {
    if (request.headers.host !== this.host) return empty(403);
    if (new URL(request.url ?? "/", this.origin).pathname === "/") return PAGE;
    const path = pathOf(request.url ?? "/");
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
    const access: Access = known ? { kind: "found", real: path } : await this.access(path);
    if (access.kind === "refused") return empty(403);
    const file = access.kind === "found" ? access.real : path;
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      if (!isMissing(error)) throw error;
      return this.fail(404, new LoadError(file, importer, "the file does not exist"));
    }
    const extension = extname(file);
    if (extension === ".json")
      return { status: 200, type: CONTENT_TYPES[".json"] ?? TEXT, body: text };
    if (!MODULES.has(extension)) {
      return this.fail(500, new LoadError(file, importer, NOT_JAVASCRIPT_CAUSE));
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
    this.failures.push({
      file: error.file,
      importer: error.importer,
      message: `cannot load ${error.file}${from}: ${error.message}`,
    });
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
      const target = this.importTarget(file, entry);
      if (target === undefined) continue;
      targets.push(target);
      const url = this.urlOf(target);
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
    for (const target of targets) this.admit(target);
    this.shifts.set(file, shifts);
    return output + code.slice(end);
  }

  /** The file an import of `file` is rewritten to, or `undefined` when it stays as written. */
  private importTarget(file: string, entry: Import): string | undefined {
    if (entry.type === "import-meta" || entry.specifier === undefined) return undefined;
    if (BROWSER_SCHEMES.test(entry.specifier)) return undefined;
    if (entry.type === "dynamic" && entry.glob) return undefined;
    let target: string;
    try {
      target = this.resolve(entry.specifier, file);
    } catch (error) {
      if (entry.type !== "dynamic") {
        throw new LoadError(this.namedFile(entry.specifier, file), file, thrownMessage(error));
      }
      // A guarded import may never run, so only the page's own request for it fails, naming `file`.
      if (NOT_BARE.test(entry.specifier))
        this.noteImporter(this.namedFile(entry.specifier, file), file);
      return undefined;
    }
    if (entry.type !== "dynamic") checkStaticTarget(entry, target, file);
    this.noteImporter(target, file);
    return target;
  }

  /** Lets the page read every file under the package directory of `file`, a real path. */
  private admit(file: string): void {
    this.roots.add(packageDir(file));
  }

  private noteImporter(target: string, importer: string): void {
    if (!this.importers.has(target)) this.importers.set(target, importer);
  }

  /** The real file `specifier` resolves to from `importer`, as Node resolves it for a browser. */
  private resolve(specifier: string, importer: string): string {
    const url = this.tools.moduleResolve(specifier, pathToFileURL(importer), BROWSER_CONDITIONS);
    if (url.protocol === "node:")
      throw new Error("it is a Node built-in, which a browser cannot load");
    if (url.protocol !== "file:")
      throw new Error(`it resolves to ${url.href}, which the server cannot send`);
    const target = realpathSync(fileURLToPath(url));
    return target;
  }

  /** The path `specifier` names from `importer`, or the specifier itself when it names a package. */
  private namedFile(specifier: string, importer: string): string {
    if (!NOT_BARE.test(specifier)) return specifier;
    const url = new URL(specifier, pathToFileURL(importer));
    return url.protocol === "file:" ? fileURLToPath(url) : specifier;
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
 * @throws Error when the lexer, the resolver or the port cannot be loaded or opened.
 */
export async function startPageServer(options: PageServerOptions): Promise<PageServer> {
  const tools = await moduleTools();
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, LOOPBACK, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address: AddressInfo | string | null = server.address();
  if (address === null || typeof address === "string")
    throw new Error("the page server has no port");
  const site = new Site(tools, options, address.port);
  server.on("request", (request: IncomingMessage, response: ServerResponse) => {
    void answer(site, request, response);
  });
  return {
    origin: site.origin,
    failures: site.failures,
    urlOf: (file) => site.urlOf(file),
    sourceOf: (url) => site.sourceOf(url),
    locate: (url, line, column) => site.locate(url, line, column),
    close: async () => {
      const closed = new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error === undefined) resolve();
          else reject(error);
        });
      });
      const listening = listeningServers();
      server.closeAllConnections();
      await closed;
      // The close callback runs before the event loop releases the listening handle. On POSIX the
      // loop releases it in the turn's close phase; on Windows only once the socket's pending
      // accepts come back cancelled, which can take several turns.
      for (let turn = 0; turn < MAX_CLOSE_TURNS && listeningServers() >= listening; turn += 1)
        await nextTurn();
    },
  };
}
