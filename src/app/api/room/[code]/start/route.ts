/**
 * POST /api/room/[code]/start — start the next round.
 *
 * Body: { categoryId, questionId? }
 *   - categoryId is required and must be one of the room's enabled categories.
 *   - questionId is only used by tests/admin tooling; normal play draws from the pack.
 *
 * `start` is also what implements "Play Again": after a finished game the host starts
 * a new lobby, then calls start again.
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
    const categoryId = typeof body.categoryId === "string" ? body.categoryId : "";
    if (!UUID.test(categoryId)) return jsonError("invalid_category", 400);

    const questionId =
      typeof body.questionId === "string" && UUID.test(body.questionId) ? body.questionId : null;

    const result = await callFunction<{
      round_id: string;
      round_number: number;
      phase: string;
      phase_ends_at: string;
      challenger_player_id: string | null;
      revision: number;
      seq: number;
    }>("game.round_start", [hashSessionToken(token), categoryId, questionId]);

    await notifyRoom({
      roomCode: parsedCode.data,
      event: "question_started",
      revision: Number(result.revision ?? 0),
      seq: result.seq,
      phase: result.phase,
    });

    return jsonOk({
      roundId: result.round_id,
      roundNumber: result.round_number,
      phase: result.phase,
      phaseEndsAt: result.phase_ends_at,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
