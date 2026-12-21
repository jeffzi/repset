import { describe, expect, it } from "vitest";

import { wrapped } from "../../scripts/design/layout.js";

describe("wrapped", () => {
  it("breaks before an item that would pass the width, indented two past the head", () => {
    const lines = wrapped("  ties:", ["apple", "plum", "cherry", "fig"], 20);

    expect(lines).toStrictEqual(["  ties: apple, plum,", "    cherry, fig"]);
  });

  it("prints none for no items", () => {
    const lines = wrapped("  ties:", [], 19);

    expect(lines).toStrictEqual(["  ties: none"]);
  });
});
