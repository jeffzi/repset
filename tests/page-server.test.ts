import { once } from "node:events";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { init, parse } from "es-module-lexer";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";

import { type PageServer, startPageServer } from "../src/page-server.js";
import { fixturePath, ROOT } from "./fixture-path.js";
import { runToEnd } from "./run-to-end.js";
import { SPAWN_TIMEOUT_MS } from "./spawn-limits.js";
import { temporaryProject } from "./temporary-dir.js";

const DOUBLE_JS = "export function double(value) {\n  return value * 2;\n}\n";

const ENUM_TS = "export enum Color {\n  Red,\n}\n";

/** A directory name holding every character a URL path encodes differently from a file path. */
const AWKWARD_DIR = "a b#c%d'e é";

type Destination = "empty" | "json" | "script";

beforeAll(async () => {
  await init();
});

/** A fresh project holding `files`, at its real path, since the server names files by the real path. */
function project(files: Readonly<Record<string, string>>): string {
  return realpathSync(temporaryProject("repset-page-", files));
}

/** Starts a server for the benchmark file `file`, closed when the test ends. */
async function serve(file: string, cwd: string = dirname(file)): Promise<PageServer> {
  const server = await startPageServer({ file, cwd });
  onTestFinished(async () => {
    await server.close();
  });
  return server;
}

/** Requests `url` as a browser does for a module (`script`), a JSON module (`json`) or a `fetch` (`empty`). */
async function get(url: string | URL, destination: Destination): Promise<Response> {
  return fetch(url, { headers: { "sec-fetch-dest": destination } });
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

/** Loads the module at `url` and each module it imports statically, as a browser does, stopping where the server refuses. */
async function loadGraph(url: string, destination: Destination = "script"): Promise<void> {
  const response = await get(url, destination);
  if (!response.ok || destination !== "script") return;
  const [imports] = parse(await response.text());
  for (const entry of imports) {
    if (entry.type !== "static" && entry.type !== "reexport-star") continue;
    const target = browserTarget(entry.specifier, url);
    if (target === undefined) continue;
    const json = entry.attributes?.some(([key, value]) => key === "type" && value === "json");
    await loadGraph(target.href, json === true ? "json" : "script");
  }
}

/** The file and importer of each failure the server recorded. */
function failedFiles(server: PageServer): { file: string; importer: string | undefined }[] {
  return server.failures.map(({ file, importer }) => ({ file, importer }));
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

/** The 1-based line and column of the first `marker` in `code`, as a stack names them. */
function position(code: string, marker: string): [number, number] {
  const index = code.indexOf(marker);
  if (index === -1) throw new Error(`no ${marker} in ${code}`);
  const before = code.slice(0, index).split("\n");
  return [before.length, (before.at(-1)?.length ?? 0) + 1];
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
    "store/fruit/dist/index.js": "export {};\n",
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
      const dir = project({ [name]: readFileSync(fixturePath("page", "typed.ts"), "utf8") });
      const file = join(dir, name);
      const server = await serve(file);

      const served = await moduleText(server.urlOf(file));

      const loaded = await import(`data:text/javascript,${encodeURIComponent(served)}`);
      expect(loaded.answer).toBe(3);
    });

    it("keeps every remaining character at its line and column", async () => {
      const file = fixturePath("page", "typed.ts");
      const source = readFileSync(file, "utf8");
      const server = await serve(file, ROOT);

      const served = await moduleText(server.urlOf(file));

      const moved = served
        .split("")
        .filter((char, index) => !/\s/u.test(char) && char !== source[index]);
      expect({ length: served.length, moved }).toStrictEqual({ length: source.length, moved: [] });
    });
  });

  describe("when a module imports a file", () => {
    it.each([
      { form: "a static import", code: 'import { double } from "./double.js";\n' },
      { form: "a re-export", code: 'export { double } from "./double.js";\n' },
      { form: "a star re-export", code: 'export * from "./double.js";\n' },
      { form: "a literal dynamic import", code: 'export const loaded = import("./double.js");\n' },
    ])("rewrites $form to the URL of the file", async ({ code }) => {
      const dir = project({ "entry.js": code, "double.js": DOUBLE_JS });
      const server = await serve(join(dir, "entry.js"));

      const served = await moduleText(server.urlOf(join(dir, "entry.js")));

      expect(specifiers(served)).toStrictEqual([server.urlOf(join(dir, "double.js"))]);
    });

    it.each([
      {
        condition: "browser",
        exports: { node: "./node.js", browser: "./browser.js", default: "./default.js" },
        file: "browser.js",
      },
      {
        condition: "import",
        exports: {
          node: "./node.js",
          require: "./require.js",
          import: "./import.js",
          default: "./default.js",
        },
        file: "import.js",
      },
      {
        condition: "default",
        exports: { node: "./node.js", require: "./require.js", default: "./default.js" },
        file: "default.js",
      },
    ])(
      "resolves a package to the file its $condition condition names",
      async ({ exports, file }) => {
        const pkg = "node_modules/fruit";
        const dir = project({
          "entry.js": 'import "fruit";\n',
          [`${pkg}/package.json`]: JSON.stringify({
            name: "fruit",
            type: "module",
            exports: { ".": exports },
          }),
          ...Object.fromEntries(
            Object.values(exports).map((target) => [join(pkg, target), "export {};\n"]),
          ),
        });
        const server = await serve(join(dir, "entry.js"));

        const served = await moduleText(server.urlOf(join(dir, "entry.js")));

        expect(specifiers(served)).toStrictEqual([server.urlOf(join(dir, pkg, file))]);
      },
    );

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

    it("records no failure for a graph that loads, a JSON import with its type included", async () => {
      const dir = project({
        "entry.js":
          'import data from "./data.json" with { type: "json" };\nimport "./typed.ts";\nexport { data };\n',
        "data.json": '{ "apple": 1 }\n',
        "typed.ts": "export const count: number = 1;\n",
      });
      const server = await serve(join(dir, "entry.js"));

      await loadGraph(server.urlOf(join(dir, "entry.js")));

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
      {
        form: "a blob: import",
        code: 'export const loaded = import("blob:http://example.com/banana");\n',
      },
      { form: "a static blob: import", code: 'import "blob:http://example.com/banana";\n' },
    ])("leaves $form as written", async ({ code }) => {
      const dir = project({ "entry.js": code, "double.js": DOUBLE_JS });
      const server = await serve(join(dir, "entry.js"));

      const served = await moduleText(server.urlOf(join(dir, "entry.js")));

      expect(served).toBe(code);
    });
  });

  describe("when a path holds characters a URL encodes", () => {
    it.each([
      { quotes: "single", quote: "'" },
      { quotes: "double", quote: '"' },
    ])("loads a module imported in $quotes quotes", async ({ quote }) => {
      const dir = project({
        [`${AWKWARD_DIR}/entry.js`]: `import { double } from ${quote}./double.js${quote};\nexport const four = double(2);\n`,
        [`${AWKWARD_DIR}/double.js`]: DOUBLE_JS,
      });
      const entry = join(dir, AWKWARD_DIR, "entry.js");
      const server = await serve(entry);
      const entryUrl = server.urlOf(entry);
      const specifier = firstSpecifier(await moduleText(entryUrl));

      const imported = await moduleText(new URL(specifier, entryUrl));

      expect(imported).toBe(DOUBLE_JS);
    });

    it("translates a served URL back to the file URL of its source", async () => {
      const dir = project({ [`${AWKWARD_DIR}/entry.js`]: "export {};\n" });
      const entry = join(dir, AWKWARD_DIR, "entry.js");
      const server = await serve(entry);

      const source = server.sourceOf(server.urlOf(entry));

      expect(source).toBe(pathToFileURL(entry).href);
    });
  });

  describe("when a stack names a position in a served module", () => {
    const CODE =
      'import { double } from "./double.js"; export const four = double(2);\n' +
      'export const eight = import("./double.js").then((module) => module.double(4));\n' +
      "export const later = 1;\n";

    it.each([
      { after: "a static import", marker: "export const four" },
      { after: "a dynamic import", marker: ".then(" },
      { after: "no import on its line", marker: "later" },
    ])("gives the source's line and column of code after $after", async ({ marker }) => {
      const dir = project({ "entry.js": CODE, "double.js": DOUBLE_JS });
      const entry = join(dir, "entry.js");
      const server = await serve(entry);
      const url = server.urlOf(entry);
      const served = await moduleText(url);

      const location = server.locate(url, ...position(served, marker));

      expect(location).toStrictEqual({
        url: pathToFileURL(entry).href,
        line: position(CODE, marker)[0],
        column: position(CODE, marker)[1],
      });
    });

    it("gives the start of the written specifier for a column inside a rewritten one", async () => {
      const dir = project({ "entry.js": CODE, "double.js": DOUBLE_JS });
      const entry = join(dir, "entry.js");
      const server = await serve(entry);
      const url = server.urlOf(entry);
      const [line, column] = position(await moduleText(url), "http://");

      const location = server.locate(url, line, column + 5);

      expect(location).toStrictEqual({
        url: pathToFileURL(entry).href,
        line: 1,
        column: position(CODE, "./double.js")[1],
      });
    });

    it("gives no position for a URL of another origin", async () => {
      const dir = project({ "entry.js": CODE, "double.js": DOUBLE_JS });
      const server = await serve(join(dir, "entry.js"));

      const location = server.locate("http://example.com/entry.js", 1, 1);

      expect(location).toBeUndefined();
    });
  });

  it("translates no URL of another origin to a file", async () => {
    const dir = project({ "entry.js": "export {};\n" });
    const server = await serve(join(dir, "entry.js"));

    const source = server.sourceOf("http://example.com/entry.js");

    expect(source).toBeUndefined();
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
        cause: "a static import of a file that is not JavaScript",
        files: { "entry.js": 'import "./style.css";\n', "style.css": "body { color: red; }\n" },
        failed: (dir: string): string => join(dir, "style.css"),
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
        const dir = project(files);
        const entry = join(dir, "entry.js");
        const server = await serve(entry);

        await loadGraph(server.urlOf(entry));

        expect(failedFiles(server)).toStrictEqual([{ file: failed(dir), importer: entry }]);
      },
    );

    it("serves an ES module whose text mentions require", async () => {
      const dir = project({
        "entry.js": 'import "./mixed.js";\n',
        "mixed.js": 'export const call = "require(name)";\n',
      });
      const entry = join(dir, "entry.js");
      const server = await serve(entry);

      await loadGraph(server.urlOf(entry));

      expect(server.failures).toStrictEqual([]);
    });

    it("fails the importer of a file that is not JavaScript before the page asks for that file", async () => {
      const dir = project({
        "entry.js": 'import "./style.css";\n',
        "style.css": "body { color: red; }\n",
      });
      const entry = join(dir, "entry.js");
      const server = await serve(entry);

      const response = await get(server.urlOf(entry), "script");

      expect({ status: response.status, failures: failedFiles(server) }).toStrictEqual({
        status: 500,
        failures: [{ file: join(dir, "style.css"), importer: entry }],
      });
    });

    it("records a failure naming no importer for a missing benchmark file", async () => {
      const dir = project({});
      const entry = join(dir, "entry.js");
      const server = await serve(entry);

      await loadGraph(server.urlOf(entry));

      expect(failedFiles(server)).toStrictEqual([{ file: entry, importer: undefined }]);
    });

    it("names the file, its importer and the cause in the failure's message", async () => {
      const dir = project({ "entry.js": 'import "./colors.ts";\n', "colors.ts": ENUM_TS });
      const entry = join(dir, "entry.js");
      const server = await serve(entry);

      await loadGraph(server.urlOf(entry));

      const [failure] = server.failures;
      expect(failure?.message).toContain(join(dir, "colors.ts"));
      expect(failure?.message).toContain(entry);
      expect(failure?.message).toContain(strippingError(ENUM_TS));
    });

    it("names CommonJS as the cause for a static import of a .cjs file", async () => {
      const dir = project({
        "entry.js": 'import "./common.cjs";\n',
        "common.cjs": "module.exports = 1;\n",
      });
      const entry = join(dir, "entry.js");
      const server = await serve(entry);

      await loadGraph(server.urlOf(entry));

      expect(server.failures).toStrictEqual([
        {
          file: join(dir, "common.cjs"),
          importer: entry,
          message: expect.stringMatching(/CommonJS/u),
        },
      ]);
    });

    it("fails a module request for a file that is not JavaScript", async () => {
      const dir = project({ "entry.js": "export {};\n", "style.css": "body { color: red; }\n" });
      const server = await serve(join(dir, "entry.js"));

      const response = await get(server.urlOf(join(dir, "style.css")), "script");

      expect({ status: response.status, failures: failedFiles(server) }).toStrictEqual({
        status: 500,
        failures: [{ file: join(dir, "style.css"), importer: undefined }],
      });
    });
  });

  describe("when a literal dynamic import does not resolve", () => {
    const GUARDED =
      'if (globalThis.banana) {\n  await import("./nowhere.js");\n  await import("banana");\n}\n';

    it("records no failure while the page does not ask for it", async () => {
      const dir = project({ "entry.js": GUARDED });
      const server = await serve(join(dir, "entry.js"));

      await loadGraph(server.urlOf(join(dir, "entry.js")));

      expect(server.failures).toStrictEqual([]);
    });

    it("records a failure naming its importer once the page asks for it", async () => {
      const dir = project({ "entry.js": GUARDED });
      const entry = join(dir, "entry.js");
      const server = await serve(entry);
      const entryUrl = server.urlOf(entry);
      const specifier = firstSpecifier(await moduleText(entryUrl));

      await get(new URL(specifier, entryUrl), "script");

      expect(failedFiles(server)).toStrictEqual([
        { file: join(dir, "nowhere.js"), importer: entry },
      ]);
    });
  });

  describe("when a page fetches a file", () => {
    it.each(["asset.ts", "asset.js"])("sends the bytes of %s unchanged", async (name) => {
      const code =
        'import { double } from "./double.js";\nexport const four: number = double(2);\n';
      const dir = project({ "entry.js": "export {};\n", [name]: code, "double.js": DOUBLE_JS });
      const server = await serve(join(dir, "entry.js"));

      const response = await get(server.urlOf(join(dir, name)), "empty");

      expect(await response.text()).toBe(code);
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

    it("sends a file under the package directory of a module a relative import names", async () => {
      const root = project({
        "work/entry.js": 'import "../lib/pear/src/index.js";\n',
        "lib/pear/package.json": JSON.stringify({ name: "pear", type: "module" }),
        "lib/pear/src/index.js": "export {};\n",
        "lib/pear/notes.txt": "pear",
      });
      const server = await serve(join(root, "work/entry.js"));
      await loadGraph(server.urlOf(join(root, "work/entry.js")));

      const response = await get(server.urlOf(join(root, "lib/pear/notes.txt")), "empty");

      expect(response.status).toBe(200);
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
        "lib/pear/dist/esm/index.js": "export {};\n",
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
        "plum/bench/entry.js": "export {};\n",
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

    it("answers 403 to a module request for a file outside those directories", async () => {
      const root = spreadProject();
      const server = await serveSpread(root);

      const response = await get(server.urlOf(join(root, "outside/secret.txt")), "script");

      expect(response.status).toBe(403);
    });

    it.each(refusals)("records no failure for $what", async ({ url }) => {
      const root = spreadProject();
      const server = await serveSpread(root);

      await get(url(root, server), "empty");

      expect(server.failures).toStrictEqual([]);
    });

    it.each([
      { name: "data.json", type: "application/json" },
      { name: "module.wasm", type: "application/wasm" },
    ])("sends $name as $type", async ({ name, type }) => {
      const dir = project({
        "entry.js": "export {};\n",
        "data.json": '{ "apple": 1 }\n',
        "module.wasm": "\0asm\u0001\0\0\0",
      });
      const server = await serve(join(dir, "entry.js"));

      const response = await get(server.urlOf(join(dir, name)), "empty");

      expect(response.headers.get("content-type")).toMatch(new RegExp(`^${type}\\b`, "u"));
    });

    it("sends a JSON file requested as a module as application/json", async () => {
      const dir = project({ "entry.js": "export {};\n", "data.json": '{ "apple": 1 }\n' });
      const server = await serve(join(dir, "entry.js"));

      const response = await get(server.urlOf(join(dir, "data.json")), "script");

      expect({
        status: response.status,
        type: response.headers.get("content-type"),
      }).toStrictEqual({ status: 200, type: expect.stringMatching(/^application\/json\b/u) });
    });
  });

  it.each([
    { response: "a module", path: "bench/entry.js", destination: "script" as const },
    { response: "a fetched file", path: "bench/sibling.txt", destination: "empty" as const },
    { response: "a refusal", path: "outside/secret.txt", destination: "empty" as const },
    { response: "a missing file", path: "bench/nowhere.txt", destination: "empty" as const },
  ])("isolates the page across origins in $response", async ({ path, destination }) => {
    const root = spreadProject();
    const server = await serveSpread(root);

    const response = await get(server.urlOf(join(root, path)), destination);

    expect({
      opener: response.headers.get("cross-origin-opener-policy"),
      embedder: response.headers.get("cross-origin-embedder-policy"),
    }).toStrictEqual({ opener: "same-origin", embedder: "require-corp" });
  });

  it("refuses a request whose Host is not its own address", async () => {
    const dir = project({ "entry.js": "export {};\n" });
    const server = await serve(join(dir, "entry.js"));
    const { port } = new URL(server.origin);

    const status = await statusWithHost(server.urlOf(join(dir, "entry.js")), `example.com:${port}`);

    expect(status).toBe(403);
  });

  it("ends its open connections when it closes", async () => {
    const dir = project({ "entry.js": "export {};\n" });
    const server = await startPageServer({ file: join(dir, "entry.js"), cwd: dir });
    const { host, hostname, port } = new URL(server.origin);
    const socket = connect(Number(port), hostname);
    await once(socket, "connect");
    socket.write(`GET / HTTP/1.1\r\nHost: ${host}\r\n`);
    // The server destroys the socket, so the client sees a reset before the close.
    socket.on("error", () => {});
    const closed = new Promise<boolean>((resolve) => {
      socket.once("close", resolve);
    });

    await server.close();

    await expect(closed).resolves.toBe(true);
  });

  it(
    "prints every warning but the one type stripping gives",
    () => {
      const file = fixturePath("page", "typed.ts");
      const script = [
        `const { startPageServer } = await import(${JSON.stringify(new URL("../src/page-server.ts", import.meta.url).href)});`,
        `const server = await startPageServer({ file: ${JSON.stringify(file)}, cwd: ${JSON.stringify(ROOT)} });`,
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
