import { afterEach, describe, expect, it } from "vitest";

import { CPU_FILE_VAR } from "../../../scripts/diagnose-bun-gap/cpu-record.js";
import { withCpuFile } from "../../../scripts/diagnose-bun-gap/live-dependencies.js";

const READ_VARIABLE = (): string | undefined => process.env[CPU_FILE_VAR];

describe("withCpuFile", () => {
  afterEach(() => {
    Reflect.deleteProperty(process.env, CPU_FILE_VAR);
  });

  it("sets the variable for the run, then removes it when it was unset", () => {
    const during = withCpuFile("/scratch/cpu.jsonl", READ_VARIABLE);

    expect({ during, after: READ_VARIABLE() }).toStrictEqual({
      during: "/scratch/cpu.jsonl",
      after: undefined,
    });
  });

  it("sets the variable for the run, then puts back the value it held", () => {
    process.env[CPU_FILE_VAR] = "/earlier/cpu.jsonl";

    const during = withCpuFile("/scratch/cpu.jsonl", READ_VARIABLE);

    expect({ during, after: READ_VARIABLE() }).toStrictEqual({
      during: "/scratch/cpu.jsonl",
      after: "/earlier/cpu.jsonl",
    });
  });

  it("leaves the variable as it is when given no file", () => {
    process.env[CPU_FILE_VAR] = "/earlier/cpu.jsonl";

    const during = withCpuFile(undefined, READ_VARIABLE);

    expect(during).toBe("/earlier/cpu.jsonl");
  });
});
