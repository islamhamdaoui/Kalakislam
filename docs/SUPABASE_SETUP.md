# Supabase project setup — what was configured and how

Project: **tahaddi-game** · ref `aextzjsdgtcygkmdkahu` · org `qwhqztuksyperqdgehil` · region `eu-north-1`
Database: Postgres 17 (`db.aextzjsdgtcygkmdkahu.supabase.co`, IPv6-only) → reached through the
IPv4 **session pooler**: `aws-0-eu-north-1.pooler.supabase.com:5432`.

## What is in the project now

| Item | Status |
| --- | --- |
| Schemas | `app`, `game` (private, revoked from public) |
| Tables | 16 in `public`, **RLS enabled on all 16** |
| Functions | 5 in `public`, 35 in `game` |
| Migrations | `0000` … `0010` applied — recorded in `app_schema_migrations.schema_migrations` |
| Seed | 17 categories (111 rows incl. subcategories), 150 questions, 365 accepted answers |
| Server-side keys | Realtime broadcast verified (`keepalive_ping` → id 1) |
| Data API | `categories` readable by `anon`; `rooms` denied for `anon` (as designed) |
| Auth (GoTrue) | v2.200.0, healthy, **0 users** — no admin user yet |

## Migrations — why `app_schema_migrations`

`supabase_migrations.schema_migrations` belongs to the Supabase CLI on a hosted project
(columns `version`, `statements`, `name`, …). The app's runner needs `filename`, `checksum`,
`applied_at`. The runner now keeps its own table in the `app_schema_migrations` schema and
adopts rows from the legacy table if it finds them, so a database migrated before this change
does not get re-migrated.

## Env values written to `.env.local`

```
DATABASE_URL=postgresql://postgres.aextzjsdgtcygkmdkahu:<url-encoded-pw>@aws-0-eu-north-1.pooler.supabase.com:5432/postgres?sslmode=require&uselibpqcompat=true
SUPABASE_DB_HOST / _USER / _PASSWORD / _PORT / _NAME
NEXT_PUBLIC_SUPABASE_URL=https://aextzjsdgtcygkmdkahu.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_2lmif-…
SUPABASE_SECRET_KEY / SUPABASE_SERVICE_KEY = legacy service_role JWT
```

- `uselibpqcompat=true` is required on Node 20 + `pg` 8.23: without it the pooler's
  certificate chain fails with `SELF_SIGNED_CERT_IN_CHAIN`.
- The `sb_secret_…` key is masked in `list_api_keys`, so the legacy `service_role` JWT is
  used for `SUPABASE_SECRET_KEY`. Both are server-only.
- Tests never touch this project: `.env.test.local` pins `TEST_DATABASE_URL` to the local
  sandbox Postgres.

## Not done by the connector

1. **Nothing could read the database password.** It was supplied by the owner and only
   used to build `DATABASE_URL`. The connector also could not `alter role` (project role
   `postgres` is not superuser), so the password is whatever the owner set.
2. **No admin user was created.** There is no Auth admin tool in the connector and creating
   a login for the owner requires their email + a password of their choosing. To finish:
   ```
   npm run db:status
   npx tsx scripts/admin/create.ts --email you@example.com --create-auth --password '********'
   ```
   (uses `SUPABASE_SERVICE_KEY` to create the GoTrue user and inserts it into `public.admin_users`).
3. **`CRON_SECRET` / `APP_URL` are not set** — they belong to the deployment, not the project.
   `/api/cron/keepalive` is currently callable without a secret (it only writes one ping row).

## Verified against the real project

- `curl /api/status` → `{"ok":true,"database":true,"latencyMs":1153,"realtimeConfigured":true}`
- `node scripts/smoke/live-flow.mjs` (with the remote `DATABASE_URL`) → **SMOKE PASSED**
- Real browser: home → `ابدأ لعبة` → name → lobby `/room/UEJCWV`; three server-side joins
  showed up in the host's page in **1.35–1.53 s**, i.e. via the Realtime broadcast, not the
  7 s lobby poll. No polling/offline chip was rendered (connection state `live`).
- `screenshots/lobby-supabase.png` — lobby loaded from Supabase.
- Realtime REST broadcast (`POST /realtime/v1/api/broadcast`) → `202`.
- `npx tsc --noEmit` clean, `next build --webpack` EXIT 0, `vitest` 156/156.
