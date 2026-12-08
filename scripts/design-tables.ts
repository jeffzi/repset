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
import { fileURLToPath } from "node:url";

/** Where the report sets live, from the repository root. */
const REPORTS_DIR = "scripts/design/reports";

/** Where the tables are written, from the repository root. */
const TABLES_DIR = "scripts/design/tables";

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

/** What a finished command left: its exit status (`null` when a signal ended it) and output. */
interface CommandResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs `command` with `args` from `cwd` and waits for it to end. */
export type RunCommand = (command: string, args: readonly string[], cwd: string) => CommandResult;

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
    printError(
      `${table.script} on ${table.name}, table ${table.table}, exited with ` +
        `${String(result.status ?? "a signal")}: ${result.stderr.trim()}`,
    );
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
 *   missing while its file exists, or its command exited non-zero.
 * @throws Error from the filesystem when a set's directory cannot be read or a table's file cannot
 *   be written.
 */
export function generateTables(generation: Generation): number {
  let failed = false;
  for (const table of generation.tables) {
    if (!generateTable(generation, table)) failed = true;
  }
  return failed ? 2 : 0;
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
const BENCH_SETS = ["empty-body-ratio-bench-m2", "empty-body-ratio-bench-runner"];

const COUNT_TABLES = ["counts", "ratios", "rounds", "rejected"];
const VARIANT_TABLES = ["processes", "estimates", "slow-counts", "rejected"];
const TOP_LEVEL_AWAIT_TABLES = ["processes", "estimates", "rounds", "rejected"];

/** One set per runtime and `count.bench.ts` case, named `<kind>-<runtime>-<case>`. */
function countSets(kind: string, cases: readonly string[]): string[] {
  return ["node", "bun"].flatMap((runtime) => cases.map((name) => `${kind}-${runtime}-${name}`));
}

const COUNT_PAIR_SETS = countSets("count-pair", ["setup-per-call", "shared-state-1us"]);
const COUNT_SWEEP_SETS = countSets("count-sweep", ["shared-state-50ns", "shared-state-1us"]);
const VARIANT_SETS = ["collection", "order", "empty"].map((name) => `timing-loop-variants-${name}`);

/** The analysis tables of one A/A set. */
function aaTables(set: string): DesignTable[] {
  const reports = [{ reportsOf: set }];
  return [
    ...tablesOf(
      `${CONTESTS}/analyze-aa.ts`,
      ["cells", "timer", "spread", "windows", "floors", "position"],
      set,
      reports,
    ),
    ...tablesOf(
      `${CONTESTS}/noise.py`,
      ["gaps", "spread", "size", "slowest", "slow-shape", "settled", "floor"],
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

/** The cells of the probe set `set`, as arguments. */
function cellsOf(set: string): Argument[] {
  return EMPTY_BODY_CELLS.map((path) => ({ set, path }));
}

/** The probe's own tables per cell of `set`, and `empty_body_ratio.py`'s over its cells. */
function probeTables(
  set: string,
  analysis: readonly string[],
  extra: readonly Argument[],
): DesignTable[] {
  return [
    ...EMPTY_BODY_CELLS.flatMap((path) =>
      tablesOf(
        `${TIMING}/measure-empty-body-ratio.ts`,
        ["processes", "rejected"],
        `${set}-${path}`,
        ["--from", { set, path }],
      ),
    ),
    ...tablesOf(`${TIMING}/empty_body_ratio.py`, analysis, set, [...cellsOf(set), ...extra]),
  ];
}

/** The tables of the sets a pilot sized, and of their pilots. */
function pilotedTables(prefix: string): DesignTable[] {
  return [
    ...COUNT_PAIR_SETS.flatMap((set) =>
      keptTables(`${CONTESTS}/count.ts`, COUNT_TABLES, `${prefix}${set}`),
    ),
    ...VARIANT_SETS.flatMap((set) =>
      keptTables(`${TIMING}/timing-loop-variants.ts`, VARIANT_TABLES, `${prefix}${set}`),
    ),
    ...keptTables(
      `${TIMING}/top-level-await.ts`,
      TOP_LEVEL_AWAIT_TABLES,
      `${prefix}top-level-await`,
    ),
  ];
}

/** Every table the design records embed. */
const TABLES: readonly DesignTable[] = [
  ...tablesOf(`${CONTESTS}/simulate.py`, ["1", "4", "5", "8"], `seed-${SEED}`, ["--seed", SEED]),
  ...AA_SETS.flatMap((set) => aaTables(set)),
  ...["gaps-m2", "floor-m2"].flatMap((set) =>
    tablesOf(`${CONTESTS}/analyze-gaps.ts`, ["calls", "floors"], set, [{ reportsOf: set }]),
  ),
  ...pilotedTables(""),
  ...pilotedTables("pilot-"),
  ...COUNT_SWEEP_SETS.flatMap((set) => keptTables(`${CONTESTS}/count.ts`, COUNT_TABLES, set)),
  ...keptTables(`${CONTESTS}/judge-cost.ts`, ["timings", "rejected"], "judge-cost-m2"),
  ...BENCH_SETS.flatMap((set) => benchTables(set)),
  ...probeTables("empty-body-ratio-decision", ["cells", "placement"], []),
  ...probeTables(
    "empty-body-ratio-confirmation",
    ["cells", "placement", "confirmation"],
    ["--decision", ...cellsOf("empty-body-ratio-decision")],
  ),
  ...keptTables(
    `${TIMING}/timing-loop-variants.ts`,
    ["processes", "steps", "growth", "rejected"],
    "timing-loop-variants-growth",
  ),
  ...keptTables(
    `${MEMORY}/memory-pass-variants.ts`,
    ["collection", "rejected"],
    "memory-pass-variants-collection",
  ),
  ...keptTables(
    `${MEMORY}/memory-pass-variants.ts`,
    ["start", "rejected"],
    "memory-pass-variants-start",
  ),
  ...["memory-pass-variants-reading", "memory-pass-variants-reading-runner"].flatMap((set) =>
    keptTables(`${MEMORY}/memory-pass-variants.ts`, ["reading", "rejected"], set),
  ),
  ...tablesOf(`${MEMORY}/memory_spread.py`, ["time-memory"], "memory-spread-time-and-memory", [
    { reportsOf: "memory-spread-time-and-memory" },
  ]),
  ...tablesOf(`${MEMORY}/memory_spread.py`, ["memory"], "memory-spread-memory-only", [
    { reportsOf: "memory-spread-memory-only" },
  ]),
];

/** Runs `command` to its end, its output as text; a command that cannot start reports why on stderr. */
const runCommand: RunCommand = (command, args, cwd) => {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.error === undefined ? result.stderr : result.error.message,
  };
};

if (import.meta.main) {
  process.exitCode = generateTables({
    root: fileURLToPath(new URL("..", import.meta.url)),
    tables: TABLES,
    run: runCommand,
    print: (line) => {
      console.log(line);
    },
    printError: (line) => {
      console.error(line);
    },
  });
}
