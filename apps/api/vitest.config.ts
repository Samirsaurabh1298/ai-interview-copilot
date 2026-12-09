import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    pool: "forks",
    fileParallelism: false,
    hookTimeout: 30000,
    testTimeout: 30000,
    env: {
      ALLOW_DEMO_LOGIN: "true",
    },
  },
});

