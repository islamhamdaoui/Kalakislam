/**
 * scripts/db/env.ts
 *
 * Shared environment helpers for CLI scripts. No dotenv dependency: a tiny .env parser,
 * so scripts behave the same whether run from a laptop or from CI.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const ENV_FILES = [".env.local", ".env"];

export function loadEnv(cwd: string = process.cwd()): void {
  for (const file of ENV_FILES) {
    const full = path.join(cwd, file);
    if (!existsSync(full)) continue;
    const content = readFileSync(full, "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let value = line.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = value;
    }
  }
}

/**
 * DATABASE_URL wins. If it is missing we can still assemble one for Supabase projects,
 * because the dashboard shows the project ref and the database password separately.
 */
export function resolveDatabaseUrl(): string | undefined {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;

  const host = process.env.SUPABASE_DB_HOST; // e.g. aws-0-eu-central-1.pooler.supabase.com
  const user = process.env.SUPABASE_DB_USER; // e.g. postgres.abcdefghijklmnop
  const password = process.env.SUPABASE_DB_PASSWORD;
  const port = process.env.SUPABASE_DB_PORT ?? "5432";
  const name = process.env.SUPABASE_DB_NAME ?? "postgres";
  if (host && user && password) {
    return `postgresql://${user}:${encodeURIComponent(password)}@${host}:${port}/${name}?sslmode=require`;
  }
  return undefined;
}
