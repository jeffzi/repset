/**
 * What one call of a case returned, encoded so the parent can compare the contenders of a contest.
 *
 * A child process and a browser page load this module, so it reads no Node builtin.
 *
 * An encoding is canonical: object keys, `Map` entries and `Set` members are written in an order of
 * their own, so the parent compares two encodings from start to end. The numbers a tolerance applies
 * to are kept out of the text, in the order the text meets them. A number inside a `Map` key or a
 * composite `Set` member stays in the text, so it compares exactly.
 *
 * One order is not settled by the text alone: `Map` entries whose keys have equal content and whose
 * values differ only in several numbers each. No sort of such values holds under a tolerance, so the
 * parent finds them in the shape and pairs them.
 */
import { registeredCases } from "./bench.js";
import { type Failed, failedResult } from "./child-protocol.js";
import { type Case, withCaseState } from "./measure/measure.js";
import { isInstance, isRecord, valueAt } from "./utils.js";

/** Runs one case of a benchmark file once and encodes what it returned; `file` is an absolute path. */
export interface ReturnedValueRequest {
  readonly file: string;
  readonly id: string;
}

/** A number as JSON holds it: a number JSON has no form for is its name. */
export type EncodedNumber = number | "NaN" | "Infinity" | "-Infinity";

/**
 * An encoded value, which `JSON.stringify` and `JSON.parse` keep intact.
 *
 * `shape` is itself JSON text, in which each value reads as follows. `<exact>` is a value whose
 * numbers are all written in the `exact` form.
 *
 * - `null`, `true`, `false`, a string: itself, a lone surrogate escaped.
 * - A number: `0`, its value being the next one of `numbers`; `{"exact":"1.5"}` where it compares
 *   exactly.
 * - `undefined`: `{"undefined":null}`; a bigint: `{"bigint":"-ff"}`, in hexadecimal.
 * - An array or a typed array: `[value,…]`.
 * - An object: `{"object":["key",value,…]}`, sorted by key.
 * - A `Map`: `{"map":[<exact>,value,…]}`; a `Set`: `{"set":[0,<exact>,…]}`, both sorted.
 * - A `Date`: `{"date":"5"}`; a `RegExp`: `{"regexp":["source","flags"]}`.
 * - An `ArrayBuffer`: `{"buffer":[1,2]}`; a `DataView`: `{"view":[1,2]}`, both as bytes.
 */
export interface EncodedValue {
  readonly shape: string;
  /** One number for each `0` that stands for a number in `shape`, in the same order. */
  readonly numbers: readonly EncodedNumber[];
}

/**
 * Why a value has no encoding: it holds a function, a symbol, itself, an object of a class whose
 * content cannot be read, or a getter that throws; or it is too large or nested too deep.
 */
export type NotEncodedReason = "function" | "symbol" | "cycle" | "object" | "getter" | "size";

/** The result of a case that ran. */
export interface Returned {
  readonly status: "ok";
  /** What `fn` returned, or why it has no encoding; `null` when `fn` returned `undefined`. */
  readonly returned: EncodedValue | NotEncodedReason | null;
}

/** What a check process answers: what the case returned, or how it failed. */
export type ReturnedValueResult = Returned | Failed;

/** The most characters an encoding takes, the digits of its numbers included. */
const MAX_ENCODED_CHARS = 10_000_000;

/** Ends a walk that met something it cannot encode. */
class NotEncodable extends Error {
  readonly reason: NotEncodedReason;

  constructor(reason: NotEncodedReason) {
    super(reason);
    this.reason = reason;
  }
}

type Fields = Readonly<Record<string, unknown>>;

/** An encoding being written, its numbers not yet in the form JSON holds. */
interface Draft {
  shape: string;
  readonly numbers: number[];
}

/** A `Map` entry being written. */
interface DraftEntry {
  readonly key: Draft;
  readonly value: Draft;
}

/** Orders two texts by their UTF-16 code units, as `Array.prototype.sort` does by default. */
function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** Orders two numbers by value, `NaN` after every other. */
function compareNumbers(left: number, right: number): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return Number(Number.isNaN(left)) - Number(Number.isNaN(right));
}

/**
 * Orders two drafts by shape, then by their numbers' values.
 *
 * @param left - The first draft.
 * @param right - The second draft.
 * @returns A negative number when `left` sorts first, a positive one when `right` does, 0 when
 *   neither does.
 */
function compareDrafts(left: Draft, right: Draft): number {
  const byShape = compareText(left.shape, right.shape);
  if (byShape !== 0) return byShape;
  for (const [index, number] of left.numbers.entries()) {
    const byNumber = compareNumbers(number, valueAt(right.numbers, index));
    if (byNumber !== 0) return byNumber;
  }
  return 0;
}

/** Orders two `Map` entries by key, then by value, since two object keys can hold equal content. */
function compareEntries(left: DraftEntry, right: DraftEntry): number {
  const byKey = compareDrafts(left.key, right.key);
  return byKey === 0 ? compareDrafts(left.value, right.value) : byKey;
}

/**
 * Reads a field or an element.
 *
 * It indexes the holder rather than calling `Reflect.get`: a call here could run out of stack, and
 * a value nested too deep would then read as a getter that throws.
 *
 * @param holder - The object or list to read from.
 * @param key - The field's name or the element's index.
 * @returns What `holder` has at `key`.
 * @throws NotEncodable with reason `getter` when the read throws.
 */
function read<Key extends PropertyKey>(holder: Readonly<Record<Key, unknown>>, key: Key): unknown {
  try {
    return holder[key];
  } catch {
    throw new NotEncodable("getter");
  }
}

/** Whether `value` is an object literal or has no prototype, whichever realm it comes from. */
function isPlain(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

/** Whether `value` is an array or a typed array, which compare alike. */
function isList(value: object): value is ArrayLike<unknown> & object {
  return Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView));
}

/** The text of `null`, `undefined`, a boolean or a bigint; a function and a symbol have none. */
function constantText(value: unknown): string {
  switch (typeof value) {
    case "undefined":
      return '{"undefined":null}';
    case "bigint":
      // Hexadecimal, since the time to write a huge bigint in decimal grows faster than its length.
      return `{"bigint":"${value.toString(16)}"}`;
    case "function":
      throw new NotEncodable("function");
    case "symbol":
      throw new NotEncodable("symbol");
    default:
      return JSON.stringify(value);
  }
}

function contentText(value: Date | RegExp): string {
  if (value instanceof Date) return `{"date":"${value.getTime()}"}`;
  return `{"regexp":${JSON.stringify([value.source, value.flags])}}`;
}

/** One walk over a value, which counts the characters it writes across every draft. */
class Walk {
  #remaining = MAX_ENCODED_CHARS;
  /** The objects the walk is inside of. */
  readonly #ancestors = new Set<object>();

  /** Encodes `value` into a draft of its own; `exact` writes its numbers into the text. */
  encode(value: unknown, exact: boolean): Draft {
    const draft: Draft = { shape: "", numbers: [] };
    this.#writeValue(draft, value, exact);
    return draft;
  }

  #spend(chars: number): void {
    this.#remaining -= chars;
    if (this.#remaining < 0) throw new NotEncodable("size");
  }

  #write(draft: Draft, text: string): void {
    this.#spend(text.length);
    draft.shape += text;
  }

  #writeValue(draft: Draft, value: unknown, exact: boolean): void {
    if (typeof value === "number") {
      this.#writeNumber(draft, value, exact);
    } else if (typeof value === "string") {
      this.#writeString(draft, value);
    } else if (Array.isArray(value) || isRecord(value)) {
      this.#writeObject(draft, value, exact);
    } else {
      this.#write(draft, constantText(value));
    }
  }

  #writeNumber(draft: Draft, value: number, exact: boolean): void {
    // `String` gives 0 and -0 the same text.
    const digits = String(value);
    if (exact) {
      this.#write(draft, `{"exact":"${digits}"}`);
      return;
    }
    this.#write(draft, "0");
    this.#spend(digits.length + 1);
    draft.numbers.push(value);
  }

  #writeString(draft: Draft, value: string): void {
    // Checked before the text is escaped, which can take six times the string's own memory.
    if (value.length > this.#remaining) throw new NotEncodable("size");
    this.#write(draft, JSON.stringify(value));
  }

  #writeObject(draft: Draft, value: unknown[] | Fields, exact: boolean): void {
    if (this.#ancestors.has(value)) throw new NotEncodable("cycle");
    this.#ancestors.add(value);
    if (isList(value)) {
      this.#writeElements(draft, value, exact);
    } else if (value instanceof Map) {
      this.#writeMap(draft, value, exact);
    } else if (value instanceof Set) {
      this.#writeSet(draft, value, exact);
    } else if (value instanceof Date || value instanceof RegExp) {
      this.#write(draft, contentText(value));
    } else if (value instanceof ArrayBuffer || value instanceof DataView) {
      this.#writeBytes(draft, value);
    } else {
      this.#writeFields(draft, value, exact);
    }
    this.#ancestors.delete(value);
  }

  #writeElements(draft: Draft, elements: ArrayLike<unknown>, exact: boolean): void {
    this.#write(draft, "[");
    for (let index = 0; index < elements.length; index += 1) {
      if (index > 0) this.#write(draft, ",");
      this.#writeValue(draft, read(elements, index), exact);
    }
    this.#write(draft, "]");
  }

  #writeFields(draft: Draft, value: Fields, exact: boolean): void {
    const symbols = Object.getOwnPropertySymbols(value);
    if (symbols.some((key) => Object.prototype.propertyIsEnumerable.call(value, key))) {
      throw new NotEncodable("symbol");
    }
    const keys = Object.keys(value).toSorted(compareText);
    if (keys.length === 0 && !isPlain(value)) throw new NotEncodable("object");
    this.#write(draft, '{"object":[');
    for (const [index, key] of keys.entries()) {
      if (index > 0) this.#write(draft, ",");
      this.#writeString(draft, key);
      this.#write(draft, ",");
      this.#writeValue(draft, read(value, key), exact);
    }
    this.#write(draft, "]}");
  }

  #writeMap(draft: Draft, map: ReadonlyMap<unknown, unknown>, exact: boolean): void {
    const entries = Array.from(map, ([key, value]) => ({
      key: this.encode(key, true),
      value: this.encode(value, exact),
    }));
    const sorted = entries.toSorted(compareEntries);
    this.#writeDrafts(
      draft,
      "map",
      sorted.flatMap(({ key, value }) => [key, value]),
    );
  }

  #writeSet(draft: Draft, set: ReadonlySet<unknown>, exact: boolean): void {
    const members = Array.from(set, (member) =>
      this.encode(member, exact || typeof member !== "number"),
    );
    this.#writeDrafts(draft, "set", members.toSorted(compareDrafts));
  }

  /**
   * Appends drafts under `tag`: their text, whose characters were counted as they were written, and
   * their numbers.
   *
   * @param draft - The draft to append to.
   * @param tag - The tag that names the kind of list.
   * @param parts - The drafts to append, in order.
   * @throws NotEncodable with the reason `size` when the text gets too long.
   */
  #writeDrafts(draft: Draft, tag: string, parts: readonly Draft[]): void {
    this.#write(draft, `{"${tag}":[`);
    for (const [index, part] of parts.entries()) {
      if (index > 0) this.#write(draft, ",");
      draft.shape += part.shape;
      for (const number of part.numbers) draft.numbers.push(number);
    }
    this.#write(draft, "]}");
  }

  #writeBytes(draft: Draft, value: ArrayBuffer | DataView): void {
    // Checked before the bytes are joined into text, which takes several times their memory.
    if (value.byteLength > this.#remaining) throw new NotEncodable("size");
    const [tag, bytes] =
      value instanceof DataView
        ? ["view", new Uint8Array(value.buffer, value.byteOffset, value.byteLength)]
        : ["buffer", new Uint8Array(value)];
    this.#write(draft, `{"${tag}":[${bytes.join()}]}`);
  }
}

/** The form of `value` that JSON keeps. */
function encodedNumber(value: number): EncodedNumber {
  if (Number.isNaN(value)) return "NaN";
  if (value === Infinity) return "Infinity";
  return value === -Infinity ? "-Infinity" : value;
}

/**
 * Encodes a value, without letting anything the value does throw.
 *
 * @param value - The value to encode.
 * @returns The encoding, or why there is none. A Proxy whose trap throws gives `"getter"`, and a
 *   value nested deeper than the stack allows gives `"size"`.
 */
function encodeValue(value: unknown): EncodedValue | NotEncodedReason {
  try {
    const { shape, numbers } = new Walk().encode(value, false);
    return { shape, numbers: numbers.map(encodedNumber) };
  } catch (error) {
    if (isInstance(error, NotEncodable)) return error.reason;
    return isInstance(error, RangeError) ? "size" : "getter";
  }
}

/**
 * Runs a case once, on one state, and encodes what its body returned before the teardown runs.
 *
 * @param benchmark - The case to run, of either lifecycle.
 * @returns The encoding, the reason there is none, or `null` when the body returned `undefined`.
 * @throws MeasureError in phase `setup`, `fn` or `teardown` when that callback throws or returns a
 *   thenable or a value whose `then` read throws, as when the case is measured.
 */
export function runForReturnedValue<State>(benchmark: Case<State>): Returned {
  const { fn } = benchmark;
  let returned: Returned["returned"] = null;
  const encoding: Case<State> = {
    ...benchmark,
    fn: (state) => {
      const value = fn(state);
      returned = value === undefined ? null : encodeValue(value);
      return value;
    },
  };
  return withCaseState(encoding, () => ({ status: "ok", returned }));
}

/**
 * Picks the case registered under `id`.
 *
 * It repeats the selection `answer` makes for a measuring process, whose module exports none of it:
 * measuring processes load that module, so its compiled code must not change.
 *
 * @param id - The case's id.
 * @returns The case.
 * @throws Error when `id` does not name exactly one registered case.
 * @throws TypeError when the registry holds something else than cases.
 */
function selectedCase(id: string): Case<unknown> {
  const matches = registeredCases().filter((registered) => registered.id === id);
  const [match] = matches;
  if (match === undefined) throw new Error(`no benchmark is registered under the id ${id}`);
  if (matches.length > 1) throw new Error(`the id ${id} is registered ${matches.length} times`);
  return match.case;
}

/**
 * Loads a benchmark file, runs one of its cases once and encodes what it returned.
 *
 * @param id - The case to run.
 * @param importFile - Imports the benchmark file; it resolves once the file's top-level `await` has
 *   finished.
 * @returns What {@link runForReturnedValue} gives, or a failure: in phase `load` when the file fails
 *   to load or `id` does not select exactly one case, otherwise in the phase of the callback that
 *   failed. It never rejects for what the file or the case throws.
 */
export async function answerReturnedValue(
  id: string,
  importFile: () => Promise<unknown>,
): Promise<ReturnedValueResult> {
  let selected: Case<unknown>;
  try {
    await importFile();
    selected = selectedCase(id);
  } catch (error) {
    return failedResult("load", error);
  }
  try {
    return runForReturnedValue(selected);
  } catch (error) {
    // Only the fallback: the run throws MeasureErrors alone, whose own phase the result carries.
    return failedResult("child", error);
  }
}
