/**
 * How text shows on a terminal: its styles, and the columns it takes.
 */
import { stripVTControlCharacters, styleText } from "node:util";

import { GRAPHEMES } from "../utils.js";

type Style = "bold" | "dim" | "red" | "green";

type Align = "left" | "right";

/**
 * Styles `text` when `color` holds. The caller has judged the stream, so the escape codes come
 * whatever stream `styleText` would judge by default.
 *
 * @param style - The style to apply.
 * @param text - The text to style.
 * @param color - Whether the stream the text goes to shows color.
 * @returns `text` wrapped in the style's escape codes when `color` holds, `text` otherwise.
 */
export function paint(style: Style, text: string, color: boolean): string {
  return color ? styleText(style, text, { validateStream: false }) : text;
}

/**
 * What makes a grapheme two columns wide on a terminal: an East Asian wide or full-width
 * character, a character that shows as emoji by default (flags' regional indicators among them),
 * or variation selector 16, which asks for emoji presentation (`❤️`, the key cap `1️⃣`). Any other
 * symbol that shows as text by default, such as `™` or `©`, takes one column; a wide one, such as
 * `〰`, still takes two.
 */
const WIDE =
  /\p{Emoji_Presentation}|\u{FE0F}|[\u{1100}-\u{115F}\u{2E80}-\u{303E}\u{3041}-\u{33FF}\u{3400}-\u{4DBF}\u{4E00}-\u{9FFF}\u{A000}-\u{A4CF}\u{A960}-\u{A97C}\u{AC00}-\u{D7A3}\u{F900}-\u{FAFF}\u{FE30}-\u{FE4F}\u{FF00}-\u{FF60}\u{FFE0}-\u{FFE6}\u{20000}-\u{3FFFF}]/u;

/** The columns `text` takes on a terminal: escape codes none, a wide character two, any other one. */
export function visibleWidth(text: string): number {
  let width = 0;
  for (const { segment } of GRAPHEMES.segment(stripVTControlCharacters(text))) {
    width += WIDE.test(segment) ? 2 : 1;
  }
  return width;
}

/** Pads `text` with spaces to `width` terminal columns, on the side `align` names. */
export function padTo(text: string, width: number, align: Align): string {
  const fill = " ".repeat(Math.max(0, width - visibleWidth(text)));
  return align === "left" ? `${text}${fill}` : `${fill}${text}`;
}
