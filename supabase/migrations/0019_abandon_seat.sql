-- 0019_abandon_seat.sql
--
-- The «انضم برمز» flow now offers «اخرج من لعبتي الحالية وانضم إلى هذه الغرفة» when the
-- device already holds a live seat. That action needs to FREE the device token, and
-- game.room_leave cannot do that: room_leave deliberately keeps the token hash so the
-- same player can reconnect to the same room (game.player_reconnect) — sessions are
-- per-room, not per-token.
--
-- So: one explicit function that abandons the seat for good. It is the same retirement
-- 0017's room_create uses (seat kept, token hash replaced with 'retired:<id>'), plus the
-- proper leave semantics 0004 gives a host who walks out: the host chair moves to the
-- earliest-joined connected player before the seat is retired.
--
-- Returns the room it abandoned, so the API can broadcast player_left / host_changed.

create or replace function game.room_abandon(p_token_hash text)
returns jsonb
language plpgsql
as $$
declare
  v_player   public.room_players;
  v_room     public.rooms;
  v_new_host uuid;
  v_event    text := 'player_left';
  v_bump     jsonb;
begin
  if p_token_hash is null or p_token_hash = '' then
    return jsonb_build_object('abandoned', false);
  end if;

  select * into v_player from public.room_players
   where session_token_hash = p_token_hash and kicked_at is null;
  if not found then
    return jsonb_build_object('abandoned', false);
  end if;

  select * into v_room from public.rooms where id = v_player.room_id for update;
  if not found then
    return jsonb_build_object('abandoned', false);
  end if;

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
      v_event := 'host_changed';
    end if;
  end if;

  v_bump := game.bump_room(v_room.id, v_event, jsonb_build_object('player_id', v_player.id));

  update public.room_players
     set kicked_at = coalesce(kicked_at, now()),
         session_token_hash = 'retired:' || id::text
   where id = v_player.id;

  return jsonb_build_object(
    'abandoned', true,
    'room_code', v_room.room_code,
    'player_id', v_player.id,
    'event', v_event,
    'revision', v_bump -> 'revision',
    'seq', v_bump -> 'seq'
  );
end;
$$;
