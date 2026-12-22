-- 0016_no_skipping_and_guess_state.sql
--
-- One rule tightened after a live phone playtest: NOBODY MAY SKIP OTHER PLAYERS.
--
-- The host's "force" advance used to jump from answering to voting (or voting to
-- reveal) even while players had not acted yet. Reproduced live: the host pressed next
-- and the round moved on while a phone player was still typing their bluff — and their
-- next submission was then rejected because the phase had already ended, which looked
-- like the answer box was "blocked".
--
-- New rule: a forced advance is only honoured once every active (non-kicked) player has
-- acted in the current phase — everyone has written a bluff while answering, and
-- everyone eligible has voted while voting. While somebody is still thinking, the host
-- gets `not_ready_yet` and keeps waiting. The phase timer is still the escape hatch: if
-- the clock has genuinely run out, the round moves on whatever the host does, so a
-- player who walked away can never freeze the game.
--
-- Note on "acted": only a written bluff counts (round_answer_authors). A player who
-- typed the real answer has not produced their bluff yet, so the phase still waits for
-- them — they are the one player who must answer twice.

-- ---------------------------------------------------------------------------
-- round_advance: a force may not pass an active player who has not acted yet
-- ---------------------------------------------------------------------------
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
  v_bluffs    integer;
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
    select count(*) into v_active
    from public.room_players
    where room_id = v_room.id and kicked_at is null;

    -- Players who acted: wrote a bluff. A correct guess is private and does not count
    -- here, because that player still owes the room a bluff.
    select count(*) into v_answered
    from public.round_answer_authors
    where round_id = v_round.id;

    -- A forced advance is only allowed once every active player has acted — unless the
    -- answering timer has genuinely run out, in which case the round ends anyway.
    if p_force and not v_is_host then
      raise exception 'not_host';
    end if;
    if p_force and v_is_host and not v_expired and v_active > 0 and v_answered < v_active then
      raise exception 'not_ready_yet';
    end if;

    if not (v_expired or (v_active > 0 and v_answered >= v_active) or (p_force and v_is_host)) then
      return jsonb_build_object('phase', 'answering', 'changed', false,
                                'phase_ends_at', v_round.phase_ends_at,
                                'answered', v_answered, 'active', v_active);
    end if;

    perform game.ensure_correct_option(v_round.id);
    select count(*) into v_bluffs
    from public.round_answers
    where round_id = v_round.id and coalesce(is_correct, false) = false;

    if v_bluffs = 0 then
      -- Nothing was written to vote on (everybody just guessed the answer, or the
      -- timer ran out on an empty room). Skip voting; correct guessers still score.
      if exists (select 1 from public.round_correct_guesses g where g.round_id = v_round.id) then
        update public.rounds set auto_correct = true where id = v_round.id;
      end if;
      v_score := game.round_award(v_round.id);
      update public.rounds
         set phase = 'reveal', status = 'reveal', phase_ends_at = null, ends_at = null
       where id = v_round.id;
      v_next := 'reveal';
    else
      perform game.shuffle_round_options(v_round.id);
      v_ends := now() + make_interval(secs => v_round.vote_seconds);
      update public.rounds
         set phase = 'voting', status = 'voting', phase_ends_at = v_ends, ends_at = v_ends
       where id = v_round.id;
      v_next := 'voting';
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

    if p_force and not v_is_host then
      raise exception 'not_host';
    end if;
    -- Same rule for voting: nobody skips a player who has not voted yet, until the
    -- voting timer has genuinely run out.
    if p_force and v_is_host and not v_expired and v_eligible > 0 and v_votes < v_eligible then
      raise exception 'not_ready_yet';
    end if;

    if not (v_expired or (v_eligible > 0 and v_votes >= v_eligible) or (p_force and v_is_host)) then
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
