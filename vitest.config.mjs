import { defineConfig } from "vitest/config";

export default defineConfig({
  define: { __HELM_BUILD__: JSON.stringify("test"), __HELM_E2E__: "false" },
  test: {
    include: ["tests/unit/**/*.test.ts", "tests/unit/**/*.test.tsx"],
    environment: "node",
    globalSetup: ["tests/support/tmp.ts"],
    testTimeout: 10_000,
    env: { HELM_LOG_LEVEL: "silent" },
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.{ts,tsx}"],
      exclude: ["**/*.d.ts", "packages/shared/src/identity.ts"],
      reporter: ["text-summary", "html", "lcov"],
      // a floor, not a goal: raise it when coverage rises, never lower it to make CI pass
      thresholds: { statements: 40, branches: 30, functions: 37, lines: 42 },
    },
  },
});
