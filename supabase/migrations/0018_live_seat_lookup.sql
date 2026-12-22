-- 0018_live_seat_lookup.sql
--
-- Product requirement from a phone playtest: a device that is ALREADY in a game must not
-- be told "you are inside another game" as a dead end. When someone taps انضم برمز while
-- they still hold a seat in a room that is being played, the app should recognise it and
-- offer «متابعة اللعب» — one tap back into that game.
--
-- The client cannot work this out on its own: its localStorage may be stale (another tab,
-- cleared storage, a different browser profile), while the server is the one that knows
-- which seat a device token holds. So the lookup lives here, behind one small function
-- that takes a token hash and returns where that token is seated.
--
-- Only the room code and names are returned — never anything about answers or votes.

create or replace function game.current_room_for_token(p_token_hash text)
returns jsonb
language plpgsql
stable
as $$
declare
  v_player public.room_players;
  v_room   public.rooms;
begin
  if p_token_hash is null or p_token_hash = '' then
    return null;
  end if;

  -- A kicked seat is not one you still hold: the host removed you, so the device is
  -- free to join another room without any "you are in another game" detour.
  select * into v_player from public.room_players
   where session_token_hash = p_token_hash and kicked_at is null;
  if not found then
    return null;
  end if;

  select * into v_room from public.rooms where id = v_player.room_id;
  if not found then
    return null;
  end if;

  -- A room that has not expired and is still lobby or playing is somewhere the player
  -- can go back to. Ended and expired rooms are not offered as "continue playing".
  if v_room.status not in ('lobby', 'playing') then
    return null;
  end if;

  return jsonb_build_object(
    'room_code', v_room.room_code,
    'status', v_room.status,
    'player_id', v_player.id,
    'player_name', v_player.player_name,
    'is_host', v_player.is_host
  );
end;
$$;
