/**
 * Security surface: what the browser/Data API can and cannot reach.
 *
 * These tests switch the Postgres role to `anon` / `authenticated` (exactly what
 * PostgREST does per request) and assert that Row Level Security and the grants
 * keep the game private.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";
import { closeDb, db, q, token, truncateAll } from "../helpers/db";
import { resolveTestDatabaseUrl } from "../helpers/env";
import type { QueryResultRow } from "pg";

const DATABASE_URL = resolveTestDatabaseUrl();

/** Runs one statement inside a transaction that has switched to `role`. */
async function asRole<T extends QueryResultRow = QueryResultRow>(
  role: "anon" | "authenticated",
  sql: string,
  params: unknown[] = [],
  claims: Record<string, unknown> | null = null,
): Promise<{ error: string | null; rows: T[] }> {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await client.query("begin");
    if (claims) {
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    }
    await client.query(`set local role ${role}`);
    const res = await client.query<T>(sql, params as never[]);
    await client.query("commit");
    return { error: null, rows: res.rows };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    return { error: (error as Error).message, rows: [] };
  } finally {
    await client.end();
  }
}

let catActive: string;
let catHidden: string;
let adminUserId: string;

beforeAll(async () => {
  await db();
  const active = await q<{ id: string }>(
    `insert into public.categories (slug, name_ar, name_en, is_active)
     values ('vitest-sec-active', 'ظاهر', 'Sec Active', true)
     on conflict (slug) do update set is_active = true returning id`,
  );
  catActive = active[0]!.id;
  const hidden = await q<{ id: string }>(
    `insert into public.categories (slug, name_ar, name_en, is_active)
     values ('vitest-sec-hidden', 'مخفي', 'Sec Hidden', false)
     on conflict (slug) do update set is_active = false returning id`,
  );
  catHidden = hidden[0]!.id;

  const users = await q<{ id: string }>(
    `insert into auth.users (email) values ('admin-vitest@example.test')
     on conflict (email) do update set email = excluded.email returning id`,
  );
  adminUserId = users[0]!.id;
  await q(
    `insert into public.admin_users (user_id, email, role) values ($1, 'admin-vitest@example.test', 'admin')
     on conflict (user_id) do update set is_active = true`,
    [adminUserId],
  );
});

beforeEach(async () => {
  await truncateAll();
  await q(`delete from public.rooms where room_code in ('VOTE01', 'DUPOPT', 'TWOHST', 'SCORCH')`);
});

afterAll(async () => {
  await q(`delete from public.admin_users where user_id = $1`, [adminUserId]);
  await q(`delete from auth.users where id = $1`, [adminUserId]);
  await closeDb();
});

describe("anon role", () => {
  it("can read active categories", async () => {
    const { error, rows } = await asRole<{ id: string }>("anon", `select id from public.categories`);
    expect(error).toBeNull();
    expect(rows.map((r) => r.id)).toContain(catActive);
  });

  it("cannot see inactive categories", async () => {
    const { rows } = await asRole<{ id: string }>("anon", `select id from public.categories`);
    expect(rows.map((r) => r.id)).not.toContain(catHidden);
  });

  it("cannot read the question bank, answers or aliases", async () => {
    for (const table of ["questions", "accepted_answers", "match_answer_guards"]) {
      const { error } = await asRole("anon", `select * from public.${table} limit 1`);
      expect(error, `${table} should be unreadable by anon`).not.toBeNull();
    }
  });

  it("cannot read rooms, players, rounds, answers, votes, results, history or events", async () => {
    const tables = [
      "rooms",
      "room_players",
      "rounds",
      "round_answers",
      "round_answer_authors",
      "votes",
      "round_results",
      "room_question_history",
      "room_events",
      "keepalive_runs",
      "client_activity_log",
      "admin_users",
    ];
    for (const table of tables) {
      const read = await asRole("anon", `select * from public.${table} limit 1`);
      expect(read.error, `${table} should be unreadable by anon`).not.toBeNull();
      const write = await asRole("anon", `delete from public.${table}`);
      expect(write.error, `${table} should not be writable by anon`).not.toBeNull();
    }
  });

  it("cannot change its own score, or touch game state through the Data API", async () => {
    const { error } = await asRole("anon", `update public.room_players set score = 9999`);
    expect(error).not.toBeNull();
  });

  it("cannot call internal engine functions", async () => {
    for (const fn of [
      `select game.room_create('a', 'b', '{}'::jsonb)`,
      `select game.round_award('00000000-0000-0000-0000-000000000000'::uuid)`,
      `select public.room_snapshot('ABCDEF')`,
      `select game.cleanup_expired_rooms()`,
    ]) {
      const { error } = await asRole("anon", fn);
      expect(error, `${fn} should be blocked for anon`).not.toBeNull();
    }
  });

  it("can call the keepalive ping and it touches no game data", async () => {
    const before = await q<{ rooms: number }>(`select count(*)::int as rooms from public.rooms`);
    const { error, rows } = await asRole<{ result: { ok: boolean; id: number } }>(
      "anon",
      `select public.keepalive_ping('vitest-anon') as result`,
    );
    expect(error).toBeNull();
    expect(rows[0]!.result.ok).toBe(true);

    const after = await q<{ rooms: number }>(`select count(*)::int as rooms from public.rooms`);
    expect(after[0]!.rooms).toBe(before[0]!.rooms);
  });
});

describe("authenticated role", () => {
  it("cannot read the question bank unless the user is an admin", async () => {
    // RLS filters rows rather than erroring: a normal authenticated user simply sees none.
    const stranger = await asRole("authenticated", `select * from public.questions limit 1`, [], {
      sub: "11111111-1111-1111-1111-111111111111",
      role: "authenticated",
    });
    expect(stranger.rows).toHaveLength(0);

    const admin = await asRole("authenticated", `select id from public.questions limit 1`, [], {
      sub: adminUserId,
      role: "authenticated",
    });
    expect(admin.error).toBeNull();
  });

  it("cannot read the game tables even when authenticated", async () => {
    const { error } = await asRole("authenticated", `select * from public.rooms`, [], {
      sub: adminUserId,
      role: "authenticated",
    });
    expect(error).not.toBeNull();
  });

  it("lets an admin manage categories and questions", async () => {
    const insert = await asRole<{ id: string }>(
      "authenticated",
      `insert into public.categories (slug, name_ar, name_en) values ($1, 'إدارة', $2) returning id`,
      [`vitest-sec-adminmade-${Date.now().toString(36)}`, `Admin Made ${Date.now()}`],
      { sub: adminUserId, role: "authenticated" },
    );
    expect(insert.error).toBeNull();
    const newCategoryId = insert.rows[0]!.id;

    const question = await asRole<{ id: string; normalized_answer: string }>(
      "authenticated",
      `insert into public.questions (category_id, question_text_ar, correct_answer)
       values ($1, 'ما عاصمة فرنسا؟', 'فَرَنسا') returning id, normalized_answer`,
      [newCategoryId],
      { sub: adminUserId, role: "authenticated" },
    );
    expect(question.error).toBeNull();
    expect(question.rows[0]!.normalized_answer).toBe("فرنسا");

    const questionCleanup = await asRole("authenticated", `delete from public.questions where category_id = $1`, [newCategoryId], {
      sub: adminUserId,
      role: "authenticated",
    });
    expect(questionCleanup.error).toBeNull();

    const cleanup = await asRole("authenticated", `delete from public.categories where id = $1`, [newCategoryId], {
      sub: adminUserId,
      role: "authenticated",
    });
    expect(cleanup.error).toBeNull();
  });

  it("blocks a non-admin from inserting questions or categories", async () => {
    const stranger = { sub: "22222222-2222-2222-2222-222222222222", role: "authenticated" };
    const category = await asRole(
      "authenticated",
      `insert into public.categories (slug, name_ar, name_en) values ('vitest-sec-nope', 'لا', 'No')`,
      [],
      stranger,
    );
    expect(category.error).not.toBeNull();
  });

  it("blocks a deactivated admin", async () => {
    await q(`update public.admin_users set is_active = false where user_id = $1`, [adminUserId]);
    const { rows } = await asRole("authenticated", `select id from public.questions limit 1`, [], {
      sub: adminUserId,
      role: "authenticated",
    });
    expect(rows).toHaveLength(0);
    await q(`update public.admin_users set is_active = true where user_id = $1`, [adminUserId]);
  });
});

describe("database-level invariants", () => {
  it("rejects a second vote by the same player in the same round (unique constraint)", async () => {
    const client = await db();
    const roomCode = "VOTE01";
    const room = await q<{ id: string }>(
      `insert into public.rooms (room_code, settings, status) values ($1, $2, 'playing') returning id`,
      [roomCode, JSON.stringify({ rounds: 1, answer_seconds: 60, vote_seconds: 30, max_players: 15, difficulty: "mixed", category_ids: [] })],
    );
    const roomId = room[0]!.id;
    const p1 = await q<{ id: string }>(
      `insert into public.room_players (room_id, player_name, session_token_hash, is_host) values ($1, 'A', $2, true) returning id`,
      [roomId, token("inv-1")],
    );
    const p2 = await q<{ id: string }>(
      `insert into public.room_players (room_id, player_name, session_token_hash) values ($1, 'B', $2) returning id`,
      [roomId, token("inv-2")],
    );
    const round = await q<{ id: string }>(
      `insert into public.rounds (room_id, round_number, phase, status, phase_ends_at) values ($1, 1, 'voting', 'voting', now() + interval '1 minute') returning id`,
      [roomId],
    );
    const opt = await q<{ id: string }>(
      `insert into public.round_answers (round_id, submitted_answer, normalized_answer, display_order) values ($1, 'x', 'x', 1) returning id`,
      [round[0]!.id],
    );

    await client.query(`insert into public.votes (round_id, voter_player_id, selected_answer_id) values ($1, $2, $3)`, [
      round[0]!.id,
      p1[0]!.id,
      opt[0]!.id,
    ]);
    await expect(
      client.query(`insert into public.votes (round_id, voter_player_id, selected_answer_id) values ($1, $2, $3)`, [
        round[0]!.id,
        p1[0]!.id,
        opt[0]!.id,
      ]),
    ).rejects.toThrow(/votes_round_voter_key/);

    // a vote can only point at an option of its own round (composite FK)
    const otherRound = await q<{ id: string }>(
      `insert into public.rounds (room_id, round_number, phase, status, phase_ends_at) values ($1, 2, 'voting', 'voting', now() + interval '1 minute') returning id`,
      [roomId],
    );
    await expect(
      client.query(`insert into public.votes (round_id, voter_player_id, selected_answer_id) values ($1, $2, $3)`, [
        otherRound[0]!.id,
        p2[0]!.id,
        opt[0]!.id,
      ]),
    ).rejects.toThrow(/votes_answer_in_round_fk/);

    await q(`delete from public.rooms where id = $1`, [roomId]);
  });

  it("rejects duplicate normalized options in a round", async () => {
    const room = await q<{ id: string }>(
      `insert into public.rooms (room_code, settings, status) values ('DUPOPT', $1, 'playing') returning id`,
      [JSON.stringify({ rounds: 1, answer_seconds: 60, vote_seconds: 30, max_players: 15, difficulty: "mixed", category_ids: [] })],
    );
    const roomId = room[0]!.id;
    const round = await q<{ id: string }>(
      `insert into public.rounds (room_id, round_number, phase, status, phase_ends_at) values ($1, 99, 'answering', 'answering', now() + interval '1 minute') returning id`,
      [roomId],
    );
    await q(`insert into public.round_answers (round_id, submitted_answer, normalized_answer, display_order) values ($1, 'a', 'same', 1)`, [round[0]!.id]);
    await expect(
      q(`insert into public.round_answers (round_id, submitted_answer, normalized_answer, display_order) values ($1, 'b', 'same', 2)`, [round[0]!.id]),
    ).rejects.toThrow(/round_answers_round_norm_key/);
    await q(`delete from public.rooms where id = $1`, [roomId]);
  });

  it("rejects a second host in the same room", async () => {
    const room = await q<{ id: string }>(
      `insert into public.rooms (room_code, settings, status) values ('TWOHST', $1, 'lobby') returning id`,
      [JSON.stringify({ rounds: 1, answer_seconds: 60, vote_seconds: 30, max_players: 15, difficulty: "mixed", category_ids: [] })],
    );
    const roomId = room[0]!.id;
    await q(`insert into public.room_players (room_id, player_name, session_token_hash, is_host) values ($1, 'A', $2, true)`, [roomId, token("host-1")]);
    await expect(
      q(`insert into public.room_players (room_id, player_name, session_token_hash, is_host) values ($1, 'B', $2, true)`, [roomId, token("host-2")]),
    ).rejects.toThrow(/room_players_one_host_idx/);
    await q(`delete from public.rooms where id = $1`, [roomId]);
  });

  it("keeps the scores check constraint sane", async () => {
    const room = await q<{ id: string }>(
      `insert into public.rooms (room_code, settings, status) values ('SCORCH', $1, 'lobby') returning id`,
      [JSON.stringify({ rounds: 1, answer_seconds: 60, vote_seconds: 30, max_players: 15, difficulty: "mixed", category_ids: [] })],
    );
    const player = await q<{ id: string }>(
      `insert into public.room_players (room_id, player_name, session_token_hash) values ($1, 'X', $2) returning id`,
      [room[0]!.id, token("score-1")],
    );
    await expect(
      q(`update public.room_players set score = -5 where id = $1`, [player[0]!.id]),
    ).rejects.toThrow(/room_players_score_range/);
    await q(`delete from public.rooms where id = $1`, [room[0]!.id]);
  });
});
