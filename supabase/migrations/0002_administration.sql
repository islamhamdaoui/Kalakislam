-- 0002_administration.sql
-- Admin identity, question bank, and the operational tables (keep-alive log).

-- ---------------------------------------------------------------------------
-- admin_users: an allow-list of Supabase Auth users who may use the admin area.
-- Passwords are owned by Supabase Auth; this table only grants the role.
-- ---------------------------------------------------------------------------
create table public.admin_users (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  email       text not null,
  role        text not null default 'admin' check (role in ('admin', 'owner')),
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  last_login_at timestamptz
);

comment on table public.admin_users is 'Allow-list of Supabase Auth users allowed into the admin area.';

-- is_admin(): used by RLS policies for the Data API.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.admin_users a
    where a.user_id = auth.uid()
      and a.is_active
  );
$$;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- categories (self-referencing tree: main categories + subcategories)
-- ---------------------------------------------------------------------------
create table public.categories (
  id                 uuid primary key default gen_random_uuid(),
  slug               text not null,
  name_ar            text not null,
  name_en            text not null,
  description        text,
  icon               text,
  parent_category_id uuid references public.categories(id) on delete restrict,
  is_active          boolean not null default true,
  sort_order         integer not null default 0,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint categories_slug_key unique (slug),
  constraint categories_slug_format check (slug ~ '^[a-z0-9][a-z0-9-]{1,48}$'),
  constraint categories_name_en_unique unique (name_en),
  constraint categories_not_self_parent check (parent_category_id is null or parent_category_id <> id)
);

create index categories_parent_idx on public.categories (parent_category_id);
create index categories_active_idx on public.categories (is_active, sort_order);

create trigger categories_touch before update on public.categories
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- questions
-- ---------------------------------------------------------------------------
create table public.questions (
  id               uuid primary key default gen_random_uuid(),
  category_id      uuid not null references public.categories(id) on delete restrict,
  subcategory_id   uuid references public.categories(id) on delete restrict,
  question_text_ar text not null,
  correct_answer   text not null,
  normalized_answer text not null,          -- filled by trigger, used for exact matching + duplicate detection
  explanation      text,
  difficulty       text not null default 'medium' check (difficulty in ('easy', 'medium', 'hard')),
  source_reference text,
  is_active        boolean not null default true,
  usage_count      integer not null default 0,
  last_used_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint questions_text_len check (char_length(question_text_ar) between 6 and 400),
  constraint questions_answer_len check (char_length(correct_answer) between 1 and 120),
  constraint questions_subcat_differs check (subcategory_id is null or subcategory_id <> category_id)
);

create index questions_category_active_idx on public.questions (category_id, is_active, difficulty);
create index questions_subcategory_idx on public.questions (subcategory_id);
create index questions_normalized_idx on public.questions (normalized_answer);
create index questions_text_dedupe_idx on public.questions (md5(lower(btrim(question_text_ar))));
create index questions_last_used_idx on public.questions (last_used_at nulls first) where is_active;

-- Keeps normalized_answer in sync with correct_answer.
-- The SQL-side normalizer only needs to be good enough to power the duplicate
-- detector and defensive exact-match checks. Authoritative answer matching runs
-- in TypeScript (src/lib/normalize.ts), which is the logic the unit tests cover.
--
-- It uses explicit character maps instead of POSIX classes like [[:alnum:]]:
-- those classes are ASCII-only under a C collation, which silently deletes Arabic
-- letters. Explicit maps behave identically on any database collation.
-- NOTE: whitespace is deliberately NOT in the deletion map (only collapsed later).
create or replace function public.normalize_answer_sql(p_text text)
returns text
language sql
immutable
as $$
  select btrim(
    regexp_replace(
      translate(coalesce(p_text, ''), 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyzÀÁÂÃÄÅĀĂĄÇĆĈĊČÈÉÊËĒĔĖĘĚÌÍÎÏĨĪĬĮÑŃŅŇÒÓÔÕÖØŌŎŐÙÚÛÜŨŪŬŮŰÝŸŶàáâãäåāăąçćĉċčèéêëēĕėęěìíîïĩīĭįñńņňòóôõöøōŏőùúûüũūŭůűýÿŷßأإآٱٲٳةىؤئکیەھ٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹!"#$%&''()*+,-./:;<=>?@[\]^_`{|}~،؛؟«»…–—‐‑‒―•·ًٌٍَُِّْٰٕٓٔـ', 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzaaaaaaaaaccccceeeeeeeeeiiiiiiiinnnnoooooøooouuuuuuuuuyyyaaaaaaaaaccccceeeeeeeeeiiiiiiiinnnnooooooooouuuuuuuuuyyysااااااهيويكيهه01234567890123456789'),
      '[[:space:]]+', ' ', 'g')
  );
$$;
create or replace function app.questions_before_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.normalized_answer := public.normalize_answer_sql(new.correct_answer);
  new.question_text_ar := btrim(new.question_text_ar);
  new.correct_answer := btrim(new.correct_answer);
  new.updated_at := now();
  return new;
end;
$$;

create trigger questions_before_write before insert or update on public.questions
  for each row execute function app.questions_before_write();

-- ---------------------------------------------------------------------------
-- accepted_answers: aliases / spelling variations for a question's correct answer
-- ---------------------------------------------------------------------------
create table public.accepted_answers (
  id              uuid primary key default gen_random_uuid(),
  question_id     uuid not null references public.questions(id) on delete cascade,
  accepted_answer text not null,
  normalized      text not null,             -- filled by trigger
  language        text not null default 'ar' check (language in ('ar', 'en', 'fr', 'other')),
  answer_type     text not null default 'alias' check (answer_type in ('canonical', 'alias', 'transliteration', 'abbreviation', 'spelling')),
  created_at      timestamptz not null default now(),
  constraint accepted_answers_len check (char_length(accepted_answer) between 1 and 120)
);

create unique index accepted_answers_unique_idx on public.accepted_answers (question_id, normalized);
create index accepted_answers_question_idx on public.accepted_answers (question_id);
create index accepted_answers_normalized_idx on public.accepted_answers (normalized);

create or replace function app.accepted_answers_before_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.accepted_answer := btrim(new.accepted_answer);
  new.normalized := public.normalize_answer_sql(new.accepted_answer);
  return new;
end;
$$;

create trigger accepted_answers_before_write before insert or update on public.accepted_answers
  for each row execute function app.accepted_answers_before_write();

-- ---------------------------------------------------------------------------
-- Simulation guards (used by tests and, optionally, by admin tooling).
-- They let the engine's "is this submission equivalent to the real answer?"
-- check run with the real database at match time, when only a UUID and a
-- submitted string are available on the hot path.
-- ---------------------------------------------------------------------------
create table public.match_answer_guards (
  question_id    uuid primary key references public.questions(id) on delete cascade,
  answer         text not null,
  normalized     text not null,
  matched_alias  text,
  created_at     timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- keepalive_runs: audit log for the scheduled activity ping.
-- Written ONLY by a real user-scoped Data API request (role anon/authenticated),
-- never by a database-internal job. See 0005_keepalive.sql for why.
-- ---------------------------------------------------------------------------
create table public.keepalive_runs (
  id          bigint generated always as identity primary key,
  checked_at  timestamptz not null default now(),
  source      text not null default 'api',
  db_role     text not null default current_user,
  note        text
);

create index keepalive_runs_checked_at_idx on public.keepalive_runs (checked_at desc);
