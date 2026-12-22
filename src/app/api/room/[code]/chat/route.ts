/**
 * GET/POST /api/room/[code]/chat — room chat.
 *
 * POST { message }  body { ok, data: { message } }
 * GET  ?after=123    body { ok, data: { messages } }   (oldest first)
 *
 * Identity: the player session header, exactly like every other room endpoint.
 * Writes go through game.chat_send(), which sanitizes the text, enforces 1..300 chars
 * and rate-limits per player seat. Reads are limited to the newest 15 messages
 * (GET without `after`) or to messages newer than `after` — never the whole history.
 *
 * After a successful write the message is announced on the room's Realtime channel
 * with only its id in the payload; clients fetch the row over the Data API.
 */
import { NextResponse } from "next/server";
import { readJson, jsonOk, handleRouteError, jsonError } from "@/lib/server/http";
import { callFunction } from "@/lib/server/db";
import { hashSessionToken, readSessionToken } from "@/lib/server/session";
import { notifyChat } from "@/lib/server/realtime";
import { roomCodeSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface ChatMessageDto {
  id: number;
  room_id: string;
  player_id: string | null;
  sender_name: string;
  body: string;
  created_at: string;
}

const MAX_MESSAGE_LENGTH = 300;

export async function POST(
  request: Request,
  context: { params: Promise<{ code: string }> },
): Promise<NextResponse> {
  try {
    const { code } = await context.params;
    const parsedCode = roomCodeSchema.safeParse(code ?? "");
    if (!parsedCode.success) return jsonError("room_not_found", 404);

    const token = readSessionToken(request.headers);
    if (!token) return jsonError("unauthorized", 401);

    const body = await readJson(request);
    const raw = typeof body.message === "string" ? body.message : "";

    // Cheap pre-checks before touching the database. The engine repeats them.
    if (raw.replace(/[\s<>]/g, "").length === 0) return jsonError("empty_message", 400);
    if (raw.length > MAX_MESSAGE_LENGTH * 2) return jsonError("message_too_long", 400);

    const result = await callFunction<ChatMessageDto>("game.chat_send", [
      hashSessionToken(token),
      raw,
    ]);

    await notifyChat({
      roomCode: parsedCode.data,
      messageId: result.id,
      senderName: result.sender_name,
    });

    return jsonOk({ message: result });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function GET(
  request: Request,
  context: { params: Promise<{ code: string }> },
): Promise<NextResponse> {
  try {
    const { code } = await context.params;
    const parsedCode = roomCodeSchema.safeParse(code ?? "");
    if (!parsedCode.success) return jsonError("room_not_found", 404);

    const token = readSessionToken(request.headers);
    if (!token) return jsonError("unauthorized", 401);

    const url = new URL(request.url);
    const afterParam = url.searchParams.get("after");
    const after = afterParam && /^\d{1,18}$/.test(afterParam) ? Number(afterParam) : null;

    // The engine verifies that this session belongs to the room being read; a
    // non-member gets an empty list, never someone else's conversation.
    const messages = await callFunction<ChatMessageDto[]>("game.chat_history", [
      parsedCode.data,
      hashSessionToken(token),
      after,
      15,
    ]);

    return jsonOk({ messages });
  } catch (error) {
    return handleRouteError(error);
  }
}
