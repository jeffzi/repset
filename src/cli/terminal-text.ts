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
  /\p{Emoji_Presentation}|\u{FE0F}|[\u{1100}-\u{115F}\u{2329}-\u{232A}\u{2630}-\u{2637}\u{268A}-\u{268F}\u{2E80}-\u{303E}\u{3041}-\u{A4CF}\u{A960}-\u{A97C}\u{AC00}-\u{D7A3}\u{F900}-\u{FAFF}\u{FE10}-\u{FE19}\u{FE30}-\u{FE6B}\u{FF00}-\u{FF60}\u{FFE0}-\u{FFE6}\u{16FE0}-\u{18DFF}\u{1AFF0}-\u{1B2FF}\u{1D300}-\u{1D376}\u{1F200}-\u{1F265}\u{20000}-\u{3FFFF}]/u;

/**
 * What takes a column in a grapheme that is not wide: any character but a mark or a control, the
 * zero-width joiner among the controls. One grapheme can hold several, as `ทำ` and `क्ष` do.
 */
const SPACING = /[^\p{M}\p{Cc}\p{Cf}]/gu;

/**
 * Counts the columns `text` takes on a terminal. Escape codes take none, a wide grapheme two, and
 * any other grapheme one for each character that is neither a mark nor a control, at least one.
 *
 * @param text - The text to measure, with or without escape codes.
 * @returns The number of terminal columns.
 */
export function visibleWidth(text: string): number {
  let width = 0;
  for (const { segment } of GRAPHEMES.segment(stripVTControlCharacters(text))) {
    width += WIDE.test(segment) ? 2 : Math.max(1, segment.match(SPACING)?.length ?? 0);
  }
  return width;
}

/** Pads `text` with spaces to `width` terminal columns, on the side `align` names. */
export function padTo(text: string, width: number, align: Align): string {
  const fill = " ".repeat(Math.max(0, width - visibleWidth(text)));
  return align === "left" ? `${text}${fill}` : `${fill}${text}`;
}
