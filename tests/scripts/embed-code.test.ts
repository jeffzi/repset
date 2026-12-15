import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { embedCode } from "../../scripts/embed-code.js";
import { temporaryProject } from "../temporary-dir.js";

const FENCE = "```";

/** A fresh directory holding each of `files`, removed when the test ends. */
function createProject(files: Record<string, string>): string {
  return temporaryProject("embed-code-", files);
}

/** A `CODE` block embedding `src`, holding `content` between its markers. */
function codeBlock(src: string, content = "", attributes = ""): string {
  return `<!-- docs CODE src="${src}"${attributes} -->\n${content}\n<!-- /docs -->`;
}

/** A markdown file holding one stale `CODE` block that embeds `./x.ts`. */
const VALID = `${codeBlock("./x.ts", "stale")}\n`;

/** The content of the first `CODE` block in `markdown`, without its surrounding newlines. */
function codeBlockContent(markdown: string): string | undefined {
  return /<!-- docs CODE [^>]*-->(?<content>[\s\S]*?)<!-- \/docs -->/u
    .exec(markdown)
    ?.groups?.["content"]?.replace(/^\n+|\n+$/gu, "");
}

/** The UTF-8 text of `path` under `dir`. */
function read(dir: string, path: string): string {
  return readFileSync(join(dir, path), "utf8");
}

describe("embedCode", () => {
  describe("when a markdown file holds a CODE block", () => {
    it("resolves a src starting with ../ from the markdown file's directory", () => {
      const dir = createProject({
        "snippets/x.ts": "export const x = 1;\n",
        "docs/guide.md": `${codeBlock("../snippets/x.ts")}\n`,
      });

      embedCode([join(dir, "docs/guide.md")]);

      expect(codeBlockContent(read(dir, "docs/guide.md"))).toBe(
        `${FENCE}ts\nexport const x = 1;\n${FENCE}`,
      );
    });

    it("omits lines holding only an oxlint or fallow-ignore directive comment", () => {
      const dir = createProject({
        "x.ts": [
          "// oxlint-disable no-console",
          "// fallow-ignore-next-line code-duplication -- a reason",
          "function log(): void {",
          "  // oxlint-disable-next-line no-console",
          "  console.log(1); // oxlint-disable-line no-console",
          "  // a plain comment",
          "}",
          "// oxlint-enable no-console",
          "",
        ].join("\n"),
        "README.md": `${codeBlock("./x.ts")}\n`,
      });

      embedCode([join(dir, "README.md")]);

      expect(codeBlockContent(read(dir, "README.md"))).toBe(
        [
          `${FENCE}ts`,
          "function log(): void {",
          "  console.log(1); // oxlint-disable-line no-console",
          "  // a plain comment",
          "}",
          FENCE,
        ].join("\n"),
      );
    });

    it("keeps the text before, between and after the blocks", () => {
      const dir = createProject({
        "x.ts": "export const x = 1;\n",
        "README.md": `# Title\n\n${codeBlock("./x.ts")}\n\nMiddle.\n\n${codeBlock("./x.ts")}\nEnd.\n`,
      });
      const block = `<!-- docs CODE src="./x.ts" -->\n${FENCE}ts\nexport const x = 1;\n${FENCE}\n<!-- /docs -->`;

      embedCode([join(dir, "README.md")]);

      expect(read(dir, "README.md")).toBe(`# Title\n\n${block}\n\nMiddle.\n\n${block}\nEnd.\n`);
    });

    it("copies a source holding replacement patterns verbatim", () => {
      const source = 'export const s = "$& $<content> $1";';
      const dir = createProject({
        "x.ts": `${source}\n`,
        "README.md": `${codeBlock("./x.ts")}\n`,
      });

      embedCode([join(dir, "README.md")]);

      expect(codeBlockContent(read(dir, "README.md"))).toBe(`${FENCE}ts\n${source}\n${FENCE}`);
    });

    it("shows the header option first in the fence", () => {
      const dir = createProject({
        "x.ts": "export const x = 1;\n",
        "README.md": `${codeBlock("./x.ts", "", ' header="// benchmarks/x.bench.ts"')}\n`,
      });

      embedCode([join(dir, "README.md")]);

      expect(codeBlockContent(read(dir, "README.md"))).toBe(
        `${FENCE}ts\n// benchmarks/x.bench.ts\nexport const x = 1;\n${FENCE}`,
      );
    });

    it("writes the fence in the language its lang option names", () => {
      const dir = createProject({
        "x.txt": "plain words\n",
        "README.md": `${codeBlock("./x.txt", "", ' lang="text"')}\n`,
      });

      embedCode([join(dir, "README.md")]);

      expect(codeBlockContent(read(dir, "README.md"))).toBe(`${FENCE}text\nplain words\n${FENCE}`);
    });
  });

  describe("when a CODE block's content is stale", () => {
    it("returns the markdown file as changed", () => {
      const dir = createProject({
        "x.ts": "export const x = 1;\n",
        "README.md": `${codeBlock("./x.ts", "stale")}\n`,
      });

      const changed = embedCode([join(dir, "README.md")]);

      expect(changed).toStrictEqual([join(dir, "README.md")]);
    });

    it.each([
      { written: "a blank line", around: "\n\n", result: "a blank line", output: "\n\n" },
      { written: "no newline", around: "", result: "one newline", output: "\n" },
    ])(
      "writes $result around the fence when the content has $written around it",
      ({ around, output }) => {
        const dir = createProject({
          "x.ts": "export const x = 1;\n",
          "README.md": `<!-- docs CODE src="./x.ts" -->${around}stale${around}<!-- /docs -->\n`,
        });

        embedCode([join(dir, "README.md")]);

        expect(read(dir, "README.md")).toBe(
          `<!-- docs CODE src="./x.ts" -->${output}${FENCE}ts\nexport const x = 1;\n${FENCE}${output}<!-- /docs -->\n`,
        );
      },
    );
  });

  describe("when a CODE block is up to date", () => {
    it("returns no changed files", () => {
      const dir = createProject({
        "x.ts": "export const x = 1;\n",
        "README.md": `${codeBlock("./x.ts", `${FENCE}ts\nexport const x = 1;\n${FENCE}`)}\n`,
      });

      const changed = embedCode([join(dir, "README.md")]);

      expect(changed).toStrictEqual([]);
    });
  });

  describe("when a stale CODE block has its attributes on their own lines", () => {
    it("rewrites the block with the source fence", () => {
      const opener = ["<!-- docs CODE", '  src="./x.ts"', "-->"].join("\n");
      const dir = createProject({
        "x.ts": "export const x = 1;\n",
        "README.md": `${opener}\nstale\n<!-- /docs -->\n`,
      });

      embedCode([join(dir, "README.md")]);

      expect(read(dir, "README.md")).toBe(
        `${opener}\n${FENCE}ts\nexport const x = 1;\n${FENCE}\n<!-- /docs -->\n`,
      );
    });
  });

  describe("when a markdown file holds no CODE block", () => {
    it("leaves a block with another marker unchanged", () => {
      const dir = createProject({ "README.md": "<!-- docs OTHER -->\nkeep\n<!-- /docs -->\n" });

      const changed = embedCode([join(dir, "README.md")]);

      expect(changed).toStrictEqual([]);
    });
  });

  describe("when a CODE block has no double-quoted src", () => {
    it.each([
      { attributes: "no attribute", opening: "<!-- docs CODE -->" },
      { attributes: "a single-quoted src", opening: "<!-- docs CODE src='./x.ts' -->" },
    ])("throws, naming the markdown file, a block with $attributes", ({ opening }) => {
      const dir = createProject({
        "x.ts": "export const x = 1;\n",
        "b.md": `${opening}\nstale\n<!-- /docs -->\n`,
      });

      const run = (): string[] => embedCode([join(dir, "b.md")]);

      expect(run).toThrow(join(dir, "b.md"));
    });
  });

  describe("when a CODE block is never closed", () => {
    const UNCLOSED = '<!-- docs CODE src="./x.ts" -->\nstale\n\nProse.\n';

    it.each([
      { position: "before a complete CODE block", markdown: `${UNCLOSED}\n${VALID}` },
      {
        position: "before a block with another marker",
        markdown: `${UNCLOSED}\n<!-- docs OTHER -->\nkeep\n<!-- /docs -->\n`,
      },
      { position: "last in the file", markdown: `${VALID}\n${UNCLOSED}` },
    ])(
      "throws, naming the markdown file and writing no file, a block $position",
      ({ markdown }) => {
        const dir = createProject({
          "x.ts": "export const x = 1;\n",
          "a.md": VALID,
          "b.md": markdown,
        });

        const run = (): string[] => embedCode([join(dir, "a.md"), join(dir, "b.md")]);

        expect(run).toThrow(join(dir, "b.md"));
        expect(read(dir, "a.md")).toBe(VALID);
        expect(read(dir, "b.md")).toBe(markdown);
      },
    );
  });

  describe("when a CODE block's src does not start with ./ or ../", () => {
    it("throws, naming where the src is written", () => {
      const src = "https://example.invalid/x.ts";
      const dir = createProject({ "b.md": `${codeBlock(src, "stale")}\n` });

      const run = (): string[] => embedCode([join(dir, "b.md")]);

      expect(run).toThrow(src);
      expect(run).toThrow(join(dir, "b.md"));
    });
  });

  describe("when a later markdown file fails", () => {
    it("leaves the earlier file unchanged", () => {
      const dir = createProject({
        "x.ts": "export const x = 1;\n",
        "a.md": VALID,
        "b.md": `${codeBlock("https://example.invalid/x.ts", "stale")}\n`,
      });

      const run = (): string[] => embedCode([join(dir, "a.md"), join(dir, "b.md")]);

      expect(run).toThrow(join(dir, "b.md"));
      expect(read(dir, "a.md")).toBe(VALID);
    });
  });

  describe("when a CODE block's source file is missing", () => {
    it("throws, naming the missing path", () => {
      const dir = createProject({ "README.md": `${codeBlock("./missing.ts", "stale")}\n` });

      const run = (): string[] => embedCode([join(dir, "README.md")]);

      expect(run).toThrow(join(dir, "missing.ts"));
    });
  });
});
