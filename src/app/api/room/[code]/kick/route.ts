/**
 * POST /api/room/[code]/kick — host removes a player from the lobby.
 * Body: { playerId }
 */
import { NextResponse } from "next/server";
import { readJson, jsonOk, handleRouteError, jsonError } from "@/lib/server/http";
import { callFunction } from "@/lib/server/db";
import { hashSessionToken, readSessionToken } from "@/lib/server/session";
import { notifyRoom } from "@/lib/server/realtime";
import { roomCodeSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request, context: { params: Promise<{ code: string }> }): Promise<NextResponse> {
  try {
    const { code } = await context.params;
    const parsedCode = roomCodeSchema.safeParse(code ?? "");
    if (!parsedCode.success) return jsonError("room_not_found", 404);

    const token = readSessionToken(request.headers);
    if (!token) return jsonError("unauthorized", 401);

    const body = await readJson(request);
    const playerId = typeof body.playerId === "string" ? body.playerId : "";
    if (!UUID.test(playerId)) return jsonError("unknown", 400);

    const result = await callFunction<{ revision: number; seq: number }>("game.player_kick", [
      hashSessionToken(token),
      playerId,
    ]);
    await notifyRoom({
      roomCode: parsedCode.data,
      event: "player_kicked",
      revision: Number(result.revision ?? 0),
      seq: result.seq,
      playerId,
    });
    return jsonOk({ kicked: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
