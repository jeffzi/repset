/**
 * The text a run shows a person: the table of its results.
 *
 * Pure functions from the report's types to text; nothing here prints.
 */
import { stripVTControlCharacters, styleText } from "node:util";

import type { ChildError } from "../child-protocol.js";
import { contestOf, hasZeroMedian } from "../judge.js";
import {
  HEAP_READING_RUNTIMES,
  hasHeapReading,
  RUNTIME_NAMES,
  type RuntimeEntry,
} from "../measure/runtime.js";
import { BYTE_MEASURES, type ByteMeasure, type Measure } from "../options.js";
import type { Contest, ContestPair, FailedResult, MeasuredResult, Result } from "../report.js";
import { canRead } from "../run.js";
import { contestKey } from "../schedule.js";
import { GRAPHEMES, valueAt } from "../utils.js";

/** Time units from nanoseconds up, each a thousand of the one before. */
const TIME_UNITS = ["ns", "µs", "ms", "s"] as const;

/** Memory units from bytes up, each a thousand of the one before: the SI spelling, as KiB and MiB name 1024 steps. */
const MEMORY_UNITS = ["B", "kB", "MB"] as const;

/** How many of one unit make one of the next. */
const UNIT_STEP = 1000;

const SIGNIFICANT_DIGITS = 3;

const COLUMN_SEPARATOR = " │ ";

const TIME_HEADER = ["median", "p25", "p75", "samples"] as const;

/**
 * What a row with no byte reading shows in its column. Node reads the heap, yet a Node row gets it
 * when the benchmark file defines `globalThis.Bun`, which its process then takes itself for.
 */
const NO_READING = "n/a";

/** What a row whose byte reading kept no pair free of a collection shows in its column. */
const NO_CLEAN_PAIR = "no clean pair";

const RANK_ADVICE =
  'To rank functions, put them in a single bench call: bench("name", { fn: { a, b } })';

const NONE_JUDGED_FOOTER =
  "No contest was judged: a verdict needs more repetitions than these contests ran. Without a verdict, these medians do not order the contenders.";

const ZERO_MEDIAN_FOOTER =
  "No contest was judged: a median of 0 leaves no ratio to compare. Without a verdict, these medians do not order the contenders.";

const SOME_ZERO_MEDIAN_FOOTER =
  "No contest was judged: some had a median of 0, which leaves no ratio to compare, and the others need more repetitions. Without a verdict, these medians do not order the contenders.";

const NONE_FINISHED_FOOTER =
  "No contest was judged: a verdict needs two contenders that finished, and each of these contests had fewer.";

const TOO_FEW_FINISHED = "fewer than two contenders finished";

type Style = "bold" | "dim" | "red" | "green";

type Align = "left" | "right";

/** A run of consecutive plain cases, or one contest's results, within a runtime's section. */
interface Block {
  readonly contest: Contest | null;
  readonly results: Result[];
}

/** What shapes the table beside the results. */
interface TableOptions {
  /** Whether the stream the table goes to shows color. */
  readonly color: boolean;
  /**
   * The case ids of the contenders scheduled in a contest: a contender's result that no finished
   * contest lists shows in its stopped contest's sub-table when its id is among them, and as a plain
   * case otherwise.
   */
  readonly contested: ReadonlySet<string>;
  /** The host's CPU model, or `null` when the host names none. */
  readonly cpu: string | null;
  /**
   * What the run measured: without time, the time columns and the lines on contest verdicts are
   * absent; each measured row ends in a column per byte measure, memory then retained.
   */
  readonly measure: readonly Measure[];
  /** The runtimes the run was asked for, those it skipped included. */
  readonly runtimes: readonly RuntimeEntry[];
}

// ---------------------------------------------------------------------------
// Text primitives
// ---------------------------------------------------------------------------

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

/** A heading: `title` bold, then ` · detail` dim. */
function headingText(title: string, detail: string, color: boolean): string {
  return `${paint("bold", title, color)}${paint("dim", ` · ${detail}`, color)}`;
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
function padTo(text: string, width: number, align: Align): string {
  const fill = " ".repeat(Math.max(0, width - visibleWidth(text)));
  return align === "left" ? `${text}${fill}` : `${fill}${text}`;
}

/** Formats `value` with three significant digits, never in exponent form. */
function significant(value: number): string {
  const text = value.toPrecision(SIGNIFICANT_DIGITS);
  return text.includes("e") ? String(Number(text)) : text;
}

/**
 * Formats `amount` in the first of `units` that keeps three significant digits, up to the last.
 *
 * @param amount - The amount, in the first of `units`; negative keeps its sign.
 * @param units - The units from the smallest up, each {@link UNIT_STEP} of the one before.
 * @returns The amount scaled to its unit, then the unit's name.
 */
function formatIn(amount: number, units: readonly string[]): string {
  let value = amount;
  let unit = 0;
  // Compare the rounded value, so 999.7 ns prints as 1.00 µs rather than 1000 ns.
  while (unit < units.length - 1 && Math.abs(Number(significant(value))) >= UNIT_STEP) {
    value /= UNIT_STEP;
    unit += 1;
  }
  return `${significant(value)} ${units[unit] ?? ""}`;
}

/** Formats a time in nanoseconds in the unit that keeps three significant digits, up to seconds. */
function formatTime(ns: number): string {
  return formatIn(ns, TIME_UNITS);
}

// ---------------------------------------------------------------------------
// Boxed table layout
// ---------------------------------------------------------------------------

/**
 * The time cells of a measured case's row; the median comes from the result's time, the other
 * statistics from its one measurement.
 *
 * @param result - The measured result.
 * @returns Its median, 25th and 75th percentiles and sample count, the times per call; none when it
 *   was not timed.
 */
function timeCells(result: MeasuredResult): string[] {
  const { time } = result.measurements[0];
  if (time === null || result.time === null) return [];
  const { stats } = time;
  return [
    formatTime(result.time.median),
    formatTime(stats.p25),
    formatTime(stats.p75),
    String(stats.sampleCount),
  ];
}

/**
 * The width of each of `header`'s columns: the widest cell of the header and `rows` in it.
 *
 * @param header - The column header, which sets the column count.
 * @param rows - The rows; a failed row holds only its first cell.
 * @returns The width of each column.
 */
function columnWidths(header: readonly string[], rows: readonly (readonly string[])[]): number[] {
  return header.map((_, column) =>
    Math.max(...[header, ...rows].map((row) => visibleWidth(row[column] ?? ""))),
  );
}

/**
 * Pads `cell` to the width of `column` in `widths`: left-aligned in the first column, the label,
 * and right-aligned in the others.
 */
function padCell(cell: string, column: number, widths: readonly number[]): string {
  return padTo(cell, widths[column] ?? 0, column === 0 ? "left" : "right");
}

/** Lays out `row` in columns of `widths`. */
function alignRow(row: readonly string[], widths: readonly number[]): string {
  return row.map((cell, column) => padCell(cell, column, widths)).join(COLUMN_SEPARATOR);
}

/**
 * A horizontal rule under columns of `widths`, `junction` where each column separator crosses it.
 *
 * @param junction - The character drawn under each separator's bar.
 * @param widths - The width of each column.
 * @returns The rule, one character longer than a row whose every cell fills its column.
 */
function rule(junction: string, widths: readonly number[]): string {
  // An inner column's run spans the pad on each side of it. The last column has no separator after
  // it, yet its run gets the same extra character, so the rule ends one past the row.
  return widths.map((width, column) => "─".repeat(width + (column === 0 ? 1 : 2))).join(junction);
}

/**
 * A message's lines after a lead, each further line opened by `continuation`.
 *
 * @param lead - What opens the first line, before the message.
 * @param message - The message, which may span lines.
 * @param continuation - What opens each further line; by default blanks as wide as `lead`, so a
 *   multi-line message reads as one block.
 * @returns The lead and the message's first line, then each further line of the message after
 *   `continuation`.
 */
function leadLines(
  lead: string,
  message: string,
  continuation = " ".repeat(visibleWidth(lead)),
): string[] {
  const [first = "", ...rest] = message.split("\n");
  return [`${lead}${first}`, ...rest.map((line) => `${continuation}${line}`)];
}

/**
 * The lines of a failure, with the labelled lines of its cleanup teardown's failure beneath them.
 *
 * @param lead - What opens the first line, before the failure's message.
 * @param error - The failure's message, and its cleanup teardown's failure or `null` when none
 *   threw.
 * @param teardownIndent - What opens the teardown's first line: the column its lines start at.
 * @param continuation - What opens each further line of the message; by default blanks as wide as
 *   `lead`, so they start beneath the message's first character.
 * @returns The lead and the message's first line, then each further line of the message after
 *   `continuation`, then the teardown's label and message, its further lines beneath its first,
 *   when it threw.
 */
export function failureLines(
  lead: string,
  error: Pick<ChildError, "message" | "teardownError">,
  teardownIndent: string,
  continuation?: string,
): string[] {
  const { message, teardownError } = error;
  const teardown =
    teardownError === null
      ? []
      : leadLines(`${teardownIndent}teardown also failed: `, teardownError.message);
  return [...leadLines(lead, message, continuation), ...teardown];
}

/**
 * Formats a failed case as a row whose failure spans the columns after its label.
 *
 * @param label - What its first cell shows: its case id, or its key in a contest.
 * @param result - The failed result.
 * @param labelWidth - The width the label is padded to.
 * @param color - Whether to show its failure in red.
 * @returns Its row, then each further line of its message, then the labelled lines of its cleanup
 *   teardown's failure when that teardown threw too, each starting where the failure starts.
 */
function failedLines(
  label: string,
  result: FailedResult,
  labelWidth: number,
  color: boolean,
): string[] {
  const labelCell = `${padTo(label, labelWidth, "left")}${COLUMN_SEPARATOR}`;
  const failure = paint("red", `failed in ${result.error.phase}`, color);
  const cellStart = " ".repeat(visibleWidth(labelCell));
  return failureLines(`${labelCell}${failure}: `, result.error, cellStart, cellStart);
}

/** The columns of a boxed table before its byte columns, and how a result fills them. */
interface Columns {
  /** The first column's header. */
  readonly label: string;
  /** What a result's first cell shows. */
  readonly labelOf: (result: Result) => string;
  /** The headers of the columns time adds. */
  readonly timeHeader: readonly string[];
  /** The cells of a measured result in those columns, none when it was not timed. */
  readonly timeCellsOf: (result: MeasuredResult) => string[];
}

/** The columns of a run of plain cases. */
const PLAIN_COLUMNS: Columns = {
  label: "case",
  labelOf: ({ id }) => id,
  timeHeader: TIME_HEADER,
  timeCellsOf: timeCells,
};

/**
 * Lays out a boxed table: the column header between two rules, then a row per result.
 *
 * @param columns - The columns before the byte columns, and how a result fills them.
 * @param results - The results to row, in order.
 * @param measure - What the run measured: the time columns show only with time, and each byte
 *   measure adds a column after them, memory then retained.
 * @param color - Whether to show the column header dim and each failure in red.
 * @returns A rule, the column header, a rule, then each result's row.
 */
function boxLines(
  { label, labelOf, timeHeader, timeCellsOf }: Columns,
  results: readonly Result[],
  measure: readonly Measure[],
  color: boolean,
): string[] {
  const header = [
    label,
    ...(measure.includes("time") ? timeHeader : []),
    ...byteMeasuresOf(measure),
  ];
  const cells = results.map((result) =>
    result.status === "ok"
      ? [labelOf(result), ...timeCellsOf(result), ...byteCells(result, measure)]
      : [labelOf(result)],
  );
  const widths = columnWidths(header, cells);
  const rows = results.flatMap((result, index) =>
    result.status === "ok"
      ? [alignRow(cells[index] ?? [], widths)]
      : failedLines(labelOf(result), result, widths[0] ?? 0, color),
  );
  const headerCells = header.map((cell, column) =>
    paint("dim", padCell(cell, column, widths), color),
  );
  return [rule("┬", widths), headerCells.join(COLUMN_SEPARATOR), rule("┼", widths), ...rows];
}

/** The byte measures `measure` holds, in column order. */
function byteMeasuresOf(measure: readonly Measure[]): ByteMeasure[] {
  return BYTE_MEASURES.filter((name) => measure.includes(name));
}

/**
 * The byte cells of a measured case's row: its memory, then its retained bytes.
 *
 * @param result - The measured result.
 * @param measure - What the run measured.
 * @returns A cell for each of memory and retained that `measure` holds: its bytes per call in the
 *   unit that keeps three significant digits, up to megabytes, `0 B` when it is exactly zero, `n/a`
 *   when it has no reading, or `no clean pair` when no pair of samples was free of a collection.
 */
function byteCells(result: MeasuredResult, measure: readonly Measure[]): string[] {
  return byteMeasuresOf(measure).map((name) => {
    const reading = result[name];
    if (reading === null) return NO_READING;
    if (reading.median === null) return NO_CLEAN_PAIR;
    if (reading.median === 0) return `0 ${MEMORY_UNITS[0]}`;
    return formatIn(reading.median, MEMORY_UNITS);
  });
}

/** Says that `names`, the byte measures a run asked for, are read on the heap runtimes only. */
function heapOnlyText(names: readonly ByteMeasure[]): string {
  const runtimes = HEAP_READING_RUNTIMES.map((runtime) => RUNTIME_NAMES[runtime]).join(" and ");
  return `${names.join(" and ")} ${names.length === 1 ? "is" : "are"} measured on ${runtimes} only`;
}

// ---------------------------------------------------------------------------
// Contest sub-tables
// ---------------------------------------------------------------------------

/** What a contender's row shows first: its key in the contest, or its case id when it has none. */
function contenderLabel(result: Result): string {
  return result.contender ?? result.id;
}

/**
 * How far the interval of `pair`'s ratio reaches from the ratio.
 *
 * @param pair - The pair.
 * @returns `±N %`, N the distance from the ratio to the interval's farther bound as a share of the
 *   ratio, rounded up to a whole percent.
 */
function spreadText({ ratio, interval: [low, high] }: ContestPair): string {
  const percent = (100 * Math.max(ratio - low, high - ratio)) / ratio;
  // 2.1 around 2 computes as 5.000000000000004 %, so drop the floating-point error before rounding up.
  return `±${String(Math.ceil(Number(percent.toFixed(9))))} %`;
}

/** The ratio column of a judged contest, each of its texts padded to one width. */
interface RatioColumn {
  readonly header: string;
  /** The cell of each contender that never failed, by case id. */
  readonly cells: ReadonlyMap<string, string>;
}

/** Pads each of `texts` on the left to the width of the widest. */
function alignRight(texts: readonly string[]): string[] {
  const width = Math.max(...texts.map(visibleWidth));
  return texts.map((text) => padTo(text, width, "right"));
}

/**
 * Lays out the ratio column of a judged contest, its `×` signs in one terminal column and its `%`
 * signs in another.
 *
 * @param contest - The contest's entry, judged.
 * @returns The header, then the first contender's ratio alone and every other's ratio to it with
 *   its `±N %`.
 * @throws RangeError when `contest` lists no contender.
 */
function ratioColumn(contest: Contest): RatioColumn {
  const first = valueAt(contest.contenders, 0).id;
  const entries = [
    { id: first, ratio: 1, spread: "" },
    ...contest.pairs
      .filter(({ a }) => a === first)
      .map((pair) => ({ id: pair.b, ratio: pair.ratio, spread: spreadText(pair) })),
  ];
  const ratios = alignRight(entries.map(({ ratio }) => `${significant(ratio)}×`));
  const spreads = alignRight(entries.map(({ spread }) => spread));
  const cells = entries.map(
    ({ id }, index) => [id, `${valueAt(ratios, index)} ${valueAt(spreads, index)}`] as const,
  );
  const [, firstCell] = valueAt(cells, 0);
  return { header: padTo("ratio", visibleWidth(firstCell), "left"), cells: new Map(cells) };
}

/** The median cell of a measured contender's row, none when it was not timed. */
function medianCells({ time }: MeasuredResult): string[] {
  return time === null ? [] : [formatTime(time.median)];
}

/**
 * The columns of a contest's sub-table before its byte columns.
 *
 * @param contest - The contest's entry.
 * @returns The contender column, then the columns time adds: the contender's rank and its ratio to
 *   the first contender when the contest was judged, then its median.
 * @throws RangeError when `contest` was judged and lists no contender.
 */
function contestColumns(contest: Contest): Columns {
  const contender = { label: "contender", labelOf: contenderLabel };
  if (contest.pairs.length === 0) {
    return { ...contender, timeHeader: ["median"], timeCellsOf: medianCells };
  }
  const ratios = ratioColumn(contest);
  const ranks = new Map(contest.contenders.map(({ id, rank }) => [id, String(rank ?? "")]));
  return {
    ...contender,
    timeHeader: ["rank", ratios.header, "median"],
    timeCellsOf: (result) => [
      ranks.get(result.id) ?? "",
      ratios.cells.get(result.id) ?? "",
      ...medianCells(result),
    ],
  };
}

/**
 * The lines under a judged contest's sub-table on its tied pairs, each pair named by its
 * contenders' keys.
 *
 * @param contest - The contest's entry.
 * @param results - Its contenders' results, which give each case id its key.
 * @returns A line on the pairs the repetitions did not settle, recommending twice the contest's
 *   repetitions, then a line on the pairs whose gap is within the timer's resolution; a line only
 *   for a kind some pair has.
 */
function tieLines(contest: Contest, results: readonly Result[]): string[] {
  const keyOf = new Map(results.map((result) => [result.id, contenderLabel(result)]));
  const advice: readonly (readonly [ContestPair["tie"], string])[] = [
    [
      "repetitions",
      `Run it with --contest-repetition-count ${String(2 * contest.repetitionCount)} to tell them apart.`,
    ],
    ["timer", "Their gap is too small for the timer to measure."],
  ];
  return advice.flatMap(([tie, sentence]) => {
    const pairs = contest.pairs
      .filter((pair) => pair.tie === tie)
      .map(({ a, b }) => `${keyOf.get(a) ?? a} and ${keyOf.get(b) ?? b}`);
    return pairs.length === 0 ? [] : [`tied: ${pairs.join(", ")}. ${sentence}`];
  });
}

/** Whether two or more of `contest`'s contenders finished, as a verdict needs. */
function twoFinished(contest: Contest): boolean {
  return contest.contenders.filter(({ time }) => time !== null).length >= 2;
}

/** The keys of the contenders among `results` that finished with a median of 0 in some process. */
function zeroMedianKeys(results: readonly Result[]): string[] {
  return results
    .filter((result) => result.status === "ok" && hasZeroMedian(result))
    .map(contenderLabel);
}

/**
 * The lines under a contest's sub-table on its verdict.
 *
 * @param contest - The contest's entry.
 * @param results - Its contenders' results, in the entry's order.
 * @param repetitions - Its repetitions, as the heading prints them.
 * @returns When the contest was judged, a line per kind of tie its pairs had; when it was not, the
 *   `not judged` line: that fewer than two contenders finished, else the contenders with a median of
 *   0 in some process, which more repetitions would not settle, else its repetitions.
 */
function verdictLines(contest: Contest, results: readonly Result[], repetitions: string): string[] {
  if (contest.pairs.length > 0) return tieLines(contest, results);
  if (!twoFinished(contest)) return [`not judged: ${TOO_FEW_FINISHED}`];
  const zeroMedian = zeroMedianKeys(results);
  const reason =
    zeroMedian.length > 0 ? `median of 0 in a process of ${zeroMedian.join(", ")}` : repetitions;
  return [`not judged: ${reason}`];
}

/**
 * Lays out one contest's sub-table.
 *
 * @param contest - The contest's entry.
 * @param contestResults - Its contenders' results.
 * @param color - Whether to show the name bold, the repetitions, header and the lines under the
 *   rows dim, and each failure in red.
 * @param measure - What the run measured: the time columns and the verdict lines show only with
 *   time, the memory and retained columns only with their measure.
 * @returns The contest's name and repetitions, a rule, the column header, a rule, a row per
 *   contender in the entry's order, then, with time, the lines on its verdict.
 * @throws RangeError when `contest` was judged and lists no contender.
 */
function contestLines(
  contest: Contest,
  contestResults: readonly Result[],
  color: boolean,
  measure: readonly Measure[],
): string[] {
  const order = contest.contenders.map(({ id }) => id);
  const results = contestResults.toSorted(
    (left, right) => order.indexOf(left.id) - order.indexOf(right.id),
  );
  const { repetitionCount } = contest;
  const repetitions = `${String(repetitionCount)} repetition${repetitionCount === 1 ? "" : "s"}`;
  const verdict = measure.includes("time") ? verdictLines(contest, results, repetitions) : [];
  return [
    headingText(contest.name, repetitions, color),
    ...boxLines(contestColumns(contest), results, measure, color),
    ...verdict.map((line) => paint("dim", line, color)),
  ];
}

// ---------------------------------------------------------------------------
// Sections and the table
// ---------------------------------------------------------------------------

/**
 * Splits a runtime's results into blocks in run order: each contest's results in one block,
 * opened where the first of them ran, and the plain cases between them in blocks of their own.
 *
 * @param results - The runtime's results, in run order.
 * @param contestById - The contest entry of each contender's case id on this runtime.
 * @returns The blocks, in run order.
 */
function blocksOf(results: readonly Result[], contestById: ReadonlyMap<string, Contest>): Block[] {
  const blocks: Block[] = [];
  for (const result of results) {
    const contest = contestById.get(result.id) ?? null;
    const open =
      contest === null ? blocks.at(-1) : blocks.find((block) => block.contest === contest);
    if (open?.contest === contest) open.results.push(result);
    else blocks.push({ contest, results: [result] });
  }
  return blocks;
}

/**
 * Lays out one runtime's section.
 *
 * @param blocks - The section's blocks, in run order.
 * @param options - The table's options: with color, the runtime and version show bold, the CPU, the
 *   note and the column headers dim, and each failure in red.
 * @returns Its heading, the runtime, its version and the host's CPU; a note on the byte measures the
 *   run asked for when the runtime has no heap reading, whose tables then have no byte column; then
 *   each block, a contest's or one after another block opened by a blank line.
 * @throws RangeError when `blocks` or its first block holds nothing, as a section has a result, or
 *   when a judged contest lists no contender.
 */
function sectionLines(
  blocks: readonly Block[],
  { color, cpu, measure }: Pick<TableOptions, "color" | "cpu" | "measure">,
): string[] {
  const { runtime } = valueAt(valueAt(blocks, 0).results, 0);
  const title = `${runtime.name} ${runtime.version}`;
  const readsHeap = hasHeapReading(runtime.name);
  const unread = readsHeap ? [] : byteMeasuresOf(measure);
  const read = measure.filter((asked) => readsHeap || asked === "time");
  return [
    cpu === null ? paint("bold", title, color) : headingText(title, cpu, color),
    ...(unread.length > 0 ? [paint("dim", heapOnlyText(unread), color)] : []),
    ...blocks.flatMap((block, index) => {
      const lines =
        block.contest === null
          ? boxLines(PLAIN_COLUMNS, block.results, read, color)
          : contestLines(block.contest, block.results, color, read);
      return block.contest === null && index === 0 ? lines : ["", ...lines];
    }),
  ];
}

/**
 * The footer lines that say why no contest was judged, none when some contest was.
 *
 * @param blocks - The blocks of every runtime's section.
 * @returns Nothing when no contest ran or some contest was judged; otherwise that none was, blaming
 *   the failed contenders when no contest had two contenders that finished. Among the contests that
 *   had them, it blames a median of 0 for those with one and the repetitions for the others.
 */
function contestFooter(blocks: readonly Block[]): string[] {
  const contested = blocks.flatMap(({ contest, results }) =>
    contest === null ? [] : [{ contest, results }],
  );
  if (contested.length === 0 || contested.some(({ contest }) => contest.pairs.length > 0)) {
    return [];
  }
  const finished = contested.filter(({ contest }) => twoFinished(contest));
  if (finished.length === 0) return [NONE_FINISHED_FOOTER];
  const zeroMedian = finished.filter(({ results }) => zeroMedianKeys(results).length > 0);
  if (zeroMedian.length === 0) return [NONE_JUDGED_FOOTER];
  return [zeroMedian.length === finished.length ? ZERO_MEDIAN_FOOTER : SOME_ZERO_MEDIAN_FOOTER];
}

/**
 * The lines after the last table.
 *
 * @param blocks - The blocks of every runtime's section.
 * @param options - What the run measured, and the runtimes it was asked for.
 * @returns With time, why no contest was judged, then how to get functions ranked when two different
 *   plain cases ran, failed ones included; without time, a line per runtime skipped for having no
 *   heap reading.
 */
function footerLines(
  blocks: readonly Block[],
  { measure, runtimes }: Pick<TableOptions, "measure" | "runtimes">,
): string[] {
  if (!measure.includes("time")) {
    const note = heapOnlyText(byteMeasuresOf(measure));
    return runtimes
      .filter((runtime) => !canRead(runtime, measure))
      .map((runtime) => `${runtime} skipped: ${note}`);
  }
  const plainIds = new Set(
    blocks.flatMap(({ contest, results }) => (contest === null ? results.map(({ id }) => id) : [])),
  );
  return [...contestFooter(blocks), ...(plainIds.size >= 2 ? [RANK_ADVICE] : [])];
}

/**
 * The entries of the contests the stop signal ended on one runtime, built from the results of their
 * contenders that failed before it: such a contest has a result for each, but no entry.
 *
 * @param results - The runtime's results, in run order.
 * @param finished - The entries of the contests that finished on the runtime.
 * @param scheduled - The case ids of the contenders scheduled in a contest.
 * @returns An entry per stopped contest, not judged, listing its failed contenders, its repetition
 *   count the last repetition one of them reached.
 */
function stoppedContests(
  results: readonly Result[],
  finished: readonly Contest[],
  scheduled: ReadonlySet<string>,
): Contest[] {
  const entered = new Set(finished.flatMap(({ contenders }) => contenders.map(({ id }) => id)));
  const stopped = results.filter(({ id }) => scheduled.has(id) && !entered.has(id));
  const byBenchmark = Map.groupBy(stopped, contestKey);
  return [...byBenchmark.values()].map((contenders) =>
    contestOf([valueAt(contenders, 0), ...contenders.slice(1)]),
  );
}

/**
 * Formats the table of a run's results, one section per entry of `runtimes` in run order.
 *
 * @param results - The results that finished, in run order.
 * @param contests - The contests that finished; their contenders' results show in a sub-table each.
 * @param options - What shapes the table beside the results; with color, the footer's lines show dim.
 * @returns The table, then the footer after a blank line when it has anything to say, ending in a
 *   newline, or the empty string when there is no result.
 * @throws RangeError when a judged contest lists no contender.
 */
export function formatTable(
  results: readonly Result[],
  contests: readonly Contest[],
  options: TableOptions,
): string {
  if (results.length === 0) return "";
  const byEntry = Map.groupBy(results, (result) => result.runtime.entry);
  const sections = [...byEntry].map(([entry, section]) => {
    const finished = contests.filter((contest) => contest.runtime.entry === entry);
    const stopped = stoppedContests(section, finished, options.contested);
    const contestById = new Map(
      [...finished, ...stopped].flatMap((contest) =>
        contest.contenders.map(({ id }) => [id, contest] as const),
      ),
    );
    return blocksOf(section, contestById);
  });
  const footer = footerLines(sections.flat(), options);
  const sectionTexts = sections.map((blocks) => sectionLines(blocks, options).join("\n"));
  const footerBlock = footer.map((line) => paint("dim", line, options.color)).join("\n");
  const parts = footer.length > 0 ? [...sectionTexts, footerBlock] : sectionTexts;
  return `${parts.join("\n\n")}\n`;
}
