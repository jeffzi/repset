/**
 * Generic helpers: code that names no project type and would make sense in any repository.
 *
 * The `measure` modules import it and load in a browser page, so it reads no Node builtin.
 */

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

/** Whether `value` is a number other than `NaN` and the infinities. */
export function isFiniteNumber(value: unknown): value is number {
  return Number.isFinite(value);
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
 *   not a string still reads as one, or of its `name` when the message is empty; otherwise
 *   `String(value)`. Any of them is `"a value with no string form"` when it throws, as the
 *   conversion does for a null-prototype object, the read does for a `message` getter that throws,
 *   and the `Error` check does for a Proxy whose `getPrototypeOf` trap throws.
 */
export function thrownMessage(value: unknown): string {
  try {
    if (!(value instanceof Error)) return String(value);
    const message: unknown = value.message;
    const text: unknown = message === "" ? value.name : message;
    return String(text);
  } catch {
    return "a value with no string form";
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
 * The `setTimeout` this module loaded with. A benchmark file loads later and can replace the global
 * one with a function that never calls back.
 */
const loadedSetTimeout = setTimeout;

/** Resolves after one `setTimeout(0)` turn of the event loop, so pending native callbacks have run. */
export async function nextTurn(): Promise<void> {
  return new Promise((resolve) => {
    loadedSetTimeout(resolve, 0);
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

/**
 * Runs a generator to its end, waiting for the answer to each value it yields before resuming it with
 * that answer. A generator that yields nothing runs to its end without a turn of the event loop.
 *
 * @param steps - The generator, not yet started.
 * @param answer - Answers one yielded value.
 * @returns What the generator returned.
 * @throws What the generator throws. An error `answer` throws or rejects with is thrown into the
 *   generator at its `yield`, so it surfaces only when the generator does not catch it.
 */
export async function finishSteps<Yielded, Result, Answer>(
  steps: Generator<Yielded, Result, Answer>,
  answer: (yielded: Yielded) => Promise<Answer>,
): Promise<Result> {
  let step = steps.next();
  while (step.done !== true) {
    let answered: Answer;
    try {
      answered = await answer(step.value);
    } catch (error) {
      step = steps.throw(error);
      continue;
    }
    step = steps.next(answered);
  }
  return step.value;
}
