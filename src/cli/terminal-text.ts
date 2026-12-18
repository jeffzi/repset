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

/** The characters a terminal draws two columns wide: East Asian wide and full-width ones, and emoji. */
const WIDE =
  /\p{Extended_Pictographic}|[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{20000}-\u{3FFFF}]/u;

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
