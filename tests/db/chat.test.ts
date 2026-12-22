/**
 * Room chat: storage, sanitising, rate limiting, history window and — most importantly —
 * room privacy. A chat message must never leak outside the room it was written in, and
 * no browser may write to the table directly (only the server-side function does).
 */
import { Client, type QueryResultRow } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resolveTestDatabaseUrl } from "../helpers/env";
import {
  call,
  callError,
  closeDb,
  createRoom,
  db,
  joinRoom,
  q,
  qOne,
  seedCategory,
  settings,
  token,
  truncateAll,
} from "../helpers/db";

const DATABASE_URL = resolveTestDatabaseUrl();

/**
 * Runs one query as the anonymous browser role, with the player's session token supplied
 * through the same request header PostgREST sets. Each call uses its own short-lived
 * connection so the role switch can never leak into the shared test client.
 */
async function asAnon<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: unknown[] = [],
  sessionToken: string | null = null,
): Promise<{ error: string | null; rows: T[] }> {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await client.query("begin");
    await client.query(
      `select set_config('request.headers', $1, true)`,
      [JSON.stringify(sessionToken ? { "x-player-session": sessionToken } : {})],
    );
    await client.query("set local role anon");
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

let categoryId: string;

beforeAll(async () => {
  await db();
  categoryId = (await seedCategory("Chat")).id;
});

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await closeDb();
});

/** Creates two rooms so we can prove one room's chat is invisible to the other. */
async function twoRooms() {
  const hostA = token(`chat-a-host-${Math.random()}`);
  const guestA = token(`chat-a-guest-${Math.random()}`);
  const hostB = token(`chat-b-host-${Math.random()}`);

  const roomA = await createRoom(hostA, settings([categoryId], { rounds: 3 }), "أمين");
  const memberA = await joinRoom(roomA.room_code, guestA, "سارة");
  const roomB = await createRoom(hostB, settings([categoryId], { rounds: 3 }), "غريب");

  return {
    roomA,
    roomB,
    hostA,
    guestA,
    hostB,
    idOf: {
      hostA: roomA.player_id,
      guestA: memberA.player_id,
      hostB: roomB.player_id,
    },
  };
}

describe("chat_send / chat_history", () => {
  it("stores a message and returns it to every member of the room, oldest last", async () => {
    const { roomA, hostA, guestA } = await twoRooms();

    const first = await call<{ id: number; sender_name: string }>("game.chat_send", [
      hostA,
      "مرحبا بالجميع",
    ]);
    expect(first.id).toBeGreaterThan(0);
    expect(first.sender_name).toBe("أمين");

    await call("game.chat_send", [guestA, "أهلاً!"]);
    await call("game.chat_send", [hostA, "نبدأ بعد قليل"]);

    const history = await call<Array<{ body: string; sender_name: string; created_at: string }>>(
      "game.chat_history",
      [roomA.room_code, hostA, null, 15],
    );
    expect(history.map((message) => message.body)).toEqual([
      "مرحبا بالجميع",
      "أهلاً!",
      "نبدأ بعد قليل",
    ]);
    expect(history[1]!.sender_name).toBe("سارة");
    expect(history.every((message) => typeof message.created_at === "string")).toBe(true);
  });

  it("returns only the latest 15 messages on join, and only newer ones after an id", async () => {
    const { roomA, hostA, guestA } = await twoRooms();

    let lastId = 0;
    for (let i = 1; i <= 20; i += 1) {
      // The rate limiter is not what this test is about: clear its ledger between sends.
      await q(`delete from public.client_activity_log where action = 'chat'`);
      const sent = await call<{ id: number }>("game.chat_send", [hostA, `رسالة ${i}`]);
      lastId = sent.id;
    }

    const history = await call<Array<{ id: number; body: string }>>("game.chat_history", [
      roomA.room_code,
      hostA,
      null,
      15,
    ]);
    expect(history).toHaveLength(15);
    // Newest 15, still oldest-first so the UI can just append.
    expect(history[0]!.body).toBe("رسالة 6");
    expect(history[14]!.body).toBe("رسالة 20");

    // Incremental pull: only what arrived after the cursor.
    await call("game.chat_send", [guestA, "رسالة 21"]);
    const delta = await call<Array<{ id: number; body: string }>>("game.chat_history", [
      roomA.room_code,
      hostA,
      lastId,
      15,
    ]);
    expect(delta.map((message) => message.body)).toEqual(["رسالة 21"]);
  });

  it("sanitises markup and control characters, and collapses whitespace", async () => {
    const { roomA, hostA } = await twoRooms();

    const sent = await call<{ id: number; body: string }>("game.chat_send", [
      hostA,
      "   رسالة   ثانية <b>x</b>  ",
    ]);
    expect(sent.body).toBe("رسالة ثانية b x /b");
    expect(sent.body).not.toContain("<");

    const [row] = await q<{ body: string }>(
      `select body from public.room_messages where id = $1`,
      [(sent as unknown as { id: number }).id],
    );
    expect(row!.body).toBe("رسالة ثانية b x /b");
  });

  it("rejects empty and over-long messages", async () => {
    const { roomA, hostA } = await twoRooms();

    expect(await callError("game.chat_send", [hostA, ""])).toBe("empty_message");
    expect(await callError("game.chat_send", [hostA, "    "])).toBe("empty_message");
    expect(await callError("game.chat_send", [hostA, "<>   <>"])).toBe("empty_message");
    expect(await callError("game.chat_send", [hostA, "ا".repeat(301)])).toBe(
      "message_too_long",
    );

    // 300 characters exactly is allowed.
    expect(await callError("game.chat_send", [hostA, "ا".repeat(300)])).toBeNull();
  });

  it("rate-limits a spammer without silencing the room", async () => {
    const { roomA, hostA, guestA } = await twoRooms();

    for (let i = 0; i < 8; i += 1) {
      await call("game.chat_send", [hostA, `سبام ${i}`]);
    }
    expect(await callError("game.chat_send", [hostA, "مرة أخرى"])).toBe("rate_limited");
    // Another player in the same room is unaffected.
    expect(await callError("game.chat_send", [guestA, "أنا هنا"])).toBeNull();
  });

  it("keeps one room's chat invisible to another room", async () => {
    const { roomA, roomB, hostA, hostB } = await twoRooms();
    await call("game.chat_send", [hostA, "سر الغرفة الأولى"]);

    const foreign = await call<Array<{ body: string }>>("game.chat_history", [
      roomB.room_code,
      hostA,
      null,
      15,
    ]);
    expect(foreign).toEqual([]);
    void hostB;
  });

  it("binds every message to the sender's own room, and refuses unknown tokens", async () => {
    const { roomA, hostB } = await twoRooms();

    // hostB writes "into" room A's code: impossible, the function takes no room code.
    // Their message lands in THEIR room, never in room A.
    await call("game.chat_send", [hostB, "رسالة من الغرفة الثانية"]);
    const roomAHistory = await call<Array<{ body: string }>>("game.chat_history", [
      roomA.room_code,
      hostB,
      null,
      15,
    ]);
    expect(roomAHistory).toEqual([]);

    const [row] = await q<{ room_id: string }>(
      `select room_id from public.room_messages where body = $1`,
      ["رسالة من الغرفة الثانية"],
    );
    expect(row!.room_id).not.toBe(roomA.room_id);

    // A completely unknown token is refused, and nothing is written.
    expect(await callError("game.chat_send", [token("chat-stranger"), "اقتحام"])).toBe("unauthorized");
    const { count } = await qOne<{ count: number }>(
      `select count(*)::int as count from public.room_messages where body = 'اقتحام'`,
    );
    expect(count).toBe(0);
  });

  it("stops a kicked player from chatting", async () => {
    const { roomA, hostA, guestA, idOf } = await twoRooms();
    await call("game.player_kick", [hostA, idOf.guestA]);

    expect(await callError("game.chat_send", [guestA, "ما زلت هنا"])).toBe("kicked");
  });
});

describe("room_messages row-level security", () => {
  it("lets a member read their own room and nobody else", async () => {
    const { roomA, hostA, guestA, hostB } = await twoRooms();
    await call("game.chat_send", [hostA, "للغرفة الأولى"]);
    await call("game.chat_send", [guestA, "وأيضاً"]);

    // Remember who is who, then point each seat at the sha256 of its raw token.
    const seats = await q<{ id: string; player_name: string }>(
      `select id, player_name from public.room_players order by player_name`,
    );
    const setHash = async (playerName: string, raw: string) =>
      q(
        `update public.room_players
            set session_token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')
          where id = $2`,
        [raw, seats.find((seat) => seat.player_name === playerName)!.id],
      );
    await setHash("أمين", hostA);
    await setHash("سارة", guestA);
    await setHash("غريب", hostB);

    // Both members of room A see both messages.
    const asHost = await asAnon<{ body: string }>(
      `select body from public.room_messages order by id`,
      [],
      hostA,
    );
    expect(asHost.error).toBeNull();
    expect(asHost.rows.map((row) => row.body)).toEqual(["للغرفة الأولى", "وأيضاً"]);

    const asGuest = await asAnon<{ body: string }>(
      `select body from public.room_messages order by id`,
      [],
      guestA,
    );
    expect(asGuest.rows.map((row) => row.body)).toEqual(["للغرفة الأولى", "وأيضاً"]);

    // A real player from another room sees nothing.
    const asOtherRoom = await asAnon<{ body: string }>(
      `select body from public.room_messages order by id`,
      [],
      hostB,
    );
    expect(asOtherRoom.error).toBeNull();
    expect(asOtherRoom.rows).toEqual([]);

    // No session header at all, or an unknown token, also sees nothing.
    expect((await asAnon(`select body from public.room_messages`, [], null)).rows).toEqual([]);
    expect((await asAnon(`select body from public.room_messages`, [], token("chat-nobody"))).rows).toEqual(
      [],
    );
  });

  it("hides messages from a player who was kicked after joining", async () => {
    const { roomA, hostA, guestA } = await twoRooms();
    await call("game.chat_send", [hostA, "للموجودين فقط"]);

    const [guest] = await q<{ id: string }>(
      `select id from public.room_players where player_name = 'سارة'`,
    );
    await q(
      `update public.room_players
          set session_token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')
        where id = $2`,
      [guestA, guest!.id],
    );
    await call("game.player_kick", [hostA, guest!.id]);

    const kicked = await asAnon<{ body: string }>(
      `select body from public.room_messages`,
      [],
      guestA,
    );
    expect(kicked.rows).toEqual([]);
  });

  it("gives the browser roles no way to write to the table", async () => {
    for (const privilege of ["INSERT", "UPDATE", "DELETE"]) {
      const rows = await q<{ anon: boolean; authenticated: boolean }>(
        `select has_table_privilege('anon', 'public.room_messages', $1) as anon,
                has_table_privilege('authenticated', 'public.room_messages', $1) as authenticated`,
        [privilege],
      );
      expect(rows[0]!.anon, `anon ${privilege}`).toBe(false);
      expect(rows[0]!.authenticated, `authenticated ${privilege}`).toBe(false);
    }

    // Row Level Security is switched on.
    const [rls] = await q<{ relrowsecurity: boolean }>(
      `select relrowsecurity from pg_class where oid = 'public.room_messages'::regclass`,
    );
    expect(rls!.relrowsecurity).toBe(true);

    // And an actual insert attempt as the browser role fails.
    const { roomA, hostA, roomB } = await twoRooms();
    const attempt = await asAnon(
      `insert into public.room_messages (room_id, player_id, sender_name, body)
       values ($1, $2, 'متسلل', 'اقتحام')`,
      [roomA.room_id, roomA.player_id],
      hostA,
    );
    expect(attempt.error).not.toBeNull();
    const { count } = await qOne<{ count: number }>(
      `select count(*)::int as count from public.room_messages`,
    );
    expect(count).toBe(0);
    void roomB;
  });
});
