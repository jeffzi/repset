/**
 * Generic helpers: code that names no project type and would make sense in any repository.
 *
 * The `measure` modules import it and load in a browser page, so it reads no Node builtin.
 */

const TRANSITIONS_PER_PASS = 2000;

/**
 * Reads `now` until it has seen {@link TRANSITIONS_PER_PASS} transitions, reads that differ from
 * the previous one, and measures the smallest change between them.
 *
 * @param now - The clock to read, in milliseconds.
 * @returns The smallest change across the measured transitions, in milliseconds.
 */
function smallestChange(now: () => number): number {
  let smallest = Number.POSITIVE_INFINITY;
  let previous = now();
  let seen = 0;
  while (seen < TRANSITIONS_PER_PASS) {
    const current = now();
    if (current !== previous) {
      smallest = Math.min(smallest, current - previous);
      previous = current;
      seen += 1;
    }
  }
  return smallest;
}

/**
 * Probes the resolution of a clock: the smallest change between two successive distinct reads.
 *
 * A first pass of transitions warms the loop and is discarded, since its early transitions span
 * more than one resolution; the resolution is the smallest change across the second pass. Blocks
 * until the clock has advanced through both passes, so a clock that never changes never returns.
 *
 * @param now - The clock to probe, in milliseconds.
 * @returns The clock's resolution in milliseconds.
 */
export function timerResolutionMs(now: () => number): number {
  smallestChange(now);
  return smallestChange(now);
}

/** Names `value` in an error message without printing a function's source or an object's body. */
export function describe(value: unknown): string {
  if (Array.isArray(value)) return "an array";
  switch (typeof value) {
    case "object":
      return value === null ? "null" : "an object";
    case "function":
      return "a function";
    case "string":
      return JSON.stringify(value);
    case "bigint":
      return `${value}n`;
    default:
      return String(value);
  }
}

/**
 * Reads one property of a value, for a value that may not be an object.
 *
 * @param value - The value to read from.
 * @param key - The property to read.
 * @returns The property's value when `value` is a non-null object, `undefined` otherwise.
 */
export function property(value: unknown, key: PropertyKey): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

/** Whether `value` is a non-null, non-array object, narrowed to read its fields as `unknown`. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `value` is a safe integer of `least` or more. */
export function isCount(value: unknown, least: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= least;
}

/**
 * Reads the message of a thrown value, without letting a read or a conversion throw in place of the
 * failure it describes.
 *
 * @param value - The thrown value.
 * @returns The string form of the value's `message` when it is an `Error`, so a `message` that is
 *   not a string still reads as one; otherwise `String(value)`. Either is
 *   `"a value with no string form"` when it throws, as the conversion does for a null-prototype
 *   object, the read does for a `message` getter that throws, and the `Error` check does for a
 *   Proxy whose `getPrototypeOf` trap throws.
 */
export function thrownMessage(value: unknown): string {
  try {
    const text: unknown = value instanceof Error ? value.message : value;
    return String(text);
  } catch {
    return "a value with no string form";
  }
}

/**
 * Parses JSON, naming where the text came from when it does not parse.
 *
 * @param text - The text to parse.
 * @param name - What the text is, such as its file's path, which the error names first.
 * @returns The parsed value.
 * @throws Error naming `name`, with the JSON parser's error as its cause, when `text` is not JSON.
 */
export function parsedJson(text: string, name: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${name} is not JSON: ${thrownMessage(error)}`, { cause: error });
  }
}

/**
 * Reads the stack of a thrown value without letting the check or the read throw.
 *
 * @param value - The thrown value.
 * @returns The stack when `value` is an `Error` with a string stack; `null` when it is not, or when
 *   the check or the read throws.
 */
export function errorStack(value: unknown): string | null {
  try {
    return value instanceof Error && typeof value.stack === "string" ? value.stack : null;
  } catch {
    return null;
  }
}

/**
 * Whether `value` is an instance of `type`, without letting the check throw.
 *
 * @param value - The value to check.
 * @param type - The constructor to check against.
 * @returns `value instanceof type`, or `false` when the check throws, as a Proxy's `getPrototypeOf`
 *   trap can.
 */
export function isInstance<T>(
  value: unknown,
  type: abstract new (...args: never[]) => T,
): value is T {
  try {
    return value instanceof type;
  } catch {
    return false;
  }
}

/**
 * Reads the value at `index`, refusing an index that holds none.
 *
 * @param values - The values to read from.
 * @param index - The zero-based index to read.
 * @returns The value at `index`.
 * @throws RangeError when no value is at `index`, as when it is outside the values.
 */
export function valueAt<T>(values: ArrayLike<T>, index: number): T {
  const value = values[index];
  if (value === undefined) {
    throw new RangeError(`no value at index ${index}: ${values.length} values`);
  }
  return value;
}

/** Splits text into the characters a person sees. */
export const GRAPHEMES = new Intl.Segmenter();

/**
 * Quotes each name and joins them with a conjunction: `"node" and "bun"`.
 *
 * @param names - The names to quote, in order.
 * @param conjunction - The word between every two names, such as `and` or `or`.
 * @returns The quoted names, each pair separated by the conjunction between spaces.
 */
export function quotedList(names: readonly string[], conjunction: string): string {
  return names.map((name) => `"${name}"`).join(` ${conjunction} `);
}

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

/** Resolves after one `setTimeout(0)` turn of the event loop, so pending native callbacks have run. */
export async function nextTurn(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** How many distinct pairs `size` items form. */
export function pairsOf(size: number): number {
  return (size * (size - 1)) / 2;
}

/**
 * Reads quantile `q` of ascending values, linearly interpolated between the two nearest ranks.
 *
 * @param sorted - The values, ascending.
 * @param q - The quantile, from 0 to 1.
 * @returns The interpolated value.
 * @throws RangeError when `sorted` is empty.
 */
export function quantile(sorted: ArrayLike<number>, q: number): number {
  const position = (sorted.length - 1) * q;
  const lowerRank = Math.floor(position);
  const lowValue = valueAt(sorted, lowerRank);
  const highValue = valueAt(sorted, Math.ceil(position));
  return lowValue + (highValue - lowValue) * (position - lowerRank);
}

/** A p to three significant digits, in exponent form under 0.001 to fit 8 characters. */
export function pText(p: number): string {
  return p >= 0.001 ? p.toPrecision(3) : p.toExponential(2);
}

/**
 * Prints a fraction as a signed percentage to two decimals.
 *
 * @param fraction - The fraction, as 0.05 for 5 %.
 * @returns The percentage, `+` before zero or more and `-` before less.
 */
export function signedPercent(fraction: number): string {
  return `${fraction >= 0 ? "+" : ""}${percentOf(fraction, 2)}`;
}

/**
 * Prints a fraction as a percentage.
 *
 * @param fraction - The fraction, as 0.05 for 5 %.
 * @param digits - The decimals to print.
 * @returns The percentage, with a sign only when the fraction is negative.
 */
export function percentOf(fraction: number, digits: number): string {
  return `${(fraction * 100).toFixed(digits)} %`;
}
