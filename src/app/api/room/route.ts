/**
 * POST /api/room — create a room.
 *
 * Body: { playerName, settings }
 * Header: x-player-session (the client's session token)
 *
 * The client generates its own session token; the server stores only a hash.
 */
import { NextResponse } from "next/server";
import { readJson, jsonOk, handleRouteError, jsonError } from "@/lib/server/http";
import { callFunction } from "@/lib/server/db";
import { clientKeyFromHeaders, hashSessionToken, readSessionToken } from "@/lib/server/session";
import { notifyRoom } from "@/lib/server/realtime";
import { playerNameSchema, settingsSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const token = readSessionToken(request.headers);
    if (!token) return jsonError("unauthorized", 401);

    const body = await readJson(request);
    const name = playerNameSchema.safeParse(body.playerName ?? "");
    if (!name.success) return jsonError("invalid_name", 400);

    const settings = settingsSchema.safeParse(body.settings ?? {});
    if (!settings.success) {
      return jsonError("invalid_settings", 400, settings.error.flatten());
    }

    const created = await callFunction<{
      room_id: string;
      room_code: string;
      player_id: string;
      revision: number;
      seq: number;
    }>("game.room_create", [
      name.data,
      hashSessionToken(token),
      settings.data,
      clientKeyFromHeaders(request.headers),
    ]);

    await notifyRoom({
      roomCode: created.room_code,
      event: "room_created",
      revision: Number(created.revision ?? 1),
      seq: created.seq,
      playerId: created.player_id,
    });

    return jsonOk({
      roomCode: created.room_code,
      playerId: created.player_id,
      revision: Number(created.revision ?? 1),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
