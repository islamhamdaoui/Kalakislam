-- 0009_snapshot_answered_players.sql
--
-- Adds safe progress information to the snapshot during the answering phase: WHO has
-- already submitted, never WHAT they wrote. Before this, the only progress signal was
-- the answer endpoint's option count, which had to be removed because (with the real
-- answer always present as an option) it leaked whether your own answer was correct.
--
-- Also exposes round.auto_correct so the reveal screen can explain a skipped vote, and
-- makes room_snapshot the single source of every display field the client needs.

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
        -- WHO has submitted, never what: safe to show during the answering phase.
        'answered_player_ids', case when v_round.id is null then '[]'::jsonb else coalesce((
            select jsonb_agg(distinct a.player_id)
            from public.round_answer_authors a
            where a.round_id = v_round.id
          ), '[]'::jsonb) end,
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

revoke all on function public.room_snapshot(text) from public, anon, authenticated;
grant execute on function public.room_snapshot(text) to service_role;
