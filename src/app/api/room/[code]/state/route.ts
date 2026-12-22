/**
 * GET /api/room/[code]/state — the authoritative room snapshot.
 *
 * This is the single read path for every client. It is also the "advance on read"
 * trigger: if a phase timer has elapsed, the server moves the game on here, so a
 * disconnected host or a room where nobody is pressing anything still progresses.
 */
import { NextResponse } from "next/server";
import { jsonOk, handleRouteError, jsonError } from "@/lib/server/http";
import { callFunction } from "@/lib/server/db";
import { readSessionToken } from "@/lib/server/session";
import { notifyRoom } from "@/lib/server/realtime";
import { roomCodeSchema, type RoomSnapshot } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface AdvanceResult {
  phase?: string;
  changed?: boolean;
  revision?: number;
  seq?: number;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ code: string }> },
): Promise<NextResponse> {
  try {
    const { code } = await context.params;
    const parsed = roomCodeSchema.safeParse(code ?? "");
    if (!parsed.success) return jsonError("room_not_found", 404);

    // Presence: record that this player is alive. Best-effort and silent.
    const token = readSessionToken(request.headers);
    if (token) {
      // Dynamic import keeps a DB hiccup from breaking the GET signature path.
      const { hashSessionToken } = await import("@/lib/server/session");
      await callFunction("game.player_heartbeat", [hashSessionToken(token)]).catch(() => undefined);
    }

    let snapshot = await callFunction<RoomSnapshot | null>("public.room_snapshot", [parsed.data]);
    if (!snapshot) return jsonError("room_not_found", 404);
    if (snapshot.status === "expired") return jsonError("room_expired", 410);

    // Server-side phase transition: whoever reads first pushes the state machine on.
    // Two reasons to advance without the host pressing anything:
    //   1. the phase timer has elapsed, or
    //   2. everybody has acted (everyone wrote an answer / everyone eligible voted).
    // The engine enforces both itself, so a client can never skip a phase early.
    const phase = snapshot.round?.phase;
    const endsAt = snapshot.round?.phase_ends_at;
    const due = endsAt ? new Date(endsAt).getTime() <= Date.now() : false;

    const activeIds = new Set(snapshot.players.map((player) => player.id));
    const answeredAll =
      phase === "answering" &&
      activeIds.size > 0 &&
      (snapshot.round?.answered_player_ids ?? []).filter((id) => activeIds.has(id)).length >= activeIds.size;
    const eligible = snapshot.round?.eligible_player_ids ?? null;
    const voted = new Set(snapshot.round?.voted_player_ids ?? []);
    const votedAll =
      phase === "voting" &&
      eligible !== null &&
      eligible.length > 0 &&
      eligible.every((id) => voted.has(id));

    const timeToMove = (due || answeredAll || votedAll) && (phase === "answering" || phase === "voting");

    if (snapshot.status === "playing" && timeToMove) {
      const advanced = await callFunction<AdvanceResult>("game.round_advance", [parsed.data, null, false]).catch(
        () => null,
      );
      if (advanced?.changed) {
        snapshot = (await callFunction<RoomSnapshot | null>("public.room_snapshot", [parsed.data])) ?? snapshot;
        await notifyRoom({
          roomCode: parsed.data,
          event: "phase_changed",
          revision: Number(advanced.revision ?? snapshot.revision ?? 0),
          seq: advanced.seq ?? 0,
          phase: advanced.phase,
        });
      }
    }

    return jsonOk({ snapshot });
  } catch (error) {
    return handleRouteError(error);
  }
}
