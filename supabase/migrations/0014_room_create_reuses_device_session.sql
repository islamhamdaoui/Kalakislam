-- 0014_room_create_reuses_device_session.sql
--
-- Bug found in the browser: a device that had already been in a room could not create a
-- new one. room_players.session_token_hash is globally unique (one seat per device
-- token), and game.room_create() simply inserted a second row with the same hash, so
-- Postgres raised room_players_token_hash_key and the UI showed "unexpected error".
--
-- The rule we want: a device token identifies ONE LIVE SEAT. Starting a fresh room from
-- the home screen means leaving whatever room that device was in before — so the old
-- seat is retired (marked disconnected and stamped with a tombstone hash) before the new
-- one is created.
--
-- Retiring instead of deleting keeps the old room's history intact: rounds, votes and
-- scores still reference the seat by id, and the board simply shows the player as gone.
-- The tombstone hash ("retired:<uuid>") can never collide with a real sha256 hex digest
-- and never matches a session header, so the old room can't be re-entered with the old
-- token either.
--
-- Left intentionally alone: joining a SECOND room without creating one. That is the
-- same one-seat-per-device rule and is handled by the join path.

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

  -- Retire this device's previous seat (if any) so the unique token hash is free.
  -- Only seats in a room that is no longer being played are retired; a live game on the
  -- same token is left untouched and the insert below will fail loudly rather than
  -- silently abandoning a game in progress.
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
