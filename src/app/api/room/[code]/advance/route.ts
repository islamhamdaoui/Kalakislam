/**
 * POST /api/room/[code]/advance — move the round to its next phase.
 *
 * Body: { force?: boolean }
 *
 * Called by clients when a countdown hits zero, and by the host to push past
 * stragglers. The engine decides: an unforced advance only succeeds when the timer
 * has really elapsed or everybody has acted, so a buggy client cannot skip a phase.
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
    const parsedCode = roomCodeSchema.safeParse(code ?? "");
    if (!parsedCode.success) return jsonError("room_not_found", 404);

    const token = readSessionToken(request.headers);
    if (!token) return jsonError("unauthorized", 401);

    const body = await readJson(request);
    const force = body.force === true;

    const result = await callFunction<{
      phase?: string;
      changed?: boolean;
      round_id?: string;
      phase_ends_at?: string | null;
      revision?: number;
      seq?: number;
    }>("game.round_advance", [parsedCode.data, hashSessionToken(token), force]);

    if (result.changed) {
      await notifyRoom({
        roomCode: parsedCode.data,
        event: "phase_changed",
        revision: Number(result.revision ?? 0),
        seq: result.seq ?? 0,
        phase: result.phase,
      });
    }

    return jsonOk({
      phase: result.phase ?? null,
      changed: Boolean(result.changed),
      phaseEndsAt: result.phase_ends_at ?? null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
