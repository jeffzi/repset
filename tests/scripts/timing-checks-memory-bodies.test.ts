import { describe, expect, it } from "vitest";

import {
  allocate,
  newHolder,
  scatteredValues,
  sortValues,
} from "../../scripts/timing-checks/memory-bodies.js";

describe("allocate", () => {
  it("keeps only the object its latest call built from the call count", () => {
    const holder = newHolder();

    allocate(holder);
    allocate(holder);
    allocate(holder);

    expect(holder).toStrictEqual({ calls: 3, latest: { a: 3, b: 6 } });
  });
});

describe("scatteredValues", () => {
  it("returns values that are not already in ascending order", () => {
    const values = scatteredValues();

    expect(values).not.toStrictEqual(values.toSorted((left, right) => left - right));
  });
});

describe("sortValues", () => {
  it("sorts the values numerically in place", () => {
    const values = [10, 9, 100, -1, 2];

    sortValues(values);

    expect(values).toStrictEqual([-1, 2, 9, 10, 100]);
  });
});
