/** Laying out a design script's tables and lists as lines of text. */

import { valueAt } from "../../src/utils.js";

/**
 * Lays out `items` after `head`, comma-separated, over as many lines as keep each within `width`,
 * every line after the first indented under `head`.
 *
 * @param head - The start of the first line, not blank.
 * @param items - The items to list, `none` printed when there are none.
 * @param width - The longest line, in characters, unless one item alone is longer.
 * @returns The lines.
 */
export function wrapped(head: string, items: readonly string[], width: number): string[] {
  const pieces =
    items.length === 0
      ? ["none"]
      : items.map((item, index) => (index < items.length - 1 ? `${item},` : item));
  const indent = `${" ".repeat(head.length - head.trimStart().length)}  `;
  const lines: string[] = [];
  let line = head;
  for (const piece of pieces) {
    if (line.length + 1 + piece.length > width) {
      lines.push(line);
      line = `${indent}${piece}`;
    } else {
      line = `${line} ${piece}`;
    }
  }
  lines.push(line);
  return lines;
}

/**
 * Lays out a table as lines of left-aligned columns, two spaces apart.
 *
 * @param header - The column titles.
 * @param rows - The rows, one cell per column.
 * @returns The header line, then one line per row, each column padded to its widest cell and each
 *   line's trailing spaces trimmed.
 */
export function aligned(header: readonly string[], rows: readonly (readonly string[])[]): string[] {
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => (row[column] ?? "").length)),
  );
  return [header, ...rows].map((cells) =>
    cells
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join("  ")
      .trimEnd(),
  );
}

/** Lines of right-aligned columns two spaces apart, under a title line and a header line. */
export function rightAligned(
  title: string,
  header: readonly string[],
  rows: readonly (readonly string[])[],
): string[] {
  const widths = header.map((cell, column) =>
    Math.max(cell.length, ...rows.map((row) => valueAt(row, column).length)),
  );
  const line = (cells: readonly string[]): string =>
    cells.map((cell, column) => cell.padStart(valueAt(widths, column))).join("  ");
  return [title, line(header), ...rows.map(line)];
}
