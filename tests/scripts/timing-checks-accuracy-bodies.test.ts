import { describe, expect, it } from "vitest";

import {
  BODIES,
  BODY_NAMES,
  buildState,
  positionSum,
} from "../../scripts/timing-checks/accuracy-bodies.js";

describe("buildState", () => {
  it("places every point at 0 with velocities cycling through seven steps of 0.001 from 0", () => {
    const { points } = buildState();

    expect(points.slice(0, 8)).toStrictEqual(
      [0, 0.001, 0.002, 0.003, 0.004, 0.005, 0.006, 0].map((vx) => ({ x: 0, vx })),
    );
  });
});

describe.each(BODY_NAMES)("the %s body", (body) => {
  it("moves every point by its velocity once per call", () => {
    const state = buildState();
    const velocities = state.points.map((point) => point.vx);

    BODIES[body](state);
    BODIES[body](state);

    expect(state.points.map((point) => point.x)).toStrictEqual(velocities.map((vx) => vx + vx));
  });
});

describe("positionSum", () => {
  it("adds every point's position", () => {
    const state = { points: [1.5, -0.25, 4].map((x) => ({ x, vx: 0 })) };

    const sum = positionSum(state);

    expect(sum).toBe(5.25);
  });
});
