-- 0017_leave_live_game_when_starting_new_room.sql
--
-- Bug found in the browser: on the home screen, "ابدأ لعبة" showed
-- "حدث خطأ غير متوقع. حاول مرة أخرى." (HTTP 500, error code `unknown`).
--
-- Cause: one device token may hold only ONE seat — room_players.session_token_hash is
-- globally unique. 0014/0015 only retired a previous seat when its room was
-- lobby / ended / expired. A device whose previous seat sat in a room that was still
-- `playing` (the host pressed خروج mid-game, or simply backed out to the home screen and
-- tapped ابدأ لعبة again) kept its old token hash, so room_create's INSERT hit
-- room_players_token_hash_key. The API maps an unmapped constraint violation to
-- `unknown`, which is the "unexpected error" banner.
--
-- This migration makes the rule unconditional and stops the crash:
--
--   * Creating a room from the home screen always abandons the device's previous seat,
--     whatever state that room is in. The seat is retired, never deleted: its row keeps
--     the scores, votes and authorship it already owns, and its token hash becomes
--     'retired:<id>' so it can never match a session header again.
--   * Abandoning a seat in a lobby simply drops the player.
--   * Abandoning a seat in a LIVE game is treated as a proper leave, which is what the
--     host already expected: is_connected = false and, if it was the host, the room is
--     handed to the earliest-joined connected player (or left host-less if nobody is
--     connected — game.room_host_of / require_host already cope with that).
--   * Joining another room with a token that still holds a live seat now returns the
--     honest, mapped error `in_other_room` instead of a 500, so a guest who tries to hop
--     into a different game mid-match is told why (they can press خروج and join again).
--
-- The old tests asserted the pre-0017 behaviour (a raw unique violation that happened to
-- be non-null); the API never surfaced that as anything but `unknown`.

-- ---------------------------------------------------------------------------
-- Helper: retire the seat owned by a device token (abandon its room if needed).
-- ---------------------------------------------------------------------------
create or replace function game.retire_device_seat(p_token_hash text)
returns uuid
language plpgsql
as $$
declare
  v_player public.room_players;
  v_room   public.rooms;
  v_new_host uuid;
begin
  -- A kicked seat is no longer "held": the host removed you, so the device is free.
  select * into v_player from public.room_players
   where session_token_hash = p_token_hash and kicked_at is null;
  if not found then
    return null;
  end if;

  select * into v_room from public.rooms where id = v_player.room_id;

  -- A live game loses this player for real: they are disconnected and, if they held the
  -- host chair, it moves to the earliest-joined connected player. Nothing is deleted.
  if v_room.id is not null and v_room.status = 'playing' then
    update public.room_players
       set is_connected = false, last_seen_at = now()
     where id = v_player.id;

    if v_player.is_host and v_player.kicked_at is null then
      select id into v_new_host
      from public.room_players
      where room_id = v_room.id and kicked_at is null and id <> v_player.id and is_connected
      order by joined_at asc, id asc
      limit 1;

      if v_new_host is not null then
        update public.room_players set is_host = false where room_id = v_room.id and is_host;
        update public.room_players set is_host = true where id = v_new_host;
        update public.rooms set host_player_id = v_new_host where id = v_room.id;
      end if;
    end if;

    perform game.bump_room(v_room.id, 'player_left', jsonb_build_object('player_id', v_player.id));
  end if;

  update public.room_players
     set is_connected = false,
         kicked_at = coalesce(kicked_at, now()),
         session_token_hash = 'retired:' || id::text
   where id = v_player.id;

  return v_player.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- room_create: always free the token, then create the room.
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

  -- One live seat per device: starting a new room from the home screen abandons whatever
  -- seat this device still holds, live game or not.
  perform game.retire_device_seat(p_token_hash);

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

-- ---------------------------------------------------------------------------
-- room_join: retire a seat in a finished room; refuse (honestly) a live one.
-- ---------------------------------------------------------------------------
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
  v_seat      public.room_players;
  v_seat_room public.rooms;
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

  -- A seat held elsewhere is only abandoned when its room is finished (lobby, ended,
  -- expired). A seat in a LIVE game blocks the join and says so, instead of tripping the
  -- unique token-hash constraint.
  select * into v_seat from public.room_players where session_token_hash = p_token_hash and room_id <> v_room.id;
  if found then
    select * into v_seat_room from public.rooms where id = v_seat.room_id;
    if v_seat_room.status = 'playing' then
      raise exception 'in_other_room';
    end if;
    update public.room_players
       set is_connected = false,
           kicked_at = coalesce(kicked_at, now()),
           session_token_hash = 'retired:' || id::text
     where id = v_seat.id;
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
