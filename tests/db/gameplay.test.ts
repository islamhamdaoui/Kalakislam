/**
 * The round state machine: answers, voting, scoring, idempotency, races.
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
  seedQuestion,
  settings,
  snapshot,
  startRound,
  submitAnswer,
  token,
  truncateAll,
  vote,
} from "../helpers/db";

/** Mirrors public.normalize_answer_sql for the literals used in these tests. */
function normalize(text: string): string {
  return text
    .trim()
    .replace(/[\u064B-\u0652\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .toLowerCase();
}

let categoryId: string;

beforeAll(async () => {
  await db();
  const rows = await q<{ id: string }>(
    `insert into public.categories (slug, name_ar, name_en, is_active)
     values ('vitest-play', 'العلوم', 'Science VI', true)
     on conflict (slug) do update set is_active = true
     returning id`,
  );
  categoryId = rows[0]!.id;
  for (let i = 0; i < 10; i += 1) {
    await q(
      `insert into public.questions (category_id, question_text_ar, correct_answer, is_active)
       values ($1, $2, $3, true)`,
      [categoryId, `سؤال العلوم رقم ${i}: ما هو العنصر؟`, `عنصر${i}`],
    );
  }
});

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await closeDb();
});

/** Sets up a room with N players and starts a round with a known question. */
async function setupRound(playerCount: number, correctAnswer = "فرنسا") {
  const questionId = await seedQuestion(categoryId, correctAnswer);
  const hostToken = token(`play-host-${Math.random()}`);
  const room = await createRoom(hostToken, settings([categoryId], { rounds: 3 }), "Host");
  const players = [{ name: "Host", token: hostToken, id: room.player_id }];
  for (let i = 2; i <= playerCount; i += 1) {
    const t = token(`play-p${i}-${Math.random()}`);
    const joined = await joinRoom(room.room_code, t, `Player ${i}`);
    players.push({ name: `Player ${i}`, token: t, id: joined.player_id });
  }
  const round = await startRound(hostToken, categoryId, questionId);
  return { room, players, round, questionId, hostToken };
}

describe("answer submission", () => {
  it("accepts one bluff per player and rejects a second, different one", async () => {
    const { players } = await setupRound(2);
    // The real answer is seeded before anyone writes a bluff, so the first bluff is option 2.
    const res = await submitAnswer(players[0]!.token, "إسبانيا", "اسبانيا");
    expect(res.option_count).toBe(2);
    expect(await callError("game.round_answer", [players[0]!.token, "إيطاليا", "ايطاليا", false])).toBe("already_answered");
  });

  it("acknowledges the real answer without spending the player's bluff slot", async () => {
    const { room, players } = await setupRound(2);
    // P1 types the real answer...
    const guess = await submitAnswer(players[0]!.token, "فرنسا", "فرنسا", true);
    expect(guess.correct).toBe(true);
    expect(guess.answer_id ?? null).toBeNull();

    // ...so they can still write a bluff afterwards, and that bluff becomes their option.
    const bluff = await submitAnswer(players[0]!.token, "إسبانيا", "اسبانيا");
    expect(bluff.correct).toBe(false);
    expect(bluff.answer_id).toBeTruthy();

    // The guess itself is private bookkeeping, not a voting option.
    const { count: guesses } = await qOne<{ count: number }>(
      `select count(*)::int as count from public.round_correct_guesses where round_id = (select current_round_id from public.rooms where id = $1)`,
      [room.room_id],
    );
    expect(guesses).toBe(1);
    const { count: authoredByP1 } = await qOne<{ count: number }>(
      `select count(*)::int as count from public.round_answer_authors where player_id = $1`,
      [players[0]!.id],
    );
    expect(authoredByP1).toBe(1);

    // A second correct guess is idempotent and never creates an option.
    const again = await submitAnswer(players[1]!.token, "فرنسا", "فرنسا", true);
    expect(again.correct).toBe(true);
    const twice = await submitAnswer(players[1]!.token, "فرنسا", "فرنسا", true);
    expect(twice.idempotent).toBe(true);
    expect(twice.correct).toBe(true);
  });

  it("lets a player who guessed the answer vote for it", async () => {
    const { room, players } = await setupRound(2);
    await submitAnswer(players[0]!.token, "فرنسا", "فرنسا", true); // P1 is right
    await submitAnswer(players[0]!.token, "إسبانيا", "اسبانيا"); // P1's bluff
    await submitAnswer(players[1]!.token, "إيطاليا", "ايطاليا"); // P2's bluff

    const moved = await advance(room.room_code, players[0]!.token);
    expect(moved.phase).toBe("voting");

    const snap = await snapshot(room.room_code);
    const options = snap.round.options as Array<{ id: string; normalized: string }>;
    const real = options.find((option) => option.normalized === "فرنسا")!;

    // Their own bluff is off-limits...
    const ownBluff = options.find((option) => option.normalized === "اسبانيا")!;
    expect(await callError("game.round_vote", [players[0]!.token, ownBluff.id])).toBe("own_answer");
    // ...but the real option has no author, so the player who typed it may choose it.
    expect(await callError("game.round_vote", [players[0]!.token, real.id])).toBeNull();
  });

  it("is idempotent when the same player resubmits the same bluff", async () => {
    const { players } = await setupRound(2);
    const first = await submitAnswer(players[0]!.token, "إسبانيا", "اسبانيا");
    const second = await submitAnswer(players[0]!.token, "إسبانيا", "اسبانيا");
    expect(second.answer_id).toBe(first.answer_id);
    expect(second.idempotent).toBe(true);

    const { count } = await qOne<{ count: number }>(
      `select count(*)::int as count from public.round_answers where round_id = (select current_round_id from public.rooms limit 1) and is_seeded = false`,
    );
    expect(count).toBe(1);
  });

  it("merges identical normalized answers into a single option with multiple authors", async () => {
    const { room, players } = await setupRound(3);
    const a = await submitAnswer(players[0]!.token, "الجزائر", "الجزاير");
    const b = await submitAnswer(players[1]!.token, "الجزاير", "الجزاير");
    // "Algeria" normalizes to a different string: Latin<->Arabic equivalence is an alias
    // decision made in the TypeScript matcher (and stored in accepted_answers), not a
    // blind merge in the database layer.
    const c = await submitAnswer(players[2]!.token, "Algeria", "algeria");
    expect(b.answer_id).toBe(a.answer_id);
    expect(c.answer_id).not.toBe(a.answer_id);

    const snap = await snapshot(room.room_code);
    expect(snap.round.options ?? null).toBeNull(); // not exposed during answering
    const authors = await q<{ count: number }>(
      `select count(*)::int as count from public.round_answer_authors where answer_id = $1`,
      [a.answer_id],
    );
    expect(authors[0]!.count).toBe(2);
  });

  it("treats a transliteration of the real answer as a guess, not as a bluff", async () => {
    const { room, players } = await setupRound(2, "فرنسا");
    // the TypeScript matcher marks the canonical answer as equivalent to itself
    const p1 = await submitAnswer(players[0]!.token, "فرنسا", "فرنسا", true);
    // ...and recognises "Francia" as a transliteration of it
    const p2 = await submitAnswer(players[1]!.token, "Francia", "francia", true);
    expect(p1.correct).toBe(true);
    expect(p2.correct).toBe(true);

    // Neither created an option: only the seeded real answer exists, author-less.
    const answers = await q<{ is_correct: boolean; is_seeded: boolean }>(
      `select is_correct, is_seeded from public.round_answers where round_id = (select current_round_id from public.rooms where id = $1)`,
      [room.room_id],
    );
    expect(answers).toHaveLength(1);
    expect(answers[0]!.is_correct).toBe(true);
    expect(answers[0]!.is_seeded).toBe(true);

    const { count: authors } = await qOne<{ count: number }>(
      `select count(*)::int as count from public.round_answer_authors where round_id = (select current_round_id from public.rooms where id = $1)`,
      [room.room_id],
    );
    expect(authors).toBe(0);
  });

  it("rejects empty answers and answers over 120 characters", async () => {
    const { players } = await setupRound(2);
    expect(await callError("game.round_answer", [players[0]!.token, "   ", "x", false])).toBe("invalid_answer");
    expect(await callError("game.round_answer", [players[0]!.token, "a".repeat(121), "a", false])).toBe("invalid_answer");
  });

  it("refuses answers after the answering timer has passed, even before anyone advanced the phase", async () => {
    const { round, players } = await setupRound(2);
    await expirePhase(round.round_id);
    expect(await callError("game.round_answer", [players[0]!.token, "فرنسا", "فرنسا", false])).toBe("phase_ended");
  });

  it("only accepts answers from players who belong to the room", async () => {
    const { players } = await setupRound(2);
    expect(await callError("game.round_answer", [token("stranger"), "x", "x", false])).toBe("unauthorized");
    void players;
  });
});

describe("phase transitions", () => {
  it("moves to voting when every player has answered, even without the timer firing", async () => {
    const { room, players } = await setupRound(2);
    await submitAnswer(players[0]!.token, "إيطاليا", "ايطاليا");
    await submitAnswer(players[1]!.token, "إسبانيا", "اسبانيا");

    const res = await advance(room.room_code, players[0]!.token);
    expect(res.phase).toBe("voting");
    expect(res.changed).toBe(true);
  });

  it("does not move early while someone is still thinking", async () => {
    const { room, players } = await setupRound(2);
    await submitAnswer(players[0]!.token, "إيطاليا", "ايطاليا");
    const res = await advance(room.room_code, players[0]!.token);
    expect(res.phase).toBe("answering");
    expect(res.changed).toBe(false);
  });

  it("lets the host force the phase forward, but not a guest", async () => {
    const { room, players } = await setupRound(2);
    // Only one bluff so far: the round is still open, so a guest's force must fail.
    await submitAnswer(players[0]!.token, "إيطاليا", "ايطاليا");
    expect(await callError("game.round_advance", [room.room_code, players[1]!.token, true])).toBe("not_host");

    // A bluff gives the round something to vote on; the host can then force it.
    await submitAnswer(players[1]!.token, "إسبانيا", "اسبانيا");
    const res = await advance(room.room_code, players[0]!.token, true);
    expect(res.phase).toBe("voting");
  });

  it("moves on when the answering timer expires, whoever asks", async () => {
    const { room, players, round } = await setupRound(2);
    await submitAnswer(players[0]!.token, "إيطاليا", "ايطاليا");
    await submitAnswer(players[1]!.token, "إسبانيا", "اسبانيا");
    await expirePhase(round.round_id);
    const res = await advance(room.room_code, null);
    expect(res.phase).toBe("voting");
  });

  it("shuffles the options once when voting starts and keeps that order", async () => {
    const { room, players } = await setupRound(4);
    await submitAnswer(players[0]!.token, "إسبانيا", "اسبانيا");
    await submitAnswer(players[1]!.token, "إيطاليا", "ايطاليا");
    await submitAnswer(players[2]!.token, "ألمانيا", "المانيا");
    await submitAnswer(players[3]!.token, "تركيا", "تركيا");
    await advance(room.room_code, players[0]!.token);

    const first = (await snapshot(room.room_code)).round.options.map((o: any) => o.id);
    await advance(room.room_code, players[0]!.token);
    const second = (await snapshot(room.room_code)).round.options.map((o: any) => o.id);
    expect(second).toEqual(first);
    // 4 bluffs + the seeded real answer.
    expect(new Set(first).size).toBe(5);
  });
});

describe("nobody can be skipped", () => {
  it("refuses to force answering -> voting while a player has not written a bluff", async () => {
    const { room, players } = await setupRound(3);
    await submitAnswer(players[0]!.token, "إيطاليا", "ايطاليا");
    await submitAnswer(players[1]!.token, "إسبانيا", "اسبانيا");

    // The host pushes next while player 3 is still typing: refused.
    expect(await callError("game.round_advance", [room.room_code, players[0]!.token, true])).toBe("not_ready_yet");
    expect((await snapshot(room.room_code)).round.phase).toBe("answering");

    // Once the last player acts, the round moves on without anyone pressing anything.
    await submitAnswer(players[2]!.token, "ألمانيا", "المانيا");
    const moved = await advance(room.room_code, players[0]!.token);
    expect(moved.phase).toBe("voting");
  });

  it("refuses to force voting -> reveal while an eligible player has not voted", async () => {
    const { room, players } = await setupRound(3);
    await submitAnswer(players[0]!.token, "إيطاليا", "ايطاليا");
    await submitAnswer(players[1]!.token, "إسبانيا", "اسبانيا");
    await submitAnswer(players[2]!.token, "ألمانيا", "المانيا");
    await advance(room.room_code, players[0]!.token);
    const options = (await snapshot(room.room_code)).round.options as Array<{ id: string; normalized: string }>;

    // Only player 3 has voted; the other two are still deciding.
    await vote(players[2]!.token, options.find((o) => o.normalized === "فرنسا")!.id);
    expect(await callError("game.round_advance", [room.room_code, players[0]!.token, true])).toBe("not_ready_yet");
    expect((await snapshot(room.room_code)).round.phase).toBe("voting");
  });

  it("lets the phase end anyway when its timer has really run out", async () => {
    const { room, players, round } = await setupRound(2);
    await submitAnswer(players[0]!.token, "إيطاليا", "ايطاليا");

    // Player 2 walked away. Even though they have not acted, an expired clock ends the phase.
    await expirePhase(round.round_id);
    const moved = await advance(room.room_code, players[0]!.token, true);
    expect(moved.phase).toBe("voting");
  });

  it("still lets the host push on the moment everybody has acted", async () => {
    const { room, players } = await setupRound(2);
    await submitAnswer(players[0]!.token, "إيطاليا", "ايطاليا");
    await submitAnswer(players[1]!.token, "إسبانيا", "اسبانيا");

    const moved = await advance(room.room_code, players[0]!.token, true);
    expect(moved.phase).toBe("voting");
  });
});

describe("voting", () => {
  async function setupVoting(playerCount: number, correctAnswer = "فرنسا") {
    const ctx = await setupRound(playerCount, correctAnswer);
    // Every player bluffs. The real answer is seeded by the engine, so nobody has to
    // type it (and a correct guess would not create an option anyway).
    const answers = ["إسبانيا", "إيطاليا", "ألمانيا", "تركيا", "اليونان"];
    for (let i = 0; i < playerCount; i += 1) {
      await submitAnswer(ctx.players[i]!.token, answers[i]!, normalize(answers[i]!));
    }
    await advance(ctx.room.room_code, ctx.players[0]!.token);
    const snap = await snapshot(ctx.room.room_code);
    return { ...ctx, snap, options: snap.round.options as Array<{ id: string; normalized: string }> };
  }

  it("hides authorship, correctness and vote counts during voting", async () => {
    const { snap } = await setupVoting(4);
    expect(snap.round.phase).toBe("voting");
    expect(snap.round.correct_answer ?? null).toBeNull();
    expect(snap.round.correct_option_id ?? null).toBeNull();
    for (const option of snap.round.options) {
      expect(option.is_correct).toBeNull();
      expect(option.vote_count).toBeNull();
      expect(option.authors).toBeNull();
    }
    expect(snap.round.voters ?? null).toBeNull();
    expect(snap.round.results ?? null).toBeNull();
    // no player name may leak into the option payloads
    const optionBlob = JSON.stringify(snap.round.options);
    expect(optionBlob).not.toContain("Player 2");
  });

  it("prevents voting for your own answer, but not for the real one", async () => {
    const { players, options } = await setupVoting(3);
    // P2 wrote ايطاليا; P1 wrote اسبانيا. P2 may pick the truth but not their own bluff.
    const own = options.find((o) => o.normalized === "ايطاليا")!;
    expect(await callError("game.round_vote", [players[1]!.token, own.id])).toBe("own_answer");
    const real = options.find((o) => o.normalized === "فرنسا")!;
    expect(await callError("game.round_vote", [players[1]!.token, real.id])).toBeNull();
  });

  it("prevents voting twice and tops out at one vote per round", async () => {
    const { players, options } = await setupVoting(3);
    const real = options.find((o) => o.normalized === "فرنسا")!;
    const other = options.find((o) => o.normalized === "ايطاليا")!;
    await vote(players[1]!.token, real.id);
    expect(await callError("game.round_vote", [players[1]!.token, other.id])).toBe("already_voted");

    const votes = await q<{ count: number }>(
      `select count(*)::int as count from public.votes where voter_player_id = $1`,
      [players[1]!.id],
    );
    expect(votes[0]!.count).toBe(1);
  });

  it("is idempotent for the same option", async () => {
    const { players, options } = await setupVoting(3);
    const real = options.find((o) => o.normalized === "فرنسا")!;
    const first = await vote(players[1]!.token, real.id);
    const second = await vote(players[1]!.token, real.id);
    expect(second.idempotent).toBe(true);
    expect(first.answer_id).toBe(second.answer_id);
  });

  it("rejects an option that belongs to another round", async () => {
    const { players, options } = await setupVoting(3);
    const fake = "00000000-0000-0000-0000-000000000000";
    expect(await callError("game.round_vote", [players[1]!.token, fake])).toBe("invalid_option");
    void options;
  });

  it("rejects votes after the voting timer has passed", async () => {
    const { players, options, round } = await setupVoting(3);
    const real = options.find((o) => o.normalized === "فرنسا")!;
    await expirePhase(round.round_id);
    expect(await callError("game.round_vote", [players[1]!.token, real.id])).toBe("phase_ended");
  });

  it("advances to reveal as soon as everyone eligible has voted", async () => {
    const { room, players, options } = await setupVoting(3);
    const real = options.find((o) => o.normalized === "فرنسا")!;
    // P3 authored ايطاليا, so اسبانيا (P2's answer) is a legal choice for P3.
    const p2Answer = options.find((o) => o.normalized === "اسبانيا")!;

    await vote(players[1]!.token, real.id);
    await vote(players[2]!.token, p2Answer.id);
    await vote(players[0]!.token, options.find((o) => o.normalized === "ايطاليا")!.id);

    const res = await advance(room.room_code, players[0]!.token);
    expect(res.phase).toBe("reveal");
  });
});

describe("scoring", () => {
  /**
   * 3 players: P1 (host) authors the true answer, P2 authors a bluff, P3 authors another bluff.
   * Votes: P2 -> true answer (+2), P3 -> P2's bluff (P2 +1), P1 -> P3's bluff (P3 +1).
   */
  async function setupScored() {
    const ctx = await setupRound(3, "فرنسا");
    const [p1, p2, p3] = ctx.players as [typeof ctx.players[0], typeof ctx.players[0], typeof ctx.players[0]];
    // P1 bluffs too (a correct guess is not an option); the real answer is the seeded one.
    await submitAnswer(p1.token, "ألمانيا", "المانيا");
    const b = await submitAnswer(p2.token, "إسبانيا", "اسبانيا");
    const c = await submitAnswer(p3.token, "إيطاليا", "ايطاليا");
    await advance(ctx.room.room_code, p1.token);

    const options = ((await snapshot(ctx.room.room_code)).round.options as Array<{ id: string; normalized: string }>);
    const realId = options.find((option) => option.normalized === "فرنسا")!.id;
    const idleId = options.find((option) => option.normalized === "المانيا")!.id;
    await vote(p2.token, realId);
    await vote(p3.token, b.answer_id!);
    await vote(p1.token, c.answer_id!);

    await advance(ctx.room.room_code, p1.token);
    const snap = await snapshot(ctx.room.room_code);
    return { ...ctx, snap, answers: { a: realId, b: b.answer_id!, c: c.answer_id!, idle: idleId } };
  }

  it("awards +2 for the true answer and +1 per vote for a bluff", async () => {
    const { snap, players } = await setupScored();
    expect(snap.round.phase).toBe("reveal");

    const byName = Object.fromEntries(snap.players.map((p: any) => [p.name, p.score]));
    // Host got no bluff votes and voted a bluff (not the truth) -> 0
    expect(byName["Host"]).toBe(0);
    // P2 voted the true answer (+2) and one other player voted their bluff (+1) -> 3
    expect(byName["Player 2"]).toBe(3);
    // P3 got one bluff vote (+1) -> 1
    expect(byName["Player 3"]).toBe(1);

    const results = Object.fromEntries(snap.round.results.map((r: any) => [r.player_name, r]));
    expect(results["Player 2"].points_correct).toBe(2);
    expect(results["Player 2"].points_bluff).toBe(1);
    expect(results["Player 2"].was_correct_vote).toBe(true);
    expect(results["Host"].was_correct_vote).toBe(false);
    void players;
  });

  it("never awards bluff points for the true answer, even if several players guessed it", async () => {
    const ctx = await setupRound(3, "فرنسا");
    const [p1, p2, p3] = ctx.players as [typeof ctx.players[0], typeof ctx.players[0], typeof ctx.players[0]];
    // P1 and P2 both guess the real answer correctly; P3 writes a bluff.
    await submitAnswer(p1.token, "فرنسا", normalize("فرنسا"), true);
    await submitAnswer(p2.token, "France", normalize("France"), true);
    const bluff = await submitAnswer(p3.token, "إسبانيا", normalize("إسبانيا"));
    // P1 and P2 only guessed and never write a bluff: the phase cannot be forced past
    // them, so the answering clock runs out instead.
    expect(await callError("game.round_advance", [ctx.room.room_code, p1.token, true])).toBe("not_ready_yet");
    await expirePhase(ctx.round.round_id);
    await advance(ctx.room.room_code, p1.token, true);

    const options = (await snapshot(ctx.room.room_code)).round.options as Array<{ id: string; normalized: string }>;
    const realId = options.find((option) => option.normalized === "فرنسا")!.id;
    // P3 votes the real answer; P1 votes P3's bluff; P2 never votes, so the clock ends it.
    await vote(p3.token, realId);
    await vote(p1.token, bluff.answer_id!);
    await expirePhase(ctx.round.round_id);
    await advance(ctx.room.room_code, p1.token, true);

    const snap = await snapshot(ctx.room.room_code);
    const byName = Object.fromEntries(snap.players.map((p: any) => [p.name, p.score]));
    // P3 voted for the true answer (+2) and P1 voted for the bluff P3 wrote (+1).
    expect(byName["Player 3"]).toBe(3);
    // Nobody authored the true answer, so the vote P3 cast for it earns bluff points for no one.
    expect(byName["Host"]).toBe(0);
    expect(byName["Player 2"]).toBe(0);
  });

  it("scores a round exactly once even if the transition is requested repeatedly and concurrently", async () => {
    const { room, players } = await setupScored();
    const before = await q<{ score: number }>(`select score from public.room_players where room_id = $1 order by player_name`, [room.room_id]);

    // hammer the engine from several independent connections
    const results = await Promise.allSettled([
      advance(room.room_code, players[0]!.token),
      advance(room.room_code, players[0]!.token),
      advance(room.room_code, null),
      advance(room.room_code, players[1]!.token),
    ]);
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);

    const after = await q<{ score: number }>(`select score from public.room_players where room_id = $1 order by player_name`, [room.room_id]);
    expect(after.map((r) => r.score)).toEqual(before.map((r) => r.score));

    const { count } = await qOne<{ count: number }>(
      `select count(*)::int as count from public.round_results where round_id = (select current_round_id from public.rooms where id = $1)`,
      [room.room_id],
    );
    expect(count).toBe(3);
  });

  it("does not award again when the scoring function is called directly a second time", async () => {
    const { room, round } = await setupScored();
    const res = await call<{ awarded: number; already_scored: boolean }>("game.round_award", [round.round_id]);
    expect(res.already_scored).toBe(true);
    expect(res.awarded).toBe(0);

    const scores = await q<{ score: number }>(`select score from public.room_players where room_id = $1 order by score desc`, [room.room_id]);
    expect(scores.map((s) => s.score)).toEqual([3, 1, 0]);
  });

  it("exposes who authored and who voted for each option only at reveal", async () => {
    const { snap } = await setupScored();
    const options = snap.round.options as Array<{ normalized: string; is_correct: boolean; vote_count: number; authors: Array<{ player_name: string }> }>;
    const real = options.find((o) => o.normalized === "فرنسا")!;
    expect(real.is_correct).toBe(true);
    expect(real.vote_count).toBe(1);
    // The real answer is always author-less: a correct guess never makes anyone its author.
    expect(real.authors).toEqual([]);
    expect(snap.round.voters).toHaveLength(3);
    expect(snap.round.correct_answer).toBe("فرنسا");
  });
});

describe("concurrency", () => {
  it("keeps state consistent when two players answer at the same instant", async () => {
    const { room, players } = await setupRound(2);
    const [a, b] = await Promise.all([
      submitAnswer(players[0]!.token, "فرنسا", "فرنسا"),
      submitAnswer(players[1]!.token, "إسبانيا", "اسبانيا"),
    ]);
    expect(a.answer_id).not.toBe(b.answer_id);

    const { count } = await qOne<{ count: number }>(
      `select count(*)::int as count from public.round_answers where round_id = (select current_round_id from public.rooms where id = $1)`,
      [room.room_id],
    );
    expect(count).toBe(2);
  });

  it("keeps state consistent when two players vote at the same instant", async () => {
    const { room, players, round } = await setupRound(3);
    const a = await submitAnswer(players[0]!.token, "ألمانيا", "المانيا");
    const b = await submitAnswer(players[1]!.token, "إسبانيا", "اسبانيا");
    const c = await submitAnswer(players[2]!.token, "إيطاليا", "ايطاليا");
    await advance(room.room_code, players[0]!.token);

    const results = await Promise.allSettled([
      vote(players[1]!.token, a.answer_id!),
      vote(players[2]!.token, b.answer_id!),
      vote(players[1]!.token, b.answer_id!), // duplicate vote from the same player
    ]);
    expect(results.filter((r) => r.status === "fulfilled").length).toBeGreaterThanOrEqual(1);

    const votes = await q<{ count: number }>(`select count(*)::int as count from public.votes where round_id = $1`, [round.round_id]);
    expect(votes[0]!.count).toBe(2);
    void c;
  });

  it("double-submitting the same answer concurrently produces one option", async () => {
    const { players } = await setupRound(2);
    const [first, second] = await Promise.allSettled([
      submitAnswer(players[0]!.token, "إسبانيا", "اسبانيا"),
      submitAnswer(players[0]!.token, "إسبانيا", "اسبانيا"),
    ]);
    expect(first.status === "fulfilled" || second.status === "fulfilled").toBe(true);

    const { count } = await qOne<{ count: number }>(
      `select count(*)::int as count from public.round_answers where round_id = (select current_round_id from public.rooms limit 1) and is_seeded = false`,
    );
    expect(count).toBe(1);
    const { count: authors } = await qOne<{ count: number }>(
      `select count(*)::int as count from public.round_answer_authors where round_id = (select current_round_id from public.rooms limit 1)`,
    );
    expect(authors).toBe(1);
  });

  it("advancing while an answer is being submitted never corrupts the round", async () => {
    const { room, players, round } = await setupRound(2);
    await submitAnswer(players[0]!.token, "إيطاليا", "ايطاليا");
    await expirePhase(round.round_id);

    await Promise.allSettled([
      submitAnswer(players[1]!.token, "إسبانيا", "اسبانيا"),
      advance(room.room_code, null),
      advance(room.room_code, players[0]!.token, true),
    ]);

    const [r] = await q<{ phase: string; option_count: number }>(`select phase, option_count from public.rounds where id = $1`, [round.round_id]);
    expect(["voting", "reveal"]).toContain(r!.phase);
    const { count } = await qOne<{ count: number }>(`select count(*)::int as count from public.round_answers where round_id = $1`, [round.round_id]);
    expect(count).toBe(r!.option_count);
  });
});

describe("multi-round flow", () => {
  it("runs the configured number of rounds and refuses a fourth", async () => {
    const { room, players, hostToken } = await setupRound(2);
    const { round } = await setupRound(2); // ensures a question exists
    void round;

    // finish round 1
    let snap = await snapshot(room.room_code);
    await submitAnswer(players[0]!.token, "إيطاليا", "ايطاليا");
    await submitAnswer(players[1]!.token, "إسبانيا", "اسبانيا");
    await advance(room.room_code, hostToken);
    const opts = (await snapshot(room.room_code)).round.options as Array<{ id: string; normalized: string }>;
    const real = opts.find((o) => o.normalized === "فرنسا")!;
    await vote(players[1]!.token, real.id);
    // Player 1 never votes: the voting clock has to run out before the round can close.
    await expirePhase((await snapshot(room.room_code)).round.id);
    await advance(room.room_code, hostToken, true);
    expect((await snapshot(room.room_code)).round.phase).toBe("reveal");

    // round 2 and 3 draw fresh questions
    const r2 = await startRound(hostToken, categoryId);
    expect(r2.round_number).toBe(2);
    const r3Question = await q<{ question_id: string }>(`select question_id from public.rounds where id = $1`, [r2.round_id]);
    expect(r3Question[0]!.question_id).toBeTruthy();
    await expirePhase(r2.round_id);
    await advance(room.room_code);

    const r3 = await startRound(hostToken, categoryId);
    expect(r3.round_number).toBe(3);
    await expirePhase(r3.round_id);
    await advance(room.room_code);

    // all three rounds used different questions
    const used = await q<{ question_id: string }>(`select distinct question_id from public.rooms r join public.rounds rr on rr.room_id = r.id where r.id = $1`, [room.room_id]);
    expect(used.length).toBe(3);

    const r4 = await callError("game.round_start", [hostToken, categoryId, null]);
    expect(r4).toBe("no_rounds_left");
    expect((await snapshot(room.room_code)).round_number).toBe(3);
    void snap;
  });

  it("lets the round's challenger choose the category for their turn, and nobody else", async () => {
    const { room, hostToken, players } = await setupRound(3);
    // round 1: the challenger is players[0], who is also the host
    const round1 = (await snapshot(room.room_code)).round;
    expect(round1.challenger_player_id).toBe(players[0]!.id);
    await expirePhase(round1.id);
    await advance(room.room_code);

    // round 2: players[1] is the challenger
    const asHost = await callError("game.round_start", [hostToken, categoryId, null]);
    // the host may still start, but the challenger is assigned by rotation
    expect(asHost).toBeNull();
    const round2 = (await snapshot(room.room_code)).round;
    expect(round2.challenger_player_id).toBe(players[1]!.id);

    await expirePhase(round2.id);
    await advance(room.room_code);

    // round 3 belongs to players[2]: they can start it, players[1] cannot
    expect(await callError("game.round_start", [players[1]!.token, categoryId, null])).toBe("not_challenger");
    expect(await callError("game.round_start", [players[2]!.token, categoryId, null])).toBeNull();
  });

  it("rotates the challenger through players in join order", async () => {
    const { room, hostToken, players } = await setupRound(3);
    const round1 = (await snapshot(room.room_code)).round;
    expect(round1.challenger_player_id).toBe(players[0]!.id);
    await expirePhase(round1.id);
    await advance(room.room_code);

    const r2 = await startRound(hostToken, categoryId);
    expect(r2.challenger_player_id).toBe(players[1]!.id);
    await expirePhase(r2.round_id);
    await advance(room.room_code);

    const r3 = await startRound(hostToken, categoryId);
    expect(r3.challenger_player_id).toBe(players[2]!.id);
  });
});
