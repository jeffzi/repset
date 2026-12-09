import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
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
      // A global threshold counts every included file, so each tree gets its own. The scripts'
      // floor is their measured coverage: it fails when a script branch loses its last test.
      thresholds: {
        "src/**": { lines: 90, functions: 90, branches: 90, statements: 90 },
        "scripts/**": { lines: 81.31, functions: 81.11, branches: 78.04, statements: 80.05 },
      },
    },
  },
});
