-- 0008_degenerate_round_rules.sql
--
-- Now that the real answer is always an option, two degenerate cases need an explicit,
-- documented rule instead of a broken screen:
--
-- A) NOBODY ANSWERED.
--    Options = [the real answer] only. Voting on one option is not a vote, so the round
--    skips voting, goes straight to reveal, and awards nothing.
--
-- B) ONLY CORRECT ANSWERS WERE SUBMITTED.
--    Every submission merged into the real answer (options = [the real answer]), and
--    each of those players is an author of it, so nobody could legally vote. The round
--    skips voting and rewards the players who found the truth: +2 each. This is recorded
--    as rounds.auto_correct so scoring stays auditable and round_award stays idempotent.
--
-- Every other case goes to a normal vote whose options are always:
--    the real answer (once, authored by whoever guessed it or by nobody)
--  + every distinct bluff submitted by the players.

alter table public.rounds
  add column if not exists auto_correct boolean not null default false;

comment on column public.rounds.auto_correct is
  'True when the round skipped voting because every submission was the correct answer. round_award then gives +2 to those players.';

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

  with computed as (
    select
      p.id as player_id,
      case
        when exists (
          select 1 from public.votes v
          where v.round_id = v_round.id
            and v.voter_player_id = p.id
            and v.selected_answer_id = v_round.correct_option_id
        ) then 2
        when v_round.auto_correct and exists (
          select 1 from public.round_answer_authors a
          where a.round_id = v_round.id
            and a.player_id = p.id
            and a.answer_id = v_round.correct_option_id
        ) then 2
        else 0
      end as points_correct,
      coalesce((
        select count(*)
        from public.votes v
        join public.round_answer_authors a
          on a.round_id = v_round.id and a.answer_id = v.selected_answer_id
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
           c.voted,
           c.was_correct or (v_round.auto_correct and c.points_correct = 2),
           c.authored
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
           coalesce(state -> 'scores_applied_rounds', '[]'::jsonb) || to_jsonb(p_round_id::text)
         )
   where id = v_round.room_id;

  return jsonb_build_object('awarded', v_awarded, 'already_scored', false);
end;
$$;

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

    -- The real answer is always present as an option (seeded at round start).
    perform game.ensure_correct_option(v_round.id);
    select count(*) into v_bluffs
    from public.round_answers
    where round_id = v_round.id and coalesce(is_correct, false) = false;

    if v_answered = 0 then
      -- Case A: nobody answered. Nothing to vote on, nothing to score.
      update public.rounds
         set phase = 'reveal', status = 'reveal', phase_ends_at = null, ends_at = null, scored_at = now()
       where id = v_round.id;
      update public.rooms
         set state = jsonb_set(coalesce(state, '{}'::jsonb), '{scores_applied_rounds}',
                               coalesce(state -> 'scores_applied_rounds', '[]'::jsonb) || to_jsonb(v_round.id::text))
       where id = v_room.id;
      v_next := 'reveal';

    elsif v_bluffs = 0 then
      -- Case B: every submission was the correct answer. No bluff to vote on: reward
      -- the players who found the truth and go straight to reveal.
      update public.rounds set auto_correct = true where id = v_round.id;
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

-- Expose auto_correct so the reveal screen can explain why there was no vote.
create or replace function public.room_snapshot(p_room_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_room   public.rooms;
  v_round  public.rounds;
  v_result jsonb;
begin
  select * into v_room from public.rooms where room_code = upper(btrim(p_room_code));
  if not found then
    return null;
  end if;

  if v_room.current_round_id is not null then
    select * into v_round from public.rounds where id = v_room.current_round_id;
  end if;

  select jsonb_build_object(
    'id', v_room.id,
    'code', v_room.room_code,
    'status', v_room.status,
    'revision', v_room.state ->> 'revision',
    'server_time', now(),
    'settings', v_room.settings,
    'host_player_id', v_room.host_player_id,
    'challenger_player_id', v_room.challenger_player_id,
    'round_number', v_room.current_round_number,
    'pack_epoch', v_room.pack_epoch,
    'pack_size', v_room.pack_size,
    'expires_at', v_room.expires_at,
    'created_at', v_room.created_at,
    'state', jsonb_build_object(
      'last_category_id', v_room.state -> 'last_category_id',
      'auto_advance', coalesce((v_room.state ->> 'auto_advance')::boolean, false),
      'scores_applied_rounds', coalesce(v_room.state -> 'scores_applied_rounds', '[]'::jsonb),
      'pack_remaining', greatest(0, v_room.pack_size - coalesce((v_room.state ->> 'pack_index')::int, 0))
    ),
    'players', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'name', p.player_name,
        'score', p.score,
        'is_host', p.is_host,
        'is_connected', p.is_connected,
        'joined_at', p.joined_at,
        'last_seen_at', p.last_seen_at
      ) order by p.joined_at, p.id)
      from public.room_players p
      where p.room_id = v_room.id and p.kicked_at is null
    ), '[]'::jsonb),
    'round', case
      when v_round.id is null then null
      else jsonb_build_object(
        'id', v_round.id,
        'round_number', v_round.round_number,
        'pack_epoch', v_round.pack_epoch,
        'status', v_round.status,
        'phase', v_round.phase,
        'phase_ends_at', coalesce(v_round.phase_ends_at, v_round.ends_at),
        'answer_seconds', v_round.answer_seconds,
        'vote_seconds', v_round.vote_seconds,
        'selected_category_id', v_round.selected_category_id,
        'challenger_player_id', v_round.challenger_player_id,
        'auto_correct', v_round.auto_correct,
        'question_text_ar', case when v_round.question_id is null then null
                                 else (select q.question_text_ar from public.questions q where q.id = v_round.question_id) end,
        'category', case when v_round.selected_category_id is null then null
                         else (select jsonb_build_object('id', c.id, 'name_ar', c.name_ar, 'name_en', c.name_en, 'icon', c.icon, 'slug', c.slug)
                               from public.categories c where c.id = v_round.selected_category_id) end,
        'explanation', case when v_round.phase in ('reveal', 'ended') then
                            (select q.explanation from public.questions q where q.id = v_round.question_id) end,
        'correct_answer', case when v_round.phase in ('reveal', 'ended') then
                            (select q.correct_answer from public.questions q where q.id = v_round.question_id) end,
        'correct_option_id', case when v_round.phase in ('reveal', 'ended') then v_round.correct_option_id end,
        'scored', v_round.scored_at is not null,
        'options', case when v_round.phase in ('voting', 'reveal', 'ended') then coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', ra.id,
              'text', case when ra.is_seeded then
                             (select q.correct_answer from public.questions q where q.id = v_round.question_id)
                           else ra.submitted_answer end,
              'normalized', ra.normalized_answer,
              'is_seeded', case when v_round.phase in ('reveal', 'ended') then ra.is_seeded else null end,
              'is_correct', case when v_round.phase in ('reveal', 'ended') then ra.is_correct else null end,
              'display_order', ra.display_order,
              'vote_count', case when v_round.phase in ('reveal', 'ended') then
                                  (select count(*) from public.votes v where v.round_id = v_round.id and v.selected_answer_id = ra.id)
                                 else null end,
              'authors', case when v_round.phase in ('reveal', 'ended') then coalesce((
                    select jsonb_agg(jsonb_build_object('player_id', a.player_id, 'player_name', pl.player_name) order by pl.player_name)
                    from public.round_answer_authors a
                    join public.room_players pl on pl.id = a.player_id
                    where a.round_id = v_round.id and a.answer_id = ra.id), '[]'::jsonb)
                else null end
            ) order by ra.display_order)
            from public.round_answers ra where ra.round_id = v_round.id
          ), '[]'::jsonb) else null end,
        'voters', case when v_round.phase in ('reveal', 'ended') then coalesce((
            select jsonb_agg(jsonb_build_object(
              'player_id', v.voter_player_id,
              'player_name', pl.player_name,
              'answer_id', v.selected_answer_id,
              'is_correct_vote', ra.is_correct
            ) order by pl.player_name)
            from public.votes v
            join public.room_players pl on pl.id = v.voter_player_id
            join public.round_answers ra on ra.id = v.selected_answer_id
            where v.round_id = v_round.id), '[]'::jsonb) else null end,
        'results', case when v_round.phase in ('reveal', 'ended') then coalesce((
            select jsonb_agg(jsonb_build_object(
              'player_id', rr.player_id,
              'player_name', pl.player_name,
              'points_correct', rr.points_correct,
              'points_bluff', rr.points_bluff,
              'total_points', rr.total_points,
              'was_correct_vote', rr.was_correct_vote,
              'voted_for_answer', rr.voted_for_answer,
              'authored_answer_id', rr.authored_answer_id
            ) order by rr.total_points desc, pl.player_name)
            from public.round_results rr
            join public.room_players pl on pl.id = rr.player_id
            where rr.round_id = v_round.id), '[]'::jsonb) else null end
      )
    end
  ) into v_result;

  return v_result;
end;
$$;
