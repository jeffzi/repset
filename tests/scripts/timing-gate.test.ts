import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { ChildRun } from "../../scripts/command-run.js";
import { CHROMIUM_VAR, WEBKIT_VAR } from "../../scripts/timing-gate-run.js";
import {
  documentRemover,
  documentSaver,
  revisionFileReader,
  runGate,
} from "../../scripts/timing-gate.js";
import type { ReadRevisionFile, RunGymrat } from "../../scripts/timing-gate.js";
import { chromiumListJson } from "../chromium-versions.js";
import { git } from "../design-runs/design-series.js";
import { errorOf } from "../error-of.js";
import { ROOT } from "../fixture-path.js";
import { temporaryDir, temporaryProject, textAt } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

interface MetricVerdict {
  readonly verdict: "improved" | "regressed" | "unstable" | "no-signal";
  readonly change: number | null;
  readonly gating?: boolean;
}

/** A `gymrat compare --format json` document judging one candidate, `head`, on each of `metrics`. */
function compareJson(metrics: Readonly<Record<string, MetricVerdict>>): string {
  return JSON.stringify({
    schema_version: 1,
    metrics: Object.fromEntries(
      Object.entries(metrics).map(([name, { verdict, change, gating = true }]) => [
        name,
        { gating, candidates: [{ label: "head", verdict, delta_pct: change }] },
      ]),
    ),
  });
}

/** A compare that printed its JSON document and exited as `--fail-on regressed` decides from `metrics`. */
function compared(metrics: Readonly<Record<string, MetricVerdict>>): ChildRun {
  const fired = Object.values(metrics).some(
    ({ verdict, gating = true }) => verdict === "regressed" && gating,
  );
  return { status: fired ? 1 : 0, stdout: compareJson(metrics) };
}

/** A gymrat runner that hands back `runs` in turn, recording each call's arguments and the variables it adds. */
function gymratRuns(...runs: readonly ChildRun[]): {
  runGymrat: RunGymrat;
  calls: (readonly string[])[];
  envs: Readonly<Record<string, string>>[];
} {
  const calls: (readonly string[])[] = [];
  const envs: Readonly<Record<string, string>>[] = [];
  const runGymrat: RunGymrat = (args, env) => {
    const run = runs[calls.length];
    calls.push(args);
    envs.push(env);
    if (run === undefined) throw new Error(`gymrat ran more than ${String(runs.length)} times`);
    return run;
  };
  return { runGymrat, calls, envs };
}

const CHROMIUM_LIST = "src/chromium-versions.json";

const RUNTIME_FILE = "src/measure/runtime.ts";

/** The text of a revision's files, by path. */
type RevisionFiles = Readonly<Record<string, string>>;

/** The files the gate reads at a revision that does not run WebKit, with `files` added or replaced. */
function revisionFiles(files: RevisionFiles = {}): RevisionFiles {
  return { [CHROMIUM_LIST]: listing("152.0.1.0"), "package.json": pinning("1.66.0"), ...files };
}

/** The text of a `package.json` that depends on playwright-core `version`. */
function pinning(version: string): string {
  return JSON.stringify({ dependencies: { "playwright-core": version } });
}

/** This checkout's own runtime names, WebKit among them. */
const RUNS_WEBKIT: RevisionFiles = { [RUNTIME_FILE]: textAt(ROOT, RUNTIME_FILE) };

/** A revision-file reader serving each revision's files from `revisions`; throws for another file or revision. */
function filesAt(revisions: Readonly<Record<string, RevisionFiles>>): ReadRevisionFile {
  return (revision, file) => {
    const text = revisions[revision]?.[file];
    if (text === undefined) throw new Error(`no ${file} at ${revision} in this fake`);
    return text;
  };
}

/** The default reader for gate tests that do not exercise the choice of browsers: both revisions hold the same files. */
const SAME_FILES = filesAt({ main: revisionFiles(), feature: revisionFiles() });

/** Runs the gate with `runGymrat`, `save` and what `options` gives, returning its status and what it printed. */
function runGateWith(
  runGymrat: RunGymrat,
  save: (file: string, content: string) => void,
  {
    args = ["main", "feature"],
    remove = () => {},
    readRevisionFile = SAME_FILES,
  }: {
    readonly args?: readonly string[];
    readonly remove?: (file: string) => void;
    readonly readRevisionFile?: ReadRevisionFile;
  } = {},
): { status: 0 | 1 | 2; printed: string[] } {
  const printed: string[] = [];
  const status = runGate(args, {
    runGymrat,
    print: (text) => {
      printed.push(text);
    },
    save,
    remove,
    readRevisionFile,
  });
  return { status, printed };
}

/** Runs the gate on `args` with its files kept in `outputDir`, returning its status and what it printed. */
function runGateIn(
  outputDir: string,
  args: readonly string[],
  ...runs: readonly ChildRun[]
): { status: 0 | 1 | 2; printed: string[] } {
  return runGateWith(gymratRuns(...runs).runGymrat, documentSaver(outputDir), {
    args,
    remove: documentRemover(outputDir),
  });
}

/** The content of each file directly inside `dir`, by name. */
function filesIn(dir: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), "utf8")]),
  );
}

/** Runs the gate on `main` against `feature`, returning its status, what it printed and saved, and gymrat's calls. */
function gateWith(...runs: readonly ChildRun[]): {
  status: 0 | 1 | 2;
  printed: string;
  saved: (readonly [string, string])[];
  calls: (readonly string[])[];
} {
  const { runGymrat, calls } = gymratRuns(...runs);
  const saved: (readonly [string, string])[] = [];
  const { status, printed } = runGateWith(runGymrat, (file, content) => {
    saved.push([file, content]);
  });
  return { status, printed: printed.join("\n"), saved, calls };
}

const STEADY = compared({
  "apple#time": { verdict: "no-signal", change: 0.2 },
  "kiwi#time": { verdict: "improved", change: -3.1 },
});

/** Runs the gate on `base=main` against `head=HEAD` whose compares end as `runs`, reading revisions with `readRevisionFile`. */
function gateReading(
  readRevisionFile: ReadRevisionFile,
  runs: readonly ChildRun[] = [STEADY],
): {
  status: 0 | 1 | 2;
  printed: string;
  chromium: (string | undefined)[];
  webkit: (string | undefined)[];
} {
  const { runGymrat, envs } = gymratRuns(...runs);
  const { status, printed } = runGateWith(runGymrat, () => {}, {
    args: ["base=main", "head=HEAD"],
    readRevisionFile,
  });
  return {
    status,
    printed: printed.join("\n"),
    chromium: envs.map((env) => env[CHROMIUM_VAR]),
    webkit: envs.map((env) => env[WEBKIT_VAR]),
  };
}

/** The text of a Chromium list holding each of `builds`, whose milestone leads its build. */
function listing(...builds: string[]): string {
  const entries = builds.map((build): [number, string] => [Number.parseInt(build, 10), build]);
  return chromiumListJson(entries);
}

/** Runs the gate on `base=main` against `head=HEAD`, whose Chromium lists `lists` holds and whose compares end as `runs`. */
function gateOnLists(
  lists: Readonly<Record<string, string>>,
  runs?: readonly ChildRun[],
): ReturnType<typeof gateReading> {
  const revisions = Object.entries(lists).map(([revision, list]) => [
    revision,
    revisionFiles({ [CHROMIUM_LIST]: list }),
  ]);
  return gateReading(filesAt(Object.fromEntries(revisions)), runs);
}

describe("runGate", () => {
  const regressed = compared({ "apple#time": { verdict: "regressed", change: 12.5 } });

  it("compares the base and head it is given", () => {
    const { calls } = gateWith(STEADY);

    expect(calls[0]?.slice(0, 3)).toStrictEqual(["compare", "main", "feature"]);
  });

  describe("when given other than two revisions", () => {
    /** Runs the gate with `args`, recording the files it removes. */
    function gateGiven(args: readonly string[]) {
      const { runGymrat } = gymratRuns();
      const removed: string[] = [];
      const { status, printed } = runGateWith(runGymrat, () => {}, {
        args,
        remove: (file) => removed.push(file),
      });
      return { status, printed, removed };
    }

    it("returns 2, printing one line, given three revisions", () => {
      const { status, printed } = gateGiven(["main", "feature", "kiwi"]);

      expect({ status, printed: printed.length }).toStrictEqual({ status: 2, printed: 1 });
    });

    it("still removes an earlier run's files", () => {
      const { removed } = gateGiven(["main"]);

      expect(removed).toContain("verdict.txt");
    });
  });

  describe("when the first compare has a regressed metric", () => {
    it("returns 1 after a second compare that regressed the same metric", () => {
      const { status, calls } = gateWith(
        compared({ "apple#time": { verdict: "regressed", change: 12.5 } }),
        compared({ "apple#time": { verdict: "regressed", change: 8.4 } }),
      );

      expect({ status, compares: calls.length }).toStrictEqual({ status: 1, compares: 2 });
    });

    it("names each metric regressed in both with both runs' changes", () => {
      const { printed } = gateWith(
        compared({
          "apple#time": { verdict: "regressed", change: 12.5 },
          "kiwi#time": { verdict: "regressed", change: 6.1 },
          "plum#time": { verdict: "regressed", change: 4.2 },
        }),
        compared({
          "apple#time": { verdict: "regressed", change: 8.4 },
          "kiwi#time": { verdict: "regressed", change: 5.7 },
          "plum#time": { verdict: "no-signal", change: 0.3 },
        }),
      );

      expect({
        apple: wordsInOrder("apple#time", "12.5", "8.4").test(printed),
        kiwi: wordsInOrder("kiwi#time", "6.1", "5.7").test(printed),
        plum: printed.includes("plum#time"),
      }).toStrictEqual({ apple: true, kiwi: true, plum: false });
    });

    it("names a metric regressed in both whose first change has no finite percentage", () => {
      const { printed } = gateWith(
        compared({ "apple#time": { verdict: "regressed", change: null } }),
        compared({ "apple#time": { verdict: "regressed", change: 8.4 } }),
      );

      expect(printed).toMatch(wordsInOrder("apple#time", "8.4"));
    });

    it.each([
      { change: 12.5, named: "+12.5%" },
      { change: -4.2, named: "-4.2%" },
    ])("names a change of $change as $named", ({ change, named }) => {
      const { printed } = gateWith(
        compared({ "apple#time": { verdict: "regressed", change } }),
        compared({ "apple#time": { verdict: "regressed", change } }),
      );

      const tokens = printed.split(/\s+/u);
      expect(tokens.filter((token) => token === named)).toHaveLength(2);
    });

    describe("when the second compare regressed only another metric", () => {
      it("returns 0", () => {
        const { status } = gateWith(
          compared({
            "apple#time": { verdict: "regressed", change: 12.5 },
            "kiwi#time": { verdict: "no-signal", change: 0.1 },
          }),
          compared({
            "apple#time": { verdict: "no-signal", change: 0.4 },
            "kiwi#time": { verdict: "regressed", change: 7.2 },
          }),
        );

        expect(status).toBe(0);
      });
    });

    describe("when the only metric regressed in both does not gate", () => {
      it("returns 0", () => {
        const { status } = gateWith(
          compared({
            "apple#time": { verdict: "regressed", change: 12.5 },
            "kiwi#memory": { verdict: "regressed", change: 9.9, gating: false },
          }),
          compared({
            "plum#time": { verdict: "regressed", change: 4.2 },
            "kiwi#memory": { verdict: "regressed", change: 9.8, gating: false },
          }),
        );

        expect(status).toBe(0);
      });
    });
  });

  describe("when gymrat itself fails", () => {
    it.each<{ when: string; runs: readonly ChildRun[]; named: readonly string[] }>([
      {
        when: "the second compare exits 2",
        runs: [regressed, { status: 2, stdout: "" }],
        named: ["second", "2"],
      },
      {
        when: "the first compare exits 1 printing JSON with no metrics",
        runs: [{ status: 1, stdout: "{}" }],
        named: ["first", "1"],
      },
      {
        when: "the first compare exits 1 with a metric whose candidate has no change",
        runs: [
          {
            status: 1,
            stdout: JSON.stringify({
              metrics: {
                "apple#time": {
                  gating: true,
                  candidates: [{ label: "head", verdict: "regressed" }],
                },
              },
            }),
          },
        ],
        named: ["first", "1"],
      },
    ])("returns 2 naming the compare and how it ended when $when", ({ runs, named }) => {
      const { status, printed } = gateWith(...runs);

      expect({ status, named: wordsInOrder(...named).test(printed) }).toStrictEqual({
        status: 2,
        named: true,
      });
    });

    describe("when gymrat cannot start", () => {
      it("returns 2 naming the compare and the error", () => {
        const { status, printed } = runGateWith(
          () => {
            throw new Error("gymrat cannot start: spawn gymrat ENOENT");
          },
          () => {},
        );

        expect({
          status,
          named: wordsInOrder("first", "spawn gymrat ENOENT").test(printed.join("\n")),
        }).toStrictEqual({ status: 2, named: true });
      });
    });

    describe("when it exits 1 printing no JSON", () => {
      it("returns 2 naming the compare, its status and the parse error", () => {
        const parseError = errorOf(() => JSON.parse("Traceback"));

        const { status, printed } = gateWith({ status: 1, stdout: "Traceback" });

        expect({
          status,
          named: wordsInOrder("first", "1", parseError.message).test(printed),
        }).toStrictEqual({ status: 2, named: true });
      });
    });

    describe("when gymrat throws a value with no string form", () => {
      it("returns 2 naming the compare", () => {
        const { status, printed } = runGateWith(
          () => {
            throw Object.create(null);
          },
          () => {},
        );

        expect({ status, named: printed.join("\n").includes("first") }).toStrictEqual({
          status: 2,
          named: true,
        });
      });
    });
  });

  describe("when saving documents", () => {
    it("saves each compare's document under the compare's name, then the verdict", () => {
      const first = compared({ "apple#time": { verdict: "regressed", change: 12.5 } });
      const second = compared({ "apple#time": { verdict: "no-signal", change: 0.4 } });

      const { saved } = gateWith(first, second);

      expect(saved).toStrictEqual([
        ["first-compare.json", first.stdout],
        ["second-compare.json", second.stdout],
        ["verdict.txt", "pass\n"],
      ]);
    });

    it("saves the verdict regressed once a regression is confirmed", () => {
      const { saved } = gateWith(regressed, regressed);

      expect(saved.at(-1)).toStrictEqual(["verdict.txt", "regressed\n"]);
    });

    it("returns 2 when saving throws a value with no string form", () => {
      const { status } = runGateWith(gymratRuns(STEADY).runGymrat, () => {
        throw Object.create(null);
      });

      expect(status).toBe(2);
    });
  });

  describe("when the output directory holds an earlier run's files", () => {
    it("leaves only this run's files beside the directory's other files when the second compare fails", () => {
      const outputDir = temporaryProject("timing-gate-output-", {
        "first-compare.json": "earlier first",
        "second-compare.json": "earlier second",
        "verdict.txt": "regressed\n",
        "notes.txt": "banana",
      });

      const run = runGateIn(outputDir, ["main", "feature"], regressed, { status: 2, stdout: "" });

      expect({ status: run.status, files: filesIn(outputDir) }).toStrictEqual({
        status: 2,
        files: { "first-compare.json": regressed.stdout, "notes.txt": "banana" },
      });
    });
  });

  describe("when the output directory does not exist yet", () => {
    it("runs to its verdict", () => {
      const outputDir = join(temporaryDir("timing-gate-output-"), "documents");

      const { status } = runGateIn(outputDir, ["main", "feature"], STEADY);

      expect({ status, verdict: filesIn(outputDir)["verdict.txt"] }).toStrictEqual({
        status: 0,
        verdict: "pass\n",
      });
    });
  });

  describe("when the output directory's path is a regular file", () => {
    it("returns 2", () => {
      const outputDir = join(temporaryDir("timing-gate-output-"), "banana.txt");
      writeFileSync(outputDir, "banana");

      const { status } = runGateIn(outputDir, ["main", "feature"], STEADY);

      expect(status).toBe(2);
    });
  });

  describe("when both revisions' lists overlap with the same build for each shared milestone", () => {
    const lists = {
      main: listing("150.0.1.0", "151.0.1.0", "152.0.1.0"),
      HEAD: listing("151.0.1.0", "152.0.1.0", "153.0.1.0"),
    };

    it("hands every compare the newest build both lists hold", () => {
      const { chromium } = gateOnLists(lists, [regressed, STEADY]);

      expect(chromium).toStrictEqual(["chromium@152", "chromium@152"]);
    });

    it("prints the build it times", () => {
      const { printed } = gateOnLists(lists);

      expect(printed).toMatch(wordsInOrder("152.0.1.0"));
    });
  });

  describe("when the base lists its milestones newest first", () => {
    it("picks the newest build both lists hold", () => {
      const { chromium } = gateOnLists({
        main: listing("152.0.1.0", "151.0.1.0", "150.0.1.0"),
        HEAD: listing("150.0.1.0", "151.0.1.0", "152.0.1.0"),
      });

      expect(chromium).toStrictEqual(["chromium@152"]);
    });
  });

  describe("when the newest milestone both revisions list has a different build in each", () => {
    it("picks the newest milestone whose build is the same in both", () => {
      const { chromium } = gateOnLists({
        main: listing("151.0.1.0", "152.0.1.0"),
        HEAD: listing("151.0.1.0", "152.0.2.0"),
      });

      expect(chromium).toStrictEqual(["chromium@151"]);
    });
  });

  describe("when the two lists share no build", () => {
    it("compares Node and Bun only, printing so naming the revisions", () => {
      const { status, printed, chromium } = gateOnLists({
        main: listing("151.0.1.0"),
        HEAD: listing("152.0.1.0"),
      });

      expect({
        status,
        chromium,
        named: wordsInOrder("main", "HEAD").test(printed),
      }).toStrictEqual({ status: 0, chromium: [""], named: true });
    });
  });

  describe("when a revision's Chromium list cannot be read", () => {
    /** Runs the gate with a reader that throws git's error for a missing revision. */
    const gateUnreadable = () =>
      gateReading(() => {
        throw new Error("fatal: invalid object name 'banana'");
      });

    it("returns 2 printing the error", () => {
      const { status, printed } = gateUnreadable();

      expect([status, printed.includes("invalid object name")]).toStrictEqual([2, true]);
    });
  });

  describe("when the base's Chromium list is not JSON", () => {
    /** Runs the gate with a base whose Chromium list is not JSON. */
    const gateOnBrokenBase = () => gateOnLists({ main: "banana", HEAD: listing("152.0.1.0") });

    it("returns 2 naming the revision", () => {
      const { status, printed } = gateOnBrokenBase();

      expect([status, wordsInOrder("main").test(printed)]).toStrictEqual([2, true]);
    });
  });

  describe("when both revisions run WebKit and pin the same playwright-core", () => {
    const files = revisionFiles(RUNS_WEBKIT);

    it("hands every compare WebKit", () => {
      const { webkit } = gateReading(filesAt({ main: files, HEAD: files }), [regressed, STEADY]);

      expect(webkit).toStrictEqual(["webkit", "webkit"]);
    });

    it("prints the playwright-core version whose build it times", () => {
      const { printed } = gateReading(filesAt({ main: files, HEAD: files }));

      expect(printed).toMatch(wordsInOrder("1.66.0"));
    });

    it("still hands the compare WebKit when the Chromium lists share no build", () => {
      const head = { ...files, [CHROMIUM_LIST]: listing("153.0.1.0") };

      const { chromium, webkit } = gateReading(filesAt({ main: files, HEAD: head }));

      expect({ chromium, webkit }).toStrictEqual({ chromium: [""], webkit: ["webkit"] });
    });
  });

  describe("when the revisions cannot time the same WebKit", () => {
    it.each<{ when: string; main: RevisionFiles; HEAD: RevisionFiles; named: string[] }>([
      {
        when: "they pin different playwright-core versions",
        main: { ...RUNS_WEBKIT, "package.json": pinning("1.65.0") },
        HEAD: RUNS_WEBKIT,
        named: ["main", "HEAD"],
      },
      { when: "the base has no runtime names file", main: {}, HEAD: RUNS_WEBKIT, named: ["main"] },
      {
        when: "the head mentions webkit only outside its runtime names",
        main: RUNS_WEBKIT,
        HEAD: {
          [RUNTIME_FILE]:
            '// "webkit" is not timed yet.\nexport const RUNTIMES = ["node", "bun", "chromium"] as const;\n',
        },
        named: ["HEAD"],
      },
    ])("compares the other runtimes, printing so, when $when", ({ main, HEAD, named }) => {
      const { status, printed, webkit } = gateReading(
        filesAt({ main: revisionFiles(main), HEAD: revisionFiles(HEAD) }),
      );

      expect({
        status,
        webkit,
        named: wordsInOrder(...named).test(printed),
      }).toStrictEqual({ status: 0, webkit: [""], named: true });
    });
  });

  describe("when a revision's runtime names file holds no array the gate can read", () => {
    it.each(["main", "HEAD"])("returns 2 naming the revision when it is %s", (revision) => {
      const runsWebkit = revisionFiles(RUNS_WEBKIT);
      const unreadable = revisionFiles({
        [RUNTIME_FILE]: 'export const RUNTIMES: readonly string[] = ["node", "webkit"];\n',
      });

      const { status, printed } = gateReading(
        filesAt({ main: runsWebkit, HEAD: runsWebkit, [revision]: unreadable }),
      );

      expect([status, wordsInOrder(RUNTIME_FILE, revision).test(printed)]).toStrictEqual([2, true]);
    });
  });

  describe("when a revision's playwright-core version cannot be read", () => {
    it.each([
      { when: "its package.json is not JSON", manifest: "banana" },
      { when: "its package.json names no playwright-core", manifest: '{"dependencies":{}}' },
    ])("returns 2 naming the revision when $when", ({ manifest }) => {
      const { status, printed } = gateReading(
        filesAt({ main: revisionFiles(), HEAD: revisionFiles({ "package.json": manifest }) }),
      );

      expect([status, wordsInOrder("HEAD").test(printed)]).toStrictEqual([2, true]);
    });
  });
});

describe("revisionFileReader", () => {
  /** A repository whose one commit holds `banana.txt` reading "apple", which the working tree has since changed. */
  function committedRepository(): string {
    const root = temporaryProject("timing-gate-repository-", { "banana.txt": "apple\n" });
    git(root, "init", "-q");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "banana");
    writeFileSync(join(root, "banana.txt"), "kiwi\n");
    return root;
  }

  it("returns the file's content at the revision", () => {
    const read = revisionFileReader(committedRepository());

    const content = read("HEAD", "banana.txt");

    expect(content).toBe("apple\n");
  });

  it.each([
    { when: "the revision has no such file", revision: "HEAD", file: CHROMIUM_LIST },
    { when: "the revision does not exist", revision: "cherry", file: "banana.txt" },
  ])("throws naming the revision and the file when $when", ({ revision, file }) => {
    const read = revisionFileReader(committedRepository());

    const error = errorOf(() => read(revision, file));

    expect(error.message).toMatch(wordsInOrder(revision, file));
  });

  describe("when the directory is outside any repository", () => {
    it("throws naming the git command", () => {
      const read = revisionFileReader(temporaryDir("timing-gate-no-repository-"));

      const error = errorOf(() => read("HEAD", "banana.txt"));

      expect(error.message).toMatch(wordsInOrder("git show"));
    });
  });
});

describe("documentSaver", () => {
  it.each([
    { when: "unset", outputDir: undefined },
    { when: "empty", outputDir: "" },
  ])("saves nowhere when the directory is $when", ({ outputDir }) => {
    const file = join(temporaryDir("timing-gate-output-"), "banana.json");
    const save = documentSaver(outputDir);

    save(file, '{"apple": 1}');

    expect(existsSync(file)).toBe(false);
  });
});

describe("documentRemover", () => {
  it.each([
    { when: "unset", outputDir: undefined },
    { when: "empty", outputDir: "" },
  ])("removes nothing when the directory is $when", ({ outputDir }) => {
    const file = join(
      temporaryProject("timing-gate-output-", { "banana.json": "{}" }),
      "banana.json",
    );
    const remove = documentRemover(outputDir);

    remove(file);

    expect(existsSync(file)).toBe(true);
  });
});
