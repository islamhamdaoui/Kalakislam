-- 0007_ensure_correct_option.sql
--
-- Belt-and-braces guarantee for the voting phase.
--
-- 0006 seeds the real answer as an option when the round starts. This migration adds a
-- repair step at the moment voting begins: whatever happened before (an older round, a
-- question edited mid-round, a bug), the round ALWAYS enters the vote with exactly one
-- option flagged as the true answer, and that option is the real answer to the round's
-- question. The shuffle is done here too, so the order is fixed for every client and
-- the correct answer's position is random.
--
-- This is the single place where "the correct answer is in the option list" is
-- enforced, so every path into the voting phase goes through it.

create or replace function game.ensure_correct_option(p_round_id uuid)
returns uuid
language plpgsql
as $$
declare
  v_round    public.rounds;
  v_question public.questions;
  v_existing uuid;
  v_order    integer;
  v_count    integer;
begin
  select * into v_round from public.rounds where id = p_round_id for update;
  if not found then
    raise exception 'round_not_found';
  end if;

  select * into v_question from public.questions where id = v_round.question_id;
  if not found then
    raise exception 'invalid_question';
  end if;
  if v_question.correct_answer is null or char_length(btrim(v_question.correct_answer)) < 1 then
    raise exception 'invalid_question';
  end if;

  -- Is there already an option flagged correct?
  select id into v_existing
  from public.round_answers
  where round_id = p_round_id and is_correct = true
  order by display_order, id
  limit 1;

  if v_existing is null then
    -- No correct option: the real answer must be added (or an existing option must be
    -- promoted if a player already typed the exact same thing).
    select id into v_existing
    from public.round_answers
    where round_id = p_round_id and normalized_answer = v_question.normalized_answer
    order by display_order, id
    limit 1;

    if v_existing is not null then
      update public.round_answers set is_correct = true where id = v_existing;
    else
      select coalesce(max(display_order), 0) + 1 into v_order
      from public.round_answers where round_id = p_round_id;

      insert into public.round_answers (
        round_id, submitted_answer, normalized_answer, display_order, is_correct, is_seeded
      ) values (
        p_round_id, v_question.correct_answer, v_question.normalized_answer, v_order, true, true
      )
      returning id into v_existing;
    end if;
  end if;

  -- Exactly one option may be flagged correct.
  update public.round_answers
     set is_correct = false
   where round_id = p_round_id and id <> v_existing and is_correct = true;

  select count(*) into v_count from public.round_answers where round_id = p_round_id;

  update public.rounds
     set correct_option_id = v_existing,
         option_count = v_count
   where id = p_round_id;

  return v_existing;
end;
$$;

-- Shuffle + guarantee. round_advance calls this exactly once, on the transition into
-- the voting phase.
create or replace function game.shuffle_round_options(p_round_id uuid)
returns void
language plpgsql
as $$
declare
  r record;
  v_order integer := 0;
begin
  perform game.ensure_correct_option(p_round_id);

  -- Random order, fixed once. Every client reads the same display_order afterwards.
  for r in
    select id from public.round_answers where round_id = p_round_id order by random()
  loop
    v_order := v_order + 1;
    update public.round_answers set display_order = v_order where id = r.id;
  end loop;
end;
$$;

-- Voting eligibility must count the seeded (author-less) option, which anyone can vote
-- for. Redefine round_advance with that explicit and with the shuffle guarantee.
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
  v_options   integer;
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

    -- The real answer is always option #1 (seeded at round start). "No options" can no
    -- longer happen; if it somehow does, ensure_correct_option repairs it.
    perform game.shuffle_round_options(v_round.id);
    select count(*) into v_options from public.round_answers where round_id = v_round.id;

    if v_options > 0 then
      v_ends := now() + make_interval(secs => v_round.vote_seconds);
      update public.rounds
         set phase = 'voting', status = 'voting', phase_ends_at = v_ends, ends_at = v_ends
       where id = v_round.id;
      v_next := 'voting';
    else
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

    -- A player is eligible if at least one option is not authored by them. The seeded
    -- correct option has no author rows, so it is open to everyone who did not write it.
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
