-- 0011_correct_guess_and_voter_progress.sql
--
-- Two gameplay fixes requested after the first live playtest:
--
-- A) KNOWING THE ANSWER SHOULD NOT LOCK YOU OUT OF VOTING FOR IT.
--    Old rule: typing the real answer made you its author, so you could not vote for
--    the truth, and the app silently accepted the answer. That is a trap: the player
--    who actually knew the answer scored nothing.
--
--    New rule: a submission that matches the real answer is not stored as your answer
--    at all. The engine answers `correct: true` (only to you), records the guess in
--    round_correct_guesses, and you then write ONE bluff like everyone else. So:
--      * the real option stays author-less -> everyone, including you, may vote for it
--      * your bluff is the option you cannot vote for (it is yours)
--      * bluff points still only come from wrong answers (unchanged)
--
--    Concealment is unchanged for everyone else: the room snapshot never says who
--    guessed correctly, and the answer response is only visible to the submitter.
--    A wrong answer still locks the slot, so the correct-answer feedback cannot be
--    used to brute-force the answer by relaying guesses.
--
-- B) VOTING PROGRESS: the room now sees WHO has voted (never for what) and the host
--    can move on as soon as everybody eligible has voted.

-- ---------------------------------------------------------------------------
-- Correct guesses (private: never exposed in any room-wide payload)
-- ---------------------------------------------------------------------------
create table if not exists public.round_correct_guesses (
  round_id   uuid not null references public.rounds(id) on delete cascade,
  player_id  uuid not null references public.room_players(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (round_id, player_id)
);

comment on table public.round_correct_guesses is
  'Players who typed the real answer during the answering phase. Private: only used for scoring a round that skips voting.';

alter table public.round_correct_guesses enable row level security;
revoke all on public.round_correct_guesses from public, anon, authenticated;

create index if not exists round_correct_guesses_player_idx
  on public.round_correct_guesses (player_id);

-- ---------------------------------------------------------------------------
-- round_answer: a correct answer is acknowledged, not consumed
-- ---------------------------------------------------------------------------
create or replace function game.round_answer(
  p_token_hash   text,
  p_answer       text,
  p_normalized   text,
  p_is_equivalent boolean default false
)
returns jsonb
language plpgsql
as $$
declare
  v_actor    public.room_players;
  v_room     public.rooms;
  v_round    public.rounds;
  v_answer   text;
  v_norm     text;
  v_existing record;
  v_answer_id uuid;
  v_order    integer;
  v_bump     jsonb;
  v_correct  boolean := false;
  v_inserted uuid;
  v_prev     boolean := false;
begin
  v_actor := game.player_by_token(p_token_hash);
  v_room := game.lock_room((select room_code from public.rooms where id = v_actor.room_id));
  v_actor := game.player_in_room(p_token_hash, v_room.id);

  if v_room.status <> 'playing' or v_room.current_round_id is null then
    raise exception 'no_active_round';
  end if;

  select * into v_round from public.rounds where id = v_room.current_round_id;
  if v_round.phase <> 'answering' then
    raise exception 'phase_ended';
  end if;
  if now() >= v_round.phase_ends_at then
    raise exception 'phase_ended';
  end if;

  v_answer := regexp_replace(coalesce(p_answer, ''), '[[:cntrl:]]', '', 'g');
  v_answer := btrim(regexp_replace(v_answer, '[[:space:]]+', ' ', 'g'));
  v_norm   := btrim(coalesce(p_normalized, ''));

  if char_length(v_answer) < 1 or char_length(v_answer) > 120 or v_norm = '' then
    raise exception 'invalid_answer';
  end if;

  -- Already gave a (bluff) answer this round?
  select a.answer_id, ra.normalized_answer into v_existing
  from public.round_answer_authors a
  join public.round_answers ra on ra.id = a.answer_id
  where a.round_id = v_round.id and a.player_id = v_actor.id;

  if found then
    if v_existing.normalized_answer = v_norm or p_is_equivalent then
      return jsonb_build_object('answer_id', v_existing.answer_id, 'idempotent', true,
                                'correct', false, 'option_count', v_round.option_count);
    end if;
    raise exception 'already_answered';
  end if;

  -- Is this the real answer? Either the API matcher said so, or the text is literally
  -- the seeded correct option's normalized form.
  v_correct := coalesce(p_is_equivalent, false)
    or exists (
      select 1 from public.round_answers ra
      where ra.round_id = v_round.id and ra.is_seeded and ra.normalized_answer = v_norm
    );

  if v_correct then
    insert into public.round_correct_guesses (round_id, player_id)
    values (v_round.id, v_actor.id)
    on conflict (round_id, player_id) do nothing
    returning player_id into v_inserted;

    v_prev := v_inserted is null;

    -- No room-wide state changed (nobody sees who guessed), so no broadcast and no
    -- revision bump: the snapshot is identical for every other client.
    return jsonb_build_object('answer_id', null, 'idempotent', v_prev, 'correct', true,
                              'option_count', v_round.option_count);
  end if;

  -- A wrong / bluff answer: merge into an identical option when one already exists.
  select id into v_answer_id
  from public.round_answers
  where round_id = v_round.id and normalized_answer = v_norm;

  if v_answer_id is null then
    select coalesce(max(display_order), 0) + 1 into v_order
    from public.round_answers where round_id = v_round.id;

    insert into public.round_answers (round_id, submitted_answer, normalized_answer, display_order, is_correct, is_seeded)
    values (v_round.id, v_answer, v_norm, v_order, false, false)
    returning id into v_answer_id;

    update public.rounds
       set option_count = option_count + 1
     where id = v_round.id;
  end if;

  insert into public.round_answer_authors (round_id, player_id, answer_id)
  values (v_round.id, v_actor.id, v_answer_id)
  on conflict (round_id, player_id) do nothing;

  v_bump := game.bump_room(v_room.id, 'answer_submitted', jsonb_build_object('player_id', v_actor.id));

  select option_count into v_order from public.rounds where id = v_round.id;

  return jsonb_build_object(
    'answer_id', v_answer_id,
    'idempotent', false,
    'correct', false,
    'option_count', v_order,
    'revision', v_bump -> 'revision',
    'seq', v_bump -> 'seq'
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- round_award: +2 for a correct vote, or for a correct guess on a skipped-vote round
-- ---------------------------------------------------------------------------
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
          select 1 from public.round_correct_guesses g
          where g.round_id = v_round.id and g.player_id = p.id
        ) then 2
        else 0
      end as points_correct,
      coalesce((
        select count(*)
        from public.votes v
        join public.round_answer_authors a
          on a.round_id = v.round_id and a.answer_id = v.selected_answer_id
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

-- ---------------------------------------------------------------------------
-- round_advance: answering -> voting only when somebody actually wrote a bluff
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

    perform game.ensure_correct_option(v_round.id);
    select count(*) into v_bluffs
    from public.round_answers
    where round_id = v_round.id and coalesce(is_correct, false) = false;

    if v_answered = 0 or v_bluffs = 0 then
      -- Nobody wrote a bluff. There is nothing to vote on, so skip voting.
      -- Whoever typed the real answer still gets +2 (recorded as auto_correct).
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

-- ---------------------------------------------------------------------------
-- room_snapshot: add voting progress (who has voted, never for what)
-- ---------------------------------------------------------------------------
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
        'scored', v_round.scored_at is not null,
        -- WHO has written an answer (a bluff), never what they wrote.
        'answered_player_ids', case when v_round.id is null then '[]'::jsonb else coalesce((
            select jsonb_agg(distinct a.player_id)
            from public.round_answer_authors a
            where a.round_id = v_round.id
          ), '[]'::jsonb) end,
        -- Voting progress: WHO voted, never for which option.
        'voted_player_ids', case when v_round.phase in ('voting', 'reveal', 'ended') then coalesce((
            select jsonb_agg(v.voter_player_id)
            from public.votes v where v.round_id = v_round.id
          ), '[]'::jsonb) else null end,
        'eligible_player_ids', case when v_round.phase = 'voting' then coalesce((
            select jsonb_agg(p.id)
            from public.room_players p
            where p.room_id = v_room.id and p.kicked_at is null
              and exists (
                select 1 from public.round_answers ra
                where ra.round_id = v_round.id
                  and not exists (
                    select 1 from public.round_answer_authors a
                    where a.round_id = v_round.id and a.answer_id = ra.id and a.player_id = p.id
                  )
              )
          ), '[]'::jsonb) else null end,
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

-- ---------------------------------------------------------------------------
-- settings_update: the host may change the room while it is running
-- ---------------------------------------------------------------------------
create or replace function game.settings_update(p_token_hash text, p_settings jsonb)
returns jsonb
language plpgsql
as $$
declare
  v_actor    public.room_players;
  v_room     public.rooms;
  v_settings jsonb;
begin
  v_actor := game.player_by_token(p_token_hash);
  v_room := game.lock_room((select room_code from public.rooms where id = v_actor.room_id));
  v_actor := game.player_in_room(p_token_hash, v_room.id);
  perform game.require_host(v_actor);

  if v_room.status not in ('lobby', 'playing') then
    raise exception 'settings_locked';
  end if;

  v_settings := game.validate_settings(p_settings, game.active_player_count(v_room.id));

  -- Mid-game the round count may not drop below the round that is already running.
  if v_room.status = 'playing' and (v_settings ->> 'rounds')::int < v_room.current_round_number then
    raise exception 'invalid_settings:rounds';
  end if;

  update public.rooms set settings = v_settings where id = v_room.id;

  -- Only a change to WHAT can be drawn invalidates the prepared question pack.
  -- (Seconds and player limits take effect from the next round; the current round
  -- keeps its own answer_seconds / vote_seconds so every client's timer stays right.)
  if (v_settings -> 'category_ids') is distinct from (v_room.settings -> 'category_ids')
     or (v_settings ->> 'difficulty') is distinct from (v_room.settings ->> 'difficulty')
  then
    update public.rooms
       set state = jsonb_set(jsonb_set(state, '{question_pack}', '[]'::jsonb), '{pack_index}', '0'::jsonb),
           pack_size = 0
     where id = v_room.id;
  end if;

  return game.bump_room(v_room.id, 'settings_updated', '{}'::jsonb);
end;
$$;
