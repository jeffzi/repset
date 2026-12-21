import { describe, expect, it, vi } from "vitest";

import clearGitEnvironment from "./clear-git-environment.js";

describe("clearGitEnvironment", () => {
  it("removes the variables that point git at one repository", () => {
    vi.stubEnv("GIT_DIR", "banana");

    clearGitEnvironment();

    expect(process.env["GIT_DIR"]).toBeUndefined();
  });
});
