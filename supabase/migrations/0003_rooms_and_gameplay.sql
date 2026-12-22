-- 0003_rooms_and_gameplay.sql
-- Room, player, round, answer and vote tables.
--
-- Security model for the whole game schema:
--   * Row Level Security is enabled and NO policies are created for anon/authenticated.
--   * Supabase grants ALL on public tables to anon/authenticated by default, and RLS is
--     the only thing that stops them; so we also revoke the grants explicitly.
--   => the Browser/Data API can read nothing here. Every read/write goes through the
--      server, which uses the postgres (service) connection and enforces permissions.

-- ---------------------------------------------------------------------------
-- rooms
-- ---------------------------------------------------------------------------
create table public.rooms (
  id                 uuid primary key default gen_random_uuid(),
  room_code          text not null,
  host_player_id     uuid,
  status             text not null default 'lobby'
                       check (status in ('lobby', 'playing', 'ended', 'expired')),
  settings           jsonb not null,
  current_round_id   uuid,
  current_round_number integer not null default 0,
  challenger_player_id uuid,
  pack_epoch         integer not null default 1,   -- increments when a Play Again starts; orders question packs
  pack_size          integer not null default 0,   -- questions drawn for the current pack
  state              jsonb not null default '{}'::jsonb,
  created_at         timestamptz not null default now(),
  started_at         timestamptz,
  ended_at           timestamptz,
  expires_at         timestamptz not null default now() + interval '2 hours',
  updated_at         timestamptz not null default now(),
  constraint rooms_code_key unique (room_code),
  constraint rooms_code_format check (room_code ~ '^[A-Z0-9]{6}$')
);

comment on column public.rooms.state is
  'Small mutable game state: { question_pack: uuid[], pack_index, last_category_id, scores_applied_rounds: uuid[], auto_advance: boolean, revision: integer }. rooms.status is the coarse status (lobby/playing/ended/expired); rounds.phase is the detailed phase of the current round.';

create index rooms_expires_idx on public.rooms (expires_at);
create index rooms_status_idx on public.rooms (status);

create trigger rooms_touch before update on public.rooms
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- room_players
-- ---------------------------------------------------------------------------
create table public.room_players (
  id                uuid primary key default gen_random_uuid(),
  room_id           uuid not null references public.rooms(id) on delete cascade,
  player_name       text not null,
  session_token_hash text not null,
  score             integer not null default 0,
  is_host           boolean not null default false,
  is_connected      boolean not null default true,
  kicked_at         timestamptz,
  joined_at         timestamptz not null default now(),
  last_seen_at      timestamptz not null default now(),
  constraint room_players_name_len check (char_length(player_name) between 1 and 24),
  constraint room_players_score_range check (score between 0 and 10000),
  constraint room_players_token_hash_key unique (session_token_hash),
  constraint room_players_room_name_key unique (room_id, player_name)
);

create index room_players_room_idx on public.room_players (room_id);
create index room_players_room_host_idx on public.room_players (room_id) where is_host;

-- A room has at most one host.
create unique index room_players_one_host_idx on public.room_players (room_id) where is_host;

alter table public.rooms
  add constraint rooms_host_player_fk
  foreign key (host_player_id) references public.room_players(id) on delete set null;

-- ---------------------------------------------------------------------------
-- rounds
-- ---------------------------------------------------------------------------
create table public.rounds (
  id                   uuid primary key default gen_random_uuid(),
  room_id              uuid not null references public.rooms(id) on delete cascade,
  round_number         integer not null check (round_number >= 1),
  pack_epoch           integer not null default 1,   -- which run of the room this round belongs to
  question_id          uuid references public.questions(id) on delete restrict,
  selected_category_id uuid references public.categories(id) on delete restrict,
  challenger_player_id uuid references public.room_players(id) on delete set null,
  status               text not null default 'choosing'
                         check (status in ('choosing', 'answering', 'voting', 'reveal', 'cancelled')),
  phase                text not null default 'choosing'
                         check (phase in ('choosing', 'answering', 'voting', 'reveal', 'ended')),
  phase_ends_at        timestamptz,
  started_at           timestamptz not null default now(),
  ends_at              timestamptz,
  answer_seconds       integer not null default 45,
  vote_seconds         integer not null default 30,
  option_count         integer not null default 0,
  correct_option_id    uuid,
  scored_at            timestamptz,
  scoring_version      integer,
  -- Round numbers restart for every Play Again, so uniqueness is per (room, game).
  constraint rounds_room_game_number_key unique (room_id, pack_epoch, round_number)
);

comment on column public.rounds.correct_option_id is
  'FK added after round_answers exists. The correct answer is only exposed to clients from the reveal phase onward.';

create index rounds_room_idx on public.rounds (room_id, pack_epoch, round_number);
create index rounds_open_phase_idx on public.rounds (phase_ends_at) where phase in ('answering', 'voting');

alter table public.rooms
  add constraint rooms_current_round_fk
  foreign key (current_round_id) references public.rounds(id) on delete set null;

-- ---------------------------------------------------------------------------
-- round_answers (the answer option itself)
-- ---------------------------------------------------------------------------
create table public.round_answers (
  id                uuid primary key default gen_random_uuid(),
  round_id          uuid not null references public.rounds(id) on delete cascade,
  submitted_answer  text not null,
  normalized_answer text not null,
  display_order     integer not null default 0,
  is_correct        boolean not null default false,
  created_at        timestamptz not null default now(),
  constraint round_answers_text_len check (char_length(submitted_answer) between 1 and 120),
  constraint round_answers_round_norm_key unique (round_id, normalized_answer),
  -- Deferred: game.shuffle_round_options() rewrites every row's order in place, which
  -- transiently duplicates values inside the transaction. Deferring the check to COMMIT
  -- keeps the invariant without forbidding the swap.
  constraint round_answers_round_order_key unique (round_id, display_order) deferrable initially deferred,
  constraint round_answers_round_id_id_key unique (round_id, id)
);

create index round_answers_round_idx on public.round_answers (round_id, display_order);

alter table public.rounds
  add constraint rounds_correct_option_fk
  foreign key (correct_option_id) references public.round_answers(id) on delete set null;

-- ---------------------------------------------------------------------------
-- round_answer_authors: which players wrote which option.
-- A merged option can have several authors (identical / near-identical answers).
-- ---------------------------------------------------------------------------
create table public.round_answer_authors (
  round_id  uuid not null references public.rounds(id) on delete cascade,
  player_id uuid not null references public.room_players(id) on delete cascade,
  answer_id uuid not null references public.round_answers(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (round_id, player_id)
);

create index round_answer_authors_answer_idx on public.round_answer_authors (round_id, answer_id);

-- ---------------------------------------------------------------------------
-- votes: one vote per voter per round; composite FK guarantees the option
-- belongs to the same round the vote belongs to.
-- ---------------------------------------------------------------------------
create table public.votes (
  id                 uuid primary key default gen_random_uuid(),
  round_id           uuid not null references public.rounds(id) on delete cascade,
  voter_player_id    uuid not null references public.room_players(id) on delete cascade,
  selected_answer_id uuid not null,
  created_at         timestamptz not null default now(),
  constraint votes_round_voter_key unique (round_id, voter_player_id),
  constraint votes_answer_in_round_fk
    foreign key (round_id, selected_answer_id)
    references public.round_answers (round_id, id) on delete cascade
);

create index votes_round_answer_idx on public.votes (round_id, selected_answer_id);
create index votes_voter_idx on public.votes (voter_player_id);

-- ---------------------------------------------------------------------------
-- round_results: one row per player per round. The primary key is what makes
-- scoring idempotent: a round can only ever award points once.
-- ---------------------------------------------------------------------------
create table public.round_results (
  round_id         uuid not null references public.rounds(id) on delete cascade,
  player_id        uuid not null references public.room_players(id) on delete cascade,
  points_correct   integer not null default 0,
  points_bluff     integer not null default 0,
  total_points     integer not null default 0,
  voted_for_answer boolean not null default false,
  was_correct_vote boolean not null default false,
  authored_answer_id uuid,
  created_at       timestamptz not null default now(),
  primary key (round_id, player_id)
);

create index round_results_player_idx on public.round_results (player_id);

-- ---------------------------------------------------------------------------
-- room_question_history: what has already been used in a room (survives replays)
-- ---------------------------------------------------------------------------
create table public.room_question_history (
  id                bigint generated always as identity primary key,
  room_id           uuid not null references public.rooms(id) on delete cascade,
  question_id       uuid not null references public.questions(id) on delete cascade,
  round_number      integer,
  pack_epoch        integer not null default 1,
  used_at           timestamptz not null default now(),
  constraint room_question_history_unique unique (room_id, question_id)
);

create index room_question_history_room_idx on public.room_question_history (room_id, used_at desc);
create index room_question_history_question_idx on public.room_question_history (question_id);

-- ---------------------------------------------------------------------------
-- room_events: an append-only, commit-ordered log used for realtime invalidation
-- and for the "something changed, refetch" signal on clients that missed a ping.
-- ---------------------------------------------------------------------------
create table public.room_events (
  seq        bigint generated always as identity primary key,
  room_id    uuid not null references public.rooms(id) on delete cascade,
  event_type text not null,
  payload    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index room_events_room_idx on public.room_events (room_id, seq desc);

-- ---------------------------------------------------------------------------
-- The room snapshot used after every realtime ping. One round trip, one consistent
-- view. Nothing in it is trusted by the server for decisions: it is display data.
-- ---------------------------------------------------------------------------
create or replace function public.room_snapshot(p_room_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_room   public.rooms;
  v_round  public.rounds;
  v_result jsonb;
begin
  select * into v_room from public.rooms where room_code = upper(btrim(p_room_code));
  if not found then
    return null;
  end if;

  if v_room.current_round_id is not null then
    select * into v_round from public.rounds where id = v_room.current_round_id;
  end if;

  select jsonb_build_object(
    'id', v_room.id,
    'code', v_room.room_code,
    'status', v_room.status,
    'revision', v_room.state ->> 'revision',
    'server_time', now(),
    'settings', v_room.settings,
    'host_player_id', v_room.host_player_id,
    'challenger_player_id', v_room.challenger_player_id,
    'round_number', v_room.current_round_number,
    'pack_epoch', v_room.pack_epoch,
    'pack_size', v_room.pack_size,
    'expires_at', v_room.expires_at,
    'created_at', v_room.created_at,
    'state', jsonb_build_object(
      'last_category_id', v_room.state -> 'last_category_id',
      'auto_advance', coalesce((v_room.state ->> 'auto_advance')::boolean, false),
      'scores_applied_rounds', coalesce(v_room.state -> 'scores_applied_rounds', '[]'::jsonb),
      'pack_remaining', greatest(0, v_room.pack_size - coalesce((v_room.state ->> 'pack_index')::int, 0))
    ),
    'players', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'name', p.player_name,
        'score', p.score,
        'is_host', p.is_host,
        'is_connected', p.is_connected,
        'joined_at', p.joined_at,
        'last_seen_at', p.last_seen_at
      ) order by p.joined_at, p.id)
      from public.room_players p
      where p.room_id = v_room.id and p.kicked_at is null
    ), '[]'::jsonb),
    'round', case
      when v_round.id is null then null
      else jsonb_build_object(
        'id', v_round.id,
        'round_number', v_round.round_number,
        'pack_epoch', v_round.pack_epoch,
        'status', v_round.status,
        'phase', v_round.phase,
        'phase_ends_at', coalesce(v_round.phase_ends_at, v_round.ends_at),
        'answer_seconds', v_round.answer_seconds,
        'vote_seconds', v_round.vote_seconds,
        'selected_category_id', v_round.selected_category_id,
        'challenger_player_id', v_round.challenger_player_id,
        -- question text is only exposed once the question has actually been drawn
        'question_text_ar', case when v_round.question_id is null then null
                                 else (select q.question_text_ar from public.questions q where q.id = v_round.question_id) end,
        'category', case when v_round.selected_category_id is null then null
                         else (select jsonb_build_object('id', c.id, 'name_ar', c.name_ar, 'name_en', c.name_en, 'icon', c.icon, 'slug', c.slug)
                               from public.categories c where c.id = v_round.selected_category_id) end,
        'explanation', case when v_round.phase in ('reveal', 'ended') then
                            (select q.explanation from public.questions q where q.id = v_round.question_id) end,
        -- the real answer + who wrote what: ONLY from reveal onward
        'correct_answer', case when v_round.phase in ('reveal', 'ended') then
                            (select q.correct_answer from public.questions q where q.id = v_round.question_id) end,
        'correct_option_id', case when v_round.phase in ('reveal', 'ended') then v_round.correct_option_id end,
        'scored', v_round.scored_at is not null,
        'options', case when v_round.phase in ('voting', 'reveal', 'ended') then coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', ra.id,
              'text', ra.submitted_answer,
              'normalized', ra.normalized_answer,
              'is_correct', case when v_round.phase in ('reveal', 'ended') then ra.is_correct else null end,
              'display_order', ra.display_order,
              'vote_count', case when v_round.phase in ('reveal', 'ended') then
                                  (select count(*) from public.votes v where v.round_id = v_round.id and v.selected_answer_id = ra.id)
                                 else null end,
              'authors', case when v_round.phase in ('reveal', 'ended') then coalesce((
                    select jsonb_agg(jsonb_build_object('player_id', a.player_id, 'player_name', pl.player_name) order by pl.player_name)
                    from public.round_answer_authors a
                    join public.room_players pl on pl.id = a.player_id
                    where a.round_id = v_round.id and a.answer_id = ra.id), '[]'::jsonb)
                else null end
            ) order by ra.display_order)
            from public.round_answers ra where ra.round_id = v_round.id
          ), '[]'::jsonb) else null end,
        'voters', case when v_round.phase in ('reveal', 'ended') then coalesce((
            select jsonb_agg(jsonb_build_object(
              'player_id', v.voter_player_id,
              'player_name', pl.player_name,
              'answer_id', v.selected_answer_id,
              'is_correct_vote', ra.is_correct
            ) order by pl.player_name)
            from public.votes v
            join public.room_players pl on pl.id = v.voter_player_id
            join public.round_answers ra on ra.id = v.selected_answer_id
            where v.round_id = v_round.id), '[]'::jsonb) else null end,
        'results', case when v_round.phase in ('reveal', 'ended') then coalesce((
            select jsonb_agg(jsonb_build_object(
              'player_id', rr.player_id,
              'player_name', pl.player_name,
              'points_correct', rr.points_correct,
              'points_bluff', rr.points_bluff,
              'total_points', rr.total_points,
              'was_correct_vote', rr.was_correct_vote,
              'voted_for_answer', rr.voted_for_answer,
              'authored_answer_id', rr.authored_answer_id
            ) order by rr.total_points desc, pl.player_name)
            from public.round_results rr
            join public.room_players pl on pl.id = rr.player_id
            where rr.round_id = v_round.id), '[]'::jsonb) else null end
      )
    end
  ) into v_result;

  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- RLS + grants for everything in this migration
-- ---------------------------------------------------------------------------
alter table public.rooms                  enable row level security;
alter table public.room_players           enable row level security;
alter table public.rounds                 enable row level security;
alter table public.round_answers          enable row level security;
alter table public.round_answer_authors   enable row level security;
alter table public.votes                  enable row level security;
alter table public.round_results          enable row level security;
alter table public.room_question_history  enable row level security;
alter table public.room_events            enable row level security;

revoke all on public.rooms, public.room_players, public.rounds, public.round_answers,
              public.round_answer_authors, public.votes, public.round_results,
              public.room_question_history, public.room_events
  from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

grant execute on function public.room_snapshot(text) to anon, authenticated, service_role;
