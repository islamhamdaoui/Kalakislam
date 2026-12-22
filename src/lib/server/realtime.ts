/**
 * Realtime notifications.
 *
 * Design: one public Broadcast channel per room, one event name ("room_update"),
 * one tiny payload ({ rev, seq, event }). Clients never trust the payload for state;
 * it only tells them "something changed, refetch the snapshot". That keeps payload
 * size, message count and fan-out cost minimal, and means a missed message can never
 * corrupt a client's view of the game.
 *
 * Sent with `channel.httpSend()`, which uses the Realtime REST endpoint: this server
 * never holds a WebSocket subscription, so it is not billed as a recipient of every
 * message on the channel and there is nothing to leak on a serverless cold start.
 *
 * If Realtime is not configured (local development, or before keys are set), the
 * notification is skipped silently: clients fall back to short polling, so the game
 * still works, just less snappily.
 */
import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type RoomEventName =
  | "room_created"
  | "player_joined"
  | "player_left"
  | "player_reconnected"
  | "player_kicked"
  | "host_changed"
  | "settings_updated"
  | "question_started"
  | "answer_submitted"
  | "phase_changed"
  | "vote_cast"
  | "game_ended"
  | "play_again";

let cachedClient: SupabaseClient | null | undefined;

function realtimeClient(): SupabaseClient | null {
  if (cachedClient !== undefined) return cachedClient;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const configured = Boolean(url && key && /^https?:\/\//.test(url) && !/127\.0\.0\.1|localhost/.test(url));

  if (!configured) {
    cachedClient = null;
    return cachedClient;
  }

  cachedClient = createClient(url!, key!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return cachedClient;
}

export function realtimeEnabled(): boolean {
  return realtimeClient() !== null;
}

export function roomChannelName(roomCode: string): string {
  return `room:${roomCode.toUpperCase()}`;
}

export interface RoomNotification {
  roomCode: string;
  event: RoomEventName;
  revision: number;
  seq: number | string;
  phase?: string;
  playerId?: string;
}

/**
 * Fire-and-forget notification. Never throws: a Realtime hiccup must not fail a game
 * action that already committed to the database.
 */
export async function notifyRoom(notification: RoomNotification): Promise<boolean> {
  const supabase = realtimeClient();
  if (!supabase) return false;

  try {
    const channel = supabase.channel(roomChannelName(notification.roomCode), {
      config: { broadcast: { self: false } },
    });
    const payload = {
      rev: notification.revision,
      seq: String(notification.seq),
      event: notification.event,
      phase: notification.phase ?? null,
      at: new Date().toISOString(),
    };

    // httpSend is available from supabase-js 2.76.0; fall back to the REST route if a
    // future major removes it.
    const sendable = channel as unknown as {
      httpSend?: (event: string, payload: unknown) => Promise<unknown>;
    };
    if (typeof sendable.httpSend === "function") {
      await Promise.race([
        sendable.httpSend("room_update", payload),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
    } else {
      await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/realtime/v1/api/broadcast`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: process.env.SUPABASE_SECRET_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "",
          Authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? ""}`,
        },
        body: JSON.stringify({
          messages: [
            { topic: roomChannelName(notification.roomCode), event: "room_update", payload, private: false },
          ],
        }),
        signal: AbortSignal.timeout(2000),
      });
    }
    return true;
  } catch {
    return false;
  }
}

export function chatChannelName(roomCode: string): string {
  return `chat:${roomCode.toUpperCase()}`;
}

/**
 * Announces a new chat message on the room's chat channel.
 *
 * The payload is intentionally tiny: the message id (and the sender name so a client
 * can render a notification without a round trip). The body itself is never sent over
 * Realtime — clients fetch the row from `room_messages` (RLS-restricted) instead, which
 * keeps broadcast usage minimal on the Supabase Free plan.
 */
export async function notifyChat(notification: {
  roomCode: string;
  messageId: number;
  senderName?: string;
}): Promise<boolean> {
  const supabase = realtimeClient();
  if (!supabase) return false;

  try {
    const channel = supabase.channel(chatChannelName(notification.roomCode), {
      config: { broadcast: { self: false } },
    });
    const payload = { id: notification.messageId, from: notification.senderName ?? null };
    const sendable = channel as unknown as {
      httpSend?: (event: string, payload: unknown) => Promise<unknown>;
    };
    if (typeof sendable.httpSend === "function") {
      await Promise.race([
        sendable.httpSend("room_chat", payload),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
    } else {
      const key = process.env.SUPABASE_SECRET_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
      await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/realtime/v1/api/broadcast`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: key,
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          messages: [
            { topic: chatChannelName(notification.roomCode), event: "room_chat", payload, private: false },
          ],
        }),
        signal: AbortSignal.timeout(2000),
      });
    }
    return true;
  } catch {
    return false;
  }
}
