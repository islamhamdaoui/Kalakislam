/**
 * scripts/db/status.ts — at-a-glance view of the database the app is pointed at.
 *
 *   npm run db:status
 *
 * Read-only: connects, prints the target host, migration state and a few counts.
 * The password in DATABASE_URL is never printed.
 */
import { Client } from "pg";
import { loadEnv, resolveDatabaseUrl } from "./env";

function redact(url: string): string {
  try {
    const u = new URL(url);
    if (u.password) u.password = "***";
    return u.toString();
  } catch {
    return "(unparseable DATABASE_URL)";
  }
}

async function main() {
  loadEnv();
  const databaseUrl = resolveDatabaseUrl();
  if (!databaseUrl) {
    console.error("DATABASE_URL is not set. See .env.example.");
    process.exit(1);
  }

  const local = /(127\.0\.0\.1|localhost|\[::1\])/.test(databaseUrl);
  const client = new Client({
    connectionString: databaseUrl,
    ssl: local ? undefined : { rejectUnauthorized: false },
    connectionTimeoutMillis: 10_000,
  });
  await client.connect();

  try {
    console.log(`target   : ${redact(databaseUrl)}`);

    const { rows: migrations } = await client.query(
      `select filename, applied_at::text
         from app_schema_migrations.schema_migrations
        order by filename`,
    ).catch(() => ({ rows: [] as { filename: string; applied_at: string }[] }));
    console.log(`migrated : ${migrations.length} file(s)${migrations.length ? `, last ${migrations.at(-1)!.filename}` : ""}`);

    const { rows: counts } = await client.query(
      `select 'categories' as what, count(*)::int as n from public.categories
       union all select 'questions', count(*)::int from public.questions
       union all select 'accepted_answers', count(*)::int from public.accepted_answers
       union all select 'rooms', count(*)::int from public.rooms`,
    );
    for (const row of counts) console.log(`${row.what.padEnd(9)}: ${row.n}`);

    const { rows: rls } = await client.query(
      `select count(*) filter (where c.relrowsecurity)::int as with_rls,
              count(*)::int as total
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'`,
    );
    console.log(`rls      : ${rls[0].with_rls}/${rls[0].total} public tables`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
