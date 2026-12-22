-- 0012_room_chat.sql
--
-- Lobby chat for a game room.
--
--   writes : POST /api/room/[code]/chat -> game.chat_send()  (server, token-hashed)
--   reads  : browser -> PostgREST `room_messages`, last 15, RLS-restricted
--   signal : Realtime broadcast on `chat:{ROOM}` carrying only { id }
--
-- SECURITY
--   * `room_messages` has RLS on. The ONLY policy is a select policy whose predicate is
--     `public.room_chat_member(room_id)`: a SECURITY DEFINER function that resolves the
--     caller from the `x-player-session` request header (SHA-256 compared with
--     `room_players.session_token_hash`, non-kicked, IN THAT ROOM). There is no
--     "authenticated but not a member" path, and no path at all for a member of another
--     room: the room_id is part of the predicate.
--   * anon has SELECT and nothing else on the table — no insert, update or delete grant
--     exists, so the browser cannot write a row directly, craft a `sender_name`, or put
--     an unsanitized body in the table. Writes happen only through game.chat_send().
--   * game.chat_send() is SECURITY DEFINER, revoked from anon; the API calls it with
--     the SHA-256 of the player's session token, resolves the seat server-side, strips
--     control characters and angle brackets, bounds the body to 1..300 chars and
--     rate-limits per player seat.
--
-- COST (Supabase Free)
--   * The read index is (room_id, id desc) and the client asks for 15 rows.
--   * Realtime carries `{ id }` only; the client fetches the row over PostgREST, so a
--     message body never fans out through Realtime and a missed broadcast self-heals
--     on the next fetch.

-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------
create table if not exists public.room_messages (
  id          bigint generated always as identity primary key,
  room_id     uuid not null references public.rooms(id) on delete cascade,
  player_id   uuid references public.room_players(id) on delete set null,
  sender_name text not null,
  body        text not null,
  created_at  timestamptz not null default now(),
  constraint room_messages_body_len check (char_length(body) between 1 and 300)
);

create index if not exists room_messages_room_idx on public.room_messages (room_id, id desc);
create index if not exists room_messages_player_idx on public.room_messages (player_id);

comment on table public.room_messages is
  'Room chat. Members read through RLS-restricted PostgREST; writes only through game.chat_send().';

alter table public.room_messages enable row level security;

-- ---------------------------------------------------------------------------
-- Member test used by the RLS policy.
-- Resolves the player from the request header; never trusts a payload.
-- ---------------------------------------------------------------------------
create or replace function public.room_chat_member(p_room_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_headers jsonb;
  v_token   text;
  v_hash    text;
begin
  if p_room_id is null then
    return false;
  end if;

  begin
    v_headers := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb;
  exception when others then
    return false;
  end;

  v_token := nullif(btrim(coalesce(v_headers ->> 'x-player-session', '')), '');
  if v_token is null or char_length(v_token) < 32 or char_length(v_token) > 128 then
    return false;
  end if;

  v_hash := encode(sha256(convert_to(v_token, 'UTF8')), 'hex');

  return exists (
    select 1 from public.room_players p
    where p.room_id = p_room_id
      and p.session_token_hash = v_hash
      and p.kicked_at is null
  );
end;
$$;

revoke all on function public.room_chat_member(uuid) from public;
grant execute on function public.room_chat_member(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- The single read policy: a member of the room the row belongs to.
-- ---------------------------------------------------------------------------
drop policy if exists room_messages_member_read on public.room_messages;
create policy room_messages_member_read on public.room_messages
  for select to anon, authenticated
  using (public.room_chat_member(room_id));

revoke all on public.room_messages from public, anon, authenticated;
grant select on public.room_messages to anon, authenticated;
grant select, insert, update, delete on public.room_messages to service_role;

-- ---------------------------------------------------------------------------
-- Send (server-side; called by the API with the token hash)
-- ---------------------------------------------------------------------------
create or replace function game.chat_send(p_token_hash text, p_body text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_player public.room_players;
  v_room   public.rooms;
  v_body   text;
  v_msg    public.room_messages;
begin
  v_player := game.player_by_token(p_token_hash);
  if v_player.kicked_at is not null then
    raise exception 'kicked';
  end if;

  select * into v_room from public.rooms where id = v_player.room_id;
  if not found then
    raise exception 'room_not_found';
  end if;
  if v_room.status = 'expired' or v_room.expires_at <= now() then
    raise exception 'room_expired';
  end if;

  -- Text hygiene: strip control characters and markup brackets, collapse runs of
  -- whitespace, then bound the length. An empty result is rejected, never stored.
  v_body := regexp_replace(coalesce(p_body, ''), '[[:cntrl:]]', ' ', 'g');
  v_body := replace(replace(v_body, '<', ' '), '>', ' ');
  v_body := btrim(regexp_replace(v_body, '[[:space:]]+', ' ', 'g'));

  if char_length(v_body) < 1 then
    raise exception 'empty_message';
  end if;
  if char_length(v_body) > 300 then
    raise exception 'message_too_long';
  end if;

  -- Per seat, not per IP: players sharing a wifi are different people.
  -- 8 messages / 20 s is generous for a lobby and stops floods.
  perform game.rate_limit_check('chat', v_player.id::text, 8, interval '20 seconds');

  insert into public.room_messages (room_id, player_id, sender_name, body)
  values (v_room.id, v_player.id, v_player.player_name, v_body)
  returning * into v_msg;

  return jsonb_build_object(
    'id', v_msg.id,
    'room_id', v_msg.room_id,
    'player_id', v_msg.player_id,
    'sender_name', v_msg.sender_name,
    'body', v_msg.body,
    'created_at', v_msg.created_at
  );
end;
$$;

revoke all on function game.chat_send(text, text) from public, anon, authenticated;
grant execute on function game.chat_send(text, text) to service_role;

-- ---------------------------------------------------------------------------
-- History (server-side fallback when Realtime / the Data API is not reachable)
-- Returns the newest p_limit messages, oldest first, so the UI can append directly.
-- ---------------------------------------------------------------------------
create or replace function game.chat_history(p_room_code text, p_after_id bigint default null, p_limit integer default 15)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_room  public.rooms;
  v_limit integer := least(greatest(coalesce(p_limit, 15), 1), 50);
begin
  select * into v_room from public.rooms where room_code = upper(btrim(coalesce(p_room_code, '')));
  if not found then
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

revoke all on function game.chat_history(text, bigint, integer) from public, anon, authenticated;
grant execute on function game.chat_history(text, bigint, integer) to service_role;
