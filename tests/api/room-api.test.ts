/**
 * End-to-end API tests.
 *
 * These import the real route handlers and drive them with real Request objects
 * against the real database — no HTTP server needed, no mocking of game logic.
 * They are the regression net for the full lifecycle described in the brief.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, db, q, seedCategory, seedQuestion, truncateAll } from "../helpers/db";
import { POST as createRoom } from "@/app/api/room/route";
import { POST as joinRoom } from "@/app/api/room/join/route";
import { GET as getState } from "@/app/api/room/[code]/state/route";
import { POST as patchSettings } from "@/app/api/room/[code]/settings/route";
import { POST as kickPlayer } from "@/app/api/room/[code]/kick/route";
import { POST as startRound } from "@/app/api/room/[code]/start/route";
import { POST as submitAnswer } from "@/app/api/room/[code]/answer/route";
import { POST as castVote } from "@/app/api/room/[code]/vote/route";
import { POST as advanceRound } from "@/app/api/room/[code]/advance/route";
import { POST as endGame } from "@/app/api/room/[code]/end/route";
import { POST as playAgain } from "@/app/api/room/[code]/play-again/route";
import { POST as leaveRoom } from "@/app/api/room/[code]/leave/route";
import { GET as getCategories } from "@/app/api/categories/route";
import { GET as getChat, POST as sendChat } from "@/app/api/room/[code]/chat/route";
import { GET as getStatus } from "@/app/api/status/route";
import type { RoomSnapshot } from "@/lib/validation";

function token(label: string): string {
  return `api-session-${label}`.padEnd(48, "x");
}

function jsonRequest(url: string, body: unknown, sessionToken?: string): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (sessionToken) headers["x-player-session"] = sessionToken;
  return new Request(`http://localhost${url}`, { method: "POST", headers, body: JSON.stringify(body) });
}

function getRequest(url: string, sessionToken?: string): Request {
  const headers: Record<string, string> = {};
  if (sessionToken) headers["x-player-session"] = sessionToken;
  return new Request(`http://localhost${url}`, { method: "GET", headers });
}

async function body<T = any>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function ctx(code: string) {
  return { params: Promise.resolve({ code }) };
}

interface Room {
  code: string;
  hostToken: string;
  hostId: string;
  categoryId: string;
}

let categoryId: string;

beforeAll(async () => {
  await db();
  categoryId = (await seedCategory("API Test")).id;
  for (let i = 0; i < 30; i += 1) {
    await seedQuestion(categoryId, `جواب${i}`);
  }
});

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await closeDb();
});

async function createRoomViaApi(hostToken: string, name = "المضيف", overrides: Record<string, unknown> = {}): Promise<Room> {
  const res = await createRoom(
    jsonRequest("/api/room", {
      playerName: name,
      settings: {
        rounds: 3,
        answer_seconds: 60,
        vote_seconds: 30,
        max_players: 15,
        difficulty: "mixed",
        category_ids: [categoryId],
        ...overrides,
      },
    }, hostToken),
  );
  expect(res.status).toBe(200);
  const payload = await body(res);
  expect(payload.ok).toBe(true);
  return { code: payload.data.roomCode, hostToken, hostId: payload.data.playerId, categoryId };
}

async function joinViaApi(code: string, playerToken: string, name: string) {
  const res = await joinRoom(jsonRequest("/api/room/join", { roomCode: code, playerName: name }, playerToken));
  return { status: res.status, payload: await body(res) };
}

async function sendMessage(code: string, message: string, sessionToken: string) {
  const res = await sendChat(
    jsonRequest(`/api/room/${code}/chat`, { message }, sessionToken),
    ctx(code),
  );
  return { status: res.status, payload: await body(res) };
}

async function readChat(code: string, sessionToken: string, after?: number) {
  const url = `/api/room/${code}/chat${after ? `?after=${after}` : ""}`;
  const res = await getChat(getRequest(url, sessionToken), ctx(code));
  return { status: res.status, payload: await body(res) };
}

async function fetchState(code: string, sessionToken?: string): Promise<RoomSnapshot> {
  const res = await getState(getRequest(`/api/room/${code}/state`, sessionToken), ctx(code));
  const payload = await body(res);
  expect(payload.ok, JSON.stringify(payload)).toBe(true);
  return payload.data.snapshot as RoomSnapshot;
}

describe("room creation and joining over HTTP", () => {
  it("creates a room and returns a 6-character code", async () => {
    const room = await createRoomViaApi(token("create"));
    expect(room.code).toMatch(/^[A-Z0-9]{6}$/);
    const snapshot = await fetchState(room.code);
    expect(snapshot.status).toBe("lobby");
    expect(snapshot.players).toHaveLength(1);
    expect(snapshot.players[0]!.is_host).toBe(true);
  });

  it("rejects a request without a session token", async () => {
    const res = await createRoom(
      jsonRequest("/api/room", { playerName: "x", settings: { category_ids: [categoryId] } }),
    );
    expect(res.status).toBe(401);
  });

  it("rejects invalid settings and invalid names", async () => {
    const badSettings = await createRoom(
      jsonRequest("/api/room", {
        playerName: "Host",
        settings: { rounds: 99, answer_seconds: 60, vote_seconds: 30, max_players: 15, difficulty: "mixed", category_ids: [categoryId] },
      }, token("bad-settings")),
    );
    expect(badSettings.status).toBe(400);
    expect((await body(badSettings)).error).toBe("invalid_settings");

    const badName = await createRoom(
      jsonRequest("/api/room", { playerName: "   ", settings: { category_ids: [categoryId] } }, token("bad-name")),
    );
    expect((await body(badName)).error).toBe("invalid_name");
  });

  it("joins a second player and shows both in the lobby", async () => {
    const room = await createRoomViaApi(token("join-host"));
    const joined = await joinViaApi(room.code, token("join-guest"), "لاعب ثانٍ");
    expect(joined.status).toBe(200);
    expect(joined.payload.data.reconnected).toBe(false);

    const snapshot = await fetchState(room.code);
    expect(snapshot.players.map((p) => p.name).sort()).toEqual(["المضيف", "لاعب ثانٍ"].sort());
  });

  it("sanitizes markup out of player names and answers", async () => {
    const room = await createRoomViaApi(token("san-host"));
    const joined = await joinViaApi(room.code, token("san-guest"), "<script>alert(1)</script>");
    expect(joined.payload.ok).toBe(true);
    const snapshot = await fetchState(room.code);
    const guest = snapshot.players.find((p) => !p.is_host)!;
    expect(guest.name).not.toContain("<");
    expect(guest.name).not.toContain(">");
    expect(guest.name.length).toBeLessThanOrEqual(24);
  });

  it("refuses the sixteenth player", async () => {
    const room = await createRoomViaApi(token("cap-host"), "Host", { max_players: 15 });
    for (let i = 2; i <= 15; i += 1) {
      const joined = await joinViaApi(room.code, token(`cap-${i}`), `Player ${i}`);
      expect(joined.status).toBe(200);
    }
    const sixteenth = await joinViaApi(room.code, token("cap-16"), "Player 16");
    expect(sixteenth.status).toBe(409);
    expect(sixteenth.payload.error).toBe("room_full");
  });

  it("refuses a duplicate name", async () => {
    const room = await createRoomViaApi(token("dup-host"), "Yacine");
    const dup = await joinViaApi(room.code, token("dup-guest"), "yacine");
    expect(dup.status).toBe(409);
    expect(dup.payload.error).toBe("name_taken");
  });

  it("refuses an unknown room code", async () => {
    const res = await joinViaApi("ZZZZZZ", token("nope"), "Player");
    expect(res.status).toBe(404);
    expect(res.payload.error).toBe("room_not_found");
  });

  it("treats a rejoin with the same token as a reconnect", async () => {
    const room = await createRoomViaApi(token("re-host"));
    await joinViaApi(room.code, token("re-guest"), "Guest");
    const again = await joinViaApi(room.code, token("re-guest"), "Guest");
    expect(again.payload.data.reconnected).toBe(true);

    const snapshot = await fetchState(room.code);
    expect(snapshot.players).toHaveLength(2);
  });

  it("lets the host remove a player from the lobby", async () => {
    const room = await createRoomViaApi(token("kick-host"));
    await joinViaApi(room.code, token("kick-guest"), "Guest");
    const snapshot = await fetchState(room.code);
    const guest = snapshot.players.find((p) => !p.is_host)!;

    const kicked = await kickPlayer(
      jsonRequest(`/api/room/${room.code}/kick`, { playerId: guest.id }, room.hostToken),
      ctx(room.code),
    );
    expect(kicked.status).toBe(200);
    expect((await fetchState(room.code)).players).toHaveLength(1);
  });

  it("refuses a non-host trying to kick", async () => {
    const room = await createRoomViaApi(token("nk-host"));
    await joinViaApi(room.code, token("nk-guest"), "Guest");
    const snapshot = await fetchState(room.code);
    const host = snapshot.players.find((p) => p.is_host)!;

    const denied = await kickPlayer(
      jsonRequest(`/api/room/${room.code}/kick`, { playerId: host.id }, token("nk-guest")),
      ctx(room.code),
    );
    expect(denied.status).toBe(403);
    expect((await body(denied)).error).toBe("not_host");
  });

  it("refuses to start with a single player", async () => {
    const room = await createRoomViaApi(token("solo-host"));
    const res = await startRound(
      jsonRequest(`/api/room/${room.code}/start`, { categoryId }, room.hostToken),
      ctx(room.code),
    );
    expect(res.status).toBe(400);
    expect((await body(res)).error).toBe("not_enough_players");
  });

  it("lets the host edit settings before the game starts", async () => {
    const room = await createRoomViaApi(token("set-host"));
    const res = await patchSettings(
      jsonRequest(`/api/room/${room.code}/settings`, {
        settings: {
          rounds: 5,
          answer_seconds: 45,
          vote_seconds: 25,
          max_players: 8,
          difficulty: "easy",
          category_ids: [categoryId],
        },
      }, room.hostToken),
      ctx(room.code),
    );
    expect(res.status).toBe(200);
    const snapshot = await fetchState(room.code);
    expect(snapshot.settings.rounds).toBe(5);
    expect(snapshot.settings.max_players).toBe(8);
    expect(snapshot.settings.difficulty).toBe("easy");
  });

  it("refuses an invalid category id in settings", async () => {
    const room = await createRoomViaApi(token("badcat-host"));
    const res = await patchSettings(
      jsonRequest(`/api/room/${room.code}/settings`, {
        settings: {
          rounds: 3,
          answer_seconds: 45,
          vote_seconds: 25,
          max_players: 8,
          difficulty: "easy",
          category_ids: ["00000000-0000-0000-0000-000000000000"],
        },
      }, room.hostToken),
      ctx(room.code),
    );
    expect((await body(res)).error).toBe("invalid_settings");
  });
});

describe("a complete round over HTTP", () => {
  async function setupStartedRoom(players = 3, questionId?: string) {
    const room = await createRoomViaApi(token(`flow-host-${players}`), "Host", { rounds: 2 });
    const guests: Array<{ token: string; name: string }> = [];
    for (let i = 2; i <= players; i += 1) {
      const playerToken = token(`flow-${players}-${i}`);
      await joinViaApi(room.code, playerToken, `Player ${i}`);
      guests.push({ token: playerToken, name: `Player ${i}` });
    }
    const started = await startRound(
      jsonRequest(`/api/room/${room.code}/start`, { categoryId, questionId }, room.hostToken),
      ctx(room.code),
    );
    expect(started.status).toBe(200);
    return { room, guests };
  }

  it("runs answer -> vote -> reveal and scores correctly", async () => {
    // A question whose canonical answer is known, so scoring is deterministic.
    const questionId = await seedQuestion(categoryId, "فرنسا");
    const { room, guests } = await setupStartedRoom(3, questionId);
    const all = [{ token: room.hostToken, name: "Host" }, ...guests];

    // During the answering phase the question is visible but the answer is not.
    let snapshot = await fetchState(room.code);
    expect(snapshot.round?.phase).toBe("answering");
    expect(snapshot.round?.question_text_ar).toBeTruthy();
    expect(snapshot.round?.correct_answer ?? null).toBeNull();
    expect(snapshot.round?.options ?? null).toBeNull();

    // The host knows the answer: the API confirms it in green, and still lets them bluff.
    const first = await submitAnswer(
      jsonRequest(`/api/room/${room.code}/answer`, { answer: "فرنسا" }, all[0]!.token),
      ctx(room.code),
    );
    expect(first.status).toBe(200);
    const firstBody = await body(first);
    expect(firstBody.data.submitted).toBe(true);
    expect(firstBody.data.correct).toBe(true);

    // Everyone answers; the host's bluff is the third option.
    const answers = ["إيطاليا", "إسبانيا", "تركيا"];
    await submitAnswer(
      jsonRequest(`/api/room/${room.code}/answer`, { answer: answers[0] }, all[0]!.token),
      ctx(room.code),
    );

    await submitAnswer(
      jsonRequest(`/api/room/${room.code}/answer`, { answer: answers[1] }, all[1]!.token),
      ctx(room.code),
    );
    await submitAnswer(
      jsonRequest(`/api/room/${room.code}/answer`, { answer: answers[2] }, all[2]!.token),
      ctx(room.code),
    );

    // All answered -> advancing moves to voting.
    const advanced = await advanceRound(
      jsonRequest(`/api/room/${room.code}/advance`, {}, all[0]!.token), ctx(room.code),
    );
    expect((await body(advanced)).data.phase).toBe("voting");

    snapshot = await fetchState(room.code);
    expect(snapshot.round?.phase).toBe("voting");
    const options = snapshot.round!.options!;
    // 3 bluffs + the seeded real answer.
    expect(options).toHaveLength(4);
    for (const option of options) {
      expect(option.is_correct).toBeNull();
      expect(option.authors).toBeNull();
      expect(option.vote_count).toBeNull();
    }

    // Find each player's authored bluff and the seeded real option through the DB.
    const authored = await q<{ answer_id: string; player_id: string }>(
      `select answer_id, player_id from public.round_answer_authors where round_id = $1`,
      [snapshot.round!.id],
    );
    const snapshotPlayers = await fetchState(room.code);
    const hostPlayerId = snapshotPlayers.host_player_id!;
    const hostBluffId = authored.find((a) => a.player_id === hostPlayerId)!.answer_id;

    // The real option has no author at all.
    const realOption = options.find((option) => option.text === "فرنسا")!;
    expect(authored.some((row) => row.answer_id === realOption.id)).toBe(false);

    // P2 votes the real answer; P3 votes P3's own (refused); P1 votes P2's bluff.
    const p2 = snapshot.players.find((p) => p.name === "Player 2")!;
    const p2BluffId = authored.find((a) => a.player_id === p2.id)!.answer_id;
    const p3 = snapshot.players.find((p) => p.name === "Player 3")!;
    const p3BluffId = authored.find((a) => a.player_id === p3.id)!.answer_id;

    const voteOk = await castVote(
      jsonRequest(`/api/room/${room.code}/vote`, { answerId: realOption.id }, all[1]!.token), ctx(room.code),
    );
    expect(voteOk.status).toBe(200);

    const twice = await castVote(
      jsonRequest(`/api/room/${room.code}/vote`, { answerId: p2BluffId }, all[1]!.token), ctx(room.code),
    );
    expect(twice.status).toBe(409);
    expect((await body(twice)).error).toBe("already_voted");

    // A player cannot vote for their own bluff.
    const own = await castVote(
      jsonRequest(`/api/room/${room.code}/vote`, { answerId: p3BluffId }, all[2]!.token), ctx(room.code),
    );
    expect(own.status).toBe(403);
    expect((await body(own)).error).toBe("own_answer");

    // The host who guessed the answer may still vote for it.
    const hostReal = await castVote(
      jsonRequest(`/api/room/${room.code}/vote`, { answerId: realOption.id }, all[0]!.token), ctx(room.code),
    );
    expect(hostReal.status).toBe(200);

    // P3 votes the host's bluff instead of their own.
    expect((await castVote(
      jsonRequest(`/api/room/${room.code}/vote`, { answerId: hostBluffId }, all[2]!.token), ctx(room.code),
    )).status).toBe(200);

    // Everyone eligible has voted -> reveal, with scores applied.
    const reveal = await advanceRound(
      jsonRequest(`/api/room/${room.code}/advance`, {}, all[0]!.token), ctx(room.code),
    );
    expect((await body(reveal)).data.phase).toBe("reveal");

    snapshot = await fetchState(room.code);
    expect(snapshot.round?.phase).toBe("reveal");
    expect(snapshot.round?.scored).toBe(true);
    expect(snapshot.round?.correct_answer ?? null).not.toBeNull();

    const scores = Object.fromEntries(snapshot.players.map((p) => [p.name, p.score]));
    // Player 2 voted the true answer (+2); nobody picked Player 2's bluff.
    expect(scores["Player 2"]).toBe(2);
    // Player 3 voted the host's bluff: the host earns +1, Player 3 earns nothing.
    expect(scores["Player 3"]).toBe(0);
    // Host guessed the answer (+2 for the correct vote) and got one bluff vote (+1).
    expect(scores["Host"]).toBe(3);

    // Authorship becomes visible only now.
    const revealOptions = snapshot.round!.options!;
    expect(revealOptions.every((o) => typeof o.vote_count === "number")).toBe(true);
    expect(revealOptions.every((o) => Array.isArray(o.authors))).toBe(true);
    expect(snapshot.round!.voters).toHaveLength(3);
    expect(snapshot.round!.results).toHaveLength(3);
    const revealedReal = revealOptions.find((option) => option.text === "فرنسا")!;
    expect(revealedReal.authors).toEqual([]);
  });

  it("does not let a player answer twice through the API", async () => {
    const { room } = await setupStartedRoom(2);
    const res1 = await submitAnswer(
      jsonRequest(`/api/room/${room.code}/answer`, { answer: "الجزائر" }, room.hostToken), ctx(room.code),
    );
    expect(res1.status).toBe(200);

    const same = await submitAnswer(
      jsonRequest(`/api/room/${room.code}/answer`, { answer: "الجزائر" }, room.hostToken), ctx(room.code),
    );
    expect(same.status).toBe(200);
    expect((await body(same)).data.idempotent).toBe(true);

    const different = await submitAnswer(
      jsonRequest(`/api/room/${room.code}/answer`, { answer: "تونس" }, room.hostToken), ctx(room.code),
    );
    expect(different.status).toBe(409);
    expect((await body(different)).error).toBe("already_answered");
  });

  it("merges a transliterated answer into the real option so it cannot split the vote", async () => {
    // Seed a question whose canonical answer is Arabic.
    const questionId = await seedQuestion(categoryId, "فرنسا");
    const room = await createRoomViaApi(token("merge-host"), "Host", { rounds: 1 });
    const guestToken = token("merge-guest");
    await joinViaApi(room.code, guestToken, "Guest");

    const started = await startRound(
      jsonRequest(`/api/room/${room.code}/start`, { categoryId, questionId }, room.hostToken),
      ctx(room.code),
    );
    expect(started.status).toBe(200);

    const a = await body(await submitAnswer(
      jsonRequest(`/api/room/${room.code}/answer`, { answer: "فرنسا" }, room.hostToken), ctx(room.code),
    ));
    const b = await body(await submitAnswer(
      jsonRequest(`/api/room/${room.code}/answer`, { answer: "France" }, guestToken), ctx(room.code),
    ));

    // optionCount must NOT be exposed: it would reveal whether the answer was correct.
    expect(a.data.optionCount).toBeUndefined();
    expect(b.data.answerId).toBe(a.data.answerId);
  });

  it("rejects an empty answer and a vote for a nonexistent option", async () => {
    const { room } = await setupStartedRoom(2);
    const empty = await submitAnswer(
      jsonRequest(`/api/room/${room.code}/answer`, { answer: "    " }, room.hostToken), ctx(room.code),
    );
    expect(empty.status).toBe(400);

    const badVote = await castVote(
      jsonRequest(`/api/room/${room.code}/vote`, { answerId: "00000000-0000-0000-0000-000000000000" }, room.hostToken),
      ctx(room.code),
    );
    expect([400, 409]).toContain(badVote.status);
  });

  it("moves to reveal with no votes when nobody answered", async () => {
    const { room } = await setupStartedRoom(2);
    await q(
      `update public.rounds set phase_ends_at = now() - interval '1 minute' where id = (select current_round_id from public.rooms where room_code = $1)`,
      [room.code],
    );
    const res = await advanceRound(
      jsonRequest(`/api/room/${room.code}/advance`, {}, null as never), ctx(room.code),
    );
    // Missing token is rejected at the API layer; use a player token instead.
    expect(res.status).toBe(401);
    const advanced = await advanceRound(
      jsonRequest(`/api/room/${room.code}/advance`, {}, room.hostToken), ctx(room.code),
    );
    expect((await body(advanced)).data.phase).toBe("reveal");
  });

  it("ends the game and offers Play Again, keeping question history", async () => {
    const { room } = await setupStartedRoom(2);
    // finish the round quickly
    await q(
      `update public.rounds set phase_ends_at = now() - interval '1 minute' where id = (select current_round_id from public.rooms where room_code = $1)`,
      [room.code],
    );
    await advanceRound(jsonRequest(`/api/room/${room.code}/advance`, {}, room.hostToken), ctx(room.code));
    await q(
      `update public.rounds set phase_ends_at = now() - interval '1 minute' where id = (select current_round_id from public.rooms where room_code = $1)`,
      [room.code],
    );
    await advanceRound(jsonRequest(`/api/room/${room.code}/advance`, {}, room.hostToken), ctx(room.code));

    const ended = await endGame(jsonRequest(`/api/room/${room.code}/end`, {}, room.hostToken), ctx(room.code));
    expect(ended.status).toBe(200);
    expect((await fetchState(room.code)).status).toBe("ended");

    const again = await playAgain(jsonRequest(`/api/room/${room.code}/play-again`, {}, room.hostToken), ctx(room.code));
    expect(again.status).toBe(200);
    const snapshot = await fetchState(room.code);
    expect(snapshot.status).toBe("lobby");
    expect(snapshot.players.every((p) => p.score === 0)).toBe(true);

    const history = await q(`select 1 from public.room_question_history where room_id = (select id from public.rooms where room_code = $1)`, [room.code]);
    expect(history.length).toBeGreaterThan(0);
  });
});

describe("where am I seated (continue playing)", () => {
  it("reports the live room a device token is seated in, and null when there is none", async () => {
    const hostToken = token("current-host");
    const room = await createRoomViaApi(hostToken);

    const mine = await getState(getRequest(`/api/room/${room.code}/state`, hostToken), ctx(room.code) as never);
    expect(mine.status).toBe(200);

    const current = await body(
      await (await import("@/app/api/room/current/route")).GET(getRequest("/api/room/current", hostToken)),
    );
    expect(current.ok).toBe(true);
    expect(current.data.room.roomCode).toBe(room.code);
    expect(current.data.room.status).toBe("lobby");

    // A device that never joined anything gets a clean null, not an error.
    const stranger = await body(
      await (await import("@/app/api/room/current/route")).GET(getRequest("/api/room/current", token("current-none"))),
    );
    expect(stranger.ok).toBe(true);
    expect(stranger.data.room).toBeNull();

    // No session header at all: also a clean null.
    const anonymous = await body(
      await (await import("@/app/api/room/current/route")).GET(getRequest("/api/room/current")),
    );
    expect(anonymous.data.room).toBeNull();
  });

  it("reports a room that is being played, so the app can offer متابعة اللعب", async () => {
    const hostToken = token("current-playing-host");
    const guestToken = token("current-playing-guest");
    const room = await createRoomViaApi(hostToken);
    await joinRoom(jsonRequest("/api/room/join", { roomCode: room.code, playerName: "سارة" }, guestToken));
    const started = await startRound(
      jsonRequest(`/api/room/${room.code}/start`, { categoryId: room.categoryId }, hostToken),
      ctx(room.code),
    );
    expect(started.status).toBe(200);

    const { GET: getCurrent } = await import("@/app/api/room/current/route");
    const guest = await body(await getCurrent(getRequest("/api/room/current", guestToken)));
    expect(guest.data.room.roomCode).toBe(room.code);
    expect(guest.data.room.status).toBe("playing");
    expect(guest.data.room.playerName).toBe("سارة");
    expect(guest.data.room.isHost).toBe(false);
  });

  it("stops reporting a room once the game has ended", async () => {
    const hostToken = token("current-ended-host");
    const guestToken = token("current-ended-guest");
    const questionId = await seedQuestion(categoryId, "فرنسا");
    const room = await createRoomViaApi(hostToken, "Host", { rounds: 1 });
    await joinViaApi(room.code, guestToken, "سارة");

    const started = await startRound(
      jsonRequest(`/api/room/${room.code}/start`, { categoryId, questionId }, hostToken),
      ctx(room.code),
    );
    expect(started.status).toBe(200);

    // Everyone answers (both know it); then the answering timer runs out and the engine
    // moves the round to reveal instead of voting.
    await submitAnswer(jsonRequest(`/api/room/${room.code}/answer`, { answer: "فرنسا" }, hostToken), ctx(room.code));
    await submitAnswer(jsonRequest(`/api/room/${room.code}/answer`, { answer: "فرنسا" }, guestToken), ctx(room.code));
    await q(
      `update public.rounds set phase_ends_at = now() - interval '1 minute' where id = (select current_round_id from public.rooms where room_code = $1)`,
      [room.code],
    );
    const advanced = await advanceRound(
      jsonRequest(`/api/room/${room.code}/advance`, {}, hostToken),
      ctx(room.code),
    );
    expect((await body(advanced)).data.phase).toBe("reveal");

    const ended = await endGame(jsonRequest(`/api/room/${room.code}/end`, {}, hostToken), ctx(room.code));
    expect(ended.status).toBe(200);

    const { GET: getCurrent } = await import("@/app/api/room/current/route");
    const current = await body(await getCurrent(getRequest("/api/room/current", hostToken)));
    expect(current.data.room).toBeNull();

    // ...and the same room is invisible to the other player still holding a token for it.
    const guestCurrent = await body(await getCurrent(getRequest("/api/room/current", guestToken)));
    expect(guestCurrent.data.room).toBeNull();
  });
});

describe("abandoning a seat to switch rooms", () => {
  it("frees the device token so it can join a different room", async () => {
    const hostToken = token("abandon-host");
    const otherHost = token("abandon-other-host");
    const room = await createRoomViaApi(hostToken);
    await joinViaApi(room.code, token("abandon-guest"), "سارة");

    // First room is being PLAYED, so the seat is genuinely live.
    const started = await startRound(
      jsonRequest(`/api/room/${room.code}/start`, { categoryId }, hostToken),
      ctx(room.code),
    );
    expect(started.status).toBe(200);

    const second = await createRoomViaApi(otherHost, "Other");

    // While the seat is live, joining the other room is refused with a named error.
    const blocked = await joinRoom(
      jsonRequest("/api/room/join", { roomCode: second.code, playerName: "المضيف" }, hostToken),
    );
    expect(blocked.status).toBe(400);
    expect((await body(blocked)).error).toBe("in_other_room");

    // Abandoning frees the token...
    const abandoned = await leaveRoom(
      jsonRequest(`/api/room/${room.code}/leave`, { abandon: true }, hostToken),
      ctx(room.code),
    );
    expect(abandoned.status).toBe(200);
    expect((await body(abandoned)).data.abandoned).toBe(true);

    // ...so the same device can now join the other room.
    const joined = await joinRoom(
      jsonRequest("/api/room/join", { roomCode: second.code, playerName: "المضيف" }, hostToken),
    );
    expect(joined.status).toBe(200);
    expect((await body(joined)).data.roomCode).toBe(second.code);
  });

  it("keeps the seat when leaving without abandoning, so reconnecting still works", async () => {
    const hostToken = token("abandon-stay-host");
    const room = await createRoomViaApi(hostToken);

    const left = await leaveRoom(jsonRequest(`/api/room/${room.code}/leave`, {}, hostToken), ctx(room.code));
    expect(left.status).toBe(200);

    // The seat is disconnected but still this device's: a rejoin is a reconnect.
    const rejoined = await joinRoom(
      jsonRequest("/api/room/join", { roomCode: room.code, playerName: "المضيف" }, hostToken),
    );
    expect(rejoined.status).toBe(200);
    expect((await body(rejoined)).data.reconnected).toBe(true);
  });

  it("hands the host chair over when the abandoning player was the host", async () => {
    const hostToken = token("abandon-hostchair");
    const guestToken = token("abandon-guestchair");
    const room = await createRoomViaApi(hostToken);
    await joinViaApi(room.code, guestToken, "سارة");

    await leaveRoom(jsonRequest(`/api/room/${room.code}/leave`, { abandon: true }, hostToken), ctx(room.code));

    const { GET: getCurrent } = await import("@/app/api/room/current/route");
    const guest = await body(await getCurrent(getRequest("/api/room/current", guestToken)));
    expect(guest.data.room.roomCode).toBe(room.code);
    expect(guest.data.room.isHost).toBe(true);
  });
});

describe("leaving frees the device", () => {
  it("lets a player who pressed خروج host a new game straight away", async () => {
    const hostToken = token("exit-then-host");
    const room = await createRoomViaApi(hostToken);
    await joinViaApi(room.code, token("exit-then-host-guest"), "سارة");

    const started = await startRound(
      jsonRequest(`/api/room/${room.code}/start`, { categoryId }, hostToken),
      ctx(room.code),
    );
    expect(started.status).toBe(200);

    // Pressing خروج is an abandon: the seat is given up, not merely disconnected.
    const left = await leaveRoom(
      jsonRequest(`/api/room/${room.code}/leave`, { abandon: true }, hostToken),
      ctx(room.code),
    );
    expect(left.status).toBe(200);
    expect((await body(left)).data.abandoned).toBe(true);

    // No "you are still in a game" leftover...
    const { GET: getCurrent } = await import("@/app/api/room/current/route");
    const current = await body(await getCurrent(getRequest("/api/room/current", hostToken)));
    expect(current.data.room).toBeNull();

    // ...and the same device can immediately host a brand new room.
    const fresh = await createRoom(
      jsonRequest("/api/room", {
        playerName: "المضيف",
        settings: {
          rounds: 3,
          answer_seconds: 60,
          vote_seconds: 30,
          max_players: 15,
          difficulty: "mixed",
          category_ids: [categoryId],
        },
      }, hostToken),
    );
    expect(fresh.status).toBe(200);
    expect((await body(fresh)).data.roomCode).not.toBe(room.code);
  });

  it("treats a kicked seat as gone, so the kicked device can join elsewhere", async () => {
    const hostToken = token("kickfree-host");
    const guestToken = token("kickfree-guest");
    const room = await createRoomViaApi(hostToken);
    const guest = await joinViaApi(room.code, guestToken, "سارة");

    const kicked = await kickPlayer(
      jsonRequest(`/api/room/${room.code}/kick`, { playerId: guest.payload.data.playerId }, hostToken),
      ctx(room.code),
    );
    expect(kicked.status).toBe(200);

    // The host removed them: that seat is not theirs to be stuck in.
    const { GET: getCurrent } = await import("@/app/api/room/current/route");
    const current = await body(await getCurrent(getRequest("/api/room/current", guestToken)));
    expect(current.data.room).toBeNull();

    const other = await createRoomViaApi(token("kickfree-other-host"), "Other");
    const joined = await joinRoom(
      jsonRequest("/api/room/join", { roomCode: other.code, playerName: "سارة" }, guestToken),
    );
    expect(joined.status).toBe(200);
    expect((await body(joined)).data.roomCode).toBe(other.code);
  });
});

describe("host transfer and leaving", () => {
  it("hands the host role to the next connected player when the host leaves", async () => {
    const room = await createRoomViaApi(token("ho-host"), "Host");
    const guestToken = token("ho-guest");
    const joined = await joinViaApi(room.code, guestToken, "Guest");

    const left = await leaveRoom(jsonRequest(`/api/room/${room.code}/leave`, {}, room.hostToken), ctx(room.code));
    expect(left.status).toBe(200);

    const snapshot = await fetchState(room.code);
    expect(snapshot.host_player_id).toBe(joined.payload.data.playerId);
    expect(snapshot.players.find((p) => p.id === joined.payload.data.playerId)!.is_host).toBe(true);
    // exactly one host
    expect(snapshot.players.filter((p) => p.is_host)).toHaveLength(1);
  });
});

describe("public endpoints", () => {
  it("returns the category tree with question counts", async () => {
    const res = await getCategories();
    const payload = await body(res);
    expect(payload.ok).toBe(true);
    expect(Array.isArray(payload.data.categories)).toBe(true);
    const main = payload.data.categories.find((c: any) => c.id === categoryId);
    expect(main).toBeTruthy();
    expect(main.question_count).toBeGreaterThanOrEqual(30);
    expect(Array.isArray(main.children)).toBe(true);
  });

  it("reports service status", async () => {
    const res = await getStatus();
    const payload = await body(res);
    expect(payload.ok).toBe(true);
    expect(payload.status).toBe("ok");
    expect(payload.database).toBe(true);
  });
});

describe("room chat over HTTP", () => {
  it("delivers a message to the room it was written in, and to nobody else", async () => {
    const roomA = await createRoomViaApi(token("chat-a-host"), "أمين");
    const guestToken = token("chat-a-guest");
    await joinViaApi(roomA.code, guestToken, "سارة");
    const roomB = await createRoomViaApi(token("chat-b-host"), "غريب");

    const sent = await sendMessage(roomA.code, "أهلاً بالجميع", roomA.hostToken);
    expect(sent.status).toBe(200);
    expect(sent.payload.data.message.body).toBe("أهلاً بالجميع");
    expect(sent.payload.data.message.sender_name).toBe("أمين");

    // Both members of room A read it.
    const asHost = await readChat(roomA.code, roomA.hostToken);
    expect(asHost.payload.data.messages.map((m: any) => m.body)).toEqual(["أهلاً بالجميع"]);
    const asGuest = await readChat(roomA.code, guestToken);
    expect(asGuest.payload.data.messages.map((m: any) => m.body)).toEqual(["أهلاً بالجميع"]);

    // The host of room B cannot read room A's chat by guessing its code.
    const intruder = await readChat(roomA.code, roomB.hostToken);
    expect(intruder.status).toBe(200);
    expect(intruder.payload.data.messages).toEqual([]);

    // …and no session at all is refused outright.
    const anonymous = await getChat(getRequest(`/api/room/${roomA.code}/chat`), ctx(roomA.code));
    expect(anonymous.status).toBe(401);
  });

  it("rejects empty and oversized messages over HTTP", async () => {
    const room = await createRoomViaApi(token("chat-empty-host"), "المضيف");

    const empty = await sendMessage(room.code, "   ", room.hostToken);
    expect(empty.status).toBe(400);
    expect(empty.payload.error).toBe("empty_message");

    const huge = await sendMessage(room.code, "ا".repeat(301), room.hostToken);
    expect(huge.status).toBe(400);
    expect(huge.payload.error).toBe("message_too_long");
  });

  it("returns only messages newer than the cursor", async () => {
    const room = await createRoomViaApi(token("chat-cursor-host"), "المضيف");
    const first = await sendMessage(room.code, "الأولى", room.hostToken);
    const cursor = first.payload.data.message.id as number;
    await sendMessage(room.code, "الثانية", room.hostToken);

    const delta = await readChat(room.code, room.hostToken, cursor);
    expect(delta.payload.data.messages.map((m: any) => m.body)).toEqual(["الثانية"]);
  });
});
