import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    globalSetup: ["tests/clear-git-environment.ts"],
    allowOnly: false,
    expect: { requireAssertions: true },
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
    typecheck: { enabled: true, include: ["tests/**/*.test-d.ts"] },
    sequence: {
      shuffle: {
        files: true,
        tests: true,
      },
    },
    coverage: {
      provider: "istanbul",
      include: ["src/**/*.ts", "scripts/**/*.ts"],
      // A bench file only registers bodies with bench(); it runs inside a repset child process.
      exclude: ["scripts/**/*.bench.ts"],
      // A global threshold counts every included file, so each tree gets its own.
      thresholds: {
        "src/**": { lines: 90, functions: 90, branches: 90, statements: 90 },
        "scripts/**": { lines: 90, functions: 90, branches: 90, statements: 90 },
      },
    },
  },
});
