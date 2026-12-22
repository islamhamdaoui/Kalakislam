/**
 * POST /api/room/[code]/heartbeat — lightweight presence ping.
 * Keeps `is_connected`/`last_seen_at` honest without shipping the whole snapshot.
 */
import { NextResponse } from "next/server";
import { jsonOk, handleRouteError, jsonError } from "@/lib/server/http";
import { callFunction } from "@/lib/server/db";
import { hashSessionToken, readSessionToken } from "@/lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const token = readSessionToken(request.headers);
    if (!token) return jsonError("unauthorized", 401);
    await callFunction("game.player_heartbeat", [hashSessionToken(token)]);
    return jsonOk({ alive: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
