/** Text put in place of the characters from `start` up to `end` of a module's code; an insertion's two are equal. */
export interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** The place an edit left in the edited code, on one line of it. */
export interface Shift {
  /** The 0-based line. */
  readonly line: number;
  /** The 0-based column where the edit's text starts. */
  readonly start: number;
  /** The 0-based column just past it. */
  readonly end: number;
  /** How many characters longer the edit's text is than what it replaced. */
  readonly delta: number;
}

/**
 * Applies edits to a module's code.
 *
 * @param code - The code.
 * @param edits - The edits, in any order. None overlaps another, and none holds or replaces a line
 *   break, so every line keeps its number.
 * @returns The edited code, and where each edit's text stands in it, in the code's order.
 */
export function applyEdits(
  code: string,
  edits: readonly Edit[],
): { readonly code: string; readonly shifts: readonly Shift[] } {
  let output = "";
  let end = 0;
  let line = 0;
  const shifts: Shift[] = [];
  for (const edit of edits.toSorted((a, b) => a.start - b.start)) {
    const between = code.slice(end, edit.start);
    line += between.split("\n").length - 1;
    output += between;
    const start = output.length - (output.lastIndexOf("\n") + 1);
    const { length } = edit.text;
    shifts.push({ line, start, end: start + length, delta: length - (edit.end - edit.start) });
    output += edit.text;
    end = edit.end;
  }
  return { code: output + code.slice(end), shifts };
}

/**
 * The column a position in edited code had before the edits.
 *
 * @param shifts - The edits' places, from {@link applyEdits}.
 * @param line - The position's 1-based line, which the edits left unchanged.
 * @param column - The position's 1-based column in the edited code.
 * @returns The 1-based column in the code before the edits. A position inside an edit's text stands
 *   for the start of what the edit replaced.
 */
export function columnBefore(shifts: readonly Shift[], line: number, column: number): number {
  const row = line - 1;
  const col = column - 1;
  let moved = 0;
  for (const shift of shifts) {
    if (shift.line !== row || shift.start >= col) continue;
    moved += shift.end <= col ? shift.delta : col - shift.start;
  }
  return column - moved;
}
