import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { stringify } from "smol-toml";
import { describe, expect, it } from "vitest";

import { listVersions, reportResults, runScript } from "../../scripts/supported-versions.js";
import type { Plan, Report, RunCommand } from "../../scripts/supported-versions.js";
import type { ProcessRuntime } from "../../src/measure/runtime.js";
import { SUPPORTED_VERSIONS } from "../../src/supported-versions.js";
import { chromiumListJson } from "../chromium-versions.js";
import { temporaryProject } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

const NODE_MAJOR = SUPPORTED_VERSIONS.node.newestMajor;
const BUN_MAJOR = SUPPORTED_VERSIONS.bun.newestMajor;

const OLDEST_NODE = SUPPORTED_VERSIONS.node.oldest.join(".");
const OLDEST_BUN = SUPPORTED_VERSIONS.bun.oldest.join(".");

/** The versions the lock pins, each behind the newest release mise lists. */
const PINNED = { node: `${NODE_MAJOR}.80.1`, bun: `${BUN_MAJOR}.90.2` };

/** The releases mise lists when no major above the supported one has any. */
const SUPPORTED_ONLY: Readonly<Record<ProcessRuntime, readonly string[]>> = {
  node: [`${NODE_MAJOR - 1}.9.0`, OLDEST_NODE, PINNED.node, `${NODE_MAJOR}.81.0`],
  bun: ["0.0.0-9", OLDEST_BUN, PINNED.bun, `${BUN_MAJOR}.91.0`],
};

const CHROMIUM_LIST = "src/chromium-versions.json";

/** The Chromium milestones the project's `src/chromium-versions.json` lists. */
const LISTED_MILESTONES = [150, 151];

/** A project root whose `mise.lock` pins `tools`, listing {@link LISTED_MILESTONES}. */
function rootPinning(tools: Readonly<Record<string, string>>): string {
  const locked = Object.entries(tools).map(([tool, version]) => [tool, [{ version }]]);
  const listed = LISTED_MILESTONES.map(
    (milestone) => [milestone, `${String(milestone)}.0.9000.1`] as const,
  );
  return temporaryProject("supported-versions-", {
    "mise.lock": stringify({ tools: Object.fromEntries(locked) }),
    [CHROMIUM_LIST]: chromiumListJson(listed),
  });
}

/** A mise whose `ls-remote` prints the releases of {@link SUPPORTED_ONLY}, or those `releases` gives. */
function miseListing(
  releases: Partial<Record<ProcessRuntime, readonly string[]>> = {},
): RunCommand {
  const listed = { ...SUPPORTED_ONLY, ...releases };
  return (_subject, _command, args) => {
    const runtime = args.at(-1) === "node" ? "node" : "bun";
    return { status: 0, stdout: listed[runtime].map((release) => `${release}\n`).join("") };
  };
}

const RC_INDEX = "https://nodejs.org/download/rc/index.json";

/** The first version of the next Node major, which its prereleases lead to. */
const NEXT_NODE = `${NODE_MAJOR + 1}.0.0`;

/** Fetches a release-candidate index holding `candidates`, each with a Linux x64 build. */
function indexListing(...candidates: readonly string[]): () => Promise<unknown> {
  return indexOf(
    candidates.map((candidate) => candidateEntry(candidate, ["headers", "linux-x64"])),
  );
}

/** Fetches a release-candidate index whose body is `body`. */
function indexOf(body: unknown): () => Promise<unknown> {
  return () => Promise.resolve(body);
}

/** The index's entry for `version`, built for `files`. */
function candidateEntry(version: string, files: readonly string[]): object {
  return { version: `v${version}`, files };
}

describe("listVersions", () => {
  it("lists the oldest supported versions, then the ones mise.lock pins", async () => {
    const { versions } = await listVersions(rootPinning(PINNED), miseListing(), indexListing());

    expect(versions).toStrictEqual([
      {
        name: expect.stringMatching(wordsInOrder(OLDEST_NODE, OLDEST_BUN)),
        node: OLDEST_NODE,
        bun: OLDEST_BUN,
        allowNewerMajor: false,
        releaseCandidate: false,
      },
      {
        name: expect.stringMatching(wordsInOrder(PINNED.node, PINNED.bun)),
        ...PINNED,
        allowNewerMajor: false,
        releaseCandidate: false,
      },
    ]);
  });

  it("lists each Chromium milestone the project lists, named by its milestone", async () => {
    const { chromium } = await listVersions(rootPinning(PINNED), miseListing(), indexListing());

    expect(chromium).toStrictEqual(
      LISTED_MILESTONES.map((milestone) => ({
        name: expect.stringMatching(wordsInOrder(milestone)),
        milestone,
      })),
    );
  });

  it("lists the memory timing check on the oldest listed milestone first", async () => {
    const root = rootPinning(PINNED);
    writeFileSync(
      join(root, CHROMIUM_LIST),
      chromiumListJson([
        [151, "151.0.9000.1"],
        [150, "150.0.9000.1"],
      ]),
    );

    const { memoryTiming } = await listVersions(root, miseListing(), indexListing());

    expect(memoryTiming[0]).toStrictEqual({
      name: expect.stringMatching(wordsInOrder(150)),
      milestone: 150,
    });
  });

  describe("when the next Node major has prereleases", () => {
    it("adds its newest prerelease with the pinned Bun, allowed as a newer major", async () => {
      const run = miseListing({
        node: [
          ...SUPPORTED_ONLY.node,
          `${NEXT_NODE}-alpha.0.9.0`,
          `${NEXT_NODE}-alpha.0.10.0`,
          NEXT_NODE,
          `${NODE_MAJOR + 2}.0.0-alpha.0.1.0`,
        ],
      });

      const { versions } = await listVersions(rootPinning(PINNED), run, indexListing());

      expect(versions.slice(2)).toStrictEqual([
        {
          name: expect.stringMatching(wordsInOrder(`${NEXT_NODE}-alpha.0.10.0`, PINNED.bun)),
          node: `${NEXT_NODE}-alpha.0.10.0`,
          bun: PINNED.bun,
          allowNewerMajor: true,
          releaseCandidate: false,
        },
      ]);
    });

    it("adds the next major's newest release candidate over an alpha, marked as one", async () => {
      const run = miseListing({ node: [...SUPPORTED_ONLY.node, `${NEXT_NODE}-alpha.0.10.0`] });
      const fetchIndex = indexListing(
        `${NODE_MAJOR + 2}.0.0-rc.0`,
        `${NEXT_NODE}-rc.9`,
        `${NEXT_NODE}-rc.10`,
        `${NEXT_NODE}-rc.2`,
        `${NODE_MAJOR}.99.0-rc.0`,
      );

      const { versions } = await listVersions(rootPinning(PINNED), run, fetchIndex);

      expect(versions.slice(2)).toStrictEqual([
        {
          name: expect.stringMatching(wordsInOrder(`${NEXT_NODE}-rc.10`, PINNED.bun)),
          node: `${NEXT_NODE}-rc.10`,
          bun: PINNED.bun,
          allowNewerMajor: true,
          releaseCandidate: true,
        },
      ]);
    });

    it("keeps mise's prerelease when it is newer than every candidate", async () => {
      const newer = `${NODE_MAJOR + 1}.1.0-alpha.0.1.0`;
      const run = miseListing({ node: [...SUPPORTED_ONLY.node, newer] });
      const fetchIndex = indexListing(`${NEXT_NODE}-rc.1`);

      const { versions } = await listVersions(rootPinning(PINNED), run, fetchIndex);

      expect(versions.slice(2)).toStrictEqual([
        expect.objectContaining({ node: newer, releaseCandidate: false }),
      ]);
    });

    it("skips a release candidate with no Linux x64 build", async () => {
      const fetchIndex = indexOf([
        candidateEntry(`${NEXT_NODE}-rc.2`, ["headers", "linux-arm64"]),
        candidateEntry(`${NEXT_NODE}-rc.1`, ["headers", "linux-x64"]),
      ]);

      const { versions } = await listVersions(rootPinning(PINNED), miseListing(), fetchIndex);

      expect(versions.slice(2)).toStrictEqual([
        expect.objectContaining({ node: `${NEXT_NODE}-rc.1` }),
      ]);
    });
  });

  describe("when Node's release-candidate index cannot be used", () => {
    it.each<{ when: string; fetchIndex: () => Promise<unknown> }>([
      { when: "the fetch fails", fetchIndex: () => Promise.reject(new Error("banana")) },
      { when: "it is not a list", fetchIndex: indexOf({}) },
      { when: "a candidate has no version", fetchIndex: indexOf([{ files: ["linux-x64"] }]) },
      {
        when: "a candidate does not list its builds",
        fetchIndex: indexOf([{ version: `v${NEXT_NODE}-rc.1` }]),
      },
    ])("throws naming the index when $when", async ({ fetchIndex }) => {
      const plan = listVersions(rootPinning(PINNED), miseListing(), fetchIndex);

      await expect(plan).rejects.toThrow(RC_INDEX);
    });
  });

  describe("when a runtime has majors above the supported one", () => {
    it("names the newest stable release of each", async () => {
      const run = miseListing({
        node: [
          ...SUPPORTED_ONLY.node,
          `${NODE_MAJOR + 1}.0.0`,
          `${NODE_MAJOR + 1}.9.0`,
          `${NODE_MAJOR + 1}.10.0`,
          `${NODE_MAJOR + 2}.0.0`,
          `${NODE_MAJOR + 3}.0.0-alpha.0.1.0`,
        ],
        bun: [...SUPPORTED_ONLY.bun, `${BUN_MAJOR + 1}.0.0`, `${BUN_MAJOR + 1}.0.1-canary.1`],
      });

      const { newMajors } = await listVersions(rootPinning(PINNED), run, indexListing());

      expect(newMajors).toStrictEqual([
        `node ${NODE_MAJOR + 1}.10.0`,
        `node ${NODE_MAJOR + 2}.0.0`,
        `bun ${BUN_MAJOR + 1}.0.0`,
      ]);
    });
  });

  describe("when a release list cannot be used", () => {
    it.each<{ when: string; runtime: ProcessRuntime; status: number; stdout: string }>([
      { when: "mise fails", runtime: "node", status: 1, stdout: `${PINNED.node}\n` },
      { when: "it holds no release", runtime: "bun", status: 0, stdout: "\n" },
    ])("throws naming the command when $when", async ({ runtime, status, stdout }) => {
      const listing = miseListing();
      const run: RunCommand = (subject, command, args, options) =>
        args.includes(runtime) ? { status, stdout } : listing(subject, command, args, options);

      const plan = listVersions(rootPinning(PINNED), run, indexListing());

      await expect(plan).rejects.toThrow(`mise ls-remote ${runtime}`);
    });
  });

  describe("when mise.lock pins no version of a runtime", () => {
    it("throws naming the lock and the runtime", async () => {
      const root = rootPinning({ node: PINNED.node });

      const plan = listVersions(root, miseListing(), indexListing());

      await expect(plan).rejects.toThrow(wordsInOrder("mise.lock", "bun"));
    });
  });
});

const RUN_URL = "https://run.invalid/7";

const PINNED_NAME = "Node 26.15.0, Bun 1.4.5";
const NEXT_NAME = "Node 27.0.0-alpha.0.3.0, Bun 1.4.5";
const CHROMIUM_NAME = "Chromium 150";
const MEMORY_MILESTONE_NAME = "Memory timing on milestone 150";
const MEMORY_PLAYWRIGHT_NAME = "Memory timing on Playwright's Chromium";

const PLAN: Plan = {
  versions: [
    {
      name: PINNED_NAME,
      node: "26.15.0",
      bun: "1.4.5",
      allowNewerMajor: false,
      releaseCandidate: false,
    },
    {
      name: NEXT_NAME,
      node: "27.0.0-alpha.0.3.0",
      bun: "1.4.5",
      allowNewerMajor: true,
      releaseCandidate: false,
    },
  ],
  chromium: [{ name: CHROMIUM_NAME, milestone: 150 }],
  memoryTiming: [
    { name: MEMORY_MILESTONE_NAME, milestone: 150 },
    { name: MEMORY_PLAYWRIGHT_NAME, milestone: null },
  ],
  newMajors: [],
};

interface Job {
  readonly name: string;
  readonly conclusion: string;
  readonly url: string;
}

/** The finished job named `name`, at a URL of its own. */
function job(name: string, conclusion: string): Job {
  return { name, conclusion, url: `https://job.invalid/${encodeURIComponent(name)}` };
}

const ALL_PASSED = [
  job(PINNED_NAME, "success"),
  job(NEXT_NAME, "success"),
  job(CHROMIUM_NAME, "success"),
  job(MEMORY_MILESTONE_NAME, "success"),
  job(MEMORY_PLAYWRIGHT_NAME, "success"),
];

/** Every job passed, but for the one named `name`, which finished with `conclusion`. */
function jobsWith(name: string, conclusion: string): Job[] {
  return [...ALL_PASSED.filter((passed) => passed.name !== name), job(name, conclusion)];
}

const PINNED_JOB_URL = job(PINNED_NAME, "success").url;

interface Week {
  /** The plan, or `""` when listing the versions failed. */
  readonly plan?: Plan | "";
  /** The text given to `--plan` in place of `plan`, for a plan the list command never prints. */
  readonly planText?: string;
  readonly updateResult?: string;
  readonly jobs?: readonly Job[];
  /** The open issues. */
  readonly issues?: readonly object[];
}

/** Reports a week where everything passed and no issue is open, but for what `week` changes. */
function reportOn({
  plan = PLAN,
  planText,
  updateResult = "success",
  jobs = ALL_PASSED,
  issues = [],
}: Week = {}): Report {
  const dir = temporaryProject("supported-versions-", {
    "jobs.json": JSON.stringify(jobs),
    "issues.json": JSON.stringify(issues),
  });
  return reportResults({
    plan: planText ?? (plan === "" ? "" : JSON.stringify(plan)),
    updateResult,
    runUrl: RUN_URL,
    jobs: join(dir, "jobs.json"),
    issues: join(dir, "issues.json"),
  });
}

/** A week whose dependency update failed, so an issue is due. */
const FAILED_WEEK: Week = { updateResult: "failure" };

/** The title of the issue the script opens. */
function ownTitle(): string {
  const { issue } = reportOn(FAILED_WEEK);
  if (issue.action !== "open") throw new Error(`expected to open an issue, not ${issue.action}`);
  return issue.title;
}

/** The lines of `report`'s summary that name `version`. */
function linesNaming(version: string, report: Report): string[] {
  return report.summary.split("\n").filter((line) => line.includes(version));
}

describe("reportResults", () => {
  describe("when reporting a version", () => {
    it.each<{ when: string; jobs: readonly Job[]; result: string; url: string }>([
      {
        when: "its job succeeded",
        jobs: [job(NEXT_NAME, "failure"), job(PINNED_NAME, "success")],
        result: "passed",
        url: PINNED_JOB_URL,
      },
      {
        when: "its job was cancelled",
        jobs: [job(NEXT_NAME, "success"), job(PINNED_NAME, "cancelled")],
        result: "failed",
        url: PINNED_JOB_URL,
      },
      {
        when: "it has no job",
        jobs: [job(NEXT_NAME, "success")],
        result: "failed",
        url: RUN_URL,
      },
    ])("gives it one line saying it $result with its link when $when", ({ jobs, result, url }) => {
      const report = reportOn({ jobs });

      const lines = linesNaming(PINNED_NAME, report);
      expect(lines).toStrictEqual([expect.stringContaining(`](${url})`)]);
      expect(lines[0]?.match(/passed|failed/gu)).toStrictEqual([result]);
    });

    it.each([
      { when: "the next Node major failed", name: NEXT_NAME, conclusion: "failure", marked: true },
      { when: "the next Node major passed", name: NEXT_NAME, conclusion: "success", marked: false },
      {
        when: "a supported version failed",
        name: PINNED_NAME,
        conclusion: "failure",
        marked: false,
      },
    ])("marks its line as not blocking: $marked, when $when", ({ name, conclusion, marked }) => {
      const report = reportOn({ jobs: jobsWith(name, conclusion) });

      expect(linesNaming(name, report).map((line) => /\bblock/u.test(line))).toStrictEqual([
        marked,
      ]);
    });
  });

  describe("when a Chromium job failed", () => {
    it.each([
      { job: "a Chromium milestone", name: CHROMIUM_NAME },
      { job: "a memory timing check", name: MEMORY_PLAYWRIGHT_NAME },
    ])("gives $job one line with its job's link", ({ name }) => {
      const report = reportOn({ jobs: jobsWith(name, "failure") });

      expect(linesNaming(name, report)).toStrictEqual([
        expect.stringContaining(`](${job(name, "").url})`),
      ]);
    });
  });

  describe("when new majors were released", () => {
    it("names each in the summary", () => {
      const report = reportOn({ plan: { ...PLAN, newMajors: ["node 27.0.0", "bun 2.0.0"] } });

      expect(report.summary).toMatch(wordsInOrder("node 27.0.0", "bun 2.0.0"));
    });
  });

  describe("when the update was cancelled", () => {
    it("names the cancelled result in the summary", () => {
      const report = reportOn({ updateResult: "cancelled" });

      expect(report.summary).toContain("cancelled");
    });
  });

  describe("when the plan's Chromium jobs are not what the list command prints", () => {
    it.each([
      { when: "a milestone has none", plan: { ...PLAN, chromium: [{ name: CHROMIUM_NAME }] } },
      {
        when: "a memory timing check's milestone is text",
        plan: { ...PLAN, memoryTiming: [{ name: MEMORY_MILESTONE_NAME, milestone: "150" }] },
      },
    ])("throws when $when", ({ plan }) => {
      const planText = JSON.stringify(plan);

      expect(() => reportOn({ planText })).toThrow(Error);
    });
  });

  describe("when the versions could not be listed", () => {
    it("links the workflow run", () => {
      const report = reportOn({ plan: "", jobs: [] });

      expect(report.summary).toContain(`](${RUN_URL})`);
    });
  });

  describe("when an issue is due", () => {
    it.each<{ when: string; week: Week }>([
      { when: "the next Node major failed", week: { jobs: jobsWith(NEXT_NAME, "failure") } },
      { when: "a Chromium milestone failed", week: { jobs: jobsWith(CHROMIUM_NAME, "failure") } },
      {
        when: "a memory timing check failed",
        week: { jobs: jobsWith(MEMORY_MILESTONE_NAME, "failure") },
      },
      { when: "a new major exists", week: { plan: { ...PLAN, newMajors: ["bun 2.0.0"] } } },
      { when: "the versions could not be listed", week: { plan: "", jobs: [] } },
    ])("opens one when $when", ({ week }) => {
      const { issue } = reportOn(week);

      expect(issue).toStrictEqual({ action: "open", title: expect.stringMatching(/\w/u) });
    });
  });

  describe("when its own issue is open among others", () => {
    it.each<{ when: string; week: Week; action: string }>([
      { when: "updates it when an issue is due", week: FAILED_WEEK, action: "update" },
      { when: "closes it when no issue is due", week: {}, action: "close" },
    ])("$when", ({ week, action }) => {
      const issues = [
        { number: 11, title: "banana" },
        { number: 12, title: ownTitle() },
      ];

      const { issue } = reportOn({ ...week, issues });

      expect(issue).toStrictEqual({ action, number: 12 });
    });
  });

  describe("when no issue is due and its own is not open", () => {
    it.each([
      {
        when: "an issue's title only starts with its own",
        openIssues: () => [{ number: 11, title: `${ownTitle()} banana` }],
      },
      {
        when: "a pull request has its title",
        openIssues: () => [{ number: 11, title: ownTitle(), pull_request: { url: RUN_URL } }],
      },
    ])("does nothing when $when", ({ openIssues }) => {
      const { issue } = reportOn({ issues: openIssues() });

      expect(issue).toStrictEqual({ action: "none" });
    });
  });
});

describe("runScript", () => {
  describe("when its arguments are not valid", () => {
    it.each([
      { given: "an unknown command", args: ["banana"], named: "banana" },
      { given: "an argument after list", args: ["list", "kiwi"], named: "kiwi" },
      { given: "a missing flag", args: ["report", "--plan", ""], named: "--update-result" },
    ])("names it in the error's first line, given $given", async ({ args, named }) => {
      const errors: string[] = [];

      await runScript(args, {
        line: () => undefined,
        error: (text) => errors.push(text),
      });

      // The usage after the first line names every flag.
      expect(errors.join("\n").split("\n")[0]).toContain(named);
    });
  });
});
