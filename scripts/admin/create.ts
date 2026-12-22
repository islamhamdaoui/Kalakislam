/**
 * scripts/admin/create.ts — create (or promote) the first admin.
 *
 * An admin is a Supabase Auth user listed in public.admin_users. There is no password
 * stored in this project: you either
 *   (a) create the user in the Supabase dashboard (Authentication -> Users -> Add user)
 *       and then run this script with the same email, or
 *   (b) run this script with --create-auth to create the Auth user too (requires the
 *       Supabase service key; never commit it).
 *
 * Usage:
 *   npx tsx scripts/admin/create.ts --email you@example.com [--create-auth] [--password '...']
 *   npx tsx scripts/admin/create.ts --email you@example.com --user-id <uuid>
 *   npx tsx scripts/admin/create.ts --list
 *   npx tsx scripts/admin/create.ts --deactivate --email you@example.com
 */
import { Client } from "pg";
import { loadEnv, resolveDatabaseUrl } from "../db/env";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const next = process.argv[index + 1];
  return next && !next.startsWith("--") ? next : "true";
}

async function main() {
  loadEnv();
  const databaseUrl = resolveDatabaseUrl();
  if (!databaseUrl) {
    console.error("DATABASE_URL is not set. See .env.example.");
    process.exit(1);
  }
  const local = /(127\.0\.0\.1|localhost|\/\/postgres@)/.test(databaseUrl);
  const pool = new Client({
    connectionString: databaseUrl,
    ssl: local ? undefined : { rejectUnauthorized: false },
  });
  await pool.connect();
  const list = arg("list");
  const email = arg("email")?.toLowerCase();
  const userId = arg("user-id");
  const createAuth = arg("create-auth") === "true";
  const password = arg("password");
  const deactivate = arg("deactivate") === "true";

  if (list) {
    const rows = await pool.query(
      `select user_id, email, role, is_active, created_at::text, last_login_at::text
       from public.admin_users order by created_at`,
    );
    if (rows.rows.length === 0) {
      console.log("No admins yet. Run: npx tsx scripts/admin/create.ts --email you@example.com");
    } else {
      console.table(rows.rows);
    }
    await pool.end();
    return;
  }

  if (!email) {
    console.error("Missing --email. See the header of this file for usage.");
    process.exitCode = 1;
    await pool.end();
    return;
  }

  if (deactivate) {
    const result = await pool.query(
      `update public.admin_users set is_active = false where lower(email) = $1`,
      [email],
    );
    console.log(result.rowCount ? `Deactivated ${email}.` : `No admin with email ${email}.`);
    await pool.end();
    return;
  }

  let resolvedId = userId;

  if (!resolvedId && createAuth) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !serviceKey) {
      console.error(
        "--create-auth needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_KEY (server-only).",
      );
      process.exitCode = 1;
      await pool.end();
      return;
    }
    if (!password) {
      console.error("--create-auth also needs --password 'at least 8 characters'.");
      process.exitCode = 1;
      await pool.end();
      return;
    }
    const { createClient } = await import("@supabase/supabase-js");
    const supabase = createClient(url, serviceKey, { auth: { persistSession: false } });
    const created = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (created.error || !created.data.user) {
      const existing = await supabase.auth.admin.listUsers();
      const found = existing.data.users.find((user) => user.email?.toLowerCase() === email);
      if (!found) {
        console.error("Could not create Auth user:", created.error?.message);
        process.exitCode = 1;
        await pool.end();
        return;
      }
      resolvedId = found.id;
      console.log("Auth user already existed; reusing", found.id);
    } else {
      resolvedId = created.data.user.id;
      console.log("Created Auth user", resolvedId);
    }
  }

  if (!resolvedId) {
    // Look for an existing Auth user id recorded anywhere? Supabase Auth lives in the
    // auth schema; in a hosted project this script cannot read it without the service
    // key. Tell the operator exactly what to do.
    console.error(
      "No --user-id given and --create-auth not used.\n" +
        "1) Open Supabase Dashboard -> Authentication -> Users -> Add user, create the admin email.\n" +
        "2) Copy that user's UUID and run this script again with --user-id <uuid>.",
    );
    process.exitCode = 1;
    await pool.end();
    return;
  }

  const result = await pool.query(
    `insert into public.admin_users (user_id, email, role, is_active)
     values ($1, $2, 'owner', true)
     on conflict (user_id) do update set email = excluded.email, is_active = true
     returning user_id, email, role, is_active`,
    [resolvedId, email],
  );
  console.log("Admin ready:", result.rows[0]);
  await pool.end();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
