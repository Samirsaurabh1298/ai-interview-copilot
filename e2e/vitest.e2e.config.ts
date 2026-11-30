import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { createRequire } from "node:module";

const desktopReq = createRequire(
  path.resolve(__dirname, "../apps/desktop/package.json")
);

export default defineConfig({
  root: __dirname,
  plugins: [react()],
  resolve: {
    alias: {
      "@ai-copilot/desktop": path.resolve(__dirname, "../apps/desktop/src"),
      "react/jsx-dev-runtime": desktopReq.resolve("react/jsx-dev-runtime"),
      "react/jsx-runtime": desktopReq.resolve("react/jsx-runtime"),
      react: path.dirname(desktopReq.resolve("react/package.json")),
      "react-dom": path.dirname(desktopReq.resolve("react-dom/package.json")),
      "@testing-library/react": path.dirname(
        desktopReq.resolve("@testing-library/react/package.json")
      ),
      "lucide-react": path.dirname(desktopReq.resolve("lucide-react/package.json")),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: [path.resolve(__dirname, "../apps/desktop/src/test/setup.ts")],
    include: ["**/*.e2e.test.{ts,tsx}"],
    testTimeout: 45000,
    hookTimeout: 30000,
  },
});
