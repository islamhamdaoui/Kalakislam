/**
 * Rooms: creation, joining, capacity, host rules, reconnection, expiry.
 * Every test drives the real SQL engine functions.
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
  startRound,
  submitAnswer,
  token,
  truncateAll,
  snapshot,
  vote,
} from "../helpers/db";

let categoryId: string;

beforeAll(async () => {
  await db();
  const rows = await q<{ id: string }>(
    `insert into public.categories (slug, name_ar, name_en, is_active)
     values ('vitest-geo', 'الجغرافيا', 'Geography VI', true)
     on conflict (slug) do update set is_active = true
     returning id`,
  );
  categoryId = rows[0]!.id;
  for (let i = 0; i < 12; i += 1) {
    await q(
      `insert into public.questions (category_id, question_text_ar, correct_answer, is_active)
       values ($1, $2, $3, true)`,
      [categoryId, `ما عاصمة الدولة رقم ${i} في اختبار الغرف؟`, `عاصمة${i}`],
    );
  }
});

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await closeDb();
});

describe("room creation", () => {
  it("creates a room with a 6-char code, a host player and a 2h expiry", async () => {
    const room = await createRoom(token("h1"), settings([categoryId]), "Sara");
    expect(room.room_code).toMatch(/^[A-Z0-9]{6}$/);

    const [row] = await q<{ status: string; expires_at: Date; host_player_id: string }>(
      `select status, expires_at, host_player_id from public.rooms where id = $1`,
      [room.room_id],
    );
    expect(row!.status).toBe("lobby");
    expect(row!.host_player_id).toBe(room.player_id);
    expect(new Date(row!.expires_at).getTime()).toBeGreaterThan(Date.now() + 90 * 60 * 1000);
  });

  it("never reuses a room code across many rooms", async () => {
    const codes = new Set<string>();
    for (let i = 0; i < 30; i += 1) {
      const room = await createRoom(token(`uniq-${i}`), settings([categoryId]));
      expect(codes.has(room.room_code)).toBe(false);
      codes.add(room.room_code);
    }
    expect(codes.size).toBe(30);
  });

  it("rejects invalid settings with a specific error", async () => {
    expect(await callError("game.room_create", ["A", token("bad1"), settings([categoryId], { rounds: 0 })])).toContain("invalid_settings:rounds");
    expect(await callError("game.room_create", ["A", token("bad2"), settings([categoryId], { rounds: 21 })])).toContain("invalid_settings:rounds");
    expect(await callError("game.room_create", ["A", token("bad3"), settings([categoryId], { answer_seconds: 5 })])).toContain("invalid_settings:answer_seconds");
    expect(await callError("game.room_create", ["A", token("bad4"), settings([categoryId], { vote_seconds: 5 })])).toContain("invalid_settings:vote_seconds");
    expect(await callError("game.room_create", ["A", token("bad5"), settings([categoryId], { max_players: 16 })])).toContain("invalid_settings:max_players");
    expect(await callError("game.room_create", ["A", token("bad6"), settings([categoryId], { difficulty: "insane" })])).toContain("invalid_settings:difficulty");
    expect(await callError("game.room_create", ["A", token("bad7"), settings([])])).toContain("invalid_settings:category_ids");
    expect(await callError("game.room_create", ["A", token("bad8"), settings(["00000000-0000-0000-0000-000000000000"])])).toContain("invalid_settings:category_ids");
  });

  it("rejects empty or oversized player names", async () => {
    expect(await callError("game.room_create", ["   ", token("n1"), settings([categoryId])])).toBe("invalid_name");
    expect(await callError("game.room_create", ["a".repeat(25), token("n2"), settings([categoryId])])).toBe("invalid_name");
  });
});

describe("joining", () => {
  it("lets 15 players join (host included) and rejects the 16th", async () => {
    const room = await createRoom(token("cap-host"), settings([categoryId], { max_players: 15 }), "Player 1");
    const names = new Set(["Player 1"]);
    for (let i = 2; i <= 15; i += 1) {
      const joined = await joinRoom(room.room_code, token(`cap-${i}`), `Player ${i}`);
      expect(joined.room_id).toBe(room.room_id);
      names.add(`Player ${i}`);
    }
    expect(names.size).toBe(15);

    const { count } = await qOne<{ count: number }>(
      `select count(*)::int as count from public.room_players where room_id = $1 and kicked_at is null`,
      [room.room_id],
    );
    expect(count).toBe(15);

    expect(await callError("game.room_join", [room.room_code, "Player 16", token("cap-16")])).toBe("room_full");
  });

  it("rejects joins above the configured max_players even under the global 15 ceiling", async () => {
    const room = await createRoom(token("small-host"), settings([categoryId], { max_players: 3 }), "A");
    await joinRoom(room.room_code, token("small-2"), "B");
    await joinRoom(room.room_code, token("small-3"), "C");
    expect(await callError("game.room_join", [room.room_code, "D", token("small-4")])).toBe("room_full");
  });

  it("rejects duplicate names inside a room (case-insensitive)", async () => {
    const room = await createRoom(token("dup-host"), settings([categoryId]), "Yacine");
    expect(await callError("game.room_join", [room.room_code, "  yacine ", token("dup-2")])).toBe("name_taken");
  });

  it("treats a rejoin with the same session token as a reconnect, not a new player", async () => {
    const room = await createRoom(token("re-host"), settings([categoryId]), "H");
    const first = await joinRoom(room.room_code, token("re-2"), "Karim");
    const second = await joinRoom(room.room_code, token("re-2"), "Karim");
    expect(second.player_id).toBe(first.player_id);
    expect(second.reconnected).toBe(true);

    const { count } = await qOne<{ count: number }>(
      `select count(*)::int as count from public.room_players where room_id = $1`,
      [room.room_id],
    );
    expect(count).toBe(2);
  });

  it("blocks joining a started game unless the host allowed late join", async () => {
    const q1 = await seedQuestion(categoryId, "جواب");
    const room = await createRoom(token("late-host"), settings([categoryId]), "H");
    await joinRoom(room.room_code, token("late-2"), "P2");
    await startRound(token("late-host"), categoryId, q1);

    expect(await callError("game.room_join", [room.room_code, "P3", token("late-3")])).toBe("game_in_progress");

    // The host can open late joining mid-game; general settings stay locked.
    expect(await callError("game.room_set_late_join", [token("late-2"), true])).toBe("not_host");
    await call("game.room_set_late_join", [token("late-host"), true]);
    const joined = await joinRoom(room.room_code, token("late-3"), "P3");
    expect(joined.room_id).toBe(room.room_id);
  });

  it("is case-insensitive on the room code", async () => {
    const room = await createRoom(token("case-host"), settings([categoryId]), "H");
    const joined = await joinRoom(room.room_code.toLowerCase(), token("case-2"), "P2");
    expect(joined.room_id).toBe(room.room_id);
  });

  it("rejects unknown room codes and expired rooms", async () => {
    expect(await callError("game.room_join", ["ZZZZZZ", "P", token("unknown")])).toBe("room_not_found");

    const room = await createRoom(token("exp-host"), settings([categoryId]), "H");
    await q(`update public.rooms set expires_at = now() - interval '1 minute' where id = $1`, [room.room_id]);
    expect(await callError("game.room_join", [room.room_code, "P2", token("exp-2")])).toBe("room_expired");
  });
});

describe("host rules and permissions", () => {
  it("refuses to start a game with a single player", async () => {
    const room = await createRoom(token("solo-host"), settings([categoryId]), "Solo");
    expect(await callError("game.round_start", [token("solo-host"), categoryId, null])).toBe("not_enough_players");
    void room;
  });

  it("only lets the host change settings, kick players and start the game", async () => {
    const room = await createRoom(token("perm-host"), settings([categoryId]), "Host");
    const guest = await joinRoom(room.room_code, token("perm-guest"), "Guest");

    expect(await callError("game.settings_update", [token("perm-guest"), settings([categoryId], { rounds: 5 })])).toBe("not_host");
    expect(await callError("game.player_kick", [token("perm-guest"), room.player_id])).toBe("not_host");
    // The guest is neither the host nor this round's challenger, so the turn system
    // refuses them too (see the turn-order test below for the positive case).
    expect(await callError("game.round_start", [token("perm-guest"), categoryId, null])).toBe("not_challenger");

    // and the host may not kick themselves
    expect(await callError("game.player_kick", [token("perm-host"), room.player_id])).toBe("cannot_kick_host");
    void guest;
  });

  it("lets the host change settings mid-game, but never below the round in progress", async () => {
    const q1 = await seedQuestion(categoryId, "جواب2");
    const hostToken = token("lock-host");
    const room = await createRoom(hostToken, settings([categoryId], { rounds: 3 }), "Host");
    await joinRoom(room.room_code, token("lock-guest"), "Guest");
    await startRound(hostToken, categoryId, q1);

    // Allowed while playing: seconds and difficulty are re-read when the next round starts.
    expect(
      await callError("game.settings_update", [hostToken, settings([categoryId], { rounds: 3, vote_seconds: 45 })]),
    ).toBeNull();
    const [after] = await q<{ settings: { vote_seconds: number } }>(
      `select settings from public.rooms where id = $1`,
      [room.room_id],
    );
    expect(after!.settings.vote_seconds).toBe(45);

    // Move on to round 2, then try to cut the game down to a single round: refused,
    // because round 2 is already being played.
    const round1 = await snapshot(room.room_code);
    await expirePhase(round1.round.id);
    await advance(room.room_code);
    const round2 = await startRound(hostToken, categoryId);
    expect(round2.round_number).toBe(2);
    expect(
      await callError("game.settings_update", [hostToken, settings([categoryId], { rounds: 1 })]),
    ).toBe("invalid_settings:rounds");

    // A count at or above the running round is fine.
    expect(
      await callError("game.settings_update", [hostToken, settings([categoryId], { rounds: 2 })]),
    ).toBeNull();

    // Only the host may do it.
    expect(
      await callError("game.settings_update", [token("lock-guest"), settings([categoryId], { rounds: 3 })]),
    ).toBe("not_host");
  });

  it("kicks a player out of the lobby and refuses their token afterwards", async () => {
    const room = await createRoom(token("kick-host"), settings([categoryId]), "Host");
    const guest = await joinRoom(room.room_code, token("kick-guest"), "Guest");
    await call("game.player_kick", [token("kick-host"), guest.player_id]);

    const { count } = await qOne<{ count: number }>(
      `select count(*)::int as count from public.room_players where room_id = $1 and kicked_at is null`,
      [room.room_id],
    );
    expect(count).toBe(1);
    expect(await callError("game.player_reconnect", [token("kick-guest")])).toBe("kicked");
    expect(await callError("game.player_heartbeat", [token("kick-guest")])).toBeNull();
  });

  it("transfers the host badge to the earliest connected player when the host leaves", async () => {
    const room = await createRoom(token("transfer-host"), settings([categoryId]), "Host");
    const second = await joinRoom(room.room_code, token("transfer-2"), "Second");
    const third = await joinRoom(room.room_code, token("transfer-3"), "Third");

    await call("game.room_leave", [token("transfer-host")]);

    const [row] = await q<{ host_player_id: string }>(`select host_player_id from public.rooms where id = $1`, [room.room_id]);
    expect(row!.host_player_id).toBe(second.player_id);
    void third;

    const players = await q<{ id: string; is_host: boolean }>(
      `select id, is_host from public.room_players where room_id = $1 order by joined_at`,
      [room.room_id],
    );
    expect(players.filter((p) => p.is_host)).toHaveLength(1);
    expect(players.find((p) => p.is_host)!.id).toBe(second.player_id);
  });

  it("skips disconnected players when transferring the host badge", async () => {
    const room = await createRoom(token("t2-host"), settings([categoryId]), "Host");
    const second = await joinRoom(room.room_code, token("t2-2"), "Second");
    const third = await joinRoom(room.room_code, token("t2-3"), "Third");
    await call("game.room_leave", [token("t2-2")]); // second disconnects

    await call("game.room_leave", [token("t2-host")]);
    const [row] = await q<{ host_player_id: string }>(`select host_player_id from public.rooms where id = $1`, [room.room_id]);
    expect(row!.host_player_id).toBe(third.player_id);
    expect(third.player_id).not.toBe(second.player_id);
  });
});

describe("reconnection and snapshot", () => {
  it("restores the full mid-round state after a disconnect and reconnect", async () => {
    const q1 = await seedQuestion(categoryId, "الجزائر");
    const room = await createRoom(token("rc-host"), settings([categoryId]), "Host");
    const guest = await joinRoom(room.room_code, token("rc-guest"), "Guest");

    const round = await startRound(token("rc-host"), categoryId, q1);
    await submitAnswer(token("rc-host"), "فرنسا", "فرنسا");
    await submitAnswer(token("rc-guest"), "الجزائر", "الجزاير", true);

    // guest drops, then comes back
    await call("game.room_leave", [token("rc-guest")]);
    await call("game.player_reconnect", [token("rc-guest")]);

    const snap = await snapshot(room.room_code);
    expect(snap.round.phase).toBe("answering");
    expect(snap.round.question_text_ar).toContain("سؤال اختبار");
    expect(snap.round.phase_ends_at).toBeTruthy();
    expect(snap.players).toHaveLength(2);
    expect(snap.players.every((p: any) => p.is_connected)).toBe(true);
    // The correct answer, the option list, authorship and results are all withheld until reveal.
    expect(snap.round.correct_answer ?? null).toBeNull();
    expect(snap.round.correct_option_id ?? null).toBeNull();
    expect(snap.round.options ?? null).toBeNull();
    expect(snap.round.results ?? null).toBeNull();
    expect(snap.round.voters ?? null).toBeNull();
    void round;
    void guest;
  });

  it("advances straight to reveal without a vote when nobody answered", async () => {
    const q1 = await seedQuestion(categoryId, "x");
    const room = await createRoom(token("noans-host"), settings([categoryId]), "Host");
    await joinRoom(room.room_code, token("noans-guest"), "Guest");
    const round = await startRound(token("noans-host"), categoryId, q1);
    await expirePhase(round.round_id);

    const res = await advance(room.room_code);
    expect(res.phase).toBe("reveal");
    expect(res.changed).toBe(true);
  });
});

describe("play again and expiry cleanup", () => {
  it("resets scores for a new game but keeps the room's question history", async () => {
    const q1 = await seedQuestion(categoryId, "أ");
    const room = await createRoom(token("again-host"), settings([categoryId], { rounds: 1 }), "Host");
    await joinRoom(room.room_code, token("again-guest"), "Guest");

    const round = await startRound(token("again-host"), categoryId, q1);
    await submitAnswer(token("again-host"), "أ", "ا", true);
    await submitAnswer(token("again-guest"), "ب", "ب");
    await expirePhase(round.round_id);
    await advance(room.room_code);           // -> voting
    const snap = await snapshot(room.room_code);
    const wrong = snap.round.options.find((o: any) => o.normalized === "ب");
    await vote(token("again-host"), wrong.id);
    await vote(token("again-guest"), snap.round.options.find((o: any) => o.is_correct === null && o.id !== wrong.id).id).catch(() => undefined);
    await expirePhase(round.round_id);
    await advance(room.room_code);           // -> reveal (awards)
    await call("game.room_end", [token("again-host")]);

    const [before] = await q<{ score: number }>(`select score from public.room_players where room_id = $1 and player_name = 'Guest'`, [room.room_id]);
    expect(before!.score).toBeGreaterThan(0);

    await call("game.room_play_again", [token("again-host")]);
    const [after] = await q<{ score: number }>(`select score from public.room_players where room_id = $1 and player_name = 'Guest'`, [room.room_id]);
    expect(after!.score).toBe(0);

    const hist = await q<{ question_id: string }>(`select question_id from public.room_question_history where room_id = $1`, [room.room_id]);
    expect(hist.map((h) => h.question_id)).toContain(q1);

    // Trying to reuse the already-used question must fail
    expect(await callError("game.round_start", [token("again-host"), categoryId, q1])).toBe("question_already_used");
  });

  it("deletes expired rooms with all of their data", async () => {
    const room = await createRoom(token("clean-host"), settings([categoryId]), "Host");
    await joinRoom(room.room_code, token("clean-guest"), "Guest");
    await q(`update public.rooms set expires_at = now() - interval '10 minutes' where id = $1`, [room.room_id]);

    const res = await call<{ rooms_deleted: number }>("game.cleanup_expired_rooms");
    expect(res.rooms_deleted).toBeGreaterThanOrEqual(1);

    const rooms = await q(`select 1 from public.rooms where id = $1`, [room.room_id]);
    expect(rooms).toHaveLength(0);
    const players = await q(`select 1 from public.room_players where room_id = $1`, [room.room_id]);
    expect(players).toHaveLength(0);
  });
});

describe("device session reuse", () => {
  it("lets one device start a new room after leaving, retiring its old seat", async () => {
    const deviceToken = token(`reuse-${Math.random()}`);
    const first = await createRoom(deviceToken, settings([categoryId]), "أمين");

    // Same device, new room: must not hit room_players_token_hash_key.
    const second = await createRoom(deviceToken, settings([categoryId]), "أمين");
    expect(second.room_code).not.toBe(first.room_code);
    expect(second.player_id).not.toBe(first.player_id);

    // The new seat is live and owns the token...
    const [live] = await q<{ room_id: string }>(
      `select room_id from public.room_players where session_token_hash = $1`,
      [deviceToken],
    );
    expect(live!.room_id).toBe(second.room_id);

    // ...and the old seat is retired, not deleted, so its room history still resolves.
    const [old] = await q<{ session_token_hash: string; kicked_at: string | null }>(
      `select session_token_hash, kicked_at from public.room_players where id = $1`,
      [first.player_id],
    );
    expect(old!.session_token_hash.startsWith("retired:")).toBe(true);
    expect(old!.kicked_at).not.toBeNull();
  });

  it("lets one device join a different room after leaving its previous one", async () => {
    // A guest leaves a lobby, then joins another room: must not hit the unique token hash.
    const guestToken = token(`rejoin-guest-${Math.random()}`);
    const first = await createRoom(token(`rejoin-host1-${Math.random()}`), settings([categoryId]), "Host1");
    await joinRoom(first.room_code, guestToken, "سارة");
    await call("game.room_leave", [guestToken]);

    const host2 = token(`rejoin-host2-${Math.random()}`);
    const second = await createRoom(host2, settings([categoryId]), "Host2");
    const joined = await joinRoom(second.room_code, guestToken, "سارة");
    expect(joined.room_code).toBe(second.room_code);
    expect(joined.reconnected).toBe(false);

    // The first seat is retired but kept, so the old room still resolves its roster.
    const [old] = await q<{ session_token_hash: string }>(
      `select session_token_hash from public.room_players where room_id = $1 and player_name = 'سارة'`,
      [first.room_id],
    );
    expect(old!.session_token_hash.startsWith("retired:")).toBe(true);
  });

  it("lets one device start a new room while its old seat is in a playing room", async () => {
    // Reproduces the home-screen "حدث خطأ غير متوقع" banner: the host pressed خروج (or just
    // backed out) mid-game and then tapped ابدأ لعبة again. That used to raise
    // room_players_token_hash_key and surface as 500 / unknown (0017).
    const deviceToken = token(`reuse-live-${Math.random()}`);
    const questionId = await seedQuestion(categoryId, "جواب3");
    const room = await createRoom(deviceToken, settings([categoryId]), "Host");
    const guestToken = token(`reuse-guest-${Math.random()}`);
    await joinRoom(room.room_code, guestToken, "Guest");
    await startRound(deviceToken, categoryId, questionId);

    const second = await createRoom(deviceToken, settings([categoryId]), "Host");
    expect(second.room_code).not.toBe(room.room_code);

    // The abandoned seat is retired, never deleted: the live game keeps its history and
    // the scores it already handed out.
    const [seat] = await q<{ session_token_hash: string; kicked_at: string | null; is_connected: boolean }>(
      `select session_token_hash, kicked_at, is_connected from public.room_players where id = $1`,
      [room.player_id],
    );
    expect(seat!.session_token_hash.startsWith("retired:")).toBe(true);
    expect(seat!.kicked_at).not.toBeNull();
    expect(seat!.is_connected).toBe(false);

    // Abandoning a live game is a real leave, so the host chair moves to the guest.
    const [guest] = await q<{ is_host: boolean }>(
      `select is_host from public.room_players where room_id = $1 and player_name = 'Guest'`,
      [room.room_id],
    );
    expect(guest!.is_host).toBe(true);
    const [oldRoom] = await q<{ host_player_id: string }>(
      `select host_player_id from public.rooms where id = $1`,
      [room.room_id],
    );
    expect(oldRoom!.host_player_id).not.toBe(room.player_id);
  });

  it("refuses to join a second room with a token that holds a live seat, with a named error", async () => {
    const deviceToken = token(`reuse-live-join-${Math.random()}`);
    const questionId = await seedQuestion(categoryId, "جواب4");
    const room = await createRoom(deviceToken, settings([categoryId]), "Host");
    await joinRoom(room.room_code, token(`reuse-live-guest-${Math.random()}`), "Guest");
    await startRound(deviceToken, categoryId, questionId);

    const other = await createRoom(token(`reuse-live-other-${Math.random()}`), settings([categoryId]), "Other");
    // Was a raw unique-violation 500; now the engine names the reason.
    expect(await callError("game.room_join", [other.room_code, "Host", deviceToken])).toBe("in_other_room");

    // ...and the live seat is untouched.
    const [seat] = await q<{ session_token_hash: string; kicked_at: string | null }>(
      `select session_token_hash, kicked_at from public.room_players where id = $1`,
      [room.player_id],
    );
    expect(seat!.session_token_hash).toBe(deviceToken);
    expect(seat!.kicked_at).toBeNull();
  });
});
