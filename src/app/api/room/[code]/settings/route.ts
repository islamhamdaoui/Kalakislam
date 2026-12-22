/**
 * POST /api/room/[code]/settings — host edits the room settings.
 * Also handles the mid-game late-join toggle.
 */
import { NextResponse } from "next/server";
import { readJson, jsonOk, handleRouteError, jsonError } from "@/lib/server/http";
import { callFunction, one } from "@/lib/server/db";
import { hashSessionToken, readSessionToken } from "@/lib/server/session";
import { notifyRoom } from "@/lib/server/realtime";
import { roomCodeSchema, settingsSchema } from "@/lib/validation";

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
    const tokenHash = hashSessionToken(token);

    // Mid-game partial update: the host sends only the fields they changed and the
    // engine merges them over the stored settings (so a mid-game change can never
    // wipe the category list, and the host can adjust the room without leaving it).
    if (body.patch !== undefined) {
      const patch = body.patch;
      if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
        return jsonError("invalid_settings", 400);
      }
      // Load the current settings, merge, and let the engine validate the result.
      const current = await one<{ settings: Record<string, unknown> }>(
        `select r.settings
           from public.rooms r
           join public.room_players p on p.room_id = r.id
          where p.session_token_hash = $1`,
        [tokenHash],
      );
      if (!current) return jsonError("unauthorized", 401);

      const merged = { ...current.settings, ...(patch as Record<string, unknown>) };
      const settings = settingsSchema.safeParse(merged);
      if (!settings.success) return jsonError("invalid_settings", 400, settings.error.flatten());

      const result = await callFunction<{ revision: number; seq: number }>("game.settings_update", [
        tokenHash,
        settings.data,
      ]);
      await notifyRoom({
        roomCode: parsedCode.data,
        event: "settings_updated",
        revision: Number(result.revision ?? 0),
        seq: result.seq,
      });
      return jsonOk({ updated: true });
    }

    // Legacy single-field toggle.
    if (typeof body.allowLateJoin === "boolean" && body.settings === undefined) {
      const result = await callFunction<{ revision: number; seq: number }>("game.room_set_late_join", [
        tokenHash,
        body.allowLateJoin,
      ]);
      await notifyRoom({
        roomCode: parsedCode.data,
        event: "settings_updated",
        revision: Number(result.revision ?? 0),
        seq: result.seq,
      });
      return jsonOk({ updated: true });
    }

    const settings = settingsSchema.safeParse(body.settings ?? {});
    if (!settings.success) return jsonError("invalid_settings", 400, settings.error.flatten());

    const result = await callFunction<{ revision: number; seq: number }>("game.settings_update", [
      tokenHash,
      settings.data,
    ]);
    await notifyRoom({
      roomCode: parsedCode.data,
      event: "settings_updated",
      revision: Number(result.revision ?? 0),
      seq: result.seq,
    });
    return jsonOk({ updated: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
