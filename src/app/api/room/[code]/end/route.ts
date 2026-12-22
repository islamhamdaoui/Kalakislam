/**
 * POST /api/room/[code]/end — the host ends a finished game (final results).
 */
import { NextResponse } from "next/server";
import { jsonOk, handleRouteError, jsonError } from "@/lib/server/http";
import { callFunction } from "@/lib/server/db";
import { hashSessionToken, readSessionToken } from "@/lib/server/session";
import { notifyRoom } from "@/lib/server/realtime";
import { roomCodeSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ code: string }> }): Promise<NextResponse> {
  try {
    const { code } = await context.params;
    const parsedCode = roomCodeSchema.safeParse(code ?? "");
    if (!parsedCode.success) return jsonError("room_not_found", 404);

    const token = readSessionToken(request.headers);
    if (!token) return jsonError("unauthorized", 401);

    const result = await callFunction<{ revision: number; seq: number }>("game.room_end", [
      hashSessionToken(token),
    ]);

    await notifyRoom({
      roomCode: parsedCode.data,
      event: "game_ended",
      revision: Number(result.revision ?? 0),
      seq: result.seq,
    });

    return jsonOk({ ended: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
