-- 0004_game_engine.sql
-- Server-authoritative game engine. Everything that can change game state lives here.
--
-- Design rules:
--   * Every mutating function locks its room row FOR UPDATE first, so two players
--     acting at the same instant are serialized by Postgres instead of racing.
--   * Every mutating function returns a bump (revision + event seq) so the API layer
--     knows exactly what to broadcast after the transaction commits.
--   * Scores are only ever written by game.round_award(), which is idempotent.
--   * Timers live on the server: a phase is over when now() >= phase_ends_at, whoever
--     asks next. A client clock can never decide an outcome.
--   * The correct answer never appears in any payload sent before the reveal phase.

-- ---------------------------------------------------------------------------
-- Rate-limit ledger (server-side only, no RLS needed because nobody can read it
-- through the Data API; grants are revoked below).
-- ---------------------------------------------------------------------------
create table public.client_activity_log (
  id         bigint generated always as identity primary key,
  action     text not null,
  client_key text not null,
  created_at timestamptz not null default now()
);

create index client_activity_log_key_idx on public.client_activity_log (client_key, action, created_at desc);
revoke all on public.client_activity_log from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

create or replace function game.rate_limit_check(p_action text, p_client_key text, p_max integer, p_window interval)
returns void
language plpgsql
as $$
declare
  v_count integer;
begin
  if p_client_key is null or p_client_key = '' then
    return;
  end if;
  select count(*) into v_count
  from public.client_activity_log
  where client_key = p_client_key
    and action = p_action
    and created_at > now() - p_window;
  if v_count >= p_max then
    raise exception 'rate_limited';
  end if;
  insert into public.client_activity_log (action, client_key) values (p_action, p_client_key);
end;
$$;

-- ---------------------------------------------------------------------------
-- Small helpers
-- ---------------------------------------------------------------------------
create or replace function game.default_settings()
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'rounds', 3,
    'answer_seconds', 60,
    'vote_seconds', 30,
    'max_players', 15,
    'difficulty', 'mixed',
    'category_ids', '[]'::jsonb,
    'allow_late_join', false,
    'auto_advance', true
  );
$$;

create or replace function game.clean_player_name(p_name text)
returns text
language plpgsql
immutable
as $$
declare
  v_name text;
begin
  v_name := regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', '', 'g');
  v_name := regexp_replace(v_name, '[[:space:]]+', ' ', 'g');
  v_name := btrim(v_name);
  return v_name;
end;
$$;

-- Validates and normalizes a settings object. Raises `invalid_settings:<field>`.
create or replace function game.validate_settings(p_settings jsonb, p_current_players integer default 1)
returns jsonb
language plpgsql
immutable
as $$
declare
  v            jsonb := game.default_settings() || coalesce(p_settings, '{}'::jsonb);
  v_categories jsonb;
  v_cat_count  integer;
begin
  if jsonb_typeof(v -> 'rounds') <> 'number' or (v ->> 'rounds')::int not between 1 and 20 then
    raise exception 'invalid_settings:rounds';
  end if;
  if (v ->> 'answer_seconds')::int not between 15 and 150 then
    raise exception 'invalid_settings:answer_seconds';
  end if;
  if (v ->> 'vote_seconds')::int not between 10 and 90 then
    raise exception 'invalid_settings:vote_seconds';
  end if;
  if (v ->> 'max_players')::int not between 2 and 15 then
    raise exception 'invalid_settings:max_players';
  end if;
  if (v ->> 'max_players')::int < coalesce(p_current_players, 1) then
    raise exception 'invalid_settings:max_players_below_current_players';
  end if;
  if (v ->> 'difficulty') not in ('easy', 'medium', 'hard', 'mixed') then
    raise exception 'invalid_settings:difficulty';
  end if;

  v_categories := v -> 'category_ids';
  if v_categories is null or jsonb_typeof(v_categories) not in ('array') then
    raise exception 'invalid_settings:category_ids';
  end if;
  select count(*) into v_cat_count from jsonb_array_elements_text(v_categories) x;
  if v_cat_count < 1 then
    raise exception 'invalid_settings:category_ids';
  end if;
  if v_cat_count > 20 then
    raise exception 'invalid_settings:category_ids';
  end if;
  -- every id must be a syntactically valid uuid that exists and is active
  if exists (
    select 1 from jsonb_array_elements_text(v_categories) x
    where (x.value !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
       or not exists (select 1 from public.categories c where c.id::text = x.value and c.is_active)
  ) then
    raise exception 'invalid_settings:category_ids';
  end if;

  if jsonb_typeof(coalesce(v -> 'allow_late_join', 'false'::jsonb)) <> 'boolean' then
    raise exception 'invalid_settings:allow_late_join';
  end if;
  if jsonb_typeof(coalesce(v -> 'auto_advance', 'false'::jsonb)) <> 'boolean' then
    raise exception 'invalid_settings:auto_advance';
  end if;

  return v
    || jsonb_build_object(
         'rounds', (v ->> 'rounds')::int,
         'answer_seconds', (v ->> 'answer_seconds')::int,
         'vote_seconds', (v ->> 'vote_seconds')::int,
         'max_players', (v ->> 'max_players')::int,
         'allow_late_join', coalesce((v ->> 'allow_late_join')::boolean, false),
         'auto_advance', coalesce((v ->> 'auto_advance')::boolean, true)
       );
end;
$$;

create or replace function game.generate_room_code()
returns text
language plpgsql
volatile
as $$
declare
  -- No I, L, O, 0, 1: codes get typed by hand and read off a screen.
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_code   text := '';
  i        integer;
begin
  for i in 1..6 loop
    v_code := v_code || substr(alphabet, game.random_below(length(alphabet)) + 1, 1);
  end loop;
  return v_code;
end;
$$;

create or replace function game.lock_room(p_room_code text)
returns public.rooms
language plpgsql
as $$
declare
  v_room public.rooms;
begin
  select * into v_room
  from public.rooms
  where room_code = upper(btrim(coalesce(p_room_code, '')))
  for update;
  if not found then
    raise exception 'room_not_found';
  end if;
  if v_room.status = 'expired' or v_room.expires_at <= now() then
    raise exception 'room_expired';
  end if;
  return v_room;
end;
$$;

create or replace function game.player_by_token(p_token_hash text)
returns public.room_players
language plpgsql
stable
as $$
declare
  v_player public.room_players;
begin
  if p_token_hash is null or p_token_hash = '' then
    raise exception 'unauthorized';
  end if;
  select * into v_player from public.room_players where session_token_hash = p_token_hash;
  if not found then
    raise exception 'unauthorized';
  end if;
  return v_player;
end;
$$;

create or replace function game.player_in_room(p_token_hash text, p_room_id uuid)
returns public.room_players
language plpgsql
as $$
declare
  v_player public.room_players;
begin
  v_player := game.player_by_token(p_token_hash);
  if v_player.room_id <> p_room_id then
    raise exception 'unauthorized';
  end if;
  if v_player.kicked_at is not null then
    raise exception 'kicked';
  end if;
  return v_player;
end;
$$;

create or replace function game.require_host(p_player public.room_players)
returns void
language plpgsql
stable
as $$
begin
  if not p_player.is_host then
    raise exception 'not_host';
  end if;
end;
$$;

create or replace function game.active_player_count(p_room_id uuid)
returns integer
language sql
stable
as $$
  select count(*)::integer from public.room_players where room_id = p_room_id and kicked_at is null;
$$;

-- Records a state change: bumps the room revision and appends an event row.
-- The API layer broadcasts only after the surrounding transaction commits.
create or replace function game.bump_room(p_room_id uuid, p_event text, p_payload jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
as $$
declare
  v_rev integer;
  v_seq bigint;
begin
  update public.rooms
     set state = jsonb_set(
           coalesce(state, '{}'::jsonb),
           '{revision}',
           to_jsonb(coalesce((state ->> 'revision')::int, 0) + 1)
         )
   where id = p_room_id
  returning (state ->> 'revision')::int into v_rev;

  insert into public.room_events (room_id, event_type, payload)
  values (p_room_id, p_event, coalesce(p_payload, '{}'::jsonb))
  returning seq into v_seq;

  return jsonb_build_object('revision', v_rev, 'seq', v_seq, 'event', p_event);
end;
$$;

-- ---------------------------------------------------------------------------
-- Question selection
-- ---------------------------------------------------------------------------
-- A "pack" is an ordered, pre-sorted list of question ids built once per run.
-- Ordering: never-used-in-this-room first, then globally least-used, then least
-- recently used, then random. That gives no-repeat-within-a-room, spread across
-- rooms, and O(1) draws afterwards instead of a random scan per round.
--
-- If every eligible question has already been used in this room, the pack falls
-- back to all eligible questions so a room can never get stuck.
create or replace function game.build_question_pack(p_room public.rooms)
returns integer
language plpgsql
as $$
declare
  v_difficulty text := coalesce(p_room.settings ->> 'difficulty', 'mixed');
  v_ids        uuid[];
  v_count      integer;
begin
  select array_agg(s.id) into v_ids
  from (
    select q.id
    from public.questions q
    where q.is_active
      and (v_difficulty = 'mixed' or q.difficulty = v_difficulty)
      and (
        q.category_id::text in (select jsonb_array_elements_text(p_room.settings -> 'category_ids'))
        or q.subcategory_id::text in (select jsonb_array_elements_text(p_room.settings -> 'category_ids'))
      )
      and not exists (
        select 1 from public.room_question_history h
        where h.room_id = p_room.id and h.question_id = q.id
      )
    order by q.usage_count asc, q.last_used_at asc nulls first, random()
    limit 150
  ) s;

  if v_ids is null then
    -- Pool exhausted for this room: recycle the least recently used questions.
    select array_agg(s.id) into v_ids
    from (
      select q.id
      from public.questions q
      where q.is_active
        and (v_difficulty = 'mixed' or q.difficulty = v_difficulty)
        and (
          q.category_id::text in (select jsonb_array_elements_text(p_room.settings -> 'category_ids'))
          or q.subcategory_id::text in (select jsonb_array_elements_text(p_room.settings -> 'category_ids'))
        )
      order by q.last_used_at asc nulls first, q.usage_count asc, random()
      limit 150
    ) s;
  end if;

  v_count := coalesce(array_length(v_ids, 1), 0);

  update public.rooms
     set state = jsonb_set(
           jsonb_set(
             coalesce(state, '{}'::jsonb),
             '{question_pack}',
             to_jsonb(coalesce(v_ids, '{}'::uuid[]))
           ),
           '{pack_index}', '0'::jsonb
         ),
         pack_size = v_count
   where id = p_room.id;

  return v_count;
end;
$$;

-- Draws the next question for a category, consuming it from the pack.
-- Returns null when the category has no usable active question at all.
create or replace function game.draw_question(p_room_id uuid, p_category_id uuid)
returns uuid
language plpgsql
as $$
declare
  v_room     public.rooms;
  v_pack     jsonb;
  v_len      integer;
  v_index    integer;
  v_qid      uuid;
  v_rebuilt  boolean := false;
  i          integer;
begin
  select * into v_room from public.rooms where id = p_room_id;

  loop
    v_pack  := coalesce(v_room.state -> 'question_pack', '[]'::jsonb);
    v_len   := jsonb_array_length(v_pack);
    v_index := coalesce((v_room.state ->> 'pack_index')::int, 0);

    if v_len = 0 or v_index >= v_len then
      if v_rebuilt then
        return null;
      end if;
      perform game.build_question_pack(v_room);
      v_rebuilt := true;
      select * into v_room from public.rooms where id = p_room_id;
      continue;
    end if;

    for i in v_index .. (v_len - 1) loop
      v_qid := (v_pack ->> i)::uuid;
      if exists (
        select 1
        from public.questions q
        where q.id = v_qid
          and q.is_active
          and (coalesce(v_room.settings ->> 'difficulty', 'mixed') = 'mixed'
               or q.difficulty = v_room.settings ->> 'difficulty')
          and (q.category_id = p_category_id or q.subcategory_id = p_category_id)
          and not exists (
            select 1 from public.room_question_history h
            where h.room_id = p_room_id and h.question_id = q.id
          )
      ) then
        update public.rooms
           set state = jsonb_set(state, '{pack_index}', to_jsonb(i + 1))
         where id = p_room_id;
        return v_qid;
      end if;
    end loop;

    if v_rebuilt then
      return null;
    end if;
    -- Nothing usable later in the pack for this category: rebuild once and retry.
    perform game.build_question_pack(v_room);
    v_rebuilt := true;
    select * into v_room from public.rooms where id = p_room_id;
  end loop;
end;
$$;

-- Graceful degradation: when a room has already used every eligible active question
-- (a tiny pool, or a group that replays the same room many times) we reuse the least
-- recently used one instead of stalling the game.
create or replace function game.recycle_question(p_room_id uuid, p_category_id uuid)
returns uuid
language plpgsql
as $$
declare
  v_room       public.rooms;
  v_difficulty text;
  v_qid        uuid;
begin
  select * into v_room from public.rooms where id = p_room_id;
  v_difficulty := coalesce(v_room.settings ->> 'difficulty', 'mixed');

  select q.id into v_qid
  from public.questions q
  left join public.room_question_history h
    on h.question_id = q.id and h.room_id = p_room_id
  where q.is_active
    and (v_difficulty = 'mixed' or q.difficulty = v_difficulty)
    and (q.category_id = p_category_id or q.subcategory_id = p_category_id)
  order by h.used_at asc nulls first, q.last_used_at asc nulls first, q.usage_count asc, random()
  limit 1;

  return v_qid;
end;
$$;

-- ---------------------------------------------------------------------------
-- Rooms
-- ---------------------------------------------------------------------------
create or replace function game.room_create(
  p_player_name text,
  p_token_hash  text,
  p_settings    jsonb,
  p_client_key  text default null
)
returns jsonb
language plpgsql
as $$
declare
  v_name     text := game.clean_player_name(p_player_name);
  v_settings jsonb;
  v_room_id  uuid;
  v_code     text;
  v_player_id uuid;
  v_bump     jsonb;
  v_attempt  integer;
begin
  if v_name = '' or char_length(v_name) > 24 then
    raise exception 'invalid_name';
  end if;
  if p_token_hash is null or char_length(p_token_hash) < 32 then
    raise exception 'invalid_token';
  end if;

  perform game.rate_limit_check('room_create', p_client_key, 12, interval '1 hour');
  perform game.rate_limit_check('room_create', p_token_hash, 6, interval '1 hour');

  v_settings := game.validate_settings(p_settings, 1);

  v_code := null;
  for v_attempt in 1..25 loop
    v_code := game.generate_room_code();
    begin
      insert into public.rooms (room_code, settings, status, expires_at, state)
      values (v_code, v_settings, 'lobby', now() + interval '2 hours',
              jsonb_build_object('revision', 0, 'pack_index', 0, 'question_pack', '[]'::jsonb,
                                 'scores_applied_rounds', '[]'::jsonb))
      returning id into v_room_id;
      exit;
    exception when unique_violation then
      v_code := null;
    end;
  end loop;

  if v_code is null then
    raise exception 'could_not_allocate_room';
  end if;

  insert into public.room_players (room_id, player_name, session_token_hash, is_host)
  values (v_room_id, v_name, p_token_hash, true)
  returning id into v_player_id;

  update public.rooms set host_player_id = v_player_id, challenger_player_id = v_player_id where id = v_room_id;

  v_bump := game.bump_room(v_room_id, 'room_created', jsonb_build_object('host_player_id', v_player_id));

  return jsonb_build_object(
    'room_id', v_room_id,
    'room_code', v_code,
    'player_id', v_player_id,
    'revision', v_bump -> 'revision',
    'seq', v_bump -> 'seq'
  );
end;
$$;

create or replace function game.room_join(
  p_room_code   text,
  p_player_name text,
  p_token_hash  text,
  p_client_key  text default null
)
returns jsonb
language plpgsql
as $$
declare
  v_name      text := game.clean_player_name(p_player_name);
  v_room      public.rooms;
  v_player_id uuid;
  v_count     integer;
  v_bump      jsonb;
begin
  if v_name = '' or char_length(v_name) > 24 then
    raise exception 'invalid_name';
  end if;
  if p_token_hash is null or char_length(p_token_hash) < 32 then
    raise exception 'invalid_token';
  end if;

  perform game.rate_limit_check('room_join', p_client_key, 60, interval '10 minutes');
  perform game.rate_limit_check('room_join', p_token_hash, 15, interval '10 minutes');

  v_room := game.lock_room(p_room_code);

  -- The same session (same token) rejoining the same room is a reconnect, not a new player.
  select id into v_player_id from public.room_players
   where room_id = v_room.id and session_token_hash = p_token_hash;
  if v_player_id is not null then
    update public.room_players
       set is_connected = true, last_seen_at = now(), kicked_at = null
     where id = v_player_id;
    v_bump := game.bump_room(v_room.id, 'player_reconnected', jsonb_build_object('player_id', v_player_id));
    return jsonb_build_object('room_id', v_room.id, 'room_code', v_room.room_code, 'player_id', v_player_id,
                              'reconnected', true, 'revision', v_bump -> 'revision', 'seq', v_bump -> 'seq');
  end if;

  if v_room.status = 'playing' and not coalesce((v_room.settings ->> 'allow_late_join')::boolean, false) then
    raise exception 'game_in_progress';
  end if;

  if exists (
    select 1 from public.room_players
    where room_id = v_room.id and kicked_at is null
      and lower(player_name) = lower(v_name)
  ) then
    raise exception 'name_taken';
  end if;

  v_count := game.active_player_count(v_room.id);
  if v_count >= (v_room.settings ->> 'max_players')::int then
    raise exception 'room_full';
  end if;

  if v_count >= 15 then
    raise exception 'room_full';
  end if;

  insert into public.room_players (room_id, player_name, session_token_hash)
  values (v_room.id, v_name, p_token_hash)
  returning id into v_player_id;

  if v_room.host_player_id is null then
    update public.room_players set is_host = true where id = v_player_id;
    update public.rooms set host_player_id = v_player_id where id = v_room.id;
  end if;

  update public.rooms set expires_at = greatest(expires_at, now() + interval '2 hours') where id = v_room.id;

  v_bump := game.bump_room(v_room.id, 'player_joined', jsonb_build_object('player_id', v_player_id));

  return jsonb_build_object('room_id', v_room.id, 'room_code', v_room.room_code, 'player_id', v_player_id,
                            'reconnected', false, 'revision', v_bump -> 'revision', 'seq', v_bump -> 'seq');
end;
$$;

create or replace function game.room_leave(p_token_hash text)
returns jsonb
language plpgsql
as $$
declare
  v_player public.room_players;
  v_room   public.rooms;
  v_new_host uuid;
begin
  v_player := game.player_by_token(p_token_hash);
  v_room := game.lock_room((select room_code from public.rooms where id = v_player.room_id));

  update public.room_players
     set is_connected = false, last_seen_at = now()
   where id = v_player.id;

  if v_player.is_host then
    -- Host dropped: hand the room to the earliest-joined player still connected.
    select id into v_new_host
    from public.room_players
    where room_id = v_room.id and kicked_at is null and id <> v_player.id and is_connected
    order by joined_at asc, id asc
    limit 1;

    if v_new_host is not null then
      update public.room_players set is_host = false where room_id = v_room.id and is_host;
      update public.room_players set is_host = true where id = v_new_host;
      update public.rooms set host_player_id = v_new_host where id = v_room.id;
      return game.bump_room(v_room.id, 'host_changed', jsonb_build_object('host_player_id', v_new_host));
    end if;
  end if;

  return game.bump_room(v_room.id, 'player_left', jsonb_build_object('player_id', v_player.id));
end;
$$;

create or replace function game.player_reconnect(p_token_hash text)
returns jsonb
language plpgsql
as $$
declare
  v_player public.room_players;
  v_room   public.rooms;
begin
  v_player := game.player_by_token(p_token_hash);
  if v_player.kicked_at is not null then
    raise exception 'kicked';
  end if;
  v_room := game.lock_room((select room_code from public.rooms where id = v_player.room_id));

  update public.room_players
     set is_connected = true, last_seen_at = now()
   where id = v_player.id;

  return game.bump_room(v_room.id, 'player_reconnected', jsonb_build_object('player_id', v_player.id));
end;
$$;

create or replace function game.player_heartbeat(p_token_hash text)
returns void
language plpgsql
as $$
begin
  update public.room_players
     set last_seen_at = now(), is_connected = true
   where session_token_hash = p_token_hash and kicked_at is null;
end;
$$;

create or replace function game.player_kick(p_token_hash text, p_player_id uuid)
returns jsonb
language plpgsql
as $$
declare
  v_actor public.room_players;
  v_room  public.rooms;
  v_target public.room_players;
begin
  v_actor := game.player_by_token(p_token_hash);
  v_room := game.lock_room((select room_code from public.rooms where id = v_actor.room_id));
  v_actor := game.player_in_room(p_token_hash, v_room.id);
  perform game.require_host(v_actor);

  select * into v_target from public.room_players where id = p_player_id and room_id = v_room.id;
  if not found then
    raise exception 'player_not_found';
  end if;
  if v_target.is_host then
    raise exception 'cannot_kick_host';
  end if;
  if v_target.kicked_at is not null then
    return game.bump_room(v_room.id, 'player_kicked', jsonb_build_object('player_id', p_player_id));
  end if;

  update public.room_players set kicked_at = now(), is_connected = false where id = p_player_id;
  return game.bump_room(v_room.id, 'player_kicked', jsonb_build_object('player_id', p_player_id));
end;
$$;

create or replace function game.settings_update(p_token_hash text, p_settings jsonb)
returns jsonb
language plpgsql
as $$
declare
  v_actor    public.room_players;
  v_room     public.rooms;
  v_settings jsonb;
begin
  v_actor := game.player_by_token(p_token_hash);
  v_room := game.lock_room((select room_code from public.rooms where id = v_actor.room_id));
  v_actor := game.player_in_room(p_token_hash, v_room.id);
  perform game.require_host(v_actor);

  if v_room.status <> 'lobby' then
    raise exception 'settings_locked';
  end if;

  v_settings := game.validate_settings(p_settings, game.active_player_count(v_room.id));

  update public.rooms set settings = v_settings where id = v_room.id;
  -- A settings change can change which questions are eligible: drop the prepared pack.
  update public.rooms
     set state = jsonb_set(jsonb_set(state, '{question_pack}', '[]'::jsonb), '{pack_index}', '0'::jsonb),
         pack_size = 0
   where id = v_room.id;

  return game.bump_room(v_room.id, 'settings_updated', '{}'::jsonb);
end;
$$;

-- The host may open or close late joining at any time, including mid-game.
create or replace function game.room_set_late_join(p_token_hash text, p_allow boolean)
returns jsonb
language plpgsql
as $$
declare
  v_actor public.room_players;
  v_room  public.rooms;
begin
  v_actor := game.player_by_token(p_token_hash);
  v_room := game.lock_room((select room_code from public.rooms where id = v_actor.room_id));
  v_actor := game.player_in_room(p_token_hash, v_room.id);
  perform game.require_host(v_actor);

  update public.rooms
     set settings = jsonb_set(settings, '{allow_late_join}', to_jsonb(coalesce(p_allow, false)))
   where id = v_room.id;

  return game.bump_room(v_room.id, 'settings_updated', jsonb_build_object('allow_late_join', p_allow));
end;
$$;

-- ---------------------------------------------------------------------------
-- Round lifecycle
-- ---------------------------------------------------------------------------

-- Starts the next round. Host only.
--   p_category_id : one of room.settings.category_ids
--   p_question_id : optional (tests / admin). null => draw from the pack.
create or replace function game.round_start(
  p_token_hash  text,
  p_category_id uuid,
  p_question_id uuid default null
)
returns jsonb
language plpgsql
as $$
declare
  v_actor      public.room_players;
  v_room       public.rooms;
  v_round      public.rounds;
  v_question   public.questions;
  v_qid        uuid;
  v_round_no   integer;
  v_player_no  integer;
  v_challenger uuid;
  v_bump       jsonb;
  v_phase_ends timestamptz;
begin
  v_actor := game.player_by_token(p_token_hash);
  v_room := game.lock_room((select room_code from public.rooms where id = v_actor.room_id));
  v_actor := game.player_in_room(p_token_hash, v_room.id);

  if v_room.status not in ('lobby', 'playing') then
    raise exception 'invalid_room_status';
  end if;

  if v_room.current_round_id is not null then
    select * into v_round from public.rounds where id = v_room.current_round_id;
    if v_round.phase in ('answering', 'voting') then
      raise exception 'round_in_progress';
    end if;
    if v_round.phase = 'choosing' then
      raise exception 'round_in_progress';
    end if;
  end if;

  if v_room.status = 'lobby' then
    if game.active_player_count(v_room.id) < 2 then
      raise exception 'not_enough_players';
    end if;
  end if;

  if (v_room.settings ->> 'rounds')::int <= v_room.current_round_number then
    raise exception 'no_rounds_left';
  end if;

  if p_category_id is null
     or p_category_id::text not in (select jsonb_array_elements_text(v_room.settings -> 'category_ids')) then
    raise exception 'invalid_category';
  end if;
  if not exists (select 1 from public.categories c where c.id = p_category_id and c.is_active) then
    raise exception 'invalid_category';
  end if;

  if p_question_id is null then
    v_qid := game.draw_question(v_room.id, p_category_id);
    if v_qid is null then
      -- Every eligible question has already been used in this room: recycle instead of
      -- dead-ending the game. The room keeps its history and the least recently used
      -- question comes back.
      v_qid := game.recycle_question(v_room.id, p_category_id);
    end if;
    if v_qid is null then
      raise exception 'no_questions_available';
    end if;
  else
    select * into v_question from public.questions where id = p_question_id;
    if not found or not v_question.is_active then
      raise exception 'invalid_question';
    end if;
    if v_question.category_id <> p_category_id and coalesce(v_question.subcategory_id, '00000000-0000-0000-0000-000000000000'::uuid) <> p_category_id then
      raise exception 'question_category_mismatch';
    end if;
    if exists (select 1 from public.room_question_history h where h.room_id = v_room.id and h.question_id = p_question_id) then
      raise exception 'question_already_used';
    end if;
    v_qid := p_question_id;
  end if;

  v_round_no  := v_room.current_round_number + 1;

  -- Challenger rotates through the players in join order. With two players that is
  -- simply alternating; nobody gets to pick twice before everyone has picked once.
  select count(*) into v_player_no from public.room_players where room_id = v_room.id and kicked_at is null;
  select id into v_challenger
  from public.room_players
  where room_id = v_room.id and kicked_at is null
  order by joined_at asc, id asc
  offset ((v_round_no - 1) % greatest(v_player_no, 1))
  limit 1;

  -- The turn system: the round's challenger picks the category. The host can always
  -- act as a fallback (for example when the challenger has disconnected).
  if not (v_actor.is_host or v_actor.id = v_challenger) then
    raise exception 'not_challenger';
  end if;

  v_phase_ends := now() + make_interval(secs => (v_room.settings ->> 'answer_seconds')::int);

  insert into public.rounds (
    room_id, round_number, pack_epoch, question_id, selected_category_id, challenger_player_id,
    status, phase, phase_ends_at, ends_at, answer_seconds, vote_seconds
  ) values (
    v_room.id, v_round_no, v_room.pack_epoch, v_qid, p_category_id, v_challenger,
    'answering', 'answering', v_phase_ends, v_phase_ends,
    (v_room.settings ->> 'answer_seconds')::int, (v_room.settings ->> 'vote_seconds')::int
  )
  returning * into v_round;

  insert into public.room_question_history (room_id, question_id, round_number, pack_epoch)
  values (v_room.id, v_qid, v_round_no, v_room.pack_epoch)
  on conflict (room_id, question_id) do nothing;

  update public.questions
     set usage_count = usage_count + 1, last_used_at = now()
   where id = v_qid;

  update public.rooms
     set status = 'playing',
         started_at = coalesce(started_at, now()),
         current_round_id = v_round.id,
         current_round_number = v_round_no,
         challenger_player_id = v_challenger,
         expires_at = greatest(expires_at, now() + interval '6 hours')
   where id = v_room.id;

  v_bump := game.bump_room(v_room.id, 'question_started', jsonb_build_object(
    'round_number', v_round_no,
    'round_id', v_round.id,
    'category_id', p_category_id
  ));

  return jsonb_build_object(
    'round_id', v_round.id,
    'round_number', v_round_no,
    'phase', 'answering',
    'phase_ends_at', v_phase_ends,
    'challenger_player_id', v_challenger,
    'revision', v_bump -> 'revision',
    'seq', v_bump -> 'seq'
  );
end;
$$;

-- Submits an answer during the answering phase. Idempotent for the same text.
create or replace function game.round_answer(
  p_token_hash   text,
  p_answer       text,
  p_normalized   text,
  p_is_equivalent boolean default false
)
returns jsonb
language plpgsql
as $$
declare
  v_actor    public.room_players;
  v_room     public.rooms;
  v_round    public.rounds;
  v_answer   text;
  v_norm     text;
  v_existing record;
  v_answer_id uuid;
  v_is_correct boolean := false;
  v_order    integer;
  v_bump     jsonb;
begin
  v_actor := game.player_by_token(p_token_hash);
  v_room := game.lock_room((select room_code from public.rooms where id = v_actor.room_id));
  v_actor := game.player_in_room(p_token_hash, v_room.id);

  if v_room.status <> 'playing' or v_room.current_round_id is null then
    raise exception 'no_active_round';
  end if;

  select * into v_round from public.rounds where id = v_room.current_round_id;
  if v_round.phase <> 'answering' then
    raise exception 'phase_ended';
  end if;
  if now() >= v_round.phase_ends_at then
    raise exception 'phase_ended';
  end if;

  v_answer := regexp_replace(coalesce(p_answer, ''), '[[:cntrl:]]', '', 'g');
  v_answer := btrim(regexp_replace(v_answer, '[[:space:]]+', ' ', 'g'));
  v_norm   := btrim(coalesce(p_normalized, ''));

  if char_length(v_answer) < 1 or char_length(v_answer) > 120 or v_norm = '' then
    raise exception 'invalid_answer';
  end if;

  -- Already answered this round?
  select a.answer_id, ra.normalized_answer into v_existing
  from public.round_answer_authors a
  join public.round_answers ra on ra.id = a.answer_id
  where a.round_id = v_round.id and a.player_id = v_actor.id;

  if found then
    if v_existing.normalized_answer = v_norm or p_is_equivalent then
      return jsonb_build_object('answer_id', v_existing.answer_id, 'idempotent', true, 'option_count', v_round.option_count);
    end if;
    raise exception 'already_answered';
  end if;

  -- 1) Does an option with this exact normalized text already exist?
  select id, is_correct into v_answer_id, v_is_correct
  from public.round_answers
  where round_id = v_round.id and normalized_answer = v_norm;

  if found then
    v_is_correct := v_is_correct or coalesce(p_is_equivalent, false);
  end if;

  -- 2) Equivalent to the real answer? Merge into the genuine option.
  if v_answer_id is null and coalesce(p_is_equivalent, false) then
    select id, is_correct into v_answer_id, v_is_correct
    from public.round_answers
    where round_id = v_round.id and is_correct = true
    limit 1;
  end if;

  -- 3) No option yet: create one.
  if v_answer_id is null then
    select coalesce(max(display_order), 0) + 1 into v_order
    from public.round_answers where round_id = v_round.id;

    insert into public.round_answers (round_id, submitted_answer, normalized_answer, display_order, is_correct)
    values (v_round.id, v_answer, v_norm, v_order, coalesce(p_is_equivalent, false))
    returning id into v_answer_id;

    v_is_correct := coalesce(p_is_equivalent, false);

    update public.rounds
       set option_count = option_count + 1,
           correct_option_id = case when v_is_correct then coalesce(correct_option_id, v_answer_id) else correct_option_id end
     where id = v_round.id;
  else
    update public.rounds
       set correct_option_id = case when v_is_correct then coalesce(correct_option_id, v_answer_id) else correct_option_id end
     where id = v_round.id;
  end if;

  insert into public.round_answer_authors (round_id, player_id, answer_id)
  values (v_round.id, v_actor.id, v_answer_id)
  on conflict (round_id, player_id) do nothing;

  v_bump := game.bump_room(v_room.id, 'answer_submitted', jsonb_build_object('player_id', v_actor.id));

  select option_count into v_order from public.rounds where id = v_round.id;

  return jsonb_build_object(
    'answer_id', v_answer_id,
    'idempotent', false,
    'option_count', v_order,
    'revision', v_bump -> 'revision',
    'seq', v_bump -> 'seq'
  );
end;
$$;

-- Idempotent scoring. Awards points for a round exactly once.
create or replace function game.round_award(p_round_id uuid)
returns jsonb
language plpgsql
as $$
declare
  v_round    public.rounds;
  v_awarded  integer := 0;
begin
  select * into v_round from public.rounds where id = p_round_id for update;
  if not found then
    raise exception 'round_not_found';
  end if;
  if v_round.scored_at is not null then
    return jsonb_build_object('awarded', 0, 'already_scored', true);
  end if;

  -- +2 for voting for the true answer.
  -- +1 per other player who voted for an answer you authored, EXCEPT when that answer
  -- is the true answer: the true answer is not a bluff, so it never earns bluff points.
  with computed as (
    select
      p.id as player_id,
      case
        when exists (
          select 1 from public.votes v
          where v.round_id = v_round.id
            and v.voter_player_id = p.id
            and v.selected_answer_id = v_round.correct_option_id
        ) then 2 else 0
      end as points_correct,
      coalesce((
        select count(*)
        from public.votes v
        join public.round_answer_authors a
          on a.round_id = v.round_id and a.answer_id = v.selected_answer_id
        join public.round_answers ra on ra.id = v.selected_answer_id
        where v.round_id = v_round.id
          and a.player_id = p.id
          and v.voter_player_id <> p.id
          and coalesce(ra.is_correct, false) = false
      ), 0)::integer as points_bluff,
      exists (select 1 from public.votes v where v.round_id = v_round.id and v.voter_player_id = p.id) as voted,
      exists (
        select 1 from public.votes v
        where v.round_id = v_round.id and v.voter_player_id = p.id and v.selected_answer_id = v_round.correct_option_id
      ) as was_correct,
      (select a.answer_id from public.round_answer_authors a where a.round_id = v_round.id and a.player_id = p.id limit 1) as authored
    from public.room_players p
    where p.room_id = v_round.room_id and p.kicked_at is null
  ),
  inserted as (
    insert into public.round_results (
      round_id, player_id, points_correct, points_bluff, total_points,
      voted_for_answer, was_correct_vote, authored_answer_id
    )
    select v_round.id, c.player_id, c.points_correct, c.points_bluff, c.points_correct + c.points_bluff,
           c.voted, c.was_correct, c.authored
    from computed c
    on conflict (round_id, player_id) do nothing
    returning player_id, total_points
  )
  update public.room_players p
     set score = p.score + i.total_points
    from inserted i
   where p.id = i.player_id;

  select count(*) into v_awarded from public.round_results where round_id = v_round.id;

  update public.rounds
     set scored_at = now(), scoring_version = 1
   where id = v_round.id;

  update public.rooms
     set state = jsonb_set(
           coalesce(state, '{}'::jsonb),
           '{scores_applied_rounds}',
           coalesce(state -> 'scores_applied_rounds', '[]'::jsonb) || to_jsonb(v_round.id::text)
         )
   where id = v_round.room_id;

  return jsonb_build_object('awarded', v_awarded, 'already_scored', false);
end;
$$;

-- Moves the current round to its next phase when the phase is over (or when the host
-- pushes it forward). Safe to call repeatedly from anywhere, by anyone in the room.
--   p_actor_hash : host token, or null for an automatic/expiry check
--   p_force      : host explicitly asks to move on (skips waiting for stragglers)
create or replace function game.round_advance(
  p_room_code   text,
  p_actor_hash  text default null,
  p_force       boolean default false
)
returns jsonb
language plpgsql
as $$
declare
  v_room      public.rooms;
  v_round     public.rounds;
  v_active    integer;
  v_answered  integer;
  v_votes     integer;
  v_eligible  integer;
  v_expired   boolean;
  v_is_host   boolean := false;
  v_next      text;
  v_bump      jsonb;
  v_score     jsonb := null;
  v_ends      timestamptz;
begin
  v_room := game.lock_room(p_room_code);

  if p_actor_hash is not null then
    declare
      v_actor public.room_players;
    begin
      v_actor := game.player_in_room(p_actor_hash, v_room.id);
      v_is_host := v_actor.is_host;
    end;
  end if;

  if v_room.status <> 'playing' or v_room.current_round_id is null then
    raise exception 'no_active_round';
  end if;

  select * into v_round from public.rounds where id = v_room.current_round_id;
  v_expired := v_round.phase_ends_at is not null and now() >= v_round.phase_ends_at;

  if v_round.phase = 'answering' then
    select count(*) into v_active from public.room_players where room_id = v_room.id and kicked_at is null;
    select count(*) into v_answered from public.round_answer_authors where round_id = v_round.id;

    if not (v_expired or (v_active > 0 and v_answered >= v_active) or (p_force and v_is_host)) then
      if p_force and not v_is_host then
        raise exception 'not_host';
      end if;
      return jsonb_build_object('phase', 'answering', 'changed', false,
                                'phase_ends_at', v_round.phase_ends_at,
                                'answered', v_answered, 'active', v_active);
    end if;

    if v_round.option_count > 0 then
      -- Shuffle the option order once, here, so it is fixed for every client.
      perform game.shuffle_round_options(v_round.id);
      v_ends := now() + make_interval(secs => v_round.vote_seconds);
      update public.rounds
         set phase = 'voting', status = 'voting', phase_ends_at = v_ends, ends_at = v_ends
       where id = v_round.id;
      v_next := 'voting';
    else
      -- Nobody answered: nothing to vote on, nothing to score.
      update public.rounds
         set phase = 'reveal', status = 'reveal', phase_ends_at = null, ends_at = null, scored_at = now()
       where id = v_round.id;
      update public.rooms
         set state = jsonb_set(coalesce(state, '{}'::jsonb), '{scores_applied_rounds}',
                               coalesce(state -> 'scores_applied_rounds', '[]'::jsonb) || to_jsonb(v_round.id::text))
       where id = v_room.id;
      v_next := 'reveal';
    end if;

  elsif v_round.phase = 'voting' then
    select count(*) into v_votes from public.votes where round_id = v_round.id;
    select count(*) into v_eligible
    from public.room_players p
    where p.room_id = v_room.id and p.kicked_at is null
      and exists (
        select 1 from public.round_answers ra
        where ra.round_id = v_round.id
          and not exists (
            select 1 from public.round_answer_authors a
            where a.round_id = v_round.id and a.answer_id = ra.id and a.player_id = p.id
          )
      );

    if not (v_expired or v_votes >= v_eligible or (p_force and v_is_host)) then
      if p_force and not v_is_host then
        raise exception 'not_host';
      end if;
      return jsonb_build_object('phase', 'voting', 'changed', false,
                                'phase_ends_at', v_round.phase_ends_at,
                                'votes', v_votes, 'eligible', v_eligible);
    end if;

    v_score := game.round_award(v_round.id);
    update public.rounds
       set phase = 'reveal', status = 'reveal', phase_ends_at = null, ends_at = null
     where id = v_round.id;
    v_next := 'reveal';

  else
    -- reveal / ended: nothing to advance automatically
    return jsonb_build_object('phase', v_round.phase, 'changed', false);
  end if;

  v_bump := game.bump_room(v_room.id, 'phase_changed', jsonb_build_object('phase', v_next, 'round_id', v_round.id));

  return jsonb_build_object(
    'phase', v_next,
    'changed', true,
    'round_id', v_round.id,
    'phase_ends_at', (select phase_ends_at from public.rounds where id = v_round.id),
    'score', v_score,
    'revision', v_bump -> 'revision',
    'seq', v_bump -> 'seq'
  );
end;
$$;

-- Randomizes the option display order for a round (fixed once shuffled).
create or replace function game.shuffle_round_options(p_round_id uuid)
returns void
language plpgsql
as $$
declare
  r record;
  v_order integer := 0;
begin
  for r in
    select id from public.round_answers where round_id = p_round_id order by random()
  loop
    v_order := v_order + 1;
    update public.round_answers set display_order = v_order where id = r.id;
  end loop;
end;
$$;

-- Casts a vote during the voting phase. Idempotent for the same option.
create or replace function game.round_vote(p_token_hash text, p_answer_id uuid)
returns jsonb
language plpgsql
as $$
declare
  v_actor   public.room_players;
  v_room    public.rooms;
  v_round   public.rounds;
  v_existing uuid;
  v_votes   integer;
  v_bump    jsonb;
begin
  v_actor := game.player_by_token(p_token_hash);
  v_room := game.lock_room((select room_code from public.rooms where id = v_actor.room_id));
  v_actor := game.player_in_room(p_token_hash, v_room.id);

  if v_room.status <> 'playing' or v_room.current_round_id is null then
    raise exception 'no_active_round';
  end if;

  select * into v_round from public.rounds where id = v_room.current_round_id;
  if v_round.phase <> 'voting' then
    raise exception 'phase_ended';
  end if;
  if now() >= v_round.phase_ends_at then
    raise exception 'phase_ended';
  end if;

  if not exists (select 1 from public.round_answers where id = p_answer_id and round_id = v_round.id) then
    raise exception 'invalid_option';
  end if;

  -- Check "already voted" before "own answer": a player who has already cast a vote
  -- gets the more useful message, and the idempotent path stays exact.
  select selected_answer_id into v_existing
  from public.votes where round_id = v_round.id and voter_player_id = v_actor.id;

  if found then
    if v_existing = p_answer_id then
      return jsonb_build_object('answer_id', p_answer_id, 'idempotent', true);
    end if;
    raise exception 'already_voted';
  end if;

  -- A player may not vote for an answer they wrote.
  if exists (
    select 1 from public.round_answer_authors
    where round_id = v_round.id and player_id = v_actor.id and answer_id = p_answer_id
  ) then
    raise exception 'own_answer';
  end if;

  insert into public.votes (round_id, voter_player_id, selected_answer_id)
  values (v_round.id, v_actor.id, p_answer_id);

  select count(*) into v_votes from public.votes where round_id = v_round.id;

  -- Payload carries no voter identity and no option id: votes stay secret until reveal.
  v_bump := game.bump_room(v_room.id, 'vote_cast', jsonb_build_object('votes_cast', v_votes));

  return jsonb_build_object('answer_id', p_answer_id, 'idempotent', false, 'votes_cast', v_votes,
                            'revision', v_bump -> 'revision', 'seq', v_bump -> 'seq');
end;
$$;

-- Ends the game after the final reveal. Host only.
create or replace function game.room_end(p_token_hash text)
returns jsonb
language plpgsql
as $$
declare
  v_actor public.room_players;
  v_room  public.rooms;
  v_round public.rounds;
  v_bump  jsonb;
begin
  v_actor := game.player_by_token(p_token_hash);
  v_room := game.lock_room((select room_code from public.rooms where id = v_actor.room_id));
  v_actor := game.player_in_room(p_token_hash, v_room.id);
  perform game.require_host(v_actor);

  if v_room.status <> 'playing' then
    raise exception 'invalid_room_status';
  end if;

  select * into v_round from public.rounds where id = v_room.current_round_id;
  if v_round.phase not in ('reveal', 'ended') then
    raise exception 'round_in_progress';
  end if;

  update public.rounds set phase = 'ended', status = 'reveal' where id = v_round.id;
  update public.rooms
     set status = 'ended', ended_at = now(), expires_at = greatest(expires_at, now() + interval '24 hours')
   where id = v_room.id;

  v_bump := game.bump_room(v_room.id, 'game_ended', '{}'::jsonb);
  return jsonb_build_object('revision', v_bump -> 'revision', 'seq', v_bump -> 'seq');
end;
$$;

-- Resets a finished room for another game. Scores reset, question history is kept,
-- so the same room does not repeat questions until its pool is exhausted.
create or replace function game.room_play_again(p_token_hash text)
returns jsonb
language plpgsql
as $$
declare
  v_actor public.room_players;
  v_room  public.rooms;
  v_bump  jsonb;
begin
  v_actor := game.player_by_token(p_token_hash);
  v_room := game.lock_room((select room_code from public.rooms where id = v_actor.room_id));
  v_actor := game.player_in_room(p_token_hash, v_room.id);
  perform game.require_host(v_actor);

  if v_room.status not in ('ended', 'lobby') then
    raise exception 'game_in_progress';
  end if;

  update public.room_players set score = 0 where room_id = v_room.id and kicked_at is null;

  update public.rooms
     set status = 'lobby',
         current_round_id = null,
         current_round_number = 0,
         started_at = null,
         ended_at = null,
         pack_epoch = pack_epoch + 1,
         pack_size = 0,
         expires_at = now() + interval '2 hours',
         state = jsonb_build_object(
           'revision', coalesce((v_room.state ->> 'revision')::int, 0),
           'question_pack', '[]'::jsonb,
           'pack_index', 0,
           'scores_applied_rounds', '[]'::jsonb,
           'last_category_id', null
         )
   where id = v_room.id;

  v_bump := game.bump_room(v_room.id, 'play_again', '{}'::jsonb);
  return jsonb_build_object('revision', v_bump -> 'revision', 'seq', v_bump -> 'seq');
end;
$$;

-- Removes rooms that are past their expiry (cascade removes players, rounds, votes,
-- results, history and events). Also prunes the rate-limit ledger.
create or replace function game.cleanup_expired_rooms()
returns jsonb
language plpgsql
as $$
declare
  v_rooms integer;
  v_limit integer;
begin
  delete from public.rooms where expires_at < now() - interval '5 minutes';
  get diagnostics v_rooms = row_count;
  delete from public.client_activity_log where created_at < now() - interval '1 day';
  get diagnostics v_limit = row_count;
  return jsonb_build_object('rooms_deleted', v_rooms, 'activity_rows_deleted', v_limit);
end;
$$;

-- A single lightweight query used by the scheduled activity ping. It reads one row
-- and touches no game data.
create or replace function public.keepalive_ping(p_source text default 'api')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id bigint;
begin
  insert into public.keepalive_runs (source, db_role, note)
  values (coalesce(p_source, 'api'), current_user, 'scheduled activity ping')
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id, 'at', now());
end;
$$;

revoke all on function public.keepalive_ping(text) from public;
grant execute on function public.keepalive_ping(text) to anon, authenticated, service_role;

-- Server-only execution: nothing in `game` should be callable through the Data API.
revoke all on all functions in schema game from public, anon, authenticated;
grant execute on all functions in schema game to service_role;

-- The service connection used by the server is the database owner, which bypasses
-- these grants; they exist to keep the Data API surface closed.
