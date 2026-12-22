import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  // `import "server-only"` resolves to an empty module under React's server
  // condition, which Next.js sets automatically. Tests run server code directly,
  // so mirror that condition here (the guard still protects the browser bundle).
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    globalSetup: ["tests/setup/global.ts"],
    // The database tests share one Postgres database; running files in parallel would
    // make them fight over truncates and room codes.
    fileParallelism: false,
    pool: "forks",
    testTimeout: 30_000,
    hookTimeout: 30_000,
    env: {
      // Belt and braces: even a module that reads process.env.DATABASE_URL directly
      // (e.g. the API route handlers) gets the isolated test database.
      NODE_ENV: "test",
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      "server-only": path.resolve(__dirname, "node_modules/server-only/empty.js"),
    },
  },
});
