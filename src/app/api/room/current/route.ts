/**
 * GET /api/room/current — where is this device seated right now?
 *
 * Used by the «انضم برمز» flow: if a phone that is already in a live game is handed a
 * room code, the app should offer «متابعة اللعب» instead of a dead end. The server knows
 * which seat a device token holds, so this is the honest source of truth.
 *
 * Returns `{ room: null }` when the device has no seat in a lobby or playing room.
 */
import { NextResponse } from "next/server";
import { jsonOk, handleRouteError } from "@/lib/server/http";
import { callFunction } from "@/lib/server/db";
import { hashSessionToken, readSessionToken } from "@/lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface CurrentRoom {
  room_code: string;
  status: "lobby" | "playing";
  player_id: string;
  player_name: string;
  is_host: boolean;
}

export async function GET(request: Request): Promise<NextResponse> {
  try {
    const token = readSessionToken(request.headers);
    if (!token) return jsonOk({ room: null });

    const seat = await callFunction<CurrentRoom | null>("game.current_room_for_token", [
      hashSessionToken(token),
    ]);

    if (!seat) return jsonOk({ room: null });

    return jsonOk({
      room: {
        roomCode: seat.room_code,
        status: seat.status,
        playerId: seat.player_id,
        playerName: seat.player_name,
        isHost: seat.is_host,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
