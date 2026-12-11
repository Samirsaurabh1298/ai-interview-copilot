import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    pool: "forks",
    fileParallelism: false,
    setupFiles: ["./vitest.setup.ts"],
    hookTimeout: 30000,
    testTimeout: 30000,
    env: {
      ALLOW_DEMO_LOGIN: "true",
    },
  },
});

