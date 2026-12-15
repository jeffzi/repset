/**
 * Embeds source files into markdown: each `<!-- docs CODE src="./x.ts" -->` block's content becomes
 * a fence holding the file at `src`, resolved from the markdown file's directory. The fence's
 * language is the block's `lang` option, or `ts` when it has none.
 *
 * Run as `node scripts/embed-code.ts <markdown files>`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const FENCE = "```";

/**
 * A `CODE` block: its attributes, then its content split into the newlines that open it, the text
 * between them, and the newlines that close it, so a rewrite keeps the layout as written. Every
 * group takes part in every match, empty when it holds nothing, so each is always a string.
 *
 * An unclosed block matches too, up to the next block's opening marker or the end of the file, with
 * an empty `end`. Without that, it would run to the next block's closing marker, and a rewrite
 * would delete everything between the two.
 */
const CODE_BLOCK =
  /<!-- docs CODE(?<attributes>(?:\s[\s\S]*?)?)-->(?<before>\n*)(?<content>[\s\S]*?)(?<after>\n*)(?<end><!-- \/docs -->|(?=<!-- docs )|$)/gu;

const ATTRIBUTE = /(?<name>[\w-]+)="(?<value>[^"]*)"/gu;

/**
 * A line holding nothing but an oxlint or fallow directive comment: it is addressed to this repo's
 * checkers, and readers of the docs do not need it.
 */
const CHECKER_DIRECTIVE = /^\s*\/\/\s*(?:oxlint-(?:disable|enable)|fallow-ignore-)/u;

const RELATIVE_SRC = /^\.\.?\//u;

function parseAttributes(attributes: string): Map<string, string> {
  const parsed = new Map<string, string>();
  for (const { groups } of attributes.matchAll(ATTRIBUTE)) {
    if (groups?.["name"] !== undefined && groups["value"] !== undefined) {
      parsed.set(groups["name"], groups["value"]);
    }
  }
  return parsed;
}

function fence(markdownPath: string, attributes: string): string {
  const options = parseAttributes(attributes);
  const src = options.get("src");
  if (src === undefined) {
    throw new Error(`a CODE block in ${markdownPath} has no double-quoted src option`);
  }
  if (!RELATIVE_SRC.test(src)) {
    throw new Error(`${markdownPath}: CODE src "${src}" must start with ./ or ../`);
  }
  const codePath = resolve(dirname(markdownPath), src);
  let code: string;
  try {
    code = readFileSync(codePath, "utf8");
  } catch (error) {
    throw new Error(`${markdownPath}: cannot read CODE src ${codePath}`, { cause: error });
  }
  const shown = code
    .replace(/\n$/u, "")
    .split("\n")
    .filter((line) => !CHECKER_DIRECTIVE.test(line));
  const header = options.get("header");
  if (header !== undefined) shown.unshift(header);
  const lang = options.get("lang") ?? "ts";
  return [`${FENCE}${lang}`, ...shown, FENCE].join("\n");
}

function embedFile(markdownPath: string, markdown: string): string {
  // A replacer function, unlike a replacement string, inserts its result without expanding `$`.
  return markdown.replace(
    CODE_BLOCK,
    (_block: string, ...captures: [string, string, string, string, string, ...unknown[]]) => {
      const [attributes, before, content, after, end] = captures;
      const start = `<!-- docs CODE${attributes}-->`;
      if (end === "") {
        throw new Error(`${markdownPath}: ${start} has no closing <!-- /docs --> marker`);
      }
      // A block holding no text, or text flush against a marker, gets the fence on its own lines.
      const opening = content === "" || before === "" ? "\n" : before;
      const closing = content === "" || after === "" ? "\n" : after;
      return `${start}${opening}${fence(markdownPath, attributes)}${closing}${end}`;
    },
  );
}

/**
 * Rewrite each `CODE` block in the given markdown files to a fence holding its source file, in the
 * language its `lang` option names or `ts` when it names none, without the lines that hold only an
 * oxlint or fallow directive, under the block's `header` option if any. Markers other than `CODE`
 * are left as they are, and the newlines around a block's content are kept as written. No file is
 * written until every file has been embedded.
 *
 * @param files - Paths of the markdown files to rewrite.
 * @returns The markdown files that changed.
 * @throws Error naming the markdown file when a `CODE` block has no closing marker before the next
 *   block or the end of the file, has no double-quoted `src` option, or has a `src` that does not
 *   start with `./` or `../`, or naming the path of a source file that cannot be read.
 * @throws Error from the filesystem when a markdown file cannot be read or written.
 */
export function embedCode(files: readonly string[]): string[] {
  const embeddings = files.map((file) => {
    const original = readFileSync(file, "utf8");
    return { file, original, updated: embedFile(file, original) };
  });
  const changed = embeddings.filter(({ original, updated }) => updated !== original);
  for (const { file, updated } of changed) writeFileSync(file, updated);
  return changed.map(({ file }) => file);
}

if (import.meta.main) {
  for (const file of embedCode(process.argv.slice(2))) {
    console.log(`embedded code in ${file}`);
  }
}
