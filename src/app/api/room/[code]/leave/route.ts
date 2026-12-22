/**
 * POST /api/room/[code]/leave — a player leaves the room.
 * If the host leaves, the engine hands the room to the earliest connected player.
 *
 * Body: { abandon?: boolean }
 *   - default: you are disconnected but your seat stays yours, so you can come back
 *     to the same room (refresh, network drop, another tab).
 *   - `abandon: true`: the seat is given up for good and the device token is freed, so it
 *     can join a different room. Used by «اخرج من لعبتي الحالية».
 */
import { NextResponse } from "next/server";
import { readJson, jsonOk, handleRouteError, jsonError } from "@/lib/server/http";
import { callFunction } from "@/lib/server/db";
import { hashSessionToken, readSessionToken } from "@/lib/server/session";
import { notifyRoom } from "@/lib/server/realtime";
import { roomCodeSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ code: string }> }): Promise<NextResponse> {
  try {
    const { code } = await context.params;
    const parsed = roomCodeSchema.safeParse(code ?? "");
    if (!parsed.success) return jsonError("room_not_found", 404);

    const token = readSessionToken(request.headers);
    if (!token) return jsonError("unauthorized", 401);

    const body = await readJson(request);

    if (body.abandon === true) {
      const abandoned = await callFunction<{
        abandoned: boolean;
        room_code?: string;
        event?: string;
        revision?: number;
        seq?: number;
      }>("game.room_abandon", [hashSessionToken(token)]);

      if (abandoned.abandoned && abandoned.room_code) {
        await notifyRoom({
          roomCode: abandoned.room_code,
          event: abandoned.event === "host_changed" ? "host_changed" : "player_left",
          revision: Number(abandoned.revision ?? 0),
          seq: abandoned.seq ?? 0,
        });
      }

      return jsonOk({ left: true, abandoned: abandoned.abandoned });
    }

    const result = await callFunction<{ revision: number; seq: number; event: string }>("game.room_leave", [
      hashSessionToken(token),
    ]);

    await notifyRoom({
      roomCode: parsed.data,
      event: result.event === "host_changed" ? "host_changed" : "player_left",
      revision: Number(result.revision ?? 0),
      seq: result.seq,
    });

    return jsonOk({ left: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
