import { describe, expect, it } from "vitest";

import {
  BODIES,
  type PassBody,
  READING_BODIES,
} from "../../scripts/design/memory/memory-pass-bodies.js";

/** The sum of the 4096 numbers 0 to 4095 the `zero`, `object` and `per-call` bodies sum. */
const VALUES_SUM = (4095 * 4096) / 2;

/** The body named `name` of `bodies`. */
function bodyNamed(bodies: readonly PassBody[], name: string): PassBody {
  const found = bodies.find((body) => body.name === name);
  if (found === undefined) throw new Error(`no body ${name}`);
  return found;
}

/** What one call of `body` returns, after its setup. */
function callOf(body: PassBody): unknown {
  const { setup, fn } = body.benchmark;
  return fn(setup());
}

describe("BODIES", () => {
  it("zero returns what it computes from the values", () => {
    const result = callOf(bodyNamed(BODIES, "zero"));

    expect(result).toBe(VALUES_SUM);
  });

  it("update-step moves the last mover one step at its speed per call, wrapping its position under 1", () => {
    const { setup, fn } = bodyNamed(BODIES, "update-step").benchmark;
    const state = setup();
    fn(state);

    const position = fn(state);

    expect(position).toBeCloseTo(4095 / 4096 + 2 / 4098 - 1, 12);
  });
});

describe("READING_BODIES", () => {
  it.each([
    { name: "array-256", bytes: 48 + 8 * 256 },
    { name: "objects-10k", bytes: 40 * 10_000 },
  ])("$name counts $bytes bytes per call from its slots or objects", ({ name, bytes }) => {
    const { bytesPerCall } = bodyNamed(READING_BODIES, name);

    expect(bytesPerCall).toBe(bytes);
  });

  it.each([
    { name: "objects-10k", lastSlot: 9999 & 1023, stored: { a: 9999, b: 1 } },
    { name: "numbers", lastSlot: 61_999 & 1023, stored: 61_999.5 },
  ])("$name stores its last value in its ring slot", ({ name, lastSlot, stored }) => {
    const ring = callOf(bodyNamed(READING_BODIES, name));

    expect(Array.isArray(ring) ? ring[lastSlot] : undefined).toStrictEqual(stored);
  });
});

describe("a body that returns its result", () => {
  it.each([
    { name: "object", value: { a: VALUES_SUM, b: 1 } },
    { name: "array", value: Array.from({ length: 1024 }, () => 0) },
  ])("$name returns the value it builds", ({ name, value }) => {
    const result = callOf(bodyNamed(BODIES, name));

    expect(result).toStrictEqual(value);
  });

  it("past-young returns an array", () => {
    const result = callOf(bodyNamed(READING_BODIES, "past-young"));

    expect(result).toBeInstanceOf(Array);
  });
});

describe("a body that keeps its result in the sink", () => {
  it.each(["per-call", "pairs", "array-1024", "call-1024"])("%s returns nothing", (name) => {
    const body = bodyNamed([...BODIES, ...READING_BODIES], name);

    expect(callOf(body)).toBeUndefined();
  });
});
