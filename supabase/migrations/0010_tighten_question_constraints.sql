-- 0010_tighten_question_constraints.sql
--
-- The original check constraint only tested `char_length`, so an answer of "   " or a
-- question of "      " passed. Those rows are unplayable: no player can guess them and
-- there is no correct answer to show. This tightens the constraints to require real
-- content, as the innermost of the three validity layers:
--
--   1. these check constraints      (cannot be bypassed, even by direct SQL)
--   2. game.question_is_askable()   (draw / recycle / pack building skip bad rows)
--   3. the admin draft validation   (new rows never get created in the first place)
--
-- Existing bad rows are repaired first, so the constraint can be added.

-- Repair: a row with no visible answer or no visible question text can never be
-- played, so it is deleted when nothing references it. A row that IS referenced by a
-- past round is kept (deleting it would break the score history) but deactivated; the
-- constraints below are then added NOT VALID so they guard every new row without
-- failing on that legacy row. game.question_is_askable() already skips it.
delete from public.questions q
 where btrim(regexp_replace(coalesce(q.correct_answer, ''), '[[:space:]]', '', 'g')) = ''
    or btrim(regexp_replace(coalesce(q.question_text_ar, ''), '[[:space:]]', '', 'g')) = ''
   or btrim(regexp_replace(q.question_text_ar, '[[:space:]]', '', 'g')) = ''
   or lower(btrim(q.question_text_ar)) = lower(btrim(q.correct_answer))
   or btrim(coalesce(q.normalized_answer, '')) = ''
   and not exists (select 1 from public.rounds r where r.question_id = q.id)
   and not exists (select 1 from public.room_question_history h where h.question_id = q.id);

update public.questions
   set is_active = false
 where btrim(regexp_replace(coalesce(correct_answer, ''), '[[:space:]]', '', 'g')) = ''
    or btrim(regexp_replace(coalesce(question_text_ar, ''), '[[:space:]]', '', 'g')) = '';

alter table public.questions drop constraint if exists questions_answer_len;
alter table public.questions drop constraint if exists questions_text_len;

alter table public.questions
  add constraint questions_answer_len
  check (
    char_length(correct_answer) between 1 and 120
    and btrim(regexp_replace(correct_answer, '[[:space:]]', '', 'g')) <> ''
  ) not valid;

alter table public.questions
  add constraint questions_text_len
  check (
    char_length(question_text_ar) between 6 and 400
    and btrim(regexp_replace(question_text_ar, '[[:space:]]', '', 'g')) <> ''
  ) not valid;

-- Same idea for accepted answers: an alias of "  " would match nothing useful.
alter table public.accepted_answers drop constraint if exists accepted_answers_len;
alter table public.accepted_answers
  add constraint accepted_answers_len
  check (
    char_length(accepted_answer) between 1 and 120
    and btrim(regexp_replace(accepted_answer, '[[:space:]]', '', 'g')) <> ''
  ) not valid;

-- And the normalized answer must never be empty: the exact-match and merge logic keys
-- on it, so an empty value would make every submission collide with every other.
alter table public.questions drop constraint if exists questions_normalized_not_empty;
alter table public.questions
  add constraint questions_normalized_not_empty
  check (btrim(coalesce(normalized_answer, '')) <> '') not valid;

-- A question's answer must differ from its own question text: "ما هي عاصمة فرنسا؟" with
-- the answer "ما هي عاصمة فرنسا؟" is a copy/paste slip, not a question.
alter table public.questions drop constraint if exists questions_answer_not_question;
alter table public.questions
  add constraint questions_answer_not_question
  check (lower(btrim(question_text_ar)) <> lower(btrim(correct_answer))) not valid;
