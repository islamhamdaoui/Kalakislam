/**
 * scripts/db/test-db.ts — create + migrate the isolated test database.
 *
 *   npm run db:test:setup
 *
 * Reads TEST_DATABASE_URL (or derives `<name>_test` from DATABASE_URL), creates the
 * database if missing, and applies every migration (plus the local auth shim when the
 * server is a plain Postgres). The application database is never touched.
 */
import { Client } from "pg";
import { loadEnv } from "./env";
import { execFileSync } from "node:child_process";

async function main() {
  loadEnv();
  const base = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!base) {
    console.error("Set DATABASE_URL (or TEST_DATABASE_URL) first. See .env.example.");
    process.exit(1);
  }
  const target = new URL(base);
  if (process.env.TEST_DATABASE_URL) {
    // explicit
  } else {
    const name = target.pathname.replace(/^\//, "") || "postgres";
    target.pathname = `/${name.endsWith("_test") ? name : `${name}_test`}`;
  }
  const testUrl = target.toString();
  const dbName = target.pathname.replace(/^\//, "");

  // Connect to the maintenance database to create the test database.
  const admin = new URL(testUrl);
  admin.pathname = "/postgres";
  const adminClient = new Client({
    connectionString: admin.toString(),
    ssl: /(127\.0\.0\.1|localhost)/.test(admin.hostname) ? undefined : { rejectUnauthorized: false },
  });
  await adminClient.connect();
  const exists = await adminClient.query("select 1 from pg_database where datname = $1", [dbName]);
  if (exists.rows.length === 0) {
    await adminClient.query(`create database "${dbName.replace(/"/g, "")}"`);
    console.log(`created database ${dbName}`);
  } else {
    console.log(`database ${dbName} already exists`);
  }
  await adminClient.end();

  execFileSync(process.execPath, ["--import", "tsx", "scripts/db/migrate.ts", "--shim"], {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: testUrl },
  });
  console.log(`\nTest database ready: ${testUrl}`);
  console.log("Run the suite with: npm test");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
