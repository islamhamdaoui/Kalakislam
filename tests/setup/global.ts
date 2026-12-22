/**
 * Global test setup.
 *
 * Guarantees the whole suite runs against an isolated test database and hard-fails if
 * someone points it at the application database. Exports vitest's `setup`/`teardown`.
 */
import { loadTestEnv, resolveTestDatabaseUrl } from "../helpers/env";
import { execFileSync } from "node:child_process";

export async function setup(): Promise<void> {
  const env = loadTestEnv();
  const testUrl = resolveTestDatabaseUrl();
  const testDb = new URL(testUrl).pathname.replace(/^\//, "");

  const appUrl = env.DATABASE_URL;
  if (appUrl) {
    const appDb = new URL(appUrl).pathname.replace(/^\//, "");
    if (appDb === testDb) {
      throw new Error(
        `Refusing to run tests: the test database (${testDb}) is the same as the application database. ` +
          "Tests truncate tables and insert fixtures; they must never touch the application database.",
      );
    }
  }

  // The test database is created + migrated once, automatically, so a fresh checkout
  // can run `npm test` with no manual step.
  execFileSync(
    process.execPath,
    ["--import", "tsx", "scripts/db/test-db.ts"],
    { stdio: "ignore", env: { ...process.env, DATABASE_URL: appUrl ?? testUrl, TEST_DATABASE_URL: testUrl } },
  );

  process.env.DATABASE_URL = testUrl;
  process.env.TEST_DATABASE_URL = testUrl;
}

export async function teardown(): Promise<void> {
  // nothing to clean: the test database persists between runs by design
}
