import { describe, expect, it, vi } from "vitest";

import clearGitEnvironment from "./clear-git-environment.js";

describe("clearGitEnvironment", () => {
  it("removes the variables that point git at one repository, keeping the others", () => {
    vi.stubEnv("GIT_DIR", "banana");
    vi.stubEnv("GIT_EDITOR", "kiwi");

    clearGitEnvironment();

    const { GIT_DIR, GIT_EDITOR } = process.env;
    expect({ GIT_DIR, GIT_EDITOR }).toStrictEqual({
      GIT_DIR: undefined,
      GIT_EDITOR: "kiwi",
    });
  });
});
