-- 0015_room_join_reuses_device_session.sql
--
-- Same class of bug as 0014, on the join path.
--
-- A device token may hold only one live seat (room_players.session_token_hash is
-- globally unique). If a player left a room — or a room ended/expired — and then joined
-- ANOTHER room, game.room_join() inserted a new seat with the same token hash and
-- Postgres raised room_players_token_hash_key, which surfaced as a 500 "unexpected
-- error" and made the join button look broken.
--
-- Fix: before inserting the new seat, retire the token's previous seat when it belongs
-- to a room that is not being played (lobby, ended or expired). A seat in a PLAYING room
-- is left alone: joining a second room mid-game must not silently abandon the game, so
-- that stays an error. The same condition is applied to room_create() below, so both
-- entry points agree and neither can half-implement the rule.
--
-- Retirement reuses 0014's convention: the row is kept (history, rounds, votes and
-- scores still point at it) and its token hash becomes "retired:<id>", which can never
-- match a session header.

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

  -- Retire this device's seat in any room that is no longer live (left, ended, expired),
  -- so the unique token hash is free for the new seat. Live rooms are not touched.
  update public.room_players p
     set is_connected = false,
         kicked_at = coalesce(p.kicked_at, now()),
         session_token_hash = 'retired:' || p.id::text
   where p.session_token_hash = p_token_hash
     and p.room_id <> v_room.id
     and exists (
       select 1 from public.rooms r
        where r.id = p.room_id and r.status in ('lobby', 'ended', 'expired')
     );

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

-- ---------------------------------------------------------------------------
-- room_create: same rule, so the two entry points cannot disagree.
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
  v_name      text := game.clean_player_name(p_player_name);
  v_settings  jsonb;
  v_room_id   uuid;
  v_code      text;
  v_player_id uuid;
  v_bump      jsonb;
  v_attempt   integer;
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

  -- Retire any previous seat of this device that is no longer live (disconnected, or in
  -- a room that is not in the lobby / being played). A seat still connected to a live
  -- game is left untouched, so the insert below fails loudly rather than abandoning it.
  update public.room_players p
     set is_connected = false,
         kicked_at = coalesce(p.kicked_at, now()),
         session_token_hash = 'retired:' || p.id::text
   where p.session_token_hash = p_token_hash
     and exists (
       select 1 from public.rooms r
        where r.id = p.room_id and r.status in ('lobby', 'ended', 'expired')
     );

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
