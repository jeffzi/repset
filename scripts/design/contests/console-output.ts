import type { CommandOutput } from "../../../src/utils.js";

/** Prints a command's lines to stdout and its error to stderr. */
export const CONSOLE_OUTPUT: CommandOutput = {
  line: (text) => {
    console.log(text);
  },
  error: (text) => {
    console.error(text);
  },
};
