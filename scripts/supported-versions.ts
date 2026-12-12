/**
 * The weekly check of the Node and Bun versions repset supports.
 *
 *   node --import tsx scripts/supported-versions.ts list
 *   node --import tsx scripts/supported-versions.ts report --plan <list's output, or ""> \
 *     --update-result <job result> --run-url <url> --jobs <path> --issues <path>
 *
 * `list` names the versions to run the suite on, and `report` turns the results into a Markdown
 * summary and says what to do with the issue that tracks them. Each prints one line of JSON. The
 * `--jobs` and `--issues` files hold JSON arrays of jobs and open issues as GitHub's API returns
 * them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { parse } from "smol-toml";

import type { Runtime } from "../src/measure/runtime.js";
import { SUPPORTED_VERSIONS } from "../src/supported-versions.js";
import { isCount, isRecord, property } from "../src/utils.js";
import { howRunEnded } from "./timing-checks/accuracy.js";
import { spawnChild } from "./timing-gate/run.js";

const LOCKFILE = "mise.lock";

/** The title by which a later run finds the issue this one opened: a new title orphans an open issue. */
const ISSUE_TITLE = "repset needs a change for a Node or Bun version";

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

/** What `list` prints. */
export interface Plan {
  readonly versions: readonly TestedVersion[];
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

interface Release {
  readonly version: string;
  readonly major: number;
  readonly stable: boolean;
}

/** Every release of `runtime` that mise lists, oldest first. */
function releasesOf(runtime: Runtime, cwd: string, run: RunCommand): Release[] {
  const args = ["ls-remote", runtime];
  const command = `mise ${args.join(" ")}`;
  const listing = run(command, "mise", args, { cwd, env: process.env });
  if (listing.status !== 0) throw new Error(howRunEnded(command, listing));

  const releases = [...listing.stdout.matchAll(/^(\d+)\.\d+\.\d+(-\S+)?\r?$/gmu)].map(
    ([line, major, prerelease]) => ({
      version: line.trimEnd(),
      major: Number(major),
      stable: prerelease === undefined,
    }),
  );
  if (releases.length === 0) throw new Error(`${command} listed no release`);
  return releases;
}

/** The newest stable release of each major of `runtime` above the supported one, as `node 27.0.0`. */
function newMajorsOf(runtime: Runtime, releases: readonly Release[]): string[] {
  const newest = new Map<number, string>();
  for (const { version, major, stable } of releases) {
    if (stable && major > SUPPORTED_VERSIONS[runtime].newestMajor) newest.set(major, version);
  }
  return [...newest.values()].map((version) => `${runtime} ${version}`);
}

/** The version of `runtime` that `lock`, a parsed `mise.lock`, pins. */
function pinnedVersion(lock: unknown, runtime: Runtime): string {
  const firstEntry = property(property(property(lock, "tools"), runtime), 0);
  const version = property(firstEntry, "version");
  if (typeof version !== "string") throw new Error(`${LOCKFILE} pins no version of ${runtime}`);
  return version;
}

function testedVersion(node: string, bun: string, allowNewerMajor: boolean): TestedVersion {
  return { name: `Node ${node}, Bun ${bun}`, node, bun, allowNewerMajor };
}

/**
 * Lists the versions to run the suite on, and the majors repset does not support yet.
 *
 * @param root - The project's root, whose `mise.lock` pins the newest supported versions.
 * @param run - Runs mise.
 * @returns The oldest supported pair, the pinned pair, then the newest prerelease of the next Node
 *   major with the pinned Bun when there is one; and the new majors.
 * @throws Error naming the command when mise cannot start, fails or lists no release.
 * @throws Error naming `mise.lock` and the runtime when the lock pins no version of it.
 * @throws Error from the filesystem or the TOML parser when `mise.lock` cannot be read.
 */
export function listVersions(root: string, run: RunCommand = spawnChild): Plan {
  const lock = parse(readFileSync(join(root, LOCKFILE), "utf8"));
  const node = pinnedVersion(lock, "node");
  const bun = pinnedVersion(lock, "bun");
  const nodeReleases = releasesOf("node", root, run);
  const bunReleases = releasesOf("bun", root, run);

  const { oldest, newestMajor } = SUPPORTED_VERSIONS.node;
  const next = nodeReleases.findLast(({ major, stable }) => !stable && major === newestMajor + 1);
  return {
    versions: [
      testedVersion(oldest.join("."), SUPPORTED_VERSIONS.bun.oldest.join("."), false),
      testedVersion(node, bun, false),
      ...(next === undefined ? [] : [testedVersion(next.version, bun, true)]),
    ],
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

function isPlan(value: unknown): value is Plan {
  if (!isRecord(value)) return false;
  const { versions, newMajors } = value;
  return (
    Array.isArray(versions) &&
    versions.every(isTestedVersion) &&
    Array.isArray(newMajors) &&
    newMajors.every((major) => typeof major === "string")
  );
}

/** Reads the plan `list` printed, or `undefined` from the empty text a failed listing leaves. */
function readPlan(text: string): Plan | undefined {
  if (text === "") return undefined;
  const plan: unknown = JSON.parse(text);
  if (!isPlan(plan)) throw new Error("--plan is not what the list command prints");
  return plan;
}

/** Reads the JSON array of objects in the file at `path`. */
function readObjects(path: string): Record<string, unknown>[] {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(parsed) || !parsed.every(isRecord)) {
    throw new Error(`${path} does not hold a JSON array of objects`);
  }
  return parsed;
}

/** The flags of `report`, every one required. */
function reportFlags(
  args: readonly string[],
): Record<"plan" | "updateResult" | "runUrl" | "jobs" | "issues", string> {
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

/** What to do with the one issue this script keeps open while `due`. */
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

/**
 * Summarizes a run of the weekly check, and decides what to do with its issue.
 *
 * @param args - The arguments after `report`.
 * @returns The summary and the issue's action.
 * @throws TypeError from `parseArgs` on an unknown flag or a flag without its value.
 * @throws Error naming the flag when one is missing, or the input when it has the wrong shape.
 * @throws Error from the filesystem or the JSON parser when an input cannot be read.
 */
export function reportResults(args: readonly string[]): Report {
  const flags = reportFlags(args);
  const plan = readPlan(flags.plan);
  const jobs = readObjects(flags.jobs);
  const runLink = `[workflow run](${flags.runUrl})`;

  const results = (plan?.versions ?? []).map(({ name, allowNewerMajor }) => {
    const job = jobs.find((candidate) => candidate["name"] === name);
    const passed = job?.["conclusion"] === "success";
    const jobUrl = job?.["html_url"];
    const url = typeof jobUrl === "string" ? jobUrl : flags.runUrl;
    const link = `[${passed ? "passed" : "failed"}](${url})`;
    const note = !passed && allowNewerMajor ? " (does not block the pull request)" : "";
    return { passed, line: `- ${name}: ${link}${note}` };
  });

  const problems: string[] = [];
  if (plan === undefined) {
    problems.push(`The versions to test could not be listed. See the ${runLink}.`);
  }
  if (flags.updateResult !== "success") {
    problems.push(
      `The dependency update did not succeed: its job ended as ${flags.updateResult}. See the ${runLink}.`,
    );
  }
  if (plan !== undefined && plan.newMajors.length > 0) {
    problems.push(`Released, but not supported by repset yet: ${plan.newMajors.join(", ")}.`);
  }

  const listed =
    plan === undefined
      ? []
      : [
          "The test suite on each Node and Bun version:",
          results.map(({ line }) => line).join("\n"),
        ];
  const due = problems.length > 0 || results.some(({ passed }) => !passed);
  return {
    summary: [...listed, ...problems].join("\n\n"),
    issue: issueAction(due, readObjects(flags.issues)),
  };
}

function runScript(command: string | undefined, args: readonly string[]): Plan | Report {
  if (command === "list" && args.length === 0) return listVersions(join(import.meta.dirname, ".."));
  if (command === "report") return reportResults(args);
  throw new Error("usage: supported-versions.ts list | report <flags>");
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  process.stdout.write(`${JSON.stringify(runScript(command, args))}\n`);
}
