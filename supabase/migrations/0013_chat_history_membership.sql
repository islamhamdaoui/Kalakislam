-- 0013_chat_history_membership.sql
--
-- Fixes a privacy hole in 0012.
--
-- game.chat_history(room_code) was SECURITY DEFINER and took only a room code, so the
-- API route could be asked for the chat of ANY room by anyone holding a session token.
-- The RLS policy on room_messages was correct, but this server-side function bypassed it.
--
-- The rule, restated: only a member of a room may read that room's chat.
-- chat_history therefore now requires the caller's token hash, resolves the player from
-- it, and refuses when the player is not an active seat in the room being requested.

-- The old signature cannot be allowed to exist: it reads without checking membership.
drop function if exists game.chat_history(text, bigint, integer);

create or replace function game.chat_history(
  p_room_code  text,
  p_token_hash text,
  p_after_id   bigint  default null,
  p_limit      integer default 15
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_player public.room_players;
  v_room   public.rooms;
  v_limit  integer := least(greatest(coalesce(p_limit, 15), 1), 50);
begin
  -- Unknown token: behave exactly like "no messages", never like an error, so the
  -- endpoint cannot be used to probe which room codes exist.
  if p_token_hash is null or p_token_hash = '' then
    return '[]'::jsonb;
  end if;

  select * into v_player from public.room_players where session_token_hash = p_token_hash;
  if not found or v_player.kicked_at is not null then
    return '[]'::jsonb;
  end if;

  select * into v_room from public.rooms where room_code = upper(btrim(coalesce(p_room_code, '')));
  if not found then
    return '[]'::jsonb;
  end if;

  -- The member check: this player must sit in THIS room.
  if v_player.room_id <> v_room.id then
    return '[]'::jsonb;
  end if;

  if p_after_id is not null then
    -- "everything newer than what I have" (bounded, oldest first)
    return coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id,
        'room_id', m.room_id,
        'player_id', m.player_id,
        'sender_name', m.sender_name,
        'body', m.body,
        'created_at', m.created_at
      ) order by m.id asc)
      from (
        select * from public.room_messages
        where room_id = v_room.id and id > p_after_id
        order by id asc
        limit v_limit
      ) m
    ), '[]'::jsonb);
  end if;

  -- Initial load: the latest N, returned oldest-first.
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', m.id,
      'room_id', m.room_id,
      'player_id', m.player_id,
      'sender_name', m.sender_name,
      'body', m.body,
      'created_at', m.created_at
    ) order by m.id asc)
    from (
      select * from public.room_messages
      where room_id = v_room.id
      order by id desc
      limit v_limit
    ) m
  ), '[]'::jsonb);
end;
$$;

revoke all on function game.chat_history(text, text, bigint, integer) from public, anon, authenticated;
grant execute on function game.chat_history(text, text, bigint, integer) to service_role;
