-- 0006_correct_answer_and_validation.sql
--
-- Two gameplay fixes that belong in the engine, not in the UI:
--
-- 1. THE REAL ANSWER IS ALWAYS A VOTING OPTION.
--    Before this migration an option existed only because a player typed it. If nobody
--    typed the real answer (or typed it correctly), the real answer was missing from the
--    vote, making the round unwinnable. The true answer is now seeded as an option the
--    moment a question is drawn, authored by nobody, and flagged correct.
--
-- 2. QUESTION VALIDITY GATE.
--    A round can never start on a question that has no usable answer text. The gate
--    lives in the draw/recycle functions so every path (host pick, pack draw, recycle)
--    is protected, not just the admin UI.

-- ---------------------------------------------------------------------------
-- 1. round_answers: allow an authored-by-nobody, engine-seeded correct option
-- ---------------------------------------------------------------------------
alter table public.round_answers
  add column if not exists is_seeded boolean not null default false;

comment on column public.round_answers.is_seeded is
  'True for the option the engine inserts for the real answer. It has no author rows.';

-- The constant placeholder text used while a seeded option is still anonymous.
-- It is replaced with the real answer the moment the vote phase begins, so nothing
-- about the answer can leak before voting ends.
create or replace function game.seeded_option_placeholder()
returns text
language sql
immutable
as $$ select 'الإجابة الصحيحة'::text; $$;

-- ---------------------------------------------------------------------------
-- 2. round_start: seed the correct option right after the question is drawn
-- ---------------------------------------------------------------------------
create or replace function game.round_start(
  p_token_hash  text,
  p_category_id uuid,
  p_question_id uuid default null
)
returns jsonb
language plpgsql
as $$
declare
  v_actor      public.room_players;
  v_room       public.rooms;
  v_round      public.rounds;
  v_question   public.questions;
  v_qid        uuid;
  v_round_no   integer;
  v_player_no  integer;
  v_challenger uuid;
  v_bump       jsonb;
  v_phase_ends timestamptz;
  v_seed_text  text;
begin
  v_actor := game.player_by_token(p_token_hash);
  v_room := game.lock_room((select room_code from public.rooms where id = v_actor.room_id));
  v_actor := game.player_in_room(p_token_hash, v_room.id);

  if v_room.status not in ('lobby', 'playing') then
    raise exception 'invalid_room_status';
  end if;

  if v_room.current_round_id is not null then
    select * into v_round from public.rounds where id = v_room.current_round_id;
    if v_round.phase in ('answering', 'voting') then
      raise exception 'round_in_progress';
    end if;
    if v_round.phase = 'choosing' then
      raise exception 'round_in_progress';
    end if;
  end if;

  if v_room.status = 'lobby' then
    if game.active_player_count(v_room.id) < 2 then
      raise exception 'not_enough_players';
    end if;
  end if;

  if (v_room.settings ->> 'rounds')::int <= v_room.current_round_number then
    raise exception 'no_rounds_left';
  end if;

  if p_category_id is null
     or p_category_id::text not in (select jsonb_array_elements_text(v_room.settings -> 'category_ids')) then
    raise exception 'invalid_category';
  end if;
  if not exists (select 1 from public.categories c where c.id = p_category_id and c.is_active) then
    raise exception 'invalid_category';
  end if;

  if p_question_id is null then
    v_qid := game.draw_question(v_room.id, p_category_id);
    if v_qid is null then
      v_qid := game.recycle_question(v_room.id, p_category_id);
    end if;
    if v_qid is null then
      raise exception 'no_questions_available';
    end if;
  else
    select * into v_question from public.questions where id = p_question_id;
    if not found or not v_question.is_active then
      raise exception 'invalid_question';
    end if;
    if v_question.category_id <> p_category_id and coalesce(v_question.subcategory_id, '00000000-0000-0000-0000-000000000000'::uuid) <> p_category_id then
      raise exception 'question_category_mismatch';
    end if;
    if exists (select 1 from public.room_question_history h where h.room_id = v_room.id and h.question_id = p_question_id) then
      raise exception 'question_already_used';
    end if;
    v_qid := p_question_id;
  end if;

  -- VALIDITY GATE: the question must exist, be active, and carry a usable answer.
  select * into v_question from public.questions where id = v_qid;
  if not found or v_question.id is null then
    raise exception 'invalid_question';
  end if;
  if v_question.correct_answer is null
     or char_length(btrim(v_question.correct_answer)) < 1
     or v_question.question_text_ar is null
     or char_length(btrim(v_question.question_text_ar)) < 6 then
    raise exception 'invalid_question';
  end if;

  v_round_no  := v_room.current_round_number + 1;

  select count(*) into v_player_no from public.room_players where room_id = v_room.id and kicked_at is null;
  select id into v_challenger
  from public.room_players
  where room_id = v_room.id and kicked_at is null
  order by joined_at asc, id asc
  offset ((v_round_no - 1) % greatest(v_player_no, 1))
  limit 1;

  if not (v_actor.is_host or v_actor.id = v_challenger) then
    raise exception 'not_challenger';
  end if;

  v_phase_ends := now() + make_interval(secs => (v_room.settings ->> 'answer_seconds')::int);

  insert into public.rounds (
    room_id, round_number, pack_epoch, question_id, selected_category_id, challenger_player_id,
    status, phase, phase_ends_at, ends_at, answer_seconds, vote_seconds
  ) values (
    v_room.id, v_round_no, v_room.pack_epoch, v_qid, p_category_id, v_challenger,
    'answering', 'answering', v_phase_ends, v_phase_ends,
    (v_room.settings ->> 'answer_seconds')::int, (v_room.settings ->> 'vote_seconds')::int
  )
  returning * into v_round;

  -- THE FIX: seed the real answer as option #1, authored by nobody, not leaked.
  -- During the answering phase the snapshot labels it with the placeholder text
  -- (round_snapshot masks `text` for seeded options), so a player who guesses the real
  -- answer still earns the +2 for voting for it, and nobody can read the answer early.
  insert into public.round_answers (
    round_id, submitted_answer, normalized_answer, display_order, is_correct, is_seeded
  ) values (
    v_round.id,
    v_question.correct_answer,
    v_question.normalized_answer,
    0,
    true,
    true
  )
  returning id into v_qid;

  update public.rounds
     set option_count = 1, correct_option_id = v_qid
   where id = v_round.id;

  insert into public.room_question_history (room_id, question_id, round_number, pack_epoch)
  values (v_room.id, v_question.id, v_round_no, v_room.pack_epoch)
  on conflict (room_id, question_id) do nothing;

  update public.questions
     set usage_count = usage_count + 1, last_used_at = now()
   where id = v_question.id;

  update public.rooms
     set status = 'playing',
         started_at = coalesce(started_at, now()),
         current_round_id = v_round.id,
         current_round_number = v_round_no,
         challenger_player_id = v_challenger,
         expires_at = greatest(expires_at, now() + interval '6 hours')
   where id = v_room.id;

  v_bump := game.bump_room(v_room.id, 'question_started', jsonb_build_object(
    'round_number', v_round_no,
    'round_id', v_round.id,
    'category_id', p_category_id
  ));

  return jsonb_build_object(
    'round_id', v_round.id,
    'round_number', v_round_no,
    'phase', 'answering',
    'phase_ends_at', v_phase_ends,
    'challenger_player_id', v_challenger,
    'revision', v_bump -> 'revision',
    'seq', v_bump -> 'seq'
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. round_answer: a submission can never turn the seeded option into a duplicate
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
  v_is_correct boolean := false;
  v_order    integer;
  v_bump     jsonb;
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

  -- Already answered this round?
  select a.answer_id, ra.normalized_answer into v_existing
  from public.round_answer_authors a
  join public.round_answers ra on ra.id = a.answer_id
  where a.round_id = v_round.id and a.player_id = v_actor.id;

  if found then
    if v_existing.normalized_answer = v_norm or p_is_equivalent then
      return jsonb_build_object('answer_id', v_existing.answer_id, 'idempotent', true, 'option_count', v_round.option_count);
    end if;
    raise exception 'already_answered';
  end if;

  -- Merge into an existing option with the same normalized text (including the seeded
  -- correct option: a correct submission joins it rather than creating a twin).
  select id, is_correct into v_answer_id, v_is_correct
  from public.round_answers
  where round_id = v_round.id and normalized_answer = v_norm;

  if v_answer_id is not null then
    v_is_correct := v_is_correct or coalesce(p_is_equivalent, false);
  end if;

  -- A typed variant of the true answer merges into the seeded correct option.
  if v_answer_id is null and coalesce(p_is_equivalent, false) then
    select id, is_correct into v_answer_id, v_is_correct
    from public.round_answers
    where round_id = v_round.id and is_correct = true
    limit 1;
  end if;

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
    'option_count', v_order,
    'revision', v_bump -> 'revision',
    'seq', v_bump -> 'seq'
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. round_snapshot: mask the seeded option during answering, de-mask at voting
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
              -- a seeded correct option carries the real answer text from voting onward
              'text', case when ra.is_seeded then
                             (select q.correct_answer from public.questions q where q.id = v_round.question_id)
                           else ra.submitted_answer end,
              'normalized', ra.normalized_answer,
              -- is_seeded / is_correct / authors / vote_count are ALL null until reveal:
              -- otherwise the network response itself would point at the real answer.
              'is_seeded', case when v_round.phase in ('reveal', 'ended') then ra.is_seeded else null end,
              'is_correct', case when v_round.phase in ('reveal', 'ended') then ra.is_correct else null end,
              'display_order', ra.display_order,
              'vote_count', case when v_round.phase in ('reveal', 'ended') then
                                  (select count(*) from public.votes v where v.round_id = v_round.id and v.selected_answer_id = ra.id)
                                 else null end,
              -- authors are null until the reveal phase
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
-- 5. round_award: an authored-by-nobody seeded option earns no bluff points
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
        ) then 2 else 0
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
           c.voted, c.was_correct, c.authored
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
-- 6. draw/recycle: skip questions that are not safe to ask
-- ---------------------------------------------------------------------------
create or replace function game.question_is_askable(q public.questions)
returns boolean
language sql
immutable
as $$
  select q.is_active
     and q.question_text_ar is not null
     and char_length(btrim(q.question_text_ar)) >= 6
     and q.correct_answer is not null
     and char_length(btrim(q.correct_answer)) >= 1;
$$;

create or replace function game.recycle_question(p_room_id uuid, p_category_id uuid)
returns uuid
language plpgsql
as $$
declare
  v_room       public.rooms;
  v_difficulty text;
  v_qid        uuid;
begin
  select * into v_room from public.rooms where id = p_room_id;
  v_difficulty := coalesce(v_room.settings ->> 'difficulty', 'mixed');

  select q.id into v_qid
  from public.questions q
  left join public.room_question_history h
    on h.question_id = q.id and h.room_id = p_room_id
  where game.question_is_askable(q)
    and (v_difficulty = 'mixed' or q.difficulty = v_difficulty)
    and (q.category_id = p_category_id or q.subcategory_id = p_category_id)
  order by h.used_at asc nulls first, q.last_used_at asc nulls first, q.usage_count asc, random()
  limit 1;

  return v_qid;
end;
$$;

create or replace function game.build_question_pack(p_room public.rooms)
returns integer
language plpgsql
as $$
declare
  v_difficulty text := coalesce(p_room.settings ->> 'difficulty', 'mixed');
  v_ids        uuid[];
  v_count      integer;
begin
  select array_agg(s.id) into v_ids
  from (
    select q.id
    from public.questions q
    where game.question_is_askable(q)
      and (v_difficulty = 'mixed' or q.difficulty = v_difficulty)
      and (
        q.category_id::text in (select jsonb_array_elements_text(p_room.settings -> 'category_ids'))
        or q.subcategory_id::text in (select jsonb_array_elements_text(p_room.settings -> 'category_ids'))
      )
      and not exists (
        select 1 from public.room_question_history h
        where h.room_id = p_room.id and h.question_id = q.id
      )
    order by q.usage_count asc, q.last_used_at asc nulls first, random()
    limit 150
  ) s;

  if v_ids is null then
    select array_agg(s.id) into v_ids
    from (
      select q.id
      from public.questions q
      where game.question_is_askable(q)
        and (v_difficulty = 'mixed' or q.difficulty = v_difficulty)
        and (
          q.category_id::text in (select jsonb_array_elements_text(p_room.settings -> 'category_ids'))
          or q.subcategory_id::text in (select jsonb_array_elements_text(p_room.settings -> 'category_ids'))
        )
      order by q.last_used_at asc nulls first, q.usage_count asc, random()
      limit 150
    ) s;
  end if;

  v_count := coalesce(array_length(v_ids, 1), 0);

  update public.rooms
     set state = jsonb_set(
           jsonb_set(
             coalesce(state, '{}'::jsonb),
             '{question_pack}',
             to_jsonb(coalesce(v_ids, '{}'::uuid[]))
           ),
           '{pack_index}', '0'::jsonb
         ),
         pack_size = v_count
   where id = p_room.id;

  return v_count;
end;
$$;

create or replace function game.draw_question(p_room_id uuid, p_category_id uuid)
returns uuid
language plpgsql
as $$
declare
  v_room     public.rooms;
  v_pack     jsonb;
  v_len      integer;
  v_index    integer;
  v_qid      uuid;
  v_rebuilt  boolean := false;
  i          integer;
begin
  select * into v_room from public.rooms where id = p_room_id;

  loop
    v_pack  := coalesce(v_room.state -> 'question_pack', '[]'::jsonb);
    v_len   := jsonb_array_length(v_pack);
    v_index := coalesce((v_room.state ->> 'pack_index')::int, 0);

    if v_len = 0 or v_index >= v_len then
      if v_rebuilt then
        return null;
      end if;
      perform game.build_question_pack(v_room);
      v_rebuilt := true;
      select * into v_room from public.rooms where id = p_room_id;
      continue;
    end if;

    for i in v_index .. (v_len - 1) loop
      v_qid := (v_pack ->> i)::uuid;
      if exists (
        select 1
        from public.questions q
        where q.id = v_qid
          and game.question_is_askable(q)
          and (coalesce(v_room.settings ->> 'difficulty', 'mixed') = 'mixed'
               or q.difficulty = v_room.settings ->> 'difficulty')
          and (q.category_id = p_category_id or q.subcategory_id = p_category_id)
          and not exists (
            select 1 from public.room_question_history h
            where h.room_id = p_room_id and h.question_id = q.id
          )
      ) then
        update public.rooms
           set state = jsonb_set(state, '{pack_index}', to_jsonb(i + 1))
         where id = p_room_id;
        return v_qid;
      end if;
    end loop;

    if v_rebuilt then
      return null;
    end if;
    perform game.build_question_pack(v_room);
    v_rebuilt := true;
    select * into v_room from public.rooms where id = p_room_id;
  end loop;
end;
$$;
