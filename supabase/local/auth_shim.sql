-- supabase/local/auth_shim.sql
-- LOCAL DEVELOPMENT / TEST ONLY. Never applied to a Supabase project.
-- Supabase provides the `auth` schema, `auth.users` and `auth.uid()` out of the box;
-- this minimal shim lets the exact same migrations run against a plain Postgres.

create schema if not exists auth;

create table if not exists auth.users (
  id         uuid primary key default gen_random_uuid(),
  email      text unique,
  created_at timestamptz not null default now()
);

-- Mirrors Supabase: the current user id comes from the JWT claims setting that
-- PostgREST sets per request. Tests set it with:
--   select set_config('request.jwt.claims', '{"sub":"<uuid>","role":"authenticated"}', false);
create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(
    coalesce(
      current_setting('request.jwt.claim.sub', true),
      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
    ),
    ''
  )::uuid;
$$;

-- Same call shape as Supabase's auth.role().
create or replace function auth.role()
returns text
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'),
    current_user
  );
$$;
