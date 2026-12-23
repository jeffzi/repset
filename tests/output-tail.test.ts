import { describe, expect, it } from "vitest";

import { OutputTail } from "../src/output-tail.js";

/** How many whole three-byte characters the 16 KiB an `OutputTail` keeps can hold. */
const WHOLE_EUROS_KEPT = 5461;

describe("OutputTail", () => {
  describe("when the last 16 KiB start inside a character", () => {
    it("returns the text from the next whole character", () => {
      const tail = new OutputTail();

      tail.add("€".repeat(10_000));

      expect(tail.text()).toBe("€".repeat(WHOLE_EUROS_KEPT));
    });
  });
});
