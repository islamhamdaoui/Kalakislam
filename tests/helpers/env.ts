/**
 * Test environment resolution.
 *
 * Tests MUST NEVER run against the database the app uses. The original version of this
 * suite read DATABASE_URL from .env.local (the live/dev database) and inserted its own
 * fixtures there — which is how "سؤال اختبار رقم 32 عن فرنسا؟" ended up in a real game.
 *
 * Resolution order:
 *   1. TEST_DATABASE_URL  (explicit override, e.g. CI service container)
 *   2. DATABASE_URL_TEST  (alias)
 *   3. derive from TEST/DATABASE URL by swapping the database name to `<name>_test`
 *   4. otherwise fail loudly with instructions.
 *
 * `createTestDatabase()` creates the derived database + runs the migrations so a fresh
 * checkout can run `npm test` without any manual setup.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function parseEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(file)) return out;
  for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    out[key] = value;
  }
  return out;
}

export function loadTestEnv(): Record<string, string> {
  const env = { ...parseEnvFile(path.join(process.cwd(), ".env.local")), ...parseEnvFile(path.join(process.cwd(), ".env.test.local")), ...parseEnvFile(path.join(process.cwd(), ".env")) };
  return { ...env, ...process.env } as Record<string, string>;
}

export function resolveTestDatabaseUrl(): string {
  const env = loadTestEnv();
  if (env.TEST_DATABASE_URL) return env.TEST_DATABASE_URL;
  if (env.DATABASE_URL_TEST) return env.DATABASE_URL_TEST;

  const base = env.DATABASE_URL ?? env.SUPABASE_DATABASE_URL;
  if (!base) {
    throw new Error(
      "No test database configured. Set TEST_DATABASE_URL in .env.local, e.g.\n" +
        "  TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:54322/tahaddi_test\n" +
        "or set DATABASE_URL and the suite will use `<database>_test`.",
    );
  }
  const url = new URL(base);
  const name = url.pathname.replace(/^\//, "") || "postgres";
  // Never test against the same database name the app uses.
  const testName = name.endsWith("_test") ? name : `${name}_test`;
  url.pathname = `/${testName}`;
  return url.toString();
}

/** Whether the configured test database looks like a Supabase project (hosted). */
export function isHostedTestDb(url: string): boolean {
  return /supabase\.(co|com)/.test(url);
}
