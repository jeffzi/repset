import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import { embedCode } from "../../scripts/embed-code.js";
import { temporaryProject } from "../helpers/temporary-dir.js";

const FENCE = "```";

/** How long a test waits for writes an embed may still have pending after it rejected. */
const PENDING_WRITES_MS = 100;

/** A fresh directory holding each of `files`, removed when the test ends. */
function createProject(files: Record<string, string>): string {
  return temporaryProject("embed-code-", files);
}

/** A `CODE` block embedding `src`, holding `content` between its markers. */
function codeBlock(src: string, content = "", attributes = ""): string {
  return `<!-- docs CODE src="${src}"${attributes} -->\n${content}\n<!-- /docs -->`;
}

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
    it("resolves a src starting with ../ from the markdown file's directory", async () => {
      const dir = createProject({
        "snippets/x.ts": "export const x = 1;\n",
        "docs/guide.md": `${codeBlock("../snippets/x.ts")}\n`,
      });

      await embedCode([join(dir, "docs/guide.md")]);

      expect(codeBlockContent(read(dir, "docs/guide.md"))).toBe(
        `${FENCE}ts\nexport const x = 1;\n${FENCE}`,
      );
    });

    it("omits lines holding only an oxlint or fallow-ignore directive comment", async () => {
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

      await embedCode([join(dir, "README.md")]);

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

    it("keeps the text before, between and after the blocks", async () => {
      const dir = createProject({
        "x.ts": "export const x = 1;\n",
        "README.md": `# Title\n\n${codeBlock("./x.ts")}\n\nMiddle.\n\n${codeBlock("./x.ts")}\nEnd.\n`,
      });
      const block = `<!-- docs CODE src="./x.ts" -->\n${FENCE}ts\nexport const x = 1;\n${FENCE}\n<!-- /docs -->`;

      await embedCode([join(dir, "README.md")]);

      expect(read(dir, "README.md")).toBe(`# Title\n\n${block}\n\nMiddle.\n\n${block}\nEnd.\n`);
    });

    it("copies a source holding replacement patterns verbatim", async () => {
      const source = 'export const s = "$& $<content> $1";';
      const dir = createProject({
        "x.ts": `${source}\n`,
        "README.md": `${codeBlock("./x.ts")}\n`,
      });

      await embedCode([join(dir, "README.md")]);

      expect(codeBlockContent(read(dir, "README.md"))).toBe(`${FENCE}ts\n${source}\n${FENCE}`);
    });

    it("shows the header option first in the fence", async () => {
      const dir = createProject({
        "x.ts": "export const x = 1;\n",
        "README.md": `${codeBlock("./x.ts", "", ' header="// benchmarks/x.bench.ts"')}\n`,
      });

      await embedCode([join(dir, "README.md")]);

      expect(codeBlockContent(read(dir, "README.md"))).toBe(
        `${FENCE}ts\n// benchmarks/x.bench.ts\nexport const x = 1;\n${FENCE}`,
      );
    });

    it("writes the fence in the language its lang option names", async () => {
      const dir = createProject({
        "x.txt": "plain words\n",
        "README.md": `${codeBlock("./x.txt", "", ' lang="text"')}\n`,
      });

      await embedCode([join(dir, "README.md")]);

      expect(codeBlockContent(read(dir, "README.md"))).toBe(`${FENCE}text\nplain words\n${FENCE}`);
    });
  });

  describe("when a CODE block's content is stale", () => {
    it("returns the markdown file as changed", async () => {
      const dir = createProject({
        "x.ts": "export const x = 1;\n",
        "README.md": `${codeBlock("./x.ts", "stale")}\n`,
      });

      const changed = await embedCode([join(dir, "README.md")]);

      expect(changed).toStrictEqual([join(dir, "README.md")]);
    });

    it.each([
      { written: "a blank line", around: "\n\n", result: "a blank line", output: "\n\n" },
      { written: "no newline", around: "", result: "one newline", output: "\n" },
    ])(
      "writes $result around the fence when the content has $written around it",
      async ({ around, output }) => {
        const dir = createProject({
          "x.ts": "export const x = 1;\n",
          "README.md": `<!-- docs CODE src="./x.ts" -->${around}stale${around}<!-- /docs -->\n`,
        });

        await embedCode([join(dir, "README.md")]);

        expect(read(dir, "README.md")).toBe(
          `<!-- docs CODE src="./x.ts" -->${output}${FENCE}ts\nexport const x = 1;\n${FENCE}${output}<!-- /docs -->\n`,
        );
      },
    );
  });

  describe("when a CODE block is empty", () => {
    it("writes the fence with one newline before and after it", async () => {
      const dir = createProject({
        "x.ts": "export const x = 1;\n",
        "README.md": `<!-- docs CODE src="./x.ts" -->\n\n<!-- /docs -->\n`,
      });

      await embedCode([join(dir, "README.md")]);

      expect(read(dir, "README.md")).toBe(
        `<!-- docs CODE src="./x.ts" -->\n${FENCE}ts\nexport const x = 1;\n${FENCE}\n<!-- /docs -->\n`,
      );
    });
  });

  describe("when a CODE block is up to date", () => {
    it("returns no changed files", async () => {
      const dir = createProject({
        "x.ts": "export const x = 1;\n",
        "README.md": `${codeBlock("./x.ts", `${FENCE}ts\nexport const x = 1;\n${FENCE}`)}\n`,
      });

      const changed = await embedCode([join(dir, "README.md")]);

      expect(changed).toStrictEqual([]);
    });
  });

  describe("when a stale CODE block has its attributes on their own lines", () => {
    it("rewrites the block with the source fence", async () => {
      const opener = ["<!-- docs CODE", '  src="./x.ts"', "-->"].join("\n");
      const dir = createProject({
        "x.ts": "export const x = 1;\n",
        "README.md": `${opener}\nstale\n<!-- /docs -->\n`,
      });

      const changed = await embedCode([join(dir, "README.md")]);

      expect({ changed, markdown: read(dir, "README.md") }).toStrictEqual({
        changed: [join(dir, "README.md")],
        markdown: `${opener}\n${FENCE}ts\nexport const x = 1;\n${FENCE}\n<!-- /docs -->\n`,
      });
    });
  });

  describe("when a markdown file holds no CODE block", () => {
    it("leaves a block with another marker unchanged", async () => {
      const dir = createProject({ "README.md": "<!-- docs OTHER -->\nkeep\n<!-- /docs -->\n" });

      const changed = await embedCode([join(dir, "README.md")]);

      expect(changed).toStrictEqual([]);
    });
  });

  describe("when a CODE block has no double-quoted src", () => {
    it.each([
      { attributes: "no attribute", opening: "<!-- docs CODE -->" },
      { attributes: "a single-quoted src", opening: "<!-- docs CODE src='./x.ts' -->" },
    ])("rejects, naming the markdown file, a block with $attributes", async ({ opening }) => {
      const dir = createProject({
        "x.ts": "export const x = 1;\n",
        "b.md": `${opening}\nstale\n<!-- /docs -->\n`,
      });

      const run = embedCode([join(dir, "b.md")]);

      await expect(run).rejects.toThrow(join(dir, "b.md"));
    });
  });

  describe("when a CODE block's src does not start with ./ or ../", () => {
    it("rejects, naming where the src is written", async () => {
      const src = "https://example.invalid/x.ts";
      const dir = createProject({ "b.md": `${codeBlock(src, "stale")}\n` });

      const run = embedCode([join(dir, "b.md")]);

      await expect(run).rejects.toThrow(src);
      await expect(run).rejects.toThrow(join(dir, "b.md"));
    });
  });

  describe("when a later markdown file fails", () => {
    const VALID = `${codeBlock("./x.ts", "stale")}\n`;

    it("leaves the earlier file unchanged", async () => {
      const dir = createProject({
        "x.ts": "export const x = 1;\n",
        "a.md": VALID,
        "b.md": `${codeBlock("https://example.invalid/x.ts", "stale")}\n`,
      });

      const run = embedCode([join(dir, "a.md"), join(dir, "b.md")]);

      await expect(run).rejects.toThrow(join(dir, "b.md"));
      await sleep(PENDING_WRITES_MS);
      expect(read(dir, "a.md")).toBe(VALID);
    });
  });

  describe("when a CODE block's source file is missing", () => {
    it("rejects, naming the missing path", async () => {
      const dir = createProject({ "README.md": `${codeBlock("./missing.ts", "stale")}\n` });

      const run = embedCode([join(dir, "README.md")]);

      await expect(run).rejects.toThrow(join(dir, "missing.ts"));
    });
  });
});
