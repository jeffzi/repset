import { setImmediate } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import type { MeasureRequest } from "../src/child-protocol.js";
import type { Outcome } from "../src/children.js";
import { type OnceInput, type StartHandlers, startEach } from "../src/schedule.js";
import {
  APPLE,
  BANANA,
  type CaseToList,
  checkStarter,
  contender,
  failsLoopInRepetitionTwo,
  measuredOutcome,
  measuringStarter,
  returnedOutcome,
  startsNoCheck,
  TIME_ONLY,
} from "./fake-children.js";
import { HERE, JOIN, LOOP, PLUS, SEED } from "./run-here.js";

/** One child `startEach` started: its runtime, case id, repetition and order in it. */
interface Started {
  readonly runtime: string;
  readonly id: string;
  readonly repetition: number | null;
  readonly order: number | null;
}

/** What `startEach` reported while starting the children of `cases`. */
interface Schedule {
  /** The children it planned once the selection passed, checks and repetitions included. */
  readonly total: number;
  /** The number of contests that formed. */
  readonly contests: number;
  readonly started: Started[];
  readonly dropped: number[];
}

/**
 * What a test changes about a schedule: the caller's options, the seed, each child's answer, and
 * the runtimes that start children.
 */
interface Plan {
  readonly input?: Partial<OnceInput>;
  readonly seed?: number;
  readonly answer?: (request: MeasureRequest) => Outcome;
  readonly startsOn?: StartHandlers<"measure">["startsOn"];
}

/** Starts the children of `cases`, all listed in one file, seeded with {@link SEED} unless `plan` says. */
async function schedule(
  cases: readonly CaseToList[],
  { input = {}, seed = SEED, answer = () => measuredOutcome(4656), startsOn }: Plan = {},
): Promise<Schedule> {
  let total = 0;
  let contests = 0;
  const started: Started[] = [];
  const dropped: number[] = [];
  await startEach<MeasureRequest>(
    {
      ...HERE,
      startChild: measuringStarter([...cases], answer),
      ...input,
    },
    (_options, selected) => ({
      mode: "measure",
      file: selected.path,
      id: selected.id,
      minTime: 0,
      minSamples: 1,
      ...TIME_ONLY,
    }),
    {
      startsOn,
      passed: (_options, planned, formed) => {
        total = planned;
        contests = formed.length;
      },
      finished: ({ runtime, selected, repetition, orderInRepetition }) => {
        started.push({
          runtime: runtime.runtime,
          id: selected.id,
          repetition,
          order: orderInRepetition,
        });
      },
      dropped: (count) => {
        dropped.push(count);
      },
    },
    seed,
  );
  return { total, contests, started, dropped };
}

/** The ids of `started`, in start order. */
function idsOf(started: readonly Started[]): string[] {
  return started.map((child) => child.id);
}

/** How many children of case `id` `started` holds. */
function startsOf(started: readonly Started[], id: string): number {
  return started.filter((child) => child.id === id).length;
}

/** `items` cut into consecutive slices of `size`. */
function chunks<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );
}

describe("startEach", () => {
  describe("when a contest forms", () => {
    it("plans every repetition of each contest and one check per contender among the children of every runtime", async () => {
      const { total } = await schedule([APPLE, JOIN, LOOP], {
        input: { runtimes: ["node", "bun"] },
      });

      expect(total).toBe(34);
    });

    it("runs all of a contest's repetitions at its first contender's place, one child per contender back to back, on each runtime", async () => {
      const { started } = await schedule([APPLE, JOIN, BANANA, LOOP], {
        input: { runtimes: ["bun", "node"], contestRepetitionCount: 2 },
      });

      const ids = idsOf(started);
      const onRuntime = (offset: number): unknown[] => {
        const run = ids.slice(offset, offset + 6);
        return [run[0], run.slice(1, 3).toSorted(), run.slice(3, 5).toSorted(), run[5]];
      };
      const contest = ["concat/join", "concat/loop"];
      expect([onRuntime(0), onRuntime(6)]).toStrictEqual([
        ["apple", contest, contest, "banana"],
        ["apple", contest, contest, "banana"],
      ]);
    });

    describe("when contestRepetitionCount is not given", () => {
      it("runs 12 repetitions for 8 contenders", async () => {
        const cases = Array.from({ length: 8 }, (_, index) => contender(`c${String(index)}`));

        const { started } = await schedule(cases);

        expect(cases.map(({ id }) => startsOf(started, id))).toStrictEqual(
          Array<number>(8).fill(12),
        );
      });
    });
  });

  describe("when a runtime starts no children", () => {
    it("plans only the children of the runtimes startsOn accepts", async () => {
      const { total } = await schedule([APPLE, JOIN, LOOP], {
        input: { runtimes: ["node", "bun"], measure: ["memory"] },
        startsOn: (_options, runtime) => runtime === "node",
      });

      expect(total).toBe(3);
    });
  });

  describe("when one contender of a benchmark is selected", () => {
    /** Schedules apple and the join contender alone. */
    const scheduleJoinAlone = async () =>
      schedule([APPLE, JOIN, LOOP], { input: { filter: "apple|join" } });

    it("runs it once as a plain case with no repetition", async () => {
      const { started } = await scheduleJoinAlone();

      expect(started).toStrictEqual([
        { runtime: "node", id: "apple", repetition: null, order: null },
        { runtime: "node", id: "concat/join", repetition: null, order: null },
      ]);
    });

    it("forms no contest", async () => {
      const { contests } = await scheduleJoinAlone();

      expect(contests).toBe(0);
    });
  });

  describe("when the results of contests are checked", () => {
    it("ends one check process per contender on each runtime before the first child starts", async () => {
      const events: string[] = [];
      const logsChecks = checkStarter(async ({ id }, { runtime }) => {
        events.push(`check ${id} on ${runtime}`);
        await setImmediate();
        events.push("ended");
        return returnedOutcome(1);
      });

      await schedule([APPLE, JOIN, LOOP], {
        input: {
          runtimes: ["node", "bun"],
          contestRepetitionCount: 1,
          startReturnedValue: logsChecks,
        },
        answer: () => {
          events.push("child");
          return measuredOutcome(4656);
        },
      });

      expect(events).toStrictEqual([
        "check concat/join on node",
        "ended",
        "check concat/loop on node",
        "ended",
        "check concat/join on bun",
        "ended",
        "check concat/loop on bun",
        "ended",
        ...Array<string>(6).fill("child"),
      ]);
    });

    it.each<{ why: string; cases: CaseToList[]; plan: Plan }>([
      { why: "a plain case", cases: [APPLE, BANANA], plan: {} },
      {
        why: "a contender selected alone",
        cases: [JOIN, LOOP],
        plan: { input: { filter: "join" } },
      },
      {
        why: "a run that measures no time",
        cases: [JOIN, LOOP],
        plan: { input: { measure: ["memory", "retained"] } },
      },
      {
        why: "a runtime that starts no children",
        cases: [JOIN, LOOP],
        plan: { startsOn: () => false },
      },
    ])("starts no check process for $why", async ({ cases, plan }) => {
      const { total, started } = await schedule(cases, {
        ...plan,
        input: { ...plan.input, startReturnedValue: startsNoCheck },
      });

      expect(total).toBe(started.length);
    });
  });

  describe("when the repetition orders are drawn", () => {
    it("repeats the orders for the same seed", async () => {
      const first = await schedule([JOIN, LOOP, PLUS]);

      const second = await schedule([JOIN, LOOP, PLUS]);

      expect(idsOf(second.started)).toStrictEqual(idsOf(first.started));
    });

    it("draws the orders uniformly from the permutations of the contenders", async () => {
      const ids: string[] = [];

      for (let seed = 1; seed <= 1000; seed += 1) {
        const seeded = await schedule([JOIN, LOOP, PLUS], {
          input: { contestRepetitionCount: 6 },
          seed,
        });
        ids.push(...idsOf(seeded.started));
      }

      const counts = Object.values(Object.groupBy(chunks(ids, 3), (order) => order.join(" ")));
      expect(counts.map((orders) => Math.abs((orders?.length ?? 0) - 1000) < 150)).toStrictEqual(
        Array<boolean>(6).fill(true),
      );
    });
  });

  describe("when a contender's child fails", () => {
    /** Schedules `concat` over 4 repetitions with `concat/loop` failing in repetition 2. */
    async function loopFailingInRepetitionTwo(): Promise<Schedule> {
      return schedule([JOIN, LOOP, PLUS], {
        input: { contestRepetitionCount: 4 },
        answer: failsLoopInRepetitionTwo(),
      });
    }

    it("runs it in no later repetition while the rest run every repetition", async () => {
      const { started } = await loopFailingInRepetitionTwo();

      expect({
        join: startsOf(started, "concat/join"),
        loop: startsOf(started, "concat/loop"),
        plus: startsOf(started, "concat/plus"),
      }).toStrictEqual({ join: 4, loop: 2, plus: 4 });
    });

    it("reports its repetitions still to come as dropped, once, so planned minus dropped is the checks and children started", async () => {
      const { total, dropped, started } = await loopFailingInRepetitionTwo();

      const checks = 3;
      const left = total - dropped.reduce((sum, count) => sum + count, 0);
      expect({ dropped, left }).toStrictEqual({ dropped: [2], left: checks + started.length });
    });

    it("hands its failure to no onDebugFailure while debug is off", async () => {
      const failures: unknown[] = [];

      await schedule([JOIN, LOOP, PLUS], {
        input: {
          contestRepetitionCount: 4,
          debug: false,
          onDebugFailure: (outcome) => failures.push(outcome),
        },
        answer: failsLoopInRepetitionTwo(),
      });

      expect(failures).toStrictEqual([]);
    });
  });
});
