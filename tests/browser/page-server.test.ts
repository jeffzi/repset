import { once } from "node:events";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { init, parse } from "es-module-lexer";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";

import { type PageServer, startPageServer } from "../../src/browser/page-server.js";
import type { BrowserRuntime } from "../../src/measure/runtime.js";
import { pageFixture, ROOT } from "../fixture-path.js";
import { leftOpenBy } from "../open-resources.js";
import { runToEnd } from "../run-to-end.js";
import { positionIn } from "../source-position.js";
import { SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { temporaryProject } from "../temporary-dir.js";

const DOUBLE_JS = "export function double(value) {\n  return value * 2;\n}\n";

const ENUM_TS = "export enum Color {\n  Red,\n}\n";

const EMPTY_MODULE = "export {};\n";

const STYLE_CSS = "body { color: red; }\n";

/**
 * How long a test waits for `close` to resolve while a request is still arriving. Node's own timers
 * end such a request's connection, and so let the server close, only after about 5 seconds.
 */
const CLOSE_WAIT_MS = 1000;

/** How long a page the server holds back is watched before it counts as waiting. */
const PAGE_WAIT_MS = 100;

/** A directory name holding every character a URL path encodes differently from a file path. */
const AWKWARD_DIR = "a b#c%d'e é";

type Destination = "document" | "empty" | "json" | "script" | "style";

/** What a browser requests an import as, by the import's `type` attribute; any other import is a `script`. */
const TYPED_DESTINATIONS: ReadonlyMap<string, Destination> = new Map([
  ["json", "json"],
  ["css", "style"],
]);

beforeAll(async () => {
  await init();
});

/** A fresh project holding `files`, at its real path, since the server names files by the real path. */
function project(files: Readonly<Record<string, string>>): string {
  return realpathSync(temporaryProject("repset-page-", files));
}

/** Starts a server for the benchmark file `file` and a page of `browser`, closed when the test ends. */
async function serve(
  file: string,
  cwd: string = dirname(file),
  browser: BrowserRuntime = "chromium",
): Promise<PageServer> {
  const server = await startPageServer({ file, cwd, browser });
  onTestFinished(async () => {
    await server.close();
  });
  return server;
}

/** A fresh project holding `files`, served to a page of `browser` from the `entry.js` it names, with the project, the entry's path and the server. */
async function serveEntry(
  files: Readonly<Record<string, string>>,
  browser?: BrowserRuntime,
): Promise<{ dir: string; entry: string; server: PageServer }> {
  const dir = project(files);
  const entry = join(dir, "entry.js");
  return { dir, entry, server: await serve(entry, dir, browser) };
}

/** Requests `url` as a browser does for a page (`document`), a module (`script`), a JSON module (`json`), a CSS module (`style`) or a `fetch` (`empty`), from the module at `referer` when one is given. */
async function get(
  url: string | URL,
  destination: Destination,
  referer?: string,
): Promise<Response> {
  const headers = new Headers({ "sec-fetch-dest": destination });
  if (referer !== undefined) headers.set("referer", referer);
  return fetch(url, { headers });
}

/** The module the server sends for `url`; throws when it sends none. */
async function moduleText(url: string | URL): Promise<string> {
  const response = await get(url, "script");
  if (!response.ok) throw new Error(`${String(url)} answered ${response.status}`);
  return response.text();
}

/** The specifier of each import in `code`, `undefined` for a dynamic one that is not a literal. */
function specifiers(code: string): (string | undefined)[] {
  const [imports] = parse(code);
  return imports.flatMap((entry) => (entry.type === "import-meta" ? [] : [entry.specifier]));
}

/** The first import specifier of `code`; throws when it has none. */
function firstSpecifier(code: string): string {
  const [first] = specifiers(code);
  if (first === undefined) throw new Error(`no import specifier in ${code}`);
  return first;
}

/** The URL a browser requests for `specifier` imported from `base`, or `undefined` when it requests none. */
function browserTarget(specifier: string, base: string): URL | undefined {
  if (/^\.{0,2}\//u.test(specifier)) return new URL(specifier, base);
  if (!URL.canParse(specifier)) return undefined;
  const target = new URL(specifier);
  return target.origin === new URL(base).origin ? target : undefined;
}

/** What a browser requests an import with these attributes as. */
function destinationOf(attributes: ReadonlyArray<readonly [string, string]>): Destination {
  const [, type = ""] = attributes.find(([key]) => key === "type") ?? [];
  return TYPED_DESTINATIONS.get(type) ?? "script";
}

/** Loads the module at `url` and each module it imports statically, as a browser does, stopping where the server refuses. */
async function loadGraph(url: string, destination: Destination = "script"): Promise<void> {
  const response = await get(url, destination);
  if (!response.ok || destination !== "script") return;
  const [imports] = parse(await response.text());
  for (const entry of imports) {
    if (entry.type !== "static" && entry.type !== "reexport-star") continue;
    const target = browserTarget(entry.specifier, url);
    if (target === undefined) continue;
    await loadGraph(target.href, destinationOf(entry.attributes ?? []));
  }
}

/** Each failure the server recorded, cut before its cause: the part naming the file and its importer. */
function failedLoads(server: PageServer): string[] {
  return server.failures.map((failure) => failure.slice(0, failure.indexOf(": ")));
}

/** How a failure names `file` and, when one is given, the module that imported it. */
function loadOf(file: string, importer?: string): string {
  return importer === undefined
    ? `cannot load ${file}`
    : `cannot load ${file}, imported from ${importer}`;
}

/** The message `stripTypeScriptTypes` throws for `code`; throws when it strips the code. */
function strippingError(code: string): string {
  try {
    stripTypeScriptTypes(code);
  } catch (error) {
    if (error instanceof Error) return error.message;
    throw error;
  }
  throw new Error("stripping succeeded");
}

/** The status the server answers to a request for `url` whose `Host` header is `host`. */
async function statusWithHost(url: string, host: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const sent = request(url, { headers: { host }, agent: false }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    sent.on("error", reject);
    sent.end();
  });
}

/** Makes `path` a link to itself, which no read of it can follow. */
function selfLink(path: string): void {
  symlinkSync(path, path);
}

/** A working directory, a benchmark file's directory, a linked package and a file outside all three, each apart. */
function spreadProject(): string {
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

/** Serves `spreadProject`'s benchmark file from its working directory, after the page loaded the benchmark's imports. */
async function serveSpread(root: string): Promise<PageServer> {
  const server = await serve(join(root, "bench/entry.js"), join(root, "cwd"));
  await loadGraph(server.urlOf(join(root, "bench/entry.js")));
  return server;
}

describe("startPageServer", () => {
  describe("when the page loads a TypeScript module", () => {
    it.each(["typed.ts", "typed.mts"])("sends %s with its types removed", async (name) => {
      const dir = project({ [name]: readFileSync(pageFixture("typed.ts"), "utf8") });
      const file = join(dir, name);
      const server = await serve(file);

      const served = await moduleText(server.urlOf(file));

      const loaded: unknown = await import(`data:text/javascript,${encodeURIComponent(served)}`);
      expect(loaded).toHaveProperty("answer", 3);
    });
  });

  describe("when a module imports a file", () => {
    it.each([
      { form: "a static import", code: 'import { double } from "./double.js";\n' },
      { form: "a star re-export", code: 'export * from "./double.js";\n' },
      { form: "a literal dynamic import", code: 'export const loaded = import("./double.js");\n' },
    ])("rewrites $form to the URL of the file", async ({ code }) => {
      const { dir, entry, server } = await serveEntry({ "entry.js": code, "double.js": DOUBLE_JS });

      const served = await moduleText(server.urlOf(entry));

      expect(specifiers(served)).toStrictEqual([server.urlOf(join(dir, "double.js"))]);
    });

    it("gives a file reached through a link the URL of the real file", async () => {
      const dir = project({
        "entry.js": 'import "./double.js";\nimport "./linked.js";\n',
        "double.js": DOUBLE_JS,
      });
      symlinkSync(join(dir, "double.js"), join(dir, "linked.js"));
      const server = await serve(join(dir, "entry.js"));

      const served = await moduleText(server.urlOf(join(dir, "entry.js")));

      const real = server.urlOf(join(dir, "double.js"));
      expect(specifiers(served)).toStrictEqual([real, real]);
    });

    it("records no failure for a graph that loads, JSON and CSS imports with their type included", async () => {
      const { entry, server } = await serveEntry({
        "entry.js":
          'import data from "./data.json" with { type: "json" };\nimport sheet from "./style.css" with { type: "css" };\nimport "./typed.ts";\nexport { data, sheet };\n',
        "data.json": '{ "apple": 1 }\n',
        "style.css": STYLE_CSS,
        "typed.ts": "export const count: number = 1;\n",
      });

      await loadGraph(server.urlOf(entry));

      expect(server.failures).toStrictEqual([]);
    });
  });

  describe("when a module imports what no local file answers", () => {
    it.each([
      {
        form: "a non-literal dynamic import",
        code: 'const name = "./double.js";\nexport const loaded = import(name);\n',
      },
      {
        form: "a template-literal dynamic import",
        code: 'const name = "double";\nexport const loaded = import(`./${name}.js`);\n',
      },
      { form: "an http: import", code: 'import "http://example.com/banana.js";\n' },
      { form: "a data: import", code: 'import "data:text/javascript,export default 1";\n' },
      { form: "a static blob: import", code: 'import "blob:http://example.com/banana";\n' },
    ])("leaves $form as written", async ({ code }) => {
      const { entry, server } = await serveEntry({ "entry.js": code, "double.js": DOUBLE_JS });

      const served = await moduleText(server.urlOf(entry));

      expect(served).toBe(code);
    });
  });

  describe("when a path holds characters a URL encodes", () => {
    it("loads a module imported in single quotes", async () => {
      const dir = project({
        [`${AWKWARD_DIR}/entry.js`]: `import { double } from './double.js';\nexport const four = double(2);\n`,
        [`${AWKWARD_DIR}/double.js`]: DOUBLE_JS,
      });
      const entry = join(dir, AWKWARD_DIR, "entry.js");
      const server = await serve(entry);
      const entryUrl = server.urlOf(entry);
      const specifier = firstSpecifier(await moduleText(entryUrl));

      const imported = await moduleText(new URL(specifier, entryUrl));

      expect(imported).toBe(DOUBLE_JS);
    });

    it.each([
      { char: "an apostrophe", written: "#it\\'s", sent: "#it%27s" },
      { char: "a backslash", written: "#a\\\\b", sent: "#a%5Cb" },
    ])("encodes $char in the hash of a single-quoted import", async ({ written, sent }) => {
      const { dir, entry, server } = await serveEntry({
        "entry.js": `import './double.js${written}';\n`,
        "double.js": DOUBLE_JS,
      });

      const served = await moduleText(server.urlOf(entry));

      expect(specifiers(served)).toStrictEqual([`${server.urlOf(join(dir, "double.js"))}${sent}`]);
    });
  });

  describe("when a stack names a position in a served module", () => {
    const CODE =
      'import { double } from "./double.js"; export const four = double(2);\n' +
      'export const eight = import("./double.js").then((module) => module.double(4));\n' +
      "export const later = 1;\n";

    it("gives the written position for a URL whose path doubles a slash", async () => {
      const { entry, server } = await serveEntry({ "entry.js": CODE, "double.js": DOUBLE_JS });
      const url = server.urlOf(entry);
      const servedAt = positionIn(await moduleText(url), "double(");

      const location = server.locate(
        url.replace("/entry.js", "//entry.js"),
        servedAt.line,
        servedAt.column,
      );

      expect(location).toMatchObject(positionIn(CODE, "double("));
    });

    it("gives no position for a URL of another origin", async () => {
      const { entry, server } = await serveEntry({ "entry.js": CODE, "double.js": DOUBLE_JS });
      const elsewhere = new URL(server.urlOf(entry));
      elsewhere.host = "example.com";

      const location = server.locate(elsewhere.href, 1, 1);

      expect(location).toBeUndefined();
    });

    it("gives no position for a URL that does not parse", async () => {
      const { server } = await serveEntry({ "entry.js": CODE, "double.js": DOUBLE_JS });

      const location = server.locate("banana", 1, 1);

      expect(location).toBeUndefined();
    });

    it("gives no position for a URL of its own origin that names no served file", async () => {
      const { server } = await serveEntry({ "entry.js": CODE, "double.js": DOUBLE_JS });

      const location = server.locate(new URL("/", server.origin).href, 1, 1);

      expect(location).toBeUndefined();
    });
  });

  describe("when a module cannot be served", () => {
    it.each([
      {
        cause: "a missing file",
        files: { "entry.js": 'import "./missing.js";\n' },
        failed: (dir: string): string => join(dir, "missing.js"),
      },
      {
        cause: "a specifier that resolves to no file",
        files: { "entry.js": 'import "banana";\n' },
        failed: (): string => "banana",
      },
      {
        cause: "a Node built-in",
        files: { "entry.js": 'import "node:path";\n' },
        failed: (): string => "node:path",
      },
      {
        cause: "a CommonJS module",
        files: { "entry.js": 'import "./common.js";\n', "common.js": "module.exports = 1;\n" },
        failed: (dir: string): string => join(dir, "common.js"),
      },
      {
        cause: "a CommonJS module that sets a property of exports",
        files: { "entry.js": 'import "./common.js";\n', "common.js": "exports.apple = 1;\n" },
        failed: (dir: string): string => join(dir, "common.js"),
      },
      {
        cause: "a CommonJS module that calls require",
        files: {
          "entry.js": 'import "./common.js";\n',
          "common.js": 'const path = require("path");\nconsole.log(path);\n',
        },
        failed: (dir: string): string => join(dir, "common.js"),
      },
      {
        cause: "TypeScript syntax that needs a transform",
        files: { "entry.js": 'import "./colors.ts";\n', "colors.ts": ENUM_TS },
        failed: (dir: string): string => join(dir, "colors.ts"),
      },
      {
        cause: "a JSON import without its type",
        files: {
          "entry.js": 'import data from "./data.json";\nexport { data };\n',
          "data.json": '{ "apple": 1 }\n',
        },
        failed: (dir: string): string => join(dir, "data.json"),
      },
    ])(
      "records a failure naming the file and its importer for $cause",
      async ({ files, failed }) => {
        const { dir, entry, server } = await serveEntry(files);

        await loadGraph(server.urlOf(entry));

        expect(failedLoads(server)).toStrictEqual([loadOf(failed(dir), entry)]);
      },
    );

    it.each([
      { form: "another type", code: 'import "./style.css" with { type: "json" };\n' },
      {
        form: "its type, then no type",
        code: 'import "./style.css" with { type: "css" };\nimport "./style.css";\n',
      },
    ])(
      "fails the importer of a .css file imported with $form before the page asks for that file, naming the type",
      async ({ code }) => {
        const { dir, entry, server } = await serveEntry({
          "entry.js": code,
          "style.css": STYLE_CSS,
        });

        const response = await get(server.urlOf(entry), "script");

        expect({ status: response.status, failures: server.failures }).toStrictEqual({
          status: 500,
          failures: [expect.stringContaining('"css"')],
        });
        expect(failedLoads(server)).toStrictEqual([loadOf(join(dir, "style.css"), entry)]);
      },
    );

    it.each([
      { form: "its type", code: 'import "./style.css" with { type: "css" };\n' },
      { form: "no type", code: 'import "./style.css";\n' },
    ])(
      "fails the importer of a .css file imported with $form for a WebKit page, naming WebKit",
      async ({ code }) => {
        const files = { "entry.js": code, "style.css": STYLE_CSS };
        const { dir, entry, server } = await serveEntry(files, "webkit");

        const response = await get(server.urlOf(entry), "script");

        expect({ status: response.status, failures: server.failures }).toStrictEqual({
          status: 500,
          failures: [expect.stringContaining("WebKit")],
        });
        expect(failedLoads(server)).toStrictEqual([loadOf(join(dir, "style.css"), entry)]);
      },
    );

    it("fails the importer of a file that is no stylesheet but is imported as one", async () => {
      const { dir, entry, server } = await serveEntry({
        "entry.js": 'import "./notes.txt" with { type: "css" };\n',
        "notes.txt": STYLE_CSS,
      });

      const response = await get(server.urlOf(entry), "script");

      expect(response.status).toBe(500);
      expect(failedLoads(server)).toStrictEqual([loadOf(join(dir, "notes.txt"), entry)]);
    });

    it("records a failure naming no importer for a missing benchmark file", async () => {
      const { entry, server } = await serveEntry({});

      await loadGraph(server.urlOf(entry));

      expect(failedLoads(server)).toStrictEqual([loadOf(entry)]);
    });

    it("names the cause in the failure's message", async () => {
      const { entry, server } = await serveEntry({
        "entry.js": 'import "./colors.ts";\n',
        "colors.ts": ENUM_TS,
      });

      await loadGraph(server.urlOf(entry));

      const [failure] = server.failures;
      expect(failure).toContain(strippingError(ENUM_TS));
    });

    it("names CommonJS as the cause for a static import of a .cjs file", async () => {
      const { dir, entry, server } = await serveEntry({
        "entry.js": 'import "./common.cjs";\n',
        "common.cjs": "module.exports = 1;\n",
      });

      await loadGraph(server.urlOf(entry));

      expect(server.failures).toStrictEqual([expect.stringMatching(/CommonJS/u)]);
      expect(failedLoads(server)).toStrictEqual([loadOf(join(dir, "common.cjs"), entry)]);
    });

    it.each([
      {
        cause: "CommonJS",
        name: "common.cjs",
        content: "module.exports = 1;\n",
        named: /CommonJS/u,
      },
      {
        cause: "the missing type",
        name: "data.json",
        content: '{ "apple": 1 }\n',
        named: /"json"/u,
      },
    ])("names $cause as the cause for a dynamic import of $name", async (row) => {
      const { name, content, named } = row;
      const { dir, entry, server } = await serveEntry({
        "entry.js": `export const loaded = import("./${name}");\n`,
        [name]: content,
      });
      const entryUrl = server.urlOf(entry);
      const specifier = firstSpecifier(await moduleText(entryUrl));

      await get(new URL(specifier, entryUrl), "script");

      expect(server.failures).toStrictEqual([expect.stringMatching(named)]);
      expect(failedLoads(server)).toStrictEqual([loadOf(join(dir, name), entry)]);
    });

    it("names WebKit as the cause for a dynamic import of a .css file from a WebKit page", async () => {
      const files = {
        "entry.js": 'export const loaded = import("./style.css");\n',
        "style.css": STYLE_CSS,
      };
      const { dir, entry, server } = await serveEntry(files, "webkit");
      const entryUrl = server.urlOf(entry);
      const specifier = firstSpecifier(await moduleText(entryUrl));

      await get(new URL(specifier, entryUrl), "script");

      expect(server.failures).toStrictEqual([expect.stringContaining("WebKit")]);
      expect(failedLoads(server)).toStrictEqual([loadOf(join(dir, "style.css"), entry)]);
    });

    it("fails a module request for a file that is not JavaScript", async () => {
      const { dir, server } = await serveEntry({
        "entry.js": EMPTY_MODULE,
        "style.css": STYLE_CSS,
      });

      const response = await get(server.urlOf(join(dir, "style.css")), "script");

      expect({ status: response.status, failures: failedLoads(server) }).toStrictEqual({
        status: 500,
        failures: [loadOf(join(dir, "style.css"))],
      });
    });
  });

  describe("when a literal dynamic import does not resolve", () => {
    const GUARDED =
      'if (globalThis.banana) {\n  await import("./nowhere.js");\n  await import("banana");\n}\n';

    it("records no failure while the page does not ask for it", async () => {
      const { entry, server } = await serveEntry({ "entry.js": GUARDED });

      await loadGraph(server.urlOf(entry));

      expect(server.failures).toStrictEqual([]);
    });

    it("records a failure naming its importer once the page asks for it", async () => {
      const { dir, entry, server } = await serveEntry({ "entry.js": GUARDED });
      const entryUrl = server.urlOf(entry);
      const specifier = firstSpecifier(await moduleText(entryUrl));

      await get(new URL(specifier, entryUrl), "script");

      expect(failedLoads(server)).toStrictEqual([loadOf(join(dir, "nowhere.js"), entry)]);
    });

    it.each([
      { type: "json", destination: "json" },
      { type: "css", destination: "style" },
    ] as const)(
      "records a failure naming its importer once the page asks for it as $type",
      async ({ type, destination }) => {
        const { dir, entry, server } = await serveEntry({
          "entry.js": `export const loaded = import("./missing.${type}", { with: { type: "${type}" } });\n`,
        });
        const entryUrl = server.urlOf(entry);
        const specifier = firstSpecifier(await moduleText(entryUrl));

        await get(new URL(specifier, entryUrl), destination);

        expect(failedLoads(server)).toStrictEqual([loadOf(join(dir, `missing.${type}`), entry)]);
      },
    );
  });

  describe("when a literal dynamic import names a package or built-in the page cannot load", () => {
    it.each(["banana", "node:path"])(
      "records a failure naming %s and its importer once the page asks for it",
      async (name) => {
        const { entry, server } = await serveEntry({
          "entry.js": `if (globalThis.banana) await import("${name}");\n`,
        });
        const entryUrl = server.urlOf(entry);
        const specifier = firstSpecifier(await moduleText(entryUrl));
        const before = failedLoads(server);

        const response = await get(new URL(specifier, entryUrl), "script");

        // The browser's own message quotes the URL, and is all an import nobody awaits leaves.
        expect(specifier).toContain(name);
        expect({ before, status: response.status, after: failedLoads(server) }).toStrictEqual({
          before: [],
          status: 500,
          after: [loadOf(name, entry)],
        });
      },
    );
  });

  describe("when a page asks for a file through a computed import", () => {
    it("names the module that asked as the importer of a file it cannot send", async () => {
      const { dir, entry, server } = await serveEntry({ "entry.js": EMPTY_MODULE });
      const missing = join(dir, "missing.js");

      await get(server.urlOf(missing), "script", server.urlOf(entry));

      expect(failedLoads(server)).toStrictEqual([loadOf(missing, entry)]);
    });

    it("names no importer when the page entry asked", async () => {
      const dir = project({ "page.js": EMPTY_MODULE });
      const file = join(dir, "missing.js");
      const entry = join(dir, "page.js");
      const server = await startPageServer({ file, cwd: dir, browser: "chromium", entry });
      onTestFinished(async () => {
        await server.close();
      });

      await get(server.urlOf(file), "script", server.urlOf(entry));

      expect(failedLoads(server)).toStrictEqual([loadOf(file)]);
    });

    it("refuses a file outside the directories the page may read", async () => {
      const root = spreadProject();
      const server = await serveSpread(root);
      const entryUrl = server.urlOf(join(root, "bench/entry.js"));

      const response = await get(
        server.urlOf(join(root, "outside/secret.txt")),
        "script",
        entryUrl,
      );

      expect(response.status).toBe(403);
    });
  });

  describe("when a literal dynamic import's URL names no file path", () => {
    it("fails its importer, recording a failure naming the import and its importer", async () => {
      const specifier = "./a%2Fb.js";
      const { entry, server } = await serveEntry({
        "entry.js": `if (globalThis.banana) await import("${specifier}");\n`,
      });

      const response = await get(server.urlOf(entry), "script");

      expect({ status: response.status, failures: failedLoads(server) }).toStrictEqual({
        status: 500,
        failures: [loadOf(specifier, entry)],
      });
    });
  });

  describe("when a page requests a module", () => {
    it("serves an ES module whose text mentions require", async () => {
      const { entry, server } = await serveEntry({
        "entry.js": 'import "./mixed.js";\n',
        "mixed.js": 'export const call = "require(name)";\n',
      });

      await loadGraph(server.urlOf(entry));

      expect(server.failures).toStrictEqual([]);
    });

    it("fails the import of a module whose package.json cannot be read, naming the module, its importer and the error", async () => {
      const root = project({
        "work/entry.js": 'import "../lib/pear/src/index.js";\n',
        "lib/pear/src/index.js": EMPTY_MODULE,
      });
      selfLink(join(root, "lib/pear/src/package.json"));
      const entry = join(root, "work/entry.js");
      const server = await serve(entry);

      const response = await get(server.urlOf(entry), "script");

      expect({ status: response.status, failures: server.failures }).toStrictEqual({
        status: 500,
        failures: [expect.stringMatching(/ELOOP/u)],
      });
      expect(failedLoads(server)).toStrictEqual([
        loadOf(join(root, "lib/pear/src/index.js"), entry),
      ]);
    });

    it("answers 403 for a file outside the directories the server serves", async () => {
      const root = spreadProject();
      const server = await serveSpread(root);

      const response = await get(server.urlOf(join(root, "outside/secret.txt")), "script");

      expect(response.status).toBe(403);
    });

    it("sends a JSON file requested as a JSON module as application/json", async () => {
      const { dir, server } = await serveEntry({
        "entry.js": EMPTY_MODULE,
        "data.json": '{ "apple": 1 }\n',
      });

      const response = await get(server.urlOf(join(dir, "data.json")), "json");

      expect({
        status: response.status,
        type: response.headers.get("content-type"),
      }).toStrictEqual({ status: 200, type: expect.stringMatching(/^application\/json\b/u) });
    });
  });

  describe("when a page fetches a file", () => {
    it("sends the bytes of a TypeScript file unchanged", async () => {
      const code =
        'import { double } from "./double.js";\nexport const four: number = double(2);\n';
      const { dir, server } = await serveEntry({
        "entry.js": EMPTY_MODULE,
        "asset.ts": code,
        "double.js": DOUBLE_JS,
      });

      const response = await get(server.urlOf(join(dir, "asset.ts")), "empty");

      expect(await response.text()).toBe(code);
    });

    it.each([
      { name: "data.json", type: "application/json" },
      { name: "data.banana", type: "application/octet-stream" },
    ])("sends $name as $type", async ({ name, type }) => {
      const { dir, server } = await serveEntry({ "entry.js": EMPTY_MODULE, [name]: "{}\n" });

      const response = await get(server.urlOf(join(dir, name)), "empty");

      expect(response.headers.get("content-type")).toMatch(new RegExp(`^${type}\\b`, "u"));
    });

    it.each([
      { where: "the working directory", path: "cwd/notes.txt", text: "cwd" },
      { where: "the benchmark file's directory", path: "bench/sibling.txt", text: "bench" },
      {
        where: "the package directory of an imported module",
        path: "store/fruit/assets/seed.txt",
        text: "fruit",
      },
    ])("sends a file under $where", async ({ path, text }) => {
      const root = spreadProject();
      const server = await serveSpread(root);

      const response = await get(server.urlOf(join(root, path)), "empty");

      expect({ status: response.status, text: await response.text() }).toStrictEqual({
        status: 200,
        text,
      });
    });

    it("refuses a file under the package directory of an import whose module failed to load", async () => {
      const root = spreadProject();
      const entry = join(root, "bench/entry.js");
      writeFileSync(entry, 'import "fruit";\nimport "./gone.js";\n');
      const server = await serve(entry, join(root, "cwd"));
      await loadGraph(server.urlOf(entry));

      const response = await get(server.urlOf(join(root, "store/fruit/assets/seed.txt")), "empty");

      expect(response.status).toBe(403);
    });

    it("refuses a file above the nearest package.json of an imported module", async () => {
      const root = project({
        "work/entry.js": 'import "../lib/pear/dist/esm/index.js";\n',
        "lib/pear/package.json": JSON.stringify({ name: "pear", type: "module" }),
        "lib/pear/dist/esm/package.json": JSON.stringify({ type: "module" }),
        "lib/pear/dist/esm/index.js": EMPTY_MODULE,
        "lib/pear/notes.txt": "pear",
      });
      const server = await serve(join(root, "work/entry.js"));
      await loadGraph(server.urlOf(join(root, "work/entry.js")));

      const response = await get(server.urlOf(join(root, "lib/pear/notes.txt")), "empty");

      expect(response.status).toBe(403);
    });

    it("sends a file under the benchmark file's package directory", async () => {
      const root = project({
        "cwd/notes.txt": "cwd",
        "plum/package.json": JSON.stringify({ name: "plum", type: "module" }),
        "plum/bench/entry.js": EMPTY_MODULE,
        "plum/data.txt": "plum",
      });
      const server = await serve(join(root, "plum/bench/entry.js"), join(root, "cwd"));

      const response = await get(server.urlOf(join(root, "plum/data.txt")), "empty");

      expect(response.status).toBe(200);
    });

    const refusals = [
      {
        what: "a file outside those directories",
        status: 403,
        url: (root: string, server: PageServer): string =>
          server.urlOf(join(root, "outside/secret.txt")),
      },
      {
        what: "a link under them that leads out",
        status: 403,
        url: (root: string, server: PageServer): string =>
          new URL("./escape.txt", server.urlOf(join(root, "bench/entry.js"))).href,
      },
      {
        what: "a missing file",
        status: 404,
        url: (root: string, server: PageServer): string =>
          new URL("./nowhere.txt", server.urlOf(join(root, "bench/entry.js"))).href,
      },
    ];

    it.each(refusals)("answers $status to $what", async ({ status, url }) => {
      const root = spreadProject();
      const server = await serveSpread(root);

      const response = await get(url(root, server), "empty");

      expect(response.status).toBe(status);
    });

    it("records no failure for a file outside those directories", async () => {
      const root = spreadProject();
      const server = await serveSpread(root);

      await get(server.urlOf(join(root, "outside/secret.txt")), "empty");

      expect(server.failures).toStrictEqual([]);
    });
  });

  describe("when a request's Host is not its own address", () => {
    it("answers 403", async () => {
      const { entry, server } = await serveEntry({ "entry.js": EMPTY_MODULE });
      const { port } = new URL(server.origin);

      const status = await statusWithHost(server.urlOf(entry), `example.com:${port}`);

      expect(status).toBe(403);
    });
  });

  describe("when the page may not load yet", () => {
    it("sends the blank page only once it may", async () => {
      const dir = project({ "entry.js": EMPTY_MODULE });
      const mayLoad = Promise.withResolvers<undefined>();
      const server = await startPageServer({
        file: join(dir, "entry.js"),
        cwd: dir,
        browser: "webkit",
        mayLoad: mayLoad.promise,
      });
      onTestFinished(async () => {
        await server.close();
      });
      const page = fetch(server.origin).then(({ status }) => status);

      // A file the same server sends meanwhile shows that it is the page that waits.
      const file = await fetch(server.urlOf(join(dir, "entry.js")));
      const early = await Promise.race([page, delay(PAGE_WAIT_MS, "waiting")]);
      mayLoad.resolve(undefined);

      expect({ file: file.status, early, page: await page }).toStrictEqual({
        file: 200,
        early: "waiting",
        page: 200,
      });
    });
  });

  describe("when a request is still arriving", () => {
    it("closes at once", async () => {
      const dir = project({ "entry.js": EMPTY_MODULE });
      const server = await startPageServer({
        file: join(dir, "entry.js"),
        cwd: dir,
        browser: "chromium",
      });
      const { host, hostname, port } = new URL(server.origin);
      const socket = connect(Number(port), hostname);
      onTestFinished(() => {
        socket.destroy();
      });
      // The server destroys the socket, so the client may see a reset.
      socket.on("error", () => {});
      await once(socket, "connect");
      const answered = once(socket, "data");
      socket.write(`POST / HTTP/1.1\r\nHost: ${host}\r\nContent-Length: 10\r\n\r\n`);
      await answered;

      const closed = await Promise.race([
        server.close().then(() => true),
        delay(CLOSE_WAIT_MS).then(() => false),
      ]);

      expect(closed).toBe(true);
    });
  });

  describe("when the benchmark file's package.json cannot be read", () => {
    it("rejects, leaving no server listening", async () => {
      const dir = project({ "bench/entry.js": EMPTY_MODULE });
      selfLink(join(dir, "bench/package.json"));

      let rejection: unknown;
      const left = await leftOpenBy(async () => {
        rejection = await startPageServer({
          file: join(dir, "bench/entry.js"),
          cwd: dir,
          browser: "chromium",
        }).then(
          () => undefined,
          (error: unknown) => error,
        );
      });

      expect(rejection).toStrictEqual(
        expect.objectContaining({ message: expect.stringMatching(/ELOOP/u) }),
      );
      expect(left).toStrictEqual([]);
    });
  });

  it(
    "prints every warning but the one type stripping gives",
    () => {
      const file = pageFixture("typed.ts");
      const script = [
        `const { startPageServer } = await import(${JSON.stringify(new URL("../../src/browser/page-server.ts", import.meta.url).href)});`,
        `const server = await startPageServer({ file: ${JSON.stringify(file)}, cwd: ${JSON.stringify(ROOT)}, browser: "chromium" });`,
        `await fetch(server.urlOf(${JSON.stringify(file)}), { headers: { "sec-fetch-dest": "script" } });`,
        'process.emitWarning("banana", "ExperimentalWarning");',
        "await server.close();",
      ].join("\n");

      const run = runToEnd(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "-e", script],
        {
          cwd: ROOT,
          timeout: SPAWN_TIMEOUT_MS,
        },
      );

      expect(run.stderr).toContain("banana");
      expect(run.stderr).not.toContain("stripTypeScriptTypes");
    },
    SPAWN_TIMEOUT_MS,
  );
});
