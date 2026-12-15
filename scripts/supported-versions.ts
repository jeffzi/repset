/**
 * The weekly check of the Node and Bun versions and the Chromium milestones repset supports, and of
 * the memory timing check on Chromium.
 *
 *   node --import tsx scripts/supported-versions.ts list
 *   node --import tsx scripts/supported-versions.ts report --plan <list's output, or ""> \
 *     --update-result <job result> --run-url <url> --jobs <path> --issues <path>
 *
 * `list` names the versions to run the suite on, and `report` turns the results into a Markdown
 * summary and says what to do with the issue that tracks them. Each prints one line of JSON. The
 * `--jobs` file holds a JSON array of jobs as `gh run view --json jobs` lists them, and the
 * `--issues` file one of open issues as GitHub's API returns them. Each exits 2 after printing what
 * went wrong, with the usage when the arguments are not valid.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { parse } from "smol-toml";

import type { ProcessRuntime } from "../src/measure/runtime.js";
import { SUPPORTED_VERSIONS, versionStanding } from "../src/supported-versions.js";
import { isCount, isRecord, parsedJson, property } from "../src/utils.js";
import { LOCKFILE } from "./check-mise-lock.js";
import { CONSOLE_OUTPUT, runCommand } from "./design/contests/command.js";
import { howRunEnded } from "./timing-checks/repset-run.js";
import { spawnChild } from "./timing-gate/run.js";

const CHROMIUM_LIST = "src/chromium-versions.json";

/** The title by which a later run finds the issue this one opened: a new title orphans an open issue. */
const ISSUE_TITLE = "repset needs a change for a Node or Bun version";

const USAGE = `usage: supported-versions.ts list
       supported-versions.ts report --plan <list's output, or ""> --update-result <job result>
         --run-url <url> --jobs <path> --issues <path>`;

/** Runs a command to its end, as {@link spawnChild} does. */
export type RunCommand = typeof spawnChild;

/** One Node and Bun pair to run the suite on. */
interface TestedVersion {
  /** The name of the workflow job that runs the suite on this pair. */
  readonly name: string;
  readonly node: string;
  readonly bun: string;
  /** Whether the pair holds a major repset does not support yet. */
  readonly allowNewerMajor: boolean;
}

/** One Chromium milestone to run the browser tests on. */
interface TestedMilestone {
  /** The name of the workflow job that runs the browser tests on this milestone. */
  readonly name: string;
  readonly milestone: number;
}

/** One Chromium build to run the memory timing check on. */
interface TestedMemoryTiming {
  /** The name of the workflow job that runs the check on this build. */
  readonly name: string;
  /** The milestone whose listed build the check runs on, or `null` for Playwright's build. */
  readonly milestone: number | null;
}

/** What `list` prints. */
export interface Plan {
  readonly versions: readonly TestedVersion[];
  /** Each milestone `src/chromium-versions.json` lists. */
  readonly chromium: readonly TestedMilestone[];
  /** The oldest milestone `src/chromium-versions.json` lists, then Playwright's build. */
  readonly memoryTiming: readonly TestedMemoryTiming[];
  /** The newest stable release of each major above the supported one, as `node 27.0.0`. */
  readonly newMajors: readonly string[];
}

type IssueAction =
  | { readonly action: "open"; readonly title: string }
  | { readonly action: "update" | "close"; readonly number: number }
  | { readonly action: "none" };

/** What `report` prints. */
export interface Report {
  /** The Markdown of both the pull request comment and the issue's body. */
  readonly summary: string;
  readonly issue: IssueAction;
}

/** The values of `report`'s flags. */
type ReportFlags = Readonly<Record<"plan" | "updateResult" | "runUrl" | "jobs" | "issues", string>>;

interface Release {
  readonly version: string;
  readonly major: number;
  readonly stable: boolean;
}

/**
 * Lists every release of `runtime` that mise knows.
 *
 * @param runtime - The runtime to list.
 * @param cwd - The directory mise runs in.
 * @param run - Runs mise.
 * @returns The releases, oldest first.
 * @throws Error naming the command when mise cannot start, prints more than the output buffer holds,
 *   fails, or lists no release.
 */
function releasesOf(runtime: ProcessRuntime, cwd: string, run: RunCommand): Release[] {
  const args = ["ls-remote", runtime];
  const command = `mise ${args.join(" ")}`;
  const listing = run(command, "mise", args, { cwd, env: process.env });
  if (listing.status !== 0) throw new Error(howRunEnded(command, listing));

  const releases = [...listing.stdout.matchAll(/^(\d+)\.\d+\.\d+(-\S+)?$/gmu)].map(
    ([line, major, prerelease]) => ({
      version: line,
      major: Number(major),
      stable: prerelease === undefined,
    }),
  );
  if (releases.length === 0) throw new Error(`${command} listed no release`);
  return releases;
}

/** The newest stable release of each major of `runtime` above the supported one, as `node 27.0.0`. */
function newMajorsOf(runtime: ProcessRuntime, releases: readonly Release[]): string[] {
  const newest = new Map<number, string>();
  for (const { version, major, stable } of releases) {
    if (stable && versionStanding(runtime, version) === "newer-major") newest.set(major, version);
  }
  return [...newest.values()].map((version) => `${runtime} ${version}`);
}

/**
 * Reads the version of `runtime` that a lock file pins.
 *
 * @param lock - A parsed `mise.lock`.
 * @param runtime - The runtime whose pin to read.
 * @returns The pinned version.
 * @throws Error naming `mise.lock` and the runtime when the lock pins no version of it.
 */
function pinnedVersion(lock: unknown, runtime: ProcessRuntime): string {
  const firstEntry = property(property(property(lock, "tools"), runtime), 0);
  const version = property(firstEntry, "version");
  if (typeof version !== "string") throw new Error(`${LOCKFILE} pins no version of ${runtime}`);
  return version;
}

function testedVersion(node: string, bun: string, allowNewerMajor: boolean): TestedVersion {
  return { name: `Node ${node}, Bun ${bun}`, node, bun, allowNewerMajor };
}

/**
 * Lists the Chromium milestones the project supports.
 *
 * @param root - The project's root.
 * @returns Each milestone `src/chromium-versions.json` lists, in its order.
 * @throws Error from the filesystem when the list cannot be read.
 * @throws Error naming the list when it is not JSON, or not an array of entries with a milestone.
 */
function testedMilestones(root: string): TestedMilestone[] {
  const listed = parsedJson(readFileSync(join(root, CHROMIUM_LIST), "utf8"), CHROMIUM_LIST);
  const milestones = Array.isArray(listed)
    ? listed.map((entry) => property(entry, "milestone"))
    : [];
  if (milestones.length === 0 || !milestones.every((milestone) => isCount(milestone, 1))) {
    throw new Error(`${CHROMIUM_LIST} does not list Chromium milestones`);
  }
  return milestones.map((milestone) => ({ name: `Chromium ${String(milestone)}`, milestone }));
}

/**
 * Picks the Chromium builds the memory timing check runs on: the oldest supported milestone, then
 * Playwright's own build (the one with no milestone), in the order the jobs run.
 *
 * @param chromium - The milestones the project supports, at least one.
 * @returns The oldest of `chromium`, then Playwright's build.
 */
function memoryTimingBuilds(chromium: readonly TestedMilestone[]): TestedMemoryTiming[] {
  const oldest = Math.min(...chromium.map(({ milestone }) => milestone));
  return [
    { name: `Memory timing on Chromium ${String(oldest)}`, milestone: oldest },
    { name: "Memory timing on Playwright's Chromium", milestone: null },
  ];
}

/**
 * Lists the versions to run the suite on, and the majors repset does not support yet.
 *
 * @param root - The project's root, whose `mise.lock` pins the newest supported versions.
 * @param run - Runs mise.
 * @returns The oldest supported pair, the pinned pair, then the newest prerelease of the next Node
 *   major with the pinned Bun when there is one; each Chromium milestone `src/chromium-versions.json`
 *   lists; the oldest of them and Playwright's build for the memory timing check; and the new
 *   majors.
 * @throws Error naming the command when mise cannot start, prints more than the output buffer holds,
 *   fails, or lists no release.
 * @throws Error naming `mise.lock` and the runtime when the lock pins no version of it.
 * @throws Error from the filesystem or the TOML parser when `mise.lock` cannot be read.
 * @throws Error naming `src/chromium-versions.json` when it is not a list of milestones, or from the
 *   filesystem when it cannot be read.
 */
export function listVersions(root: string, run: RunCommand = spawnChild): Plan {
  const lock = parse(readFileSync(join(root, LOCKFILE), "utf8"));
  const node = pinnedVersion(lock, "node");
  const bun = pinnedVersion(lock, "bun");
  const nodeReleases = releasesOf("node", root, run);
  const bunReleases = releasesOf("bun", root, run);

  const { oldest, newestMajor } = SUPPORTED_VERSIONS.node;
  const next = nodeReleases.findLast(({ major, stable }) => !stable && major === newestMajor + 1);
  const chromium = testedMilestones(root);
  return {
    versions: [
      testedVersion(oldest.join("."), SUPPORTED_VERSIONS.bun.oldest.join("."), false),
      testedVersion(node, bun, false),
      ...(next === undefined ? [] : [testedVersion(next.version, bun, true)]),
    ],
    chromium,
    memoryTiming: memoryTimingBuilds(chromium),
    newMajors: [...newMajorsOf("node", nodeReleases), ...newMajorsOf("bun", bunReleases)],
  };
}

function isTestedVersion(value: unknown): value is TestedVersion {
  return (
    isRecord(value) &&
    ["name", "node", "bun"].every((key) => typeof value[key] === "string") &&
    typeof value["allowNewerMajor"] === "boolean"
  );
}

function isTestedMilestone(value: unknown): value is TestedMilestone {
  return isRecord(value) && typeof value["name"] === "string" && isCount(value["milestone"], 1);
}

function isTestedMemoryTiming(value: unknown): value is TestedMemoryTiming {
  return (
    isRecord(value) &&
    typeof value["name"] === "string" &&
    (value["milestone"] === null || isCount(value["milestone"], 1))
  );
}

function isPlan(value: unknown): value is Plan {
  if (!isRecord(value)) return false;
  const { versions, chromium, memoryTiming, newMajors } = value;
  return (
    Array.isArray(versions) &&
    versions.every(isTestedVersion) &&
    Array.isArray(chromium) &&
    chromium.every(isTestedMilestone) &&
    Array.isArray(memoryTiming) &&
    memoryTiming.every(isTestedMemoryTiming) &&
    Array.isArray(newMajors) &&
    newMajors.every((major) => typeof major === "string")
  );
}

/**
 * Reads the plan `list` printed.
 *
 * @param text - The value of --plan.
 * @returns The plan, or `undefined` when `text` is empty, as a failed listing leaves it.
 * @throws Error naming --plan when `text` is not JSON, or not what the list command prints.
 */
function readPlan(text: string): Plan | undefined {
  if (text === "") return undefined;
  const plan = parsedJson(text, "--plan");
  if (!isPlan(plan)) throw new Error("--plan is not what the list command prints");
  return plan;
}

/**
 * Reads the JSON array of objects in a file.
 *
 * @param path - The file to read.
 * @returns The array's objects.
 * @throws Error from the filesystem when the file cannot be read.
 * @throws Error naming `path` when the file is not JSON, or not an array of objects.
 */
function readObjects(path: string): Record<string, unknown>[] {
  const parsed = parsedJson(readFileSync(path, "utf8"), path);
  if (!Array.isArray(parsed) || !parsed.every(isRecord)) {
    throw new Error(`${path} does not hold a JSON array of objects`);
  }
  return parsed;
}

/**
 * Reads the flags of `report`, every one required.
 *
 * @param args - The arguments after `report`.
 * @returns The value of each flag.
 * @throws TypeError from `parseArgs` on an unknown flag or a flag without its value.
 * @throws Error naming the flag when one is missing.
 */
function reportFlags(args: readonly string[]): ReportFlags {
  const { values } = parseArgs({
    args: [...args],
    options: {
      plan: { type: "string" },
      "update-result": { type: "string" },
      "run-url": { type: "string" },
      jobs: { type: "string" },
      issues: { type: "string" },
    },
  });
  const required = (flag: keyof typeof values): string => {
    const value = values[flag];
    if (value === undefined) throw new Error(`report needs --${flag}`);
    return value;
  };
  return {
    plan: required("plan"),
    updateResult: required("update-result"),
    runUrl: required("run-url"),
    jobs: required("jobs"),
    issues: required("issues"),
  };
}

/**
 * Decides what to do with the one issue this script keeps open while `due`.
 *
 * @param due - Whether the issue should be open.
 * @param openIssues - The open issues, as GitHub's API returns them.
 * @returns The action to take on the issue.
 * @throws Error naming the issue's title when the issue has no number.
 */
function issueAction(due: boolean, openIssues: readonly Record<string, unknown>[]): IssueAction {
  // GitHub's API lists pull requests among the issues.
  const own = openIssues.find(
    (issue) => issue["title"] === ISSUE_TITLE && issue["pull_request"] === undefined,
  );
  if (own === undefined) return due ? { action: "open", title: ISSUE_TITLE } : { action: "none" };
  const { number } = own;
  if (!isCount(number, 1)) throw new Error(`the issue "${ISSUE_TITLE}" has no number`);
  return { action: due ? "update" : "close", number };
}

/** One tested Node and Bun pair's, Chromium milestone's or memory timing build's line in the summary. */
interface Result {
  readonly passed: boolean;
  readonly line: string;
}

/**
 * Summarizes a run of the weekly check, and decides what to do with its issue.
 *
 * @param flags - The values of `report`'s flags.
 * @returns The summary and the issue's action.
 * @throws Error naming the input when it is not JSON or has the wrong shape.
 * @throws Error from the filesystem when a file cannot be read.
 * @throws Error naming the issue's title when the open issue has no number.
 */
export function reportResults(flags: ReportFlags): Report {
  const plan = readPlan(flags.plan);
  const jobs = readObjects(flags.jobs);
  const { versions, chromium, memoryTiming, newMajors }: Plan = plan ?? {
    versions: [],
    chromium: [],
    memoryTiming: [],
    newMajors: [],
  };
  const runLink = `[workflow run](${flags.runUrl})`;

  const result = (name: string, blocking: boolean): Result => {
    const job = jobs.find((candidate) => candidate["name"] === name);
    const passed = job?.["conclusion"] === "success";
    const jobUrl = job?.["url"];
    const url = typeof jobUrl === "string" ? jobUrl : flags.runUrl;
    const link = `[${passed ? "passed" : "failed"}](${url})`;
    const note = !passed && !blocking ? " (does not block the pull request)" : "";
    return { passed, line: `- ${name}: ${link}${note}` };
  };
  const versionResults = versions.map(({ name, allowNewerMajor }) =>
    result(name, !allowNewerMajor),
  );
  const chromiumResults = chromium.map(({ name }) => result(name, true));
  const memoryTimingResults = memoryTiming.map(({ name }) => result(name, true));
  const results = [...versionResults, ...chromiumResults, ...memoryTimingResults];

  const problems: string[] = [];
  const listed: string[] = [];
  if (plan === undefined) {
    problems.push(`The versions to test could not be listed. See the ${runLink}.`);
  } else {
    listed.push(
      "The test suite on each Node and Bun version:",
      versionResults.map(({ line }) => line).join("\n"),
      "The browser tests on each Chromium milestone:",
      chromiumResults.map(({ line }) => line).join("\n"),
      "The memory timing check on Chromium:",
      memoryTimingResults.map(({ line }) => line).join("\n"),
    );
  }
  if (flags.updateResult !== "success") {
    problems.push(
      `The dependency update did not succeed: its job ended as ${flags.updateResult}. See the ${runLink}.`,
    );
  }
  if (newMajors.length > 0) {
    problems.push(`Released, but not supported by repset yet: ${newMajors.join(", ")}.`);
  }

  const due = problems.length > 0 || results.some(({ passed }) => !passed);
  return {
    summary: [...listed, ...problems].join("\n\n"),
    issue: issueAction(due, readObjects(flags.issues)),
  };
}

/**
 * Picks what the arguments ask for.
 *
 * @param args - The command-line arguments.
 * @returns What computes the value to print.
 * @throws TypeError from `parseArgs` on an unknown flag or a flag without its value.
 * @throws Error naming what is wrong with the command, its arguments or a missing flag.
 */
function requestedWork([command, ...args]: readonly string[]): () => Plan | Report {
  if (command === "report") {
    const flags = reportFlags(args);
    return () => reportResults(flags);
  }
  if (command !== "list") throw new Error(`needs list or report, got ${command ?? "no command"}`);
  if (args.length > 0) throw new Error(`list takes no arguments, got ${args.join(" ")}`);
  return () => listVersions(join(import.meta.dirname, ".."));
}

/**
 * Runs the command its arguments name, and prints its result as one line of JSON.
 *
 * @param args - The command-line arguments.
 * @param output - Where the line and the error go.
 * @returns 0 once the line is printed, or 2 after printing the error, followed by the usage when the
 *   arguments are not valid.
 */
export function runScript(
  args: readonly string[],
  output: Parameters<typeof runCommand>[2],
): 0 | 2 {
  return runCommand(
    {
      name: "supported-versions",
      usage: USAGE,
      parse: requestedWork,
      work: (compute) => [JSON.stringify(compute())],
    },
    args,
    output,
  );
}

if (import.meta.main) {
  process.exitCode = runScript(process.argv.slice(2), CONSOLE_OUTPUT);
}
