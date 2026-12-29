import { describe, expect, it } from "vitest";

import { applyEdits, columnBefore, type Edit } from "../../src/browser/module-edits.js";
import { positionIn } from "../source-position.js";

const CODE = 'load("./plum.js", options).then(eat); later();\nload("./pear.js"); last();\n';

/** The edit that puts `text` in place of the first `written` in `CODE`. */
function replacing(written: string, text: string): Edit {
  const start = CODE.indexOf(written);
  return { start, end: start + written.length, text };
}

/** The edit that puts `text` before the first `marker` in `CODE`. */
function inserting(marker: string, text: string): Edit {
  const start = CODE.indexOf(marker);
  return { start, end: start, text };
}

/** A longer and a shorter replacement, and an insertion on each side of `options`, out of order. */
const EDITS: readonly Edit[] = [
  replacing("./pear.js", "/p"),
  inserting(").then", ")"),
  inserting("options", "wrapped("),
  replacing("./plum.js", "http://127.0.0.1/plum.js"),
];

describe("applyEdits", () => {
  it("puts each edit's text in its place, whatever their order", () => {
    const { code } = applyEdits(CODE, EDITS);

    expect(code).toBe(
      'load("http://127.0.0.1/plum.js", wrapped(options)).then(eat); later();\nload("/p"); last();\n',
    );
  });
});

describe("columnBefore", () => {
  it.each([
    { where: "before every edit", marker: "load(" },
    { where: "between two insertions", marker: "options" },
    { where: "after several edits", marker: "later" },
    { where: "after a shorter text on a later line", marker: "last" },
  ])("gives the written column of code $where", ({ marker }) => {
    const { code, shifts } = applyEdits(CODE, EDITS);
    const { line, column } = positionIn(code, marker);

    const written = columnBefore(shifts, line, column);

    expect({ line, column: written }).toStrictEqual(positionIn(CODE, marker));
  });

  it("gives the start of the written text for a column inside an edit's text", () => {
    const { code, shifts } = applyEdits(CODE, EDITS);
    const { line, column } = positionIn(code, "http://");

    const written = columnBefore(shifts, line, column + 5);

    expect(written).toBe(positionIn(CODE, "./plum.js").column);
  });
});
