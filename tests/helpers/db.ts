/**
 * Helpers for the database-level engine tests.
 * These talk to a real Postgres instance (local or Supabase) configured through
 * DATABASE_URL / .env.local, and drive the same SQL functions the API layer calls.
 */
import { Client, type QueryResultRow } from "pg";
import { resolveTestDatabaseUrl } from "./env";

let cachedClient: Client | null = null;

/**
 * Connects to the ISOLATED TEST DATABASE (never the application database).
 * See tests/helpers/env.ts for how the URL is resolved and guarded.
 */
export async function db(): Promise<Client> {
  if (cachedClient) return cachedClient;
  const connectionString = resolveTestDatabaseUrl();
  const url = new URL(connectionString);
  const local = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  const client = new Client({
    connectionString,
    ssl: local ? undefined : { rejectUnauthorized: false },
  });
  await client.connect();
  cachedClient = client;
  return client;
}

export async function closeDb(): Promise<void> {
  if (cachedClient) {
    await cachedClient.end();
    cachedClient = null;
  }
}

export async function q<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = await db();
  const res = await client.query<T>(text, params as never[]);
  return res.rows;
}

/**
 * Same as q(), but returns the first row and throws when there is none, so tests can
 * destructure without non-null assertions.
 */
export async function qOne<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T> {
  const rows = await q<T>(text, params);
  if (!rows[0]) throw new Error(`Expected one row from: ${text.slice(0, 80)}`);
  return rows[0];
}

export async function call<T = Record<string, unknown>>(
  fn: string,
  args: unknown[] = [],
): Promise<T> {
  const placeholders = args.map((_, i) => `$${i + 1}`).join(", ");
  const rows = await q<{ result: T }>(`select ${fn}(${placeholders}) as result`, args);
  return rows[0]!.result;
}

/** Runs fn and returns the Postgres error message (or null when it succeeds). */
export async function callError(fn: string, args: unknown[] = []): Promise<string | null> {
  try {
    await call(fn, args);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

export async function truncateAll(): Promise<void> {
  await q(`
    truncate table
      public.votes, public.round_answer_authors, public.round_results,
      public.round_answers, public.rounds, public.room_question_history,
      public.room_events, public.rooms, public.room_players, public.client_activity_log
    restart identity cascade
  `);
}

export async function truncateQuestionBank(): Promise<void> {
  await q(`truncate table public.accepted_answers, public.match_answer_guards, public.questions restart identity cascade`);
}

export async function truncateCategories(): Promise<void> {
  await q(`truncate table public.categories restart identity cascade`);
}

/** A deterministic, valid-looking session token hash for tests. */
export function token(n: number | string): string {
  return `test-token-${n}`.padEnd(40, "x");
}

export interface TestCategory {
  id: string;
  slug: string;
}

let categoryCounter = 0;
export async function seedCategory(name = "Geografia"): Promise<TestCategory> {
  categoryCounter += 1;
  // Unique across runs: test files re-run against the same database.
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const slug = `test-cat-${categoryCounter}-${suffix}`;
  const rows = await q<{ id: string }>(
    `insert into public.categories (slug, name_ar, name_en, icon, is_active)
     values ($1, $2, $3, '🌍', true) returning id`,
    [slug, `تصنيف ${categoryCounter}`, `${name} ${categoryCounter}-${suffix}`],
  );
  return { id: rows[0]!.id, slug };
}

let questionCounter = 0;
export async function seedQuestion(categoryId: string, correctAnswer: string): Promise<string> {
  questionCounter += 1;
  const rows = await q<{ id: string }>(
    `insert into public.questions (category_id, question_text_ar, correct_answer, difficulty, is_active)
     values ($1, $2, $3, 'medium', true) returning id`,
    [categoryId, `سؤال اختبار رقم ${questionCounter} عن ${correctAnswer}؟`, correctAnswer],
  );
  return rows[0]!.id;
}

export interface SettingsInput {
  rounds?: number;
  answer_seconds?: number;
  vote_seconds?: number;
  max_players?: number;
  difficulty?: string;
  category_ids?: string[];
  allow_late_join?: boolean;
  auto_advance?: boolean;
}

export function settings(categoryIds: string[], overrides: SettingsInput = {}) {
  return {
    rounds: 3,
    answer_seconds: 60,
    vote_seconds: 30,
    max_players: 15,
    difficulty: "mixed",
    category_ids: categoryIds,
    allow_late_join: false,
    auto_advance: true,
    ...overrides,
  };
}

export async function createRoom(hostToken: string, s: SettingsInput, name = "Host") {
  return call<{ room_id: string; room_code: string; player_id: string }>("game.room_create", [
    name,
    hostToken,
    s,
  ]);
}

export async function joinRoom(roomCode: string, playerToken: string, name: string) {
  return call<{ room_id: string; room_code: string; player_id: string; reconnected: boolean }>(
    "game.room_join",
    [roomCode, name, playerToken],
  );
}

export async function startRound(hostToken: string, categoryId: string, questionId?: string | null) {
  return call<{ round_id: string; phase: string; round_number: number; challenger_player_id: string }>(
    "game.round_start",
    [hostToken, categoryId, questionId ?? null],
  );
}

export async function submitAnswer(
  playerToken: string,
  answer: string,
  normalized: string,
  isEquivalent = false,
) {
  return call<{
    answer_id: string | null;
    option_count: number;
    idempotent: boolean;
    correct: boolean;
  }>("game.round_answer", [playerToken, answer, normalized, isEquivalent]);
}

export async function advance(roomCode: string, actorToken: string | null = null, force = false) {
  return call<{ phase: string; changed: boolean; phase_ends_at?: string }>("game.round_advance", [
    roomCode,
    actorToken,
    force,
  ]);
}

export async function vote(playerToken: string, answerId: string) {
  return call<{ answer_id: string; idempotent: boolean; votes_cast?: number }>("game.round_vote", [
    playerToken,
    answerId,
  ]);
}

export async function snapshot(roomCode: string) {
  return call<Record<string, any>>("public.room_snapshot", [roomCode]);
}

/** Drives the current round to its reveal phase, then returns the snapshot. */
export async function finishRound(roomCode: string, hostToken: string) {
  for (let i = 0; i < 4; i += 1) {
    const snap = await snapshot(roomCode);
    const phase = snap?.round?.phase;
    if (!phase || phase === "reveal" || phase === "ended") return snap;
    if (phase === "answering") await expirePhase(snap.round.id);
    await advance(roomCode, hostToken, true);
  }
  return snapshot(roomCode);
}

/** Forces the current round's phase timer into the past, simulating elapsed time. */
export async function expirePhase(roundId: string, secondsAgo = 5): Promise<void> {
  await q(
    `update public.rounds set phase_ends_at = now() - make_interval(secs => $2), ends_at = now() - make_interval(secs => $2) where id = $1`,
    [roundId, secondsAgo],
  );
}
