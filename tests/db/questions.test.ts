/**
 * Question selection: no repeats inside a room, spread across categories,
 * difficulty filtering, graceful degradation when the pool runs dry.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  advance,
  finishRound,
  call,
  callError,
  closeDb,
  createRoom,
  db,
  expirePhase,
  joinRoom,
  q,
  settings,
  snapshot,
  startRound,
  token,
  truncateAll,
} from "../helpers/db";

let geo: string;
let hist: string;
let easyOnlyCat: string;

async function makeCategory(slug: string, nameEn: string): Promise<string> {
  const rows = await q<{ id: string }>(
    `insert into public.categories (slug, name_ar, name_en, is_active)
     values ($1, $2, $3, true)
     on conflict (slug) do update set is_active = true
     returning id`,
    [slug, nameEn, nameEn],
  );
  return rows[0]!.id;
}

async function makeQuestion(
  categoryId: string,
  difficulty: "easy" | "medium" | "hard",
  answer: string,
  active = true,
): Promise<string> {
  const rows = await q<{ id: string }>(
    `insert into public.questions (category_id, question_text_ar, correct_answer, difficulty, is_active)
     values ($1, $2, $3, $4, $5) returning id`,
    [categoryId, `سؤال في ${answer} رقم ${Math.random().toString(36).slice(2, 8)}؟`, answer, difficulty, active],
  );
  return rows[0]!.id;
}

beforeAll(async () => {
  await db();
  geo = await makeCategory("vitest-sel-geo", "Geo Sel");
  hist = await makeCategory("vitest-sel-hist", "Hist Sel");
  easyOnlyCat = await makeCategory("vitest-sel-easy", "Easy Sel");
});

beforeEach(async () => {
  await truncateAll();
  await q(`truncate table public.room_question_history, public.rounds, public.round_answers cascade`);
  await q(`delete from public.questions where category_id in ($1, $2, $3)`, [geo, hist, easyOnlyCat]);
});

afterAll(async () => {
  await q(`delete from public.rooms`);
  await q(`delete from public.questions where category_id in ($1, $2, $3)`, [geo, hist, easyOnlyCat]);
  await q(`delete from public.categories where id in ($1, $2, $3)`, [geo, hist, easyOnlyCat]);
  await closeDb();
});

async function setup(categoryIds: string[], overrides: Record<string, unknown> = {}) {
  const hostToken = token(`sel-host-${Math.random()}`);
  const room = await createRoom(hostToken, settings(categoryIds, overrides), "Host");
  const guestToken = token(`sel-guest-${Math.random()}`);
  await joinRoom(room.room_code, guestToken, "Guest");
  return { room, hostToken, guestToken };
}

describe("question selection", () => {
  it("never repeats a question inside a room", async () => {
    for (let i = 0; i < 6; i += 1) {
      await makeQuestion(geo, "medium", `دولة${i}`);
    }
    const { room, hostToken } = await setup([geo], { rounds: 4 });

    const used: string[] = [];
    for (let round = 1; round <= 4; round += 1) {
      const r = await startRound(hostToken, geo);
      const [row] = await q<{ question_id: string }>(`select question_id from public.rounds where id = $1`, [r.round_id]);
      used.push(row!.question_id);
      await finishRound(room.room_code, hostToken);
    }
    expect(new Set(used).size).toBe(4);
  });

  it("spreads drawn questions across the selected categories", async () => {
    for (let i = 0; i < 5; i += 1) {
      await makeQuestion(geo, "medium", `جغرافيا${i}`);
      await makeQuestion(hist, "medium", `تاريخ${i}`);
    }
    const { room, hostToken } = await setup([geo, hist], { rounds: 4 });

    const chosen = [geo, hist, geo, hist];
    const usedCategories: string[] = [];
    for (const categoryId of chosen) {
      const r = await startRound(hostToken, categoryId);
      const [row] = await q<{ category_id: string }>(
        `select q.category_id from public.rounds r join public.questions q on q.id = r.question_id where r.id = $1`,
        [r.round_id],
      );
      usedCategories.push(row!.category_id);
      await expirePhase(r.round_id);
      await advance(room.room_code);
    }
    expect(usedCategories).toEqual(chosen);
  });

  it("respects the difficulty preference", async () => {
    for (let i = 0; i < 3; i += 1) {
      await makeQuestion(geo, "hard", `صعب${i}`);
    }
    await makeQuestion(geo, "easy", "سهل0");
    await makeQuestion(geo, "medium", "متوسط0");

    const { room, hostToken } = await setup([geo], { difficulty: "hard", rounds: 2 });
    const r1 = await startRound(hostToken, geo);
    const [row] = await q<{ difficulty: string }>(
      `select q.difficulty from public.rounds r join public.questions q on q.id = r.question_id where r.id = $1`,
      [r1.round_id],
    );
    expect(row!.difficulty).toBe("hard");
    await finishRound(room.room_code, hostToken);
  });

  it("ignores inactive questions", async () => {
    await makeQuestion(geo, "medium", "نشط0", true);
    await makeQuestion(geo, "medium", "معطل0", false);

    const { hostToken } = await setup([geo], { rounds: 1 });
    const r = await startRound(hostToken, geo);
    const [row] = await q<{ question_text_ar: string }>(
      `select q.question_text_ar from public.rounds r join public.questions q on q.id = r.question_id where r.id = $1`,
      [r.round_id],
    );
    expect(row!.question_text_ar).toContain("نشط0");
  });

  it("does not stall when the category has more rounds than questions: it recycles the least recently used", async () => {
    await makeQuestion(geo, "medium", "وحيد0");
    await makeQuestion(geo, "medium", "وحيد1");

    const { room, hostToken } = await setup([geo], { rounds: 4 });
    const seen: string[] = [];
    for (let round = 1; round <= 4; round += 1) {
      const r = await startRound(hostToken, geo);
      const [row] = await q<{ question_id: string }>(`select question_id from public.rounds where id = $1`, [r.round_id]);
      seen.push(row!.question_id);
      await finishRound(room.room_code, hostToken);
    }
    // two unique questions, then they come back around
    expect(new Set(seen.slice(0, 2)).size).toBe(2);
    expect(seen.length).toBe(4);
    expect(new Set(seen).size).toBe(2);
  });

  it("fails clearly when a category has no active question at all", async () => {
    const { hostToken } = await setup([easyOnlyCat], { rounds: 1 });
    expect(await callError("game.round_start", [hostToken, easyOnlyCat, null])).toBe("no_questions_available");
  });

  it("does not repeat questions between two plays of the same room while alternatives exist", async () => {
    for (let i = 0; i < 4; i += 1) {
      await makeQuestion(geo, "medium", `إعادة${i}`);
    }
    const { room, hostToken } = await setup([geo], { rounds: 1 });

    const usedFirstGame: string[] = [];
    for (let game = 0; game < 2; game += 1) {
      const r = await startRound(hostToken, geo);
      const [row] = await q<{ question_id: string }>(`select question_id from public.rounds where id = $1`, [r.round_id]);
      usedFirstGame.push(row!.question_id);
      await finishRound(room.room_code, hostToken);
      await call("game.room_end", [hostToken]);
      await call("game.room_play_again", [hostToken]);
    }
    expect(new Set(usedFirstGame).size).toBe(2);
  });

  it("refuses a question from a category that is not selected for the room", async () => {
    await makeQuestion(geo, "medium", "أ");
    await makeQuestion(hist, "medium", "ب");
    const { hostToken } = await setup([geo], { rounds: 1 });
    expect(await callError("game.round_start", [hostToken, hist, null])).toBe("invalid_category");
  });

  it("refuses an explicit question that belongs to another category", async () => {
    const histQuestion = await makeQuestion(hist, "medium", "ب2");
    await makeQuestion(geo, "medium", "أ2");
    const { hostToken } = await setup([geo, hist], { rounds: 1 });
    expect(await callError("game.round_start", [hostToken, geo, histQuestion])).toBe("question_category_mismatch");
  });

  it("prefers globally less-used questions when building a pack", async () => {
    // one heavily used question, one never used
    const used = await makeQuestion(geo, "medium", "مستخدم");
    await makeQuestion(geo, "medium", "جديد");
    await q(`update public.questions set usage_count = 500, last_used_at = now() - interval '1 day' where id = $1`, [used]);

    const { hostToken } = await setup([geo], { rounds: 1 });
    const r = await startRound(hostToken, geo);
    const [row] = await q<{ question_id: string }>(`select question_id from public.rounds where id = $1`, [r.round_id]);
    expect(row!.question_id).not.toBe(used);
  });

  it("increments usage counters when a question is drawn", async () => {
    const id = await makeQuestion(geo, "medium", "عداد");
    await q(`update public.questions set usage_count = 0 where id = $1`, [id]);
    const { hostToken } = await setup([geo], { rounds: 1 });
    const r = await startRound(hostToken, geo);
    const [row] = await q<{ usage_count: number; last_used_at: Date | null }>(
      `select q.usage_count, q.last_used_at from public.rounds r join public.questions q on q.id = r.question_id where r.id = $1`,
      [r.round_id],
    );
    expect(row!.usage_count).toBeGreaterThanOrEqual(1);
    expect(row!.last_used_at).not.toBeNull();
  });

  it("records every drawn question in the room's history", async () => {
    for (let i = 0; i < 3; i += 1) await makeQuestion(geo, "medium", `سجل${i}`);
    const { room, hostToken } = await setup([geo], { rounds: 2 });
    const r1 = await startRound(hostToken, geo);
    await finishRound(room.room_code, hostToken);
    const r2 = await startRound(hostToken, geo);

    const hist = await q<{ question_id: string }>(`select question_id from public.room_question_history where room_id = $1`, [room.room_id]);
    expect(hist.length).toBe(2);
    const [q2] = await q<{ question_id: string }>(`select question_id from public.rounds where id = $1`, [r2.round_id]);
    expect(hist.map((h) => h.question_id)).toContain(q2!.question_id);
  });
});
