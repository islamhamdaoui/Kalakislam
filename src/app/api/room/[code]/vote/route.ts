/**
 * POST /api/room/[code]/vote — vote for one answer option.
 * Body: { answerId }
 *
 * The engine refuses votes for your own answer, votes after the timer, and duplicate
 * votes. The response never reveals voter identity.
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
    const answerId = typeof body.answerId === "string" ? body.answerId : "";
    if (!UUID.test(answerId)) return jsonError("invalid_option", 400);

    const result = await callFunction<{
      answer_id: string;
      idempotent: boolean;
      votes_cast?: number;
      revision?: number;
      seq?: number;
    }>("game.round_vote", [hashSessionToken(token), answerId]);

    if (!result.idempotent) {
      await notifyRoom({
        roomCode: parsedCode.data,
        event: "vote_cast",
        revision: Number(result.revision ?? 0),
        seq: result.seq ?? 0,
      });
    }

    return jsonOk({ voted: true, idempotent: result.idempotent });
  } catch (error) {
    return handleRouteError(error);
  }
}
