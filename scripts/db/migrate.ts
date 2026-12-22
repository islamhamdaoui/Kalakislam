/**
 * scripts/db/migrate.ts
 *
 * Minimal, dependency-light migration runner for the project's SQL migrations.
 *
 *   npm run db:migrate              apply pending migrations
 *   npm run db:migrate -- --dry     list what would be applied
 *   npm run db:migrate -- --shim    also apply the LOCAL-ONLY auth shim first
 *
 * Migrations live in supabase/migrations and are applied in filename order, each in
 * its own transaction, and recorded with a checksum in app_schema_migrations.schema_migrations.
 * (Its own schema, deliberately: on a hosted Supabase project `supabase_migrations`
 * belongs to the Supabase CLI and has an incompatible column set.)
 * Works against Supabase Postgres or any plain Postgres (portability requirement).
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { loadEnv, resolveDatabaseUrl } from "./env";

const MIGRATIONS_DIR = path.join(process.cwd(), "supabase", "migrations");
const SHIM_PATH = path.join(process.cwd(), "supabase", "local", "auth_shim.sql");
const MIGRATIONS_SCHEMA: string = "app_schema_migrations";

async function main() {
  loadEnv();
  const args = new Set(process.argv.slice(2));
  const dry = args.has("--dry");
  const shim = args.has("--shim");

  const databaseUrl = resolveDatabaseUrl();
  if (!databaseUrl) {
    console.error(
      [
        "DATABASE_URL is not set.",
        "",
        "Add it to .env.local, for example:",
        "  DATABASE_URL=postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require",
        "For a local database:",
        "  DATABASE_URL=postgresql://postgres@127.0.0.1:54322/tahaddi",
      ].join("\n"),
    );
    process.exit(1);
  }

  const { Client } = await import("pg");
  const client = new Client({
    connectionString: databaseUrl,
    ssl: needsSsl(databaseUrl) ? { rejectUnauthorized: false } : undefined,
  });
  await client.connect();

  try {
    // Detect a bare local Postgres (no Supabase auth schema) and mirror Supabase's auth objects.
    const { rows: authRows } = await client.query(
      "select exists(select 1 from information_schema.schemata where schema_name = 'auth') as has_auth",
    );
    if (!authRows[0].has_auth) {
      if (dry) {
        console.log("note  : no `auth` schema found (local Postgres) — the LOCAL auth shim would be applied");
      } else {
        if (shim) console.log("shim  : applying LOCAL-ONLY supabase/local/auth_shim.sql");
        await client.query(readFileSync(SHIM_PATH, "utf8"));
      }
    }

    await client.query(`create schema if not exists ${MIGRATIONS_SCHEMA}`);
    await client.query(`create table if not exists ${MIGRATIONS_SCHEMA}.schema_migrations (
      filename   text primary key,
      checksum   text not null,
      applied_at timestamptz not null default now()
    )`);

    // One-time back-compat: databases migrated before this runner got its own schema
    // recorded everything in supabase_migrations.schema_migrations with our row shape.
    // If that legacy table exists with a `filename` column, adopt its rows and drop it
    // so the next run does not try to re-apply already-applied migrations.
    // (On a hosted Supabase project that schema belongs to the Supabase CLI and has a
    // different shape — the `filename` check keeps us away from it.)
    if (MIGRATIONS_SCHEMA !== "supabase_migrations") {
      const legacy = await client.query(
        `select 1 from information_schema.columns
          where table_schema = 'supabase_migrations'
            and table_name = 'schema_migrations'
            and column_name = 'filename'`,
      );
      if (legacy.rows.length > 0) {
        if (dry) {
          console.log("note  : adopting legacy supabase_migrations.schema_migrations rows");
        } else {
          await client.query(
            `insert into ${MIGRATIONS_SCHEMA}.schema_migrations (filename, checksum, applied_at)
             select filename, checksum, applied_at from supabase_migrations.schema_migrations
             on conflict (filename) do nothing`,
          );
          await client.query("drop table supabase_migrations.schema_migrations");
          console.log("adopt : moved legacy migration history to " + MIGRATIONS_SCHEMA);
        }
      }
    }

    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
    const { rows: appliedRows } = await client.query(
      `select filename, checksum from ${MIGRATIONS_SCHEMA}.schema_migrations`,
    );
    const applied = new Map<string, string>(appliedRows.map((r) => [r.filename, r.checksum]));

    let pending = 0;
    for (const file of files) {
      const sql = readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex").slice(0, 16);
      const previous = applied.get(file);

      if (previous) {
        if (previous !== checksum) {
          console.warn(`warn  : ${file} changed after being applied (checksums differ). Migrations are treated as immutable; add a new one instead.`);
        } else if (dry) {
          console.log(`skip  : ${file}`);
        }
        continue;
      }

      pending += 1;
      if (dry) {
        console.log(`would : ${file}`);
        continue;
      }

      process.stdout.write(`apply : ${file} ... `);
      try {
        await client.query("begin");
        await client.query(sql);
        await client.query(
          `insert into ${MIGRATIONS_SCHEMA}.schema_migrations (filename, checksum) values ($1, $2)`,
          [file, checksum],
        );
        await client.query("commit");
        console.log("ok");
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        console.log("FAILED");
        throw error;
      }
    }

    if (dry) console.log(`\n${pending} migration(s) pending.`);
    else if (pending === 0) console.log("Database is up to date.");
    else console.log(`\n${pending} migration(s) applied.`);
  } finally {
    await client.end();
  }
}

export function needsSsl(connectionString: string): boolean {
  if (/sslmode=(disable|prefer)/.test(connectionString)) return false;
  try {
    const url = new URL(connectionString);
    if (url.searchParams.has("sslmode")) {
      return /(require|verify-ca|verify-full)/.test(url.searchParams.get("sslmode") ?? "");
    }
    const host = url.hostname;
    return !(host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local"));
  } catch {
    return false;
  }
}

// Run when invoked directly (tsx scripts/db/migrate.ts)
if (process.argv[1] && /migrate\.(ts|js)$/.test(process.argv[1])) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
