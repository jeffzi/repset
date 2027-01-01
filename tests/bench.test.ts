import { beforeEach, describe, expect, it, vi } from "vitest";

import { bench, registeredCases } from "../src/bench.js";
import { errorOf } from "./error-of.js";
import { REGISTRY, resetRegistry } from "./registry.js";

/** Returns the ids of the registered cases, in registration order. */
function registeredIds(): string[] {
  return registeredCases().map((registered) => registered.id);
}

/** Calls `bench` with arguments its signature rejects at compile time. */
function benchUnchecked(name: unknown, benchmark: unknown): void {
  Reflect.apply(bench, undefined, [name, benchmark]);
}

/** Makes a bad `bench` call and returns what it threw. */
function rejectionOf(name: unknown, benchmark: unknown): Error {
  return errorOf(() => {
    benchUnchecked(name, benchmark);
  });
}

/** Asserts `error` is a TypeError whose message holds every fragment. */
function expectTypeErrorHolding(error: unknown, fragments: string[]): void {
  expect(error).toBeInstanceOf(TypeError);
  for (const fragment of fragments) {
    expect(String(error)).toContain(fragment);
  }
}

/** A plain synchronous benchmark function. */
const sync = (): number => 1;

/** An async benchmark function, which `bench` rejects. */
async function asyncFunction(): Promise<number> {
  return 1;
}

/**
 * An async generator function, which `bench` rejects.
 *
 * @yields 1, once.
 */
async function* asyncGenerator(): AsyncGenerator<number> {
  yield 1;
}

/**
 * A generator function, which `bench` accepts as `setup` only.
 *
 * @yields 1, once.
 */
function* generator(): Generator<number> {
  yield 1;
}

beforeEach(() => {
  resetRegistry();
});

describe("bench", () => {
  describe("when given a bare function", () => {
    it("registers a shared-state case of that function with no teardown", () => {
      const fn = (): number => 1;

      bench("sort", fn);

      expect(registeredCases()).toStrictEqual([
        {
          id: "sort",
          name: "sort",
          contender: null,
          case: { kind: "sharedState", setup: expect.any(Function), fn },
        },
      ]);
    });
  });

  describe("when given a benchmark object", () => {
    it("registers its own setup, fn and teardown", () => {
      const setup = (): number[] => [3, 1, 2];
      const fn = (values: number[]): number[] => values.toSorted((left, right) => left - right);
      const teardown = (values: number[]): void => {
        values.length = 0;
      };

      bench("sort", { setup, fn, teardown });

      expect(registeredCases()).toStrictEqual([
        {
          id: "sort",
          name: "sort",
          contender: null,
          case: { kind: "sharedState", setup, fn, teardown },
        },
      ]);
    });

    it.each([
      { setupPerCall: true, kind: "perCall" },
      { setupPerCall: false, kind: "sharedState" },
    ])("registers the lifecycle $kind for setupPerCall $setupPerCall", ({ setupPerCall, kind }) => {
      bench("sort", { fn: () => 1, setupPerCall });

      expect(registeredCases()[0]?.case.kind).toBe(kind);
    });

    it("registers the default setup when it has no setup", () => {
      bench("bare", () => 1);

      bench("object", { fn: () => 1 });

      const [bare, object] = registeredCases();
      expect([bare?.id, object?.id]).toStrictEqual(["bare", "object"]);
      expect(object?.case.setup()).toBe(bare?.case.setup());
    });

    it("registers what their absence registers for fields set to undefined", () => {
      const fn = (): number => 1;
      bench("absent", { fn });

      bench("undefined", { setup: undefined, fn, teardown: undefined, setupPerCall: undefined });

      const [absent, given] = registeredCases();
      expect(given?.case).toStrictEqual(absent?.case);
    });
  });

  describe("when given a benchmark object whose fn is a record of contenders", () => {
    it("registers one case per contender in key order, sharing setup and teardown", () => {
      const setup = (): number[] => [3, 1, 2];
      const quick = (values: number[]): number => values.length;
      const merge = (values: number[]): number => values.length + 1;
      const teardown = (values: number[]): void => {
        values.length = 0;
      };

      bench("sort", { setup, fn: { quick, merge }, teardown });

      expect(registeredCases()).toStrictEqual([
        {
          id: "sort/quick",
          name: "sort",
          contender: "quick",
          case: { kind: "sharedState", setup, fn: quick, teardown },
        },
        {
          id: "sort/merge",
          name: "sort",
          contender: "merge",
          case: { kind: "sharedState", setup, fn: merge, teardown },
        },
      ]);
    });
  });

  describe("when given a record of contenders that breaks a contender rule", () => {
    it.each([
      { contenders: { quick: sync }, why: "a single contender", fragments: ["sort"] },
      {
        contenders: { quick: sync, "merge/fast": sync },
        why: "a key holding a /",
        fragments: ["sort", JSON.stringify("merge/fast")],
      },
    ])("throws a TypeError for $why", ({ contenders, fragments }) => {
      const error = rejectionOf("sort", { fn: contenders });

      expectTypeErrorHolding(error, fragments);
    });

    it("registers none of its contenders", () => {
      errorOf(() => {
        benchUnchecked("sort", { fn: { quick: sync, merge: 42 } });
      });

      expect(registeredCases()).toStrictEqual([]);
    });
  });

  describe("when given a name that is not a string", () => {
    it("throws a TypeError holding the value", () => {
      const error = rejectionOf(42, sync);

      expectTypeErrorHolding(error, ["42"]);
    });
  });

  describe("when given a name that breaks the name rule", () => {
    it.each([
      { name: "sort//fast", why: "a doubled /" },
      { name: "sort/café", why: "a letter outside ASCII" },
    ])("throws a TypeError holding the quoted name when it has $why", ({ name }) => {
      const error = rejectionOf(name, sync);

      expectTypeErrorHolding(error, [JSON.stringify(name)]);
    });
  });

  describe("when given a name of several segments that keeps the name rule", () => {
    it("registers the case under that name", () => {
      bench("sort/in-place_v1.2", sync);

      expect(registeredIds()).toStrictEqual(["sort/in-place_v1.2"]);
    });
  });

  describe("when given a second argument that is not a function or an object", () => {
    it("throws a TypeError naming the value", () => {
      const error = rejectionOf("sort", 42);

      expectTypeErrorHolding(error, ["sort", "42"]);
    });
  });

  describe("when given a benchmark object with a field repset does not know", () => {
    it("throws a TypeError holding the field, even one every object inherits", () => {
      const error = rejectionOf("sort", { fn: sync, toString: 1 });

      expectTypeErrorHolding(error, ["sort", "toString"]);
    });
  });

  describe("when given a benchmark object with a field of the wrong type", () => {
    it.each([
      { benchmark: { setup: sync }, why: "fn missing", field: "fn" },
      { benchmark: { fn: sync, setup: null }, why: "setup null", field: "setup" },
      {
        benchmark: { fn: sync, setupPerCall: null },
        why: "setupPerCall null",
        field: "setupPerCall",
      },
    ])("throws a TypeError holding the field for $why", ({ benchmark, field }) => {
      const error = rejectionOf("sort", benchmark);

      expectTypeErrorHolding(error, ["sort", field]);
    });
  });

  describe("when given an async function", () => {
    it("throws a TypeError holding the name", () => {
      const error = rejectionOf("sort", asyncFunction);

      expectTypeErrorHolding(error, ["sort"]);
    });
  });

  describe("when given an async generator function", () => {
    it.each([
      { slot: "setup", benchmarkOf: (given: unknown) => ({ fn: sync, setup: given }) },
      { slot: "fn", benchmarkOf: (given: unknown) => ({ fn: given }) },
      { slot: "teardown", benchmarkOf: (given: unknown) => ({ fn: sync, teardown: given }) },
    ])("throws an async function's TypeError, naming its own kind, as $slot", ({ benchmarkOf }) => {
      const error = rejectionOf("sort", benchmarkOf(asyncGenerator));

      const { message } = rejectionOf("sort", benchmarkOf(asyncFunction));
      expectTypeErrorHolding(error, [
        message.replace("async function", "async generator function"),
      ]);
    });
  });

  describe("when given a generator function whose body would never run", () => {
    it.each([
      {
        benchmark: generator,
        why: "a bare generator",
        fragments: ["sort"],
      },
      { benchmark: { fn: generator }, why: "a generator fn", fragments: ["sort", "fn"] },
      {
        benchmark: { fn: { quick: sync, merge: generator } },
        why: "a generator contender",
        fragments: ["sort", "merge"],
      },
      {
        benchmark: { fn: sync, teardown: generator },
        why: "a generator teardown",
        fragments: ["sort", "teardown"],
      },
    ])("throws a TypeError naming what never runs for $why", ({ benchmark, fragments }) => {
      const error = rejectionOf("sort", benchmark);

      expectTypeErrorHolding(error, fragments);
    });
  });

  describe("when given a generator function as setup", () => {
    it("registers it as the setup", () => {
      bench("sort", { setup: generator, fn: sync });

      expect(registeredCases()[0]?.case.setup).toBe(generator);
    });
  });

  describe("when given a name already registered", () => {
    it("throws a TypeError holding the quoted name, even for a contest of other contenders", () => {
      bench("sort", { fn: { quick: sync, merge: sync } });

      const error = rejectionOf("sort", { fn: { heap: sync, radix: sync } });

      expectTypeErrorHolding(error, [JSON.stringify("sort")]);
    });

    it("keeps only the cases registered first", () => {
      bench("sort", { fn: { quick: sync, merge: sync } });

      errorOf(() => {
        bench("sort", { fn: { heap: sync, radix: sync } });
      });

      expect(registeredIds()).toStrictEqual(["sort/quick", "sort/merge"]);
    });
  });
});

describe("registeredCases", () => {
  describe("when two copies of the module are loaded", () => {
    it("returns a case registered through the other copy", async () => {
      vi.resetModules();
      const writer = await import("../src/bench.js");
      vi.resetModules();
      const reader = await import("../src/bench.js");
      expect(reader.registeredCases).not.toBe(writer.registeredCases);
      const fn = (): number => 1;

      writer.bench("sort", fn);

      expect(reader.registeredCases().map((registered) => registered.case.fn)).toStrictEqual([fn]);
    });
  });

  describe("when the registry slot holds a value that is not an object", () => {
    beforeEach(() => {
      Reflect.set(globalThis, REGISTRY, "banana");
    });

    it("throws a TypeError naming the value found", () => {
      const error = errorOf(registeredCases);

      expectTypeErrorHolding(error, ["banana"]);
    });
  });

  describe("when the registry slot holds a format this copy does not know", () => {
    const slot = { format: 99 };

    beforeEach(() => {
      Reflect.set(globalThis, REGISTRY, slot);
    });

    it("throws a TypeError naming the format found", () => {
      const error = errorOf(registeredCases);

      expectTypeErrorHolding(error, ["99"]);
    });
  });
});
