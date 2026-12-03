import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "."), "server-only": path.resolve(import.meta.dirname, "tests/stubs/server-only.ts") } },
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
    // Offline guarantee: any accidental real network call fails the test run.
    setupFiles: ["tests/setup/no-network.ts"],
  },
});
