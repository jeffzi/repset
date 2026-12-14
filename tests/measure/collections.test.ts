import { describe, expect, it, vi } from "vitest";

import { observeCollections } from "../../src/measure/collections.js";

interface Collection {
  readonly kind: number;
  readonly startTime: number;
  readonly duration: number;
}

/** The timing window every test reads, in milliseconds since the time origin. */
const WINDOW = { startMs: 100, endMs: 200 } as const;

/** A `gc` performance entry of `kind`, with only the members `observeCollections` reads. */
function gcEntry({ kind, startTime, duration }: Collection): object {
  return { startTime, duration, detail: { kind } };
}

/**
 * Stubs `PerformanceObserver` with one that supports `gc` entries and delivers its entries in a
 * microtask once observing starts.
 *
 * @param collections - The collections the stub delivers together, one `gc` entry each.
 * @param queued - The collections the stub never delivers: the first `takeRecords` call takes them.
 */
function deliversCollections(
  collections: readonly Collection[],
  queued: readonly Collection[] = [],
): void {
  const entries = collections.map(gcEntry);
  const list = { getEntries: () => entries };
  class DeliveringObserver {
    static readonly supportedEntryTypes: readonly string[] = ["gc"];
    readonly #callback: (delivered: typeof list) => void;
    #queue = queued.map(gcEntry);

    constructor(callback: (delivered: typeof list) => void) {
      this.#callback = callback;
    }

    observe(): void {
      queueMicrotask(() => {
        this.#callback(list);
      });
    }

    disconnect(): void {
      // Nothing to stop: the entries were delivered once.
    }

    takeRecords(): readonly object[] {
      const taken = this.#queue;
      this.#queue = [];
      return taken;
    }
  }
  vi.stubGlobal("PerformanceObserver", DeliveringObserver);
}

/** `count` minor collections that start inside {@link WINDOW}. */
function minorCollections(count: number): readonly Collection[] {
  return Array.from({ length: count }, () => ({
    kind: 1,
    startTime: WINDOW.startMs,
    duration: 0.5,
  }));
}

/** The collections the stubbed observer reports for {@link WINDOW}. */
async function collectionsInWindow(): Promise<unknown> {
  const observer = observeCollections();
  if (observer === undefined) throw new Error("no observer started");
  const gc = await observer.during(WINDOW);
  observer.disconnect();
  return gc;
}

describe("observeCollections", () => {
  describe("when collections start inside the timing window", () => {
    it("summarizes kinds 1 and 2 as minor collections, kind 4 as major", async () => {
      deliversCollections([
        { kind: 1, startTime: 110, duration: 0.5 },
        { kind: 4, startTime: 120, duration: 2 },
        { kind: 2, startTime: 130, duration: 0.25 },
      ]);

      const gc = await collectionsInWindow();

      expect(gc).toStrictEqual({
        collectionCount: 3,
        durationMs: 2.75,
        maxDurationMs: 2,
        nodeMinorCollectionCount: 2,
        nodeMajorCollectionCount: 1,
      });
    });

    it("counts incremental-marking and weak-callback entries in none of the five", async () => {
      deliversCollections([
        { kind: 8, startTime: 110, duration: 3 },
        { kind: 16, startTime: 120, duration: 4 },
        { kind: 1, startTime: 130, duration: 0.5 },
      ]);

      const gc = await collectionsInWindow();

      expect(gc).toStrictEqual({
        collectionCount: 1,
        durationMs: 0.5,
        maxDurationMs: 0.5,
        nodeMinorCollectionCount: 1,
        nodeMajorCollectionCount: 0,
      });
    });
  });

  describe("when a run sees 200,000 collections at once", () => {
    it.each([
      { arrival: "in one delivery", delivered: 200_000, queued: 1 },
      { arrival: "still queued when the window is read", delivered: 1, queued: 200_000 },
    ])("keeps every collection $arrival", async ({ delivered, queued }) => {
      deliversCollections(minorCollections(delivered), minorCollections(queued));

      const gc = await collectionsInWindow();

      expect(gc).toHaveProperty("collectionCount", 200_001);
    });
  });

  describe("when no counted collection starts inside the timing window", () => {
    it("reports zero in all five fields", async () => {
      deliversCollections([]);

      const gc = await collectionsInWindow();

      expect(gc).toStrictEqual({
        collectionCount: 0,
        durationMs: 0,
        maxDurationMs: 0,
        nodeMinorCollectionCount: 0,
        nodeMajorCollectionCount: 0,
      });
    });
  });

  describe("when collections start at the timing window's start", () => {
    it("counts the one starting at startMs, not the one just before it", async () => {
      deliversCollections([
        { kind: 1, startTime: WINDOW.startMs - 1, duration: 4 },
        { kind: 1, startTime: WINDOW.startMs, duration: 0.5 },
      ]);

      const gc = await collectionsInWindow();

      expect(gc).toHaveProperty("collectionCount", 1);
    });
  });

  describe("when a collection starts at the timing window's end", () => {
    it("leaves it out", async () => {
      deliversCollections([{ kind: 1, startTime: WINDOW.endMs, duration: 8 }]);

      const gc = await collectionsInWindow();

      expect(gc).toHaveProperty("collectionCount", 0);
    });
  });

  describe("when the runtime delivers no gc entries", () => {
    it.each([
      {
        runtime: "an observer without the gc entry type",
        observer: { supportedEntryTypes: [] },
      },
      { runtime: "no PerformanceObserver", observer: undefined },
    ])("starts no observer on $runtime", ({ observer }) => {
      vi.stubGlobal("PerformanceObserver", observer);

      const started = observeCollections();

      expect(started).toBeUndefined();
    });
  });
});
