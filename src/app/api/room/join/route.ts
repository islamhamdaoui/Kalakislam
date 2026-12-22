/**
 * POST /api/room/join — join (or rejoin) a room by code.
 * Body: { roomCode, playerName }
 */
import { NextResponse } from "next/server";
import { readJson, jsonOk, handleRouteError, jsonError } from "@/lib/server/http";
import { callFunction } from "@/lib/server/db";
import { clientKeyFromHeaders, hashSessionToken, readSessionToken } from "@/lib/server/session";
import { notifyRoom } from "@/lib/server/realtime";
import { playerNameSchema, roomCodeSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const token = readSessionToken(request.headers);
    if (!token) return jsonError("unauthorized", 401);

    const body = await readJson(request);
    const code = roomCodeSchema.safeParse(body.roomCode ?? "");
    if (!code.success) return jsonError("room_not_found", 404);

    const name = playerNameSchema.safeParse(body.playerName ?? "");
    if (!name.success) return jsonError("invalid_name", 400);

    const joined = await callFunction<{
      room_id: string;
      room_code: string;
      player_id: string;
      reconnected: boolean;
      revision: number;
      seq: number;
    }>("game.room_join", [
      code.data,
      name.data,
      hashSessionToken(token),
      clientKeyFromHeaders(request.headers),
    ]);

    await notifyRoom({
      roomCode: joined.room_code,
      event: joined.reconnected ? "player_reconnected" : "player_joined",
      revision: Number(joined.revision ?? 1),
      seq: joined.seq,
      playerId: joined.player_id,
    });

    return jsonOk({
      roomCode: joined.room_code,
      playerId: joined.player_id,
      reconnected: joined.reconnected,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
