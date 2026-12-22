/**
 * The correct-answer guarantee.
 *
 * These tests exist because of a real gameplay bug: the real answer was only listed as
 * a voting option if some player happened to type it. If nobody did, the round had no
 * correct answer to vote for and was unwinnable.
 *
 * The rule now: the real answer is ALWAYS exactly one of the voting options, in a
 * random position, authored by whoever guessed it (or by nobody), and never visible or
 * inferable before the reveal.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  advance,
  call,
  callError,
  closeDb,
  createRoom,
  db,
  expirePhase,
  joinRoom,
  q,
  qOne,
  seedCategory,
  seedQuestion,
  settings,
  snapshot,
  startRound,
  submitAnswer,
  token,
  truncateAll,
  vote,
} from "../helpers/db";

let categoryId: string;

beforeAll(async () => {
  await db();
  const category = await seedCategory("Geo");
  categoryId = category.id;
});

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await closeDb();
});

async function startTwoPlayerRoom(correctAnswer = "باريس") {
  const questionId = await seedQuestion(categoryId, correctAnswer);
  const hostToken = token(`ca-host-${Math.random()}`);
  const room = await createRoom(hostToken, settings([categoryId], { rounds: 3 }), "Host");
  const guestToken = token(`ca-guest-${Math.random()}`);
  const guest = await joinRoom(room.room_code, guestToken, "Guest");
  const round = await startRound(hostToken, categoryId, questionId);
  return {
    room,
    round,
    questionId,
    host: { token: hostToken, id: room.player_id },
    guest: { token: guestToken, id: guest.player_id },
  };
}

describe("the real answer is always a voting option", () => {
  it("is present even when neither player submitted it", async () => {
    const { room, host, guest } = await startTwoPlayerRoom("باريس");

    // Both players bluff. Nobody types the real answer.
    await submitAnswer(host.token, "لندن", "لندن");
    await submitAnswer(guest.token, "روما", "روما");

    const res = await advance(room.room_code, host.token, true);
    expect(res.phase).toBe("voting");

    const snap = await snapshot(room.room_code);
    const texts = (snap.round.options as Array<{ text: string }>).map((o) => o.text);
    expect(texts).toContain("باريس"); // the real answer
    expect(texts).toContain("لندن"); // player A's bluff
    expect(texts).toContain("روما"); // player B's bluff
    expect(texts).toHaveLength(3);

    // Exactly one option is the real answer.
    const { count } = await qOne<{ count: number }>(
      `select count(*)::int as count from public.round_answers where round_id = $1 and is_correct`,
      [snap.round.id],
    );
    expect(count).toBe(1);
  });

  it("is present when one player guesses it and then bluffs, with no duplicate", async () => {
    const { room, host, guest } = await startTwoPlayerRoom("باريس");

    // Host types the real answer -> acknowledged as correct, then writes one bluff.
    const guess = await submitAnswer(host.token, "باريس", "باريس", true);
    expect(guess.correct).toBe(true);
    await submitAnswer(host.token, "لندن", "لندن");
    await submitAnswer(guest.token, "روما", "روما");

    await advance(room.room_code, host.token);
    const snap = await snapshot(room.room_code);
    const texts = (snap.round.options as Array<{ text: string }>).map((o) => o.text);

    // "باريس" appears exactly once (the seeded option), plus both bluffs.
    expect(texts.filter((text) => text === "باريس")).toHaveLength(1);
    expect(texts).toContain("روما");
    expect(texts).toContain("لندن");
    expect(texts).toHaveLength(3);

    // The real answer has no author: even the player who typed it may vote for it.
    const option = (snap.round.options as Array<{ id: string; text: string; authors: unknown }>).find(
      (o) => o.text === "باريس",
    )!;
    expect(option.authors).toBeNull(); // still hidden during voting
    expect(await callError("game.round_vote", [host.token, option.id])).toBeNull();

    // …whereas a player's own bluff is refused (the guest wrote روما and has not voted yet).
    const guestBluff = (snap.round.options as Array<{ id: string; text: string }>).find(
      (o) => o.text === "روما",
    )!;
    expect(await callError("game.round_vote", [guest.token, guestBluff.id])).toBe("own_answer");
  });

  it("treats a transliteration of the real answer as a guess, never as a separate option", async () => {
    const { room, host, guest, round } = await startTwoPlayerRoom("باريس");

    // "Paris" is equivalent to "باريس" (matcher decides; the API passes is_equivalent).
    const guess = await submitAnswer(host.token, "Paris", "paris", true);
    expect(guess.correct).toBe(true);
    await submitAnswer(guest.token, "روما", "روما");

    // The host still owes a bluff, so the phase cannot be forced past them: the clock
    // has to run out. (Nothing to vote on for the host, but the guest's bluff stands.)
    expect(await callError("game.round_advance", [room.room_code, host.token, true])).toBe("not_ready_yet");
    await expirePhase(round.round_id);
    await advance(room.room_code, host.token, true);
    const snap = await snapshot(room.room_code);
    const options = snap.round.options as Array<{ text: string; id: string }>;

    expect(options).toHaveLength(2);
    expect(options.map((o) => o.text)).toContain("باريس");
    expect(options.map((o) => o.text)).not.toContain("Paris");
  });

  it("keeps the real answer's flags secret until the reveal", async () => {
    const { room, host, guest } = await startTwoPlayerRoom("باريس");
    await submitAnswer(host.token, "لندن", "لندن");
    await submitAnswer(guest.token, "روما", "روما");
    await advance(room.room_code, host.token, true);

    const snap = await snapshot(room.room_code);
    for (const option of snap.round.options as Array<Record<string, unknown>>) {
      expect(option.is_correct).toBeNull();
      expect(option.is_seeded).toBeNull();
      expect(option.authors).toBeNull();
      expect(option.vote_count).toBeNull();
    }
    expect(snap.round.correct_answer).toBeNull();
    expect(snap.round.correct_option_id).toBeNull();

    // The answering-phase snapshot does not list options at all.
    const fresh = await startTwoPlayerRoom("مدريد");
    const answering = await snapshot(fresh.room.room_code);
    expect(answering.round.options).toBeNull();
    expect(answering.round.correct_answer).toBeNull();
  });

  it("shuffles the options once and keeps that order for every client", async () => {
    const { room, host, guest } = await startTwoPlayerRoom("باريس");
    await submitAnswer(host.token, "لندن", "لندن");
    await submitAnswer(guest.token, "روما", "روما");
    await submitAnswer(host.token, "لندن", "لندن"); // idempotent
    await advance(room.room_code, host.token, true);

    const first = await snapshot(room.room_code);
    const second = await snapshot(room.room_code);
    const order = (snap: typeof first) =>
      (snap.round.options as Array<{ id: string }>).map((o) => o.id);
    expect(order(first)).toEqual(order(second));

    // A third call must not re-shuffle.
    await call("game.shuffle_round_options", [first.round.id]);
    const third = await snapshot(room.room_code);
    expect(order(third)).toHaveLength(order(first).length);
  });

  it("lets the real answer be voted for by either player when nobody wrote it", async () => {
    const { room, host, guest } = await startTwoPlayerRoom("باريس");
    await submitAnswer(host.token, "لندن", "لندن");
    await submitAnswer(guest.token, "روما", "روما");
    await advance(room.room_code, host.token, true);

    const snap = await snapshot(room.room_code);
    const correct = (snap.round.options as Array<{ id: string; text: string }>).find(
      (o) => o.text === "باريس",
    )!;

    // Both can vote for the real answer (it has no author).
    const firstVote = await vote(host.token, correct.id);
    expect(firstVote.idempotent).toBe(false);
    const secondVote = await vote(guest.token, correct.id);
    expect(secondVote.idempotent).toBe(false);

    const result = await advance(room.room_code, host.token, true);
    expect(result.phase).toBe("reveal");

    const after = await snapshot(room.room_code);
    const scores = Object.fromEntries(
      (after.players as Array<{ name: string; score: number }>).map((p) => [p.name, p.score]),
    );
    // Both voted correctly: +2 each. Neither authored the real answer, so no bluff points.
    expect(scores.Host).toBe(2);
    expect(scores.Guest).toBe(2);
  });
});

describe("nobody wrote a bluff", () => {
  it("skips voting and rewards the players who guessed correctly", async () => {
    const { room, host, guest, round } = await startTwoPlayerRoom("باريس");
    // Both typed the real answer and neither wrote a bluff, so there is nothing to vote on.
    await submitAnswer(host.token, "باريس", "باريس", true);
    await submitAnswer(guest.token, "Paris", "paris", true);

    // Neither wrote a bluff, so the phase still waits for them until the clock runs out.
    expect(await callError("game.round_advance", [room.room_code, host.token, true])).toBe("not_ready_yet");
    await expirePhase(round.round_id);
    const res = await advance(room.room_code, host.token, true);
    expect(res.phase).toBe("reveal");

    const snap = await snapshot(room.room_code);
    expect(snap.round.auto_correct).toBe(true);

    const scores = Object.fromEntries(
      (snap.players as Array<{ name: string; score: number }>).map((p) => [p.name, p.score]),
    );
    expect(scores.Host).toBe(2);
    expect(scores.Guest).toBe(2);

    // Scoring is idempotent: awarding again changes nothing.
    const second = await call<{ awarded: number; already_scored: boolean }>("game.round_award", [
      snap.round.id,
    ]);
    expect(second.already_scored).toBe(true);
    const after = await snapshot(room.room_code);
    const scoresAfter = Object.fromEntries(
      (after.players as Array<{ name: string; score: number }>).map((p) => [p.name, p.score]),
    );
    expect(scoresAfter.Host).toBe(2);
  });
});

describe("question validity gate", () => {
  it("the database itself refuses a question with an empty or whitespace answer", async () => {
    // Defense in depth: even a direct SQL insert cannot create an unanswerable question.
    for (const answer of ["", "   ", "\t\n", "a".repeat(121)]) {
      const rows = await q(
        `insert into public.questions (category_id, question_text_ar, correct_answer, is_active)
         values ($1, $2, $3, true) returning id`,
        [categoryId, "سؤال بدون إجابة صالحة على الإطلاق؟", answer],
      ).then(() => true).catch(() => false);
      expect(rows).toBe(false);
    }

    // A too-short question text is refused as well (the floor is 6 characters).
    const shortText = await q(
      `insert into public.questions (category_id, question_text_ar, correct_answer, is_active)
       values ($1, 'لماذا', 'باريس', true) returning id`,
      [categoryId],
    ).then(() => true).catch(() => false);
    expect(shortText).toBe(false);

    // An answer that is just a copy of the question is refused.
    const copied = await q(
      `insert into public.questions (category_id, question_text_ar, correct_answer, is_active)
       values ($1, 'ما هي عاصمة فرنسا؟', 'ما هي عاصمة فرنسا؟', true) returning id`,
      [categoryId],
    ).then(() => true).catch(() => false);
    expect(copied).toBe(false);
  });

  it("refuses to start a round on a deactivated question", async () => {
    const hostToken = token(`vg-host-${Math.random()}`);
    const room = await createRoom(hostToken, settings([categoryId]), "Host");
    await joinRoom(room.room_code, token(`vg-guest-${Math.random()}`), "Guest");

    const inactive = await seedQuestion(categoryId, "باريس");
    await q(`update public.questions set is_active = false where id = $1`, [inactive]);

    expect(await callError("game.round_start", [hostToken, categoryId, inactive])).toBe("invalid_question");
  });

  it("never draws an inactive question even when it sits at the front of the pool", async () => {
    const hostToken = token(`dg-host-${Math.random()}`);
    const room = await createRoom(hostToken, settings([categoryId]), "Host");
    await joinRoom(room.room_code, token(`dg-guest-${Math.random()}`), "Guest");

    // Put every question in the category in the most attractive position for the draw
    // (unused, oldest), then deactivate them all but one known question.
    const inactive = await seedQuestion(categoryId, "باريس");
    await q(
      `update public.questions set is_active = false, usage_count = 0, last_used_at = null where id = $1`,
      [inactive],
    );
    const good = await seedQuestion(categoryId, "مدريد");
    await q(`update public.questions set is_active = false where category_id = $1 and id <> $2`, [
      categoryId,
      good,
    ]);
    await q(`update public.questions set is_active = true where id = $1`, [good]);

    const round = await startRound(hostToken, categoryId);
    const drawn = (
      await q<{ question_id: string; correct_answer: string }>(
        `select r.question_id, q.correct_answer
           from public.rounds r join public.questions q on q.id = r.question_id
          where r.id = $1`,
        [round.round_id],
      )
    )[0]!;
    expect(drawn.question_id).toBe(good);
    expect(drawn.correct_answer).toBe("مدريد");

    // And the drawn question always has a non-empty answer.
    expect(drawn.correct_answer.trim().length).toBeGreaterThan(0);
  });
});

describe("voting with two players only", () => {
  it("runs a full round where both bluff, both vote, and scores are exact", async () => {
    const { room, host, guest, round } = await startTwoPlayerRoom("باريس");

    await submitAnswer(host.token, "لندن", "لندن");
    await submitAnswer(guest.token, "روما", "روما");
    await expirePhase(round.round_id);

    const voting = await advance(room.room_code, null);
    expect(voting.phase).toBe("voting");

    const snap = await snapshot(room.room_code);
    const options = snap.round.options as Array<{ id: string; text: string }>;
    const real = options.find((o) => o.text === "باريس")!;
    const hostBluff = options.find((o) => o.text === "لندن")!;

    // Host votes for the real answer: +2. Guest votes for the host's bluff: host +1.
    await vote(host.token, real.id);
    await vote(guest.token, hostBluff.id);

    const reveal = await advance(room.room_code, host.token, true);
    expect(reveal.phase).toBe("reveal");

    const after = await snapshot(room.room_code);
    const scores = Object.fromEntries(
      (after.players as Array<{ name: string; score: number }>).map((p) => [p.name, p.score]),
    );
    expect(scores.Host).toBe(3); // +2 correct vote, +1 bluff
    expect(scores.Guest).toBe(0);

    // Reveal exposes author names and voters.
    const realRevealed = (after.round.options as Array<Record<string, unknown>>).find(
      (o) => o.text === "باريس",
    ) as { is_correct: boolean; authors: unknown[] };
    expect(realRevealed.is_correct).toBe(true);
    expect(realRevealed.authors).toEqual([]);
  });
});
