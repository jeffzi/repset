import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import type { Outcome } from "../../src/children.js";
import { ROOT } from "../fixture-path.js";
import { SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { inPageOf, loadOf, placeIn } from "./browser-harness.js";
import { AWKWARD_DIR, projectEntry, spreadProject } from "./page-project.js";

const FRUIT_PACKAGE = JSON.stringify({ name: "fruit", type: "module", exports: "./index.js" });

/** A module of the given lines. */
function moduleOf(...lines: readonly string[]): string {
  return `${lines.join("\n")}\n`;
}

describe.each(["chromium", "webkit"] as const)(
  "a dynamic import in a page of %s",
  { timeout: SPAWN_TIMEOUT_MS },
  (browser) => {
    const missingImports = [
      {
        form: "an absolute path",
        load: (missing: string): string => `await import(${JSON.stringify(missing)});\n`,
      },
      {
        form: "a file: URL",
        load: (missing: string): string =>
          `await import(${JSON.stringify(pathToFileURL(missing).href)});\n`,
      },
      {
        form: "a computed absolute path",
        load: (missing: string): string =>
          `const missing = ${JSON.stringify(missing)};\nawait import(missing);\n`,
      },
    ];

    it.each(missingImports)(
      "fails in load naming the missing file, its importer and the reason for $form",
      async ({ load }) => {
        const { dir, entry } = projectEntry({ "entry.js": 'import "./fruit.js";\n' });
        const importer = join(dir, "fruit.js");
        const missing = join(dir, "missing.js");
        writeFileSync(importer, load(missing));

        const outcome = await inPageOf(browser, { mode: "list", file: entry });

        expect(outcome).toMatchObject({
          status: "failed",
          error: {
            phase: "load",
            message: expect.stringContaining(`${loadOf(missing, importer)}: `),
          },
        });
      },
    );

    it("lets the file continue after it catches the error of a missing file", async () => {
      const { dir, entry } = projectEntry({});
      const missing = pathToFileURL(join(dir, "missing.js")).href;
      writeFileSync(
        entry,
        `await import(${JSON.stringify(missing)}).catch(() => undefined);\nconsole.log("plum");\n`,
      );

      const outcome = await inPageOf(browser, { mode: "list", file: entry });

      expect(outcome).toMatchObject({ status: "ok", output: expect.stringContaining("plum") });
    });
  },
);

describe.each(["chromium", "webkit"] as const)(
  "a computed dynamic import in a page of %s",
  { timeout: SPAWN_TIMEOUT_MS },
  (browser) => {
    /** Lists the cases of `entry` in a page of the browser under test. */
    async function listed(entry: string): Promise<Outcome<"list">> {
      return inPageOf(browser, { mode: "list", file: entry });
    }

    it("loads an absolute path, a file: URL and a URL object", async () => {
      const { dir, entry } = projectEntry({
        "a b/pear.js": 'export const name = "pear";\n',
        [`${AWKWARD_DIR}/plum.js`]: 'export const name = "plum";\n',
        "kiwi.js": 'export const name = "kiwi";\n',
      });
      writeFileSync(
        entry,
        moduleOf(
          `const spaced = ${JSON.stringify(join(dir, "a b"))};`,
          `const url = ${JSON.stringify(pathToFileURL(join(dir, AWKWARD_DIR, "plum.js")).href)};`,
          `const object = new URL(${JSON.stringify(pathToFileURL(join(dir, "kiwi.js")).href)});`,
          "const loaded = [await import(`${spaced}/pear.js`), await import(url), await import(object)];",
          'console.log(loaded.map(({ name }) => name).join(" "));',
        ),
      );

      const outcome = await listed(entry);

      expect(outcome).toMatchObject({ status: "ok", output: "pear plum kiwi\n" });
    });

    it("gives the value of a JSON file imported with its type", async () => {
      const { dir, entry } = projectEntry({ "data.json": '{ "apple": 1 }\n' });
      writeFileSync(
        entry,
        moduleOf(
          `const path = ${JSON.stringify(join(dir, "data.json"))};`,
          'const { default: data } = await import(path, { with: { type: "json" } });',
          "console.log(JSON.stringify(data));",
        ),
      );

      const outcome = await listed(entry);

      expect(outcome).toMatchObject({ status: "ok", output: '{"apple":1}\n' });
    });

    it("keeps the query and hash written after a path, one module for each query", async () => {
      const { dir, entry } = projectEntry({
        "pear.js": "export const { search, hash } = new URL(import.meta.url);\n",
      });
      writeFileSync(
        entry,
        moduleOf(
          `const path = ${JSON.stringify(join(dir, "pear.js"))};`,
          "const first = await import(`${path}?first`);",
          "const second = await import(`${path}?second#plum`);",
          "console.log(`${first.search} ${second.search} ${second.hash}`);",
        ),
      );

      const outcome = await listed(entry);

      expect(outcome).toMatchObject({ status: "ok", output: "?first ?second #plum\n" });
    });

    it.each([
      { form: "a path", specifierOf: (file: string): string => file },
      { form: "a package name", specifierOf: (): string => "fruit" },
    ])(
      "fails in load for $form that leads outside the readable directories, and still refuses a file beside it",
      async ({ specifierOf }) => {
        const root = spreadProject();
        const entry = join(root, "bench/entry.js");
        const outside = join(root, "store/fruit/dist/index.js");
        writeFileSync(
          entry,
          moduleOf(
            `const name = ${JSON.stringify(specifierOf(outside))};`,
            "try {",
            "  await import(name);",
            "} finally {",
            '  const beside = await fetch(new URL("../store/fruit/assets/seed.txt", import.meta.url));',
            "  console.log(`beside ${beside.status}`);",
            "}",
          ),
        );

        const outcome = await listed(entry);

        expect(outcome).toMatchObject({
          status: "failed",
          output: expect.stringContaining("beside 403\n"),
          error: { phase: "load", message: expect.stringContaining(loadOf(outside, entry)) },
        });
      },
    );

    it("lets a file that catches the failed import list its cases", async () => {
      const { dir, entry } = projectEntry({});
      writeFileSync(
        entry,
        moduleOf(
          `import { bench } from ${JSON.stringify(pathToFileURL(join(ROOT, "dist", "index.js")).href)};`,
          `const missing = ${JSON.stringify(join(dir, "missing.js"))};`,
          'const { name } = await import(missing).catch(() => ({ name: "plum" }));',
          "bench(name, () => 1);",
        ),
      );

      const outcome = await listed(entry);

      expect(outcome).toMatchObject({ status: "ok", result: { cases: [{ id: "plum" }] } });
    });

    it("keeps the written position of an error thrown after an import that spans several lines", async () => {
      const { dir, entry } = projectEntry({ "pear.js": 'export const name = "pear";\n' });
      writeFileSync(
        entry,
        moduleOf(
          `const dir = ${JSON.stringify(dir)};`,
          "const { name } = await import(",
          "  // a comment before the specifier",
          "  dir +",
          '    "/pear.js" // a comment after it',
          '); console.log(name); throw new Error("kiwi");',
        ),
      );
      // WebKit places an Error at the parenthesis that opens its arguments.
      const place = placeIn(entry, browser === "webkit" ? '("kiwi")' : 'new Error("kiwi")');

      const outcome = await listed(entry);

      expect(outcome).toMatchObject({
        status: "failed",
        output: "pear\n",
        error: { message: "kiwi", stack: expect.stringContaining(place) },
      });
    });

    it("loads a relative specifier and the URLs the browser loads itself, asking the server nothing", async () => {
      const { entry } = projectEntry({
        "entry.js": moduleOf(
          'const code = (name) => `export const name = "${name}";`;',
          "const specifiers = [",
          '  "./pear.js",',
          '  new URL("./plum.js", import.meta.url).href,',
          '  `data:text/javascript,${encodeURIComponent(code("kiwi"))}`,',
          '  URL.createObjectURL(new Blob([code("lemon")], { type: "text/javascript" })),',
          "];",
          "const names = [];",
          "for (const specifier of specifiers) names.push((await import(specifier)).name);",
          'const isQuestion = ({ initiatorType }) => initiatorType === "xmlhttprequest";',
          'const asked = performance.getEntriesByType("resource").filter(isQuestion).length;',
          'console.log(`${names.join(" ")} ${asked}`);',
        ),
        "pear.js": 'export const name = "pear";\n',
        "plum.js": 'export const name = "plum";\n',
      });

      const outcome = await listed(entry);

      expect(outcome).toMatchObject({ status: "ok", output: "pear plum kiwi lemon 0\n" });
    });

    it("rejects, throwing nothing at the call, for an object whose toString throws", async () => {
      const { entry } = projectEntry({
        "entry.js": moduleOf(
          'const banana = { toString() { throw new Error("plum"); } };',
          "const loading = import(banana);",
          'console.log("called");',
          "await loading.catch(({ message }) => console.log(message));",
        ),
      });

      const outcome = await listed(entry);

      expect(outcome).toMatchObject({ status: "ok", output: "called\nplum\n" });
    });

    it.each([
      { what: "a Node built-in", specifier: "node:path", reason: "built-in" },
      {
        what: "a package that is not installed",
        specifier: "banana",
        reason: "Cannot find package",
      },
      {
        what: "a # subpath its package does not define",
        specifier: "#plum",
        reason: "is not defined",
      },
    ])(
      "fails in load naming $what as written, its importer and the reason",
      async ({ specifier, reason }) => {
        const { dir, entry } = projectEntry({
          "entry.js": 'import "./fruit.js";\n',
          "fruit.js": `const name = ${JSON.stringify(specifier)};\nawait import(name);\n`,
        });

        const outcome = await listed(entry);

        const message = outcome.status === "failed" ? outcome.error.message : "";
        expect(outcome).toMatchObject({ status: "failed", error: { phase: "load" } });
        expect(message).toContain(`${loadOf(specifier, join(dir, "fruit.js"))}: `);
        expect(message).toContain(reason);
      },
    );

    it("loads the module a quoted import of the same package name or # subpath gives, evaluated once", async () => {
      const { entry } = projectEntry({
        "entry.js": moduleOf(
          'const names = ["fruit", "#plum"];',
          "const computed = [await import(names[0]), await import(names[1])];",
          'const quoted = [await import("fruit"), await import("#plum")];',
          "const same = computed.every((module, index) => module === quoted[index]);",
          'console.log(`${computed.map(({ name }) => name).join(" ")} ${same}`);',
        ),
        "package.json": JSON.stringify({ type: "module", imports: { "#plum": "./plum.js" } }),
        "plum.js": 'console.log("plum runs");\nexport const name = "plum";\n',
        "node_modules/fruit/package.json": FRUIT_PACKAGE,
        "node_modules/fruit/index.js": 'console.log("fruit runs");\nexport const name = "fruit";\n',
      });

      const outcome = await listed(entry);

      expect(outcome).toMatchObject({
        status: "ok",
        output: "fruit runs\nplum runs\nfruit plum true\n",
      });
    });

    it("loads a package from a function that is not async, logging nothing for it", async () => {
      const { entry } = projectEntry({
        "entry.js": moduleOf(
          "function load(name) {",
          "  return import(name);",
          "}",
          'console.log((await load("fruit")).name);',
        ),
        "node_modules/fruit/package.json": FRUIT_PACKAGE,
        "node_modules/fruit/index.js": 'export const name = "fruit";\n',
      });

      const outcome = await listed(entry);

      expect(outcome).toMatchObject({ status: "ok", output: "fruit\n" });
    });

    it("asks the server about a package name once for each importing module", async () => {
      const { entry } = projectEntry({
        "entry.js": moduleOf(
          'import { load as loadInner } from "./lib/pear.js";',
          'const name = "fruit";',
          "const loadOuter = () => import(name);",
          'const isQuestion = ({ initiatorType }) => initiatorType === "xmlhttprequest";',
          'const asked = () => performance.getEntriesByType("resource").filter(isQuestion).length;',
          "for (const load of [loadOuter, loadOuter, loadInner, loadInner]) {",
          "  const { from } = await load();",
          "  console.log(`${from} ${asked()}`);",
          "}",
        ),
        "node_modules/fruit/package.json": FRUIT_PACKAGE,
        "node_modules/fruit/index.js": 'export const from = "outer";\n',
        "lib/pear.js": 'const name = "fruit";\nexport const load = () => import(name);\n',
        "lib/node_modules/fruit/package.json": FRUIT_PACKAGE,
        "lib/node_modules/fruit/index.js": 'export const from = "inner";\n',
      });

      const outcome = await listed(entry);

      expect(outcome).toMatchObject({
        status: "ok",
        output: "outer 1\nouter 1\ninner 2\ninner 2\n",
      });
    });
  },
);
