import { describe, expect, it } from "vitest";

import { paint, visibleWidth } from "../../src/cli/terminal-text.js";

describe("visibleWidth", () => {
  it.each([
    { text: "梨", label: "a Han character", width: 2 },
    { text: "Ａ", label: "a full-width letter", width: 2 },
    { text: "\u{F900}", label: "a compatibility ideograph", width: 2 },
    { text: "\u{A960}", label: "an archaic Hangul letter", width: 2 },
    { text: "\u{A78B}", label: "a Latin Extended-D letter", width: 1 },
    { text: "🍌", label: "a banana emoji", width: 2 },
    { text: "™", label: "a trade mark sign", width: 1 },
    { text: "©", label: "a copyright sign", width: 1 },
    { text: "〰", label: "a wide symbol that shows as text", width: 2 },
    { text: "❤️", label: "a symbol with emoji presentation", width: 2 },
    { text: "🇫🇷", label: "a flag", width: 2 },
    { text: "1️⃣", label: "a key cap sequence", width: 2 },
    { text: "rose\u0301", label: "a combining mark", width: 4 },
    { text: paint("red", "fig", true), label: "escape codes", width: 3 },
  ])("counts the terminal columns of text with $label", ({ text, width }) => {
    const columns = visibleWidth(text);

    expect(columns).toBe(width);
  });
});
