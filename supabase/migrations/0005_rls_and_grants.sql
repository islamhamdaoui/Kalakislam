-- 0005_rls_and_grants.sql
-- Row Level Security for the tables that the Data API can see, plus explicit grants
-- so local Postgres behaves exactly like a Supabase project.
--
-- Surface area rule: the browser needs almost nothing from the database directly.
--   * categories  : public read of ACTIVE rows (needed by the landing/room UI and by the
--                   scheduled activity ping, which must be a real user query).
--   * questions   : NO anon/authenticated access. Reading them would hand out every
--                   correct answer, which is the whole game.
--   * game tables : NO anon/authenticated access (see 0003/0004).
--   * admin_users : an authenticated user may read only their own row; is_admin() reads
--                   it as SECURITY DEFINER to evaluate the admin policies.
--   * admin writes: authenticated + public.is_admin().

alter table public.admin_users      enable row level security;
alter table public.categories       enable row level security;
alter table public.questions        enable row level security;
alter table public.accepted_answers enable row level security;
alter table public.match_answer_guards enable row level security;
alter table public.keepalive_runs   enable row level security;

-- ---------------------------------------------------------------------------
-- admin_users
-- ---------------------------------------------------------------------------
drop policy if exists admin_users_self_select on public.admin_users;
create policy admin_users_self_select on public.admin_users
  for select to authenticated
  using (user_id = auth.uid());

revoke all on public.admin_users from anon, authenticated;
grant select on public.admin_users to authenticated;

-- ---------------------------------------------------------------------------
-- categories: public read of active rows, admin-managed
-- ---------------------------------------------------------------------------
drop policy if exists categories_public_read on public.categories;
create policy categories_public_read on public.categories
  for select to anon, authenticated
  using (is_active = true);

drop policy if exists categories_admin_read_all on public.categories;
create policy categories_admin_read_all on public.categories
  for select to authenticated
  using (public.is_admin());

drop policy if exists categories_admin_write on public.categories;
create policy categories_admin_write on public.categories
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.categories from anon, authenticated;
grant select on public.categories to anon, authenticated;
grant insert, update, delete on public.categories to authenticated;

-- ---------------------------------------------------------------------------
-- questions / accepted_answers: admin-only through the Data API
-- ---------------------------------------------------------------------------
drop policy if exists questions_admin_all on public.questions;
create policy questions_admin_all on public.questions
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists accepted_answers_admin_all on public.accepted_answers;
create policy accepted_answers_admin_all on public.accepted_answers
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists match_answer_guards_admin_all on public.match_answer_guards;
create policy match_answer_guards_admin_all on public.match_answer_guards
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.questions, public.accepted_answers, public.match_answer_guards from anon, authenticated;
grant select, insert, update, delete on public.questions to authenticated;
grant select, insert, update, delete on public.accepted_answers to authenticated;
grant select, insert, update, delete on public.match_answer_guards to authenticated;

-- ---------------------------------------------------------------------------
-- keepalive_runs: written by the SECURITY DEFINER keepalive_ping() RPC only
-- ---------------------------------------------------------------------------
drop policy if exists keepalive_runs_admin_read on public.keepalive_runs;
create policy keepalive_runs_admin_read on public.keepalive_runs
  for select to authenticated
  using (public.is_admin());

revoke all on public.keepalive_runs from anon, authenticated;
grant select on public.keepalive_runs to authenticated;

-- ---------------------------------------------------------------------------
-- room_snapshot() is a server-side helper. Shutting it off from the Data API keeps
-- the public RPC surface at exactly one function: keepalive_ping().
-- ---------------------------------------------------------------------------
revoke all on function public.room_snapshot(text) from public, anon, authenticated;
grant execute on function public.room_snapshot(text) to service_role;

revoke all on function public.normalize_answer_sql(text) from public, anon, authenticated;
grant execute on function public.normalize_answer_sql(text) to service_role;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated, service_role;
