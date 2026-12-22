-- 0001_core_schema.sql
-- Private schemas for server-only game engine functions, plus shared helpers.
-- PostgREST exposes the `public` schema only, so nothing in `app`/`game` is reachable
-- through the Data API by any role.

create schema if not exists app;
create schema if not exists game;

revoke all on schema app from public;
revoke all on schema game from public;

-- updated_at bookkeeping ------------------------------------------------------
create or replace function app.touch_updated_at()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Unbiased-enough random integer in [0, p_mod) derived from one v4 UUID.
-- Used for room codes and answer shuffling. Not a cryptographic secret source,
-- and it needs no extension (no pgcrypto, no schema assumptions).
create or replace function game.random_below(p_mod integer)
returns integer
language plpgsql
volatile
as $$
declare
  v_bytes bytea;
  v_num   bigint := 0;
begin
  if p_mod <= 1 then
    return 0;
  end if;
  v_bytes := uuid_send(gen_random_uuid());
  for i in 0..5 loop
    v_num := v_num * 256 + get_byte(v_bytes, i);
  end loop;
  return (v_num % p_mod)::integer;
end;
$$;
