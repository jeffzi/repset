import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { stringify } from "smol-toml";
import { describe, expect, it } from "vitest";

import { listVersions, reportResults, runScript } from "../../scripts/supported-versions.js";
import type { Plan, Report, RunCommand } from "../../scripts/supported-versions.js";
import type { ProcessRuntime } from "../../src/measure/runtime.js";
import { SUPPORTED_VERSIONS } from "../../src/supported-versions.js";
import { errorOf } from "../error-of.js";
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

/** The Chromium milestones the project's `src/chromium-versions.json` lists. */
const LISTED_MILESTONES = [150, 151];

/** A project root whose `mise.lock` pins `tools`, listing {@link LISTED_MILESTONES}. */
function rootPinning(tools: Readonly<Record<string, string>>): string {
  const locked = Object.entries(tools).map(([tool, version]) => [tool, [{ version }]]);
  const listed = LISTED_MILESTONES.map((milestone) => ({
    milestone,
    build: `${String(milestone)}.0.9000.1`,
    platforms: ["linux64"],
  }));
  return temporaryProject("supported-versions-", {
    "mise.lock": stringify({ tools: Object.fromEntries(locked) }),
    "src/chromium-versions.json": JSON.stringify(listed),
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

describe("listVersions", () => {
  it("lists the oldest supported versions, then the ones mise.lock pins", () => {
    const { versions, newMajors } = listVersions(rootPinning(PINNED), miseListing());

    expect({ versions, newMajors }).toStrictEqual({
      versions: [
        {
          name: expect.stringMatching(wordsInOrder(OLDEST_NODE, OLDEST_BUN)),
          node: OLDEST_NODE,
          bun: OLDEST_BUN,
          allowNewerMajor: false,
        },
        {
          name: expect.stringMatching(wordsInOrder(PINNED.node, PINNED.bun)),
          ...PINNED,
          allowNewerMajor: false,
        },
      ],
      newMajors: [],
    });
  });

  it("lists each Chromium milestone the project lists, named by its milestone", () => {
    const { chromium } = listVersions(rootPinning(PINNED), miseListing());

    expect(chromium).toStrictEqual(
      LISTED_MILESTONES.map((milestone) => ({
        name: expect.stringMatching(wordsInOrder(milestone)),
        milestone,
      })),
    );
  });

  it("lists the memory timing check on the oldest listed milestone, then on Playwright's build", () => {
    const root = rootPinning(PINNED);
    writeFileSync(
      join(root, "src/chromium-versions.json"),
      JSON.stringify([151, 150].map((milestone) => ({ milestone }))),
    );

    const { memoryTiming } = listVersions(root, miseListing());

    expect(memoryTiming).toStrictEqual([
      { name: expect.stringMatching(wordsInOrder(150)), milestone: 150 },
      { name: expect.any(String), milestone: null },
    ]);
  });

  it("names every job it lists differently", () => {
    const { versions, chromium, memoryTiming } = listVersions(rootPinning(PINNED), miseListing());

    const names = [...versions, ...chromium, ...memoryTiming].map(({ name }) => name);

    expect(new Set(names).size).toBe(names.length);
  });

  describe("when the next Node major has prereleases", () => {
    it("adds its newest prerelease with the pinned Bun, allowed as a newer major", () => {
      const next = NODE_MAJOR + 1;
      const run = miseListing({
        node: [
          ...SUPPORTED_ONLY.node,
          `${next}.0.0-alpha.0.9.0`,
          `${next}.0.0-alpha.0.10.0`,
          `${next}.0.0`,
          `${next + 1}.0.0-alpha.0.1.0`,
        ],
      });

      const { versions } = listVersions(rootPinning(PINNED), run);

      expect(versions.slice(2)).toStrictEqual([
        {
          name: expect.stringMatching(wordsInOrder(`${next}.0.0-alpha.0.10.0`, PINNED.bun)),
          node: `${next}.0.0-alpha.0.10.0`,
          bun: PINNED.bun,
          allowNewerMajor: true,
        },
      ]);
    });
  });

  describe("when a runtime has majors above the supported one", () => {
    it("names the newest stable release of each", () => {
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

      const { newMajors } = listVersions(rootPinning(PINNED), run);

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
    ])("throws naming the command when $when", ({ runtime, status, stdout }) => {
      const listing = miseListing();
      const run: RunCommand = (subject, command, args, options) =>
        args.includes(runtime) ? { status, stdout } : listing(subject, command, args, options);
      const root = rootPinning(PINNED);

      const error = errorOf(() => listVersions(root, run));

      expect(error.message).toContain(`mise ls-remote ${runtime}`);
    });
  });

  describe("when the Chromium list holds no milestones", () => {
    it.each([
      { when: "it is empty", listed: [] },
      { when: "an entry's milestone is not a whole number", listed: [{ milestone: "150" }] },
    ])("throws naming the list when $when", ({ listed }) => {
      const root = rootPinning(PINNED);
      writeFileSync(join(root, "src/chromium-versions.json"), JSON.stringify(listed));

      const error = errorOf(() => listVersions(root, miseListing()));

      expect(error.message).toContain("src/chromium-versions.json");
    });
  });

  describe("when mise.lock pins no version of a runtime", () => {
    it("throws naming the lock and the runtime", () => {
      const root = rootPinning({ node: PINNED.node });

      const error = errorOf(() => listVersions(root, miseListing()));

      expect(error.message).toMatch(wordsInOrder("mise.lock", "bun"));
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
    { name: PINNED_NAME, node: "26.15.0", bun: "1.4.5", allowNewerMajor: false },
    { name: NEXT_NAME, node: "27.0.0-alpha.0.3.0", bun: "1.4.5", allowNewerMajor: true },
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

const PINNED_JOB_URL = job(PINNED_NAME, "success").url;

interface Week {
  /** The plan, or `""` when listing the versions failed. */
  readonly plan?: Plan | "";
  readonly updateResult?: string;
  readonly jobs?: readonly Job[];
  /** The open issues. */
  readonly issues?: readonly object[];
}

/** Reports a week where everything passed and no issue is open, but for what `week` changes. */
function reportOn({
  plan = PLAN,
  updateResult = "success",
  jobs = ALL_PASSED,
  issues = [],
}: Week = {}): Report {
  const dir = temporaryProject("supported-versions-", {
    "jobs.json": JSON.stringify(jobs),
    "issues.json": JSON.stringify(issues),
  });
  return reportResults({
    plan: plan === "" ? "" : JSON.stringify(plan),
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
      const others = ALL_PASSED.filter((passed) => passed.name !== name);

      const report = reportOn({ jobs: [...others, job(name, conclusion)] });

      expect(linesNaming(name, report).map((line) => /\bblock/u.test(line))).toStrictEqual([
        marked,
      ]);
    });
  });

  describe("when a Chromium milestone's job failed", () => {
    it("gives it one line saying it failed with its job's link", () => {
      const others = ALL_PASSED.filter((passed) => passed.name !== CHROMIUM_NAME);

      const report = reportOn({ jobs: [...others, job(CHROMIUM_NAME, "failure")] });

      const lines = linesNaming(CHROMIUM_NAME, report);
      expect(lines).toStrictEqual([expect.stringContaining(`](${job(CHROMIUM_NAME, "").url})`)]);
      expect(lines[0]?.match(/passed|failed/gu)).toStrictEqual(["failed"]);
      expect(lines[0]).not.toMatch(/\bblock/u);
    });
  });

  describe("when a memory timing check's job failed", () => {
    it("gives it one line saying it failed with its job's link", () => {
      const others = ALL_PASSED.filter((passed) => passed.name !== MEMORY_PLAYWRIGHT_NAME);

      const report = reportOn({ jobs: [...others, job(MEMORY_PLAYWRIGHT_NAME, "failure")] });

      const lines = linesNaming(MEMORY_PLAYWRIGHT_NAME, report);
      expect(lines).toStrictEqual([
        expect.stringContaining(`](${job(MEMORY_PLAYWRIGHT_NAME, "").url})`),
      ]);
      expect(lines[0]?.match(/passed|failed/gu)).toStrictEqual(["failed"]);
    });
  });

  it("names each new major in the summary", () => {
    const report = reportOn({ plan: { ...PLAN, newMajors: ["node 27.0.0", "bun 2.0.0"] } });

    expect(report.summary).toMatch(wordsInOrder("node 27.0.0", "bun 2.0.0"));
  });

  it("names a cancelled update result in the summary", () => {
    const report = reportOn({ updateResult: "cancelled" });

    expect(report.summary).toContain("cancelled");
  });

  describe("when the plan's Chromium jobs are not what the list command prints", () => {
    it.each([
      { when: "a milestone has none", plan: { ...PLAN, chromium: [{ name: CHROMIUM_NAME }] } },
      {
        when: "a memory timing check's milestone is text",
        plan: { ...PLAN, memoryTiming: [{ name: MEMORY_MILESTONE_NAME, milestone: "150" }] },
      },
    ])("throws naming --plan when $when", ({ plan }) => {
      const error = errorOf(() => reportOn({ plan: plan as unknown as Plan }));

      expect(error.message).toContain("--plan");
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
      {
        when: "the next Node major failed",
        week: { jobs: [job(PINNED_NAME, "success"), job(NEXT_NAME, "failure")] },
      },
      {
        when: "a Chromium milestone failed",
        week: {
          jobs: [
            job(PINNED_NAME, "success"),
            job(NEXT_NAME, "success"),
            job(CHROMIUM_NAME, "failure"),
          ],
        },
      },
      {
        when: "a memory timing check failed",
        week: {
          jobs: [
            ...ALL_PASSED.filter((passed) => passed.name !== MEMORY_MILESTONE_NAME),
            job(MEMORY_MILESTONE_NAME, "failure"),
          ],
        },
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
    ])("names it in the error's first line, given $given", ({ args, named }) => {
      const errors: string[] = [];

      runScript(args, {
        line: () => undefined,
        error: (text) => errors.push(text),
      });

      // The usage after the first line names every flag.
      expect(errors.join("\n").split("\n")[0]).toContain(named);
    });
  });
});
