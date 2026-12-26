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
 * Pads each cell to its column's widest and joins each row's cells two spaces apart.
 *
 * @param rows - The rows, one cell per column.
 * @param pad - Pads a cell to a width.
 * @returns One line per row.
 */
function padded(
  rows: readonly (readonly string[])[],
  pad: (cell: string, width: number) => string,
): string[] {
  const widths: number[] = [];
  for (const row of rows) {
    for (const [column, cell] of row.entries()) {
      widths[column] = Math.max(widths[column] ?? 0, cell.length);
    }
  }
  return rows.map((row) =>
    row.map((cell, column) => pad(cell, valueAt(widths, column))).join("  "),
  );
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
  return padded([header, ...rows], (cell, width) => cell.padEnd(width)).map((line) =>
    line.trimEnd(),
  );
}

/**
 * Lays out a titled table as lines of right-aligned columns, two spaces apart.
 *
 * @param title - The first line.
 * @param header - The column titles.
 * @param rows - The rows, one cell per column.
 * @returns The title, the header line, then one line per row, each column padded to its widest cell.
 */
export function rightAligned(
  title: string,
  header: readonly string[],
  rows: readonly (readonly string[])[],
): string[] {
  return [title, ...padded([header, ...rows], (cell, width) => cell.padStart(width))];
}
