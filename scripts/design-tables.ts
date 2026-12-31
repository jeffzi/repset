/**
 * Regenerates the design records' tables from the report sets published under
 * `scripts/design/reports/`, writing each to `scripts/design/tables/<script>-<set>-<table>.txt`.
 *
 *   node --import tsx scripts/design-tables.ts
 *
 * Each table is one command: the analysis scripts read a set's reports, each measuring script
 * prints from its kept files with `--from`, and the simulation's model tables draw from its seed
 * alone. Every command is run from the repository root with relative paths, so no table prints an
 * absolute path, and asks for its table with `--table`.
 *
 * A table with a set not yet measured, and that has no file, is named as not yet measured and
 * skipped. A table whose file exists while a set is missing, or whose command exits non-zero, fails
 * the run and keeps its file as it was; the other tables still run. It exits 0 when no table failed, and 2
 * naming each that did.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";

import { REPORTS_DIR, TABLES_DIR } from "./check-coverage-fresh.js";
import { type CommandRun, runFailure, type SpawnEnd } from "./command-run.js";

/** The reports a set's tables read: what `task prepare-design-reports` leaves in a set. */
const REPORT_EXTENSION = ".json.gz";

/** The seed the simulation draws from, its own default, named so a table's file says it. */
const SEED = "7";

/**
 * One argument of a table's command: written as is, a set's directory or a path inside it, or the
 * set's reports in name order (the `.json.gz` files directly in its directory).
 */
export type Argument =
  | string
  | { readonly set: string; readonly path?: string }
  | { readonly reportsOf: string };

/** One table a script prints and the arguments it prints it from. */
export interface DesignTable {
  /** The script, from the repository root. */
  readonly script: string;
  /** Its arguments, before `--table`. */
  readonly args: readonly Argument[];
  /** What the table is read from, the `<set>` part of its file name. */
  readonly name: string;
  /** The table's name, passed as `--table`. */
  readonly table: string;
}

/** Runs `command` with `args` from `cwd` and waits for it to end. */
export type RunCommand = (
  command: string,
  args: readonly string[],
  cwd: string,
) => CommandRun & SpawnEnd;

interface Generation {
  readonly root: string;
  readonly tables: readonly DesignTable[];
  readonly run: RunCommand;
  readonly print: (line: string) => void;
  readonly printError: (line: string) => void;
}

/** The sets `table`'s arguments read, each once. */
function setsOf(table: DesignTable): string[] {
  const sets = table.args.flatMap((argument) => {
    if (typeof argument === "string") return [];
    return "set" in argument ? [argument.set] : [argument.reportsOf];
  });
  return [...new Set(sets)];
}

/** The `.json.gz` reports directly in `set`'s directory, by name, from the root. */
function reportsIn(root: string, set: string): string[] {
  return readdirSync(join(root, REPORTS_DIR, set), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(REPORT_EXTENSION))
    .map((entry) => `${REPORTS_DIR}/${set}/${entry.name}`)
    .toSorted();
}

/** `argument` as the command-line words it stands for, from the root. */
function wordsOf(root: string, argument: Argument): string[] {
  if (typeof argument === "string") return [argument];
  if ("reportsOf" in argument) return reportsIn(root, argument.reportsOf);
  const dir = `${REPORTS_DIR}/${argument.set}`;
  return [argument.path === undefined ? dir : `${dir}/${argument.path}`];
}

/** The command that prints `table`: a Python script under the locked environment, else Node with tsx. */
function commandOf(root: string, table: DesignTable): { command: string; args: string[] } {
  const args = [
    table.script,
    ...table.args.flatMap((argument) => wordsOf(root, argument)),
    "--table",
    table.table,
  ];
  return extname(table.script) === ".py"
    ? { command: "uv", args: ["run", "--locked", ...args] }
    : { command: process.execPath, args: ["--import", "tsx", ...args] };
}

/** Where `table` is written, from the root. */
function outputOf(table: DesignTable): string {
  const script = basename(table.script, extname(table.script));
  return `${TABLES_DIR}/${script}-${table.name}-${table.table}.txt`;
}

/**
 * Writes one table, or says why it cannot.
 *
 * @param generation - The root, the runner and where to report.
 * @param table - The table to write.
 * @returns Whether the table is as it should be: written, or skipped as not yet measured.
 * @throws Error from the filesystem when a set's directory cannot be read or the table's file
 *   cannot be written.
 */
function generateTable(generation: Generation, table: DesignTable): boolean {
  const { root, run, print, printError } = generation;
  const output = outputOf(table);
  const outputPath = join(root, output);
  const sets = setsOf(table);
  const missing = sets.filter((set) => !existsSync(join(root, REPORTS_DIR, set)));
  if (missing.length > 0) {
    if (!existsSync(outputPath)) {
      print(`${output}: not yet measured`);
      return true;
    }
    printError(`${output}: missing set ${missing.join(", ")} under ${REPORTS_DIR}`);
    return false;
  }
  const { command, args } = commandOf(root, table);
  const result = run(command, args, root);
  if (result.status !== 0) {
    const subject = `${table.script} on ${table.name}, table ${table.table},`;
    printError(`${runFailure(subject, result)}: ${result.stderr.trim()}`);
    return false;
  }
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, result.stdout);
  return true;
}

/**
 * Writes every table of `generation.tables` under `generation.root`.
 *
 * @param generation - The repository root, the tables, the command runner, and where to print a
 *   table not yet measured and each failure.
 * @returns 0 when every table was written or skipped as not yet measured; 2 when a table's set is
 *   missing while its file exists, or its command did not exit 0.
 * @throws Error from the filesystem when a set's directory cannot be read or a table's file cannot
 *   be written.
 */
export function generateTables(generation: Generation): number {
  const results = generation.tables.map((table) => generateTable(generation, table));
  return results.includes(false) ? 2 : 0;
}

/** A table of `script` per name in `tables`, each read from `name` with `args`. */
function tablesOf(
  script: string,
  tables: readonly string[],
  name: string,
  args: readonly Argument[],
): DesignTable[] {
  return tables.map((table) => ({ script, args, name, table }));
}

/** The tables of a measuring script, printed with `--from` from the kept files of `set`. */
function keptTables(script: string, tables: readonly string[], set: string): DesignTable[] {
  return tablesOf(script, tables, set, ["--from", { set }]);
}

const CONTESTS = "scripts/design/contests";
const TIMING = "scripts/design/timing";
const MEMORY = "scripts/design/memory";

const AA_SETS = ["aa-m2-light-1", "aa-m2-light-2", "aa-m2-load8", "aa-m2-load16", "aa-runner"];
const EMPTY_BODY_CELLS = ["m2-light", "m2-load16", "runner"];
/** Chromium's probe sets hold the three cells once per milestone they measured, 143 and 160. */
const CHROMIUM_EMPTY_BODY_CELLS = ["143", "160"].flatMap((version) =>
  EMPTY_BODY_CELLS.map((cell) => `${version}-${cell}`),
);
const BENCH_SETS = ["empty-body-ratio-bench-m2", "empty-body-ratio-bench-runner"];

const COUNT_TABLES = ["counts", "ratios"];

/** One set per runtime and `count.bench.ts` case, named `<kind>-<runtime>-<case>`. */
function countSets(kind: string, cases: readonly string[]): string[] {
  return ["node", "bun"].flatMap((runtime) => cases.map((name) => `${kind}-${runtime}-${name}`));
}

const COUNT_PAIR_SETS = countSets("count-pair", ["setup-per-call", "shared-state-1us"]);
const COUNT_SWEEP_SETS = countSets("count-sweep", ["shared-state-50ns", "shared-state-1us"]);
const LOOP_VARIANTS = `${TIMING}/timing-loop-variants.ts`;
const VARIANT_SETS = ["collection", "order", "empty", "loop-warmup", "per-call-warmup"].map(
  (name) => `timing-loop-variants-${name}`,
);

/** The analysis tables of one A/A set. */
function aaTables(set: string): DesignTable[] {
  const reports = [{ reportsOf: set }];
  return [
    ...tablesOf(
      `${CONTESTS}/analyze-aa.ts`,
      ["cells", "timer", "windows", "floors", "position"],
      set,
      reports,
    ),
    ...tablesOf(
      `${CONTESTS}/noise.py`,
      ["gaps", "size", "slowest", "slow-shape", "settled", "floor"],
      set,
      reports,
    ),
    ...tablesOf(`${CONTESTS}/pairing.py`, ["variance"], set, reports),
    ...tablesOf(`${CONTESTS}/estimate.py`, ["disagreement"], set, reports),
    ...tablesOf(`${TIMING}/calibration.py`, ["calibration"], set, reports),
    ...tablesOf(`${CONTESTS}/simulate.py`, ["resampled"], set, ["--seed", SEED, ...reports]),
  ];
}

/**
 * The tables of one set of `empty-body-ratio.bench.ts` reports. `empty_body_ratio.py` asks for a
 * probe directory even for the checks table, which reads none, so the set's own directory fills it.
 *
 * @param set - The set of reports.
 * @returns Its checks table and its calibration table.
 */
function benchTables(set: string): DesignTable[] {
  return [
    ...tablesOf(`${TIMING}/empty_body_ratio.py`, ["checks"], set, [
      { set },
      "--reports",
      { reportsOf: set },
    ]),
    ...tablesOf(`${TIMING}/calibration.py`, ["calibration"], set, [{ reportsOf: set }]),
  ];
}

/**
 * Pairs each cell with the probe set `set`, as arguments for a table's script.
 *
 * @param set - The probe set's name.
 * @param cells - The cells to read from the set: the three of {@link EMPTY_BODY_CELLS} by default.
 * @returns One argument per cell, naming `set` and the cell's path.
 */
function cellsOf(set: string, cells: readonly string[] = EMPTY_BODY_CELLS): Argument[] {
  return cells.map((path) => ({ set, path }));
}

/** The tables of `empty_body_ratio.py` for `set`, read from its cells and then `decision`. */
function cellTables(
  tables: readonly string[],
  set: string,
  cells: readonly string[] = EMPTY_BODY_CELLS,
  decision: readonly Argument[] = [],
): DesignTable[] {
  return tablesOf(`${TIMING}/empty_body_ratio.py`, tables, set, [
    ...cellsOf(set, cells),
    ...decision,
  ]);
}

/**
 * The tables the design records and the sets' READMEs embed, the same tables of the other sets but the
 * pilots, and the tables of the sets still to be measured, which no document embeds yet.
 */
const TABLES: readonly DesignTable[] = [
  ...tablesOf(`${CONTESTS}/simulate.py`, ["1", "4", "5", "8"], `seed-${SEED}`, ["--seed", SEED]),
  ...AA_SETS.flatMap((set) => aaTables(set)),
  ...["gaps-m2", "floor-m2"].flatMap((set) =>
    tablesOf(`${CONTESTS}/analyze-gaps.ts`, ["calls", "floors"], set, [{ reportsOf: set }]),
  ),
  ...[...COUNT_PAIR_SETS, ...COUNT_SWEEP_SETS].flatMap((set) =>
    keptTables(`${CONTESTS}/count.ts`, COUNT_TABLES, set),
  ),
  ...VARIANT_SETS.flatMap((set) =>
    keptTables(LOOP_VARIANTS, ["processes", "estimates", "slow-counts"], set),
  ),
  ...keptTables(LOOP_VARIANTS, ["discards"], "timing-loop-variants-loop-warmup"),
  ...keptTables(`${TIMING}/top-level-await.ts`, ["processes", "estimates"], "top-level-await"),
  ...keptTables(`${CONTESTS}/judge-cost.ts`, ["timings"], "judge-cost-m2"),
  ...BENCH_SETS.flatMap((set) => benchTables(set)),
  ...tablesOf(
    `${TIMING}/measure-empty-body-ratio.ts`,
    ["rejected"],
    "empty-body-ratio-decision-m2-light",
    ["--from", { set: "empty-body-ratio-decision", path: "m2-light" }],
  ),
  ...cellTables(["cells", "placement"], "empty-body-ratio-decision"),
  ...cellTables(
    ["cells", "placement", "confirmation"],
    "empty-body-ratio-confirmation",
    EMPTY_BODY_CELLS,
    ["--decision", ...cellsOf("empty-body-ratio-decision")],
  ),
  ...cellTables(
    ["confirmation"],
    "empty-body-ratio-warmup-confirmation",
    ["m2-light", "m2-load16"],
    ["--decision", ...cellsOf("empty-body-ratio-decision")],
  ),
  ...cellTables(["cells", "placement"], "empty-body-ratio-chromium", CHROMIUM_EMPTY_BODY_CELLS),
  ...cellTables(
    ["cells", "placement", "confirmation"],
    "empty-body-ratio-chromium-confirmation",
    CHROMIUM_EMPTY_BODY_CELLS,
    ["--decision", ...cellsOf("empty-body-ratio-chromium", CHROMIUM_EMPTY_BODY_CELLS)],
  ),
  ...tablesOf(
    `${TIMING}/measure-empty-body-ratio.ts`,
    ["rejected"],
    "empty-body-ratio-webkit-m2-light",
    ["--from", { set: "empty-body-ratio-webkit", path: "m2-light" }],
  ),
  ...cellTables(["cells", "placement"], "empty-body-ratio-webkit"),
  ...tablesOf(
    `${TIMING}/measure-empty-body-ratio.ts`,
    ["rejected"],
    "empty-body-ratio-webkit-confirmation-m2-light",
    ["--from", { set: "empty-body-ratio-webkit-confirmation", path: "m2-light" }],
  ),
  ...cellTables(
    ["cells", "placement", "confirmation"],
    "empty-body-ratio-webkit-confirmation",
    EMPTY_BODY_CELLS,
    ["--decision", ...cellsOf("empty-body-ratio-webkit")],
  ),
  ...keptTables(LOOP_VARIANTS, ["steps", "growth"], "timing-loop-variants-growth"),
  ...keptTables(
    `${MEMORY}/memory-pass-variants.ts`,
    ["collection"],
    "memory-pass-variants-collection",
  ),
  ...keptTables(`${MEMORY}/memory-pass-variants.ts`, ["start"], "memory-pass-variants-start"),
  ...["memory-pass-variants-reading", "memory-pass-variants-reading-runner"].flatMap((set) =>
    keptTables(`${MEMORY}/memory-pass-variants.ts`, ["reading"], set),
  ),
  ...tablesOf(`${MEMORY}/memory_spread.py`, ["time-memory"], "memory-spread-time-and-memory", [
    { reportsOf: "memory-spread-time-and-memory" },
  ]),
  ...tablesOf(`${MEMORY}/memory_spread.py`, ["memory"], "memory-spread-memory-only", [
    { reportsOf: "memory-spread-memory-only" },
  ]),
];

/**
 * Runs `command` to its end, its output as text. A command that cannot start, or that printed past
 * the buffer, reports `spawnSync`'s error and an empty stderr, which `spawnSync` may leave unset.
 *
 * @param command - The executable to run.
 * @param args - Its arguments.
 * @param cwd - The directory it runs from.
 * @returns How the command ended, the error `spawnSync` reported if any, and its output.
 */
export const runCommand: RunCommand = (command, args, cwd) => {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: result.status,
    signal: result.signal,
    error: result.error,
    stdout: result.stdout,
    stderr: result.error === undefined ? result.stderr : "",
  };
};

if (import.meta.main) {
  process.exitCode = generateTables({
    root: join(import.meta.dirname, ".."),
    tables: TABLES,
    run: runCommand,
    print: console.log,
    printError: console.error,
  });
}
