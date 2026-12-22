"use client";

/**
 * One browser Supabase client for the whole app.
 *
 * A single client means a single Realtime WebSocket per tab (Supabase Free counts
 * concurrent connections), shared by the room channel and the chat channel.
 *
 * Returns null when the project is not configured with a real https URL — a localhost
 * URL points at the sandbox Postgres, which has no Data API or Realtime at all; in that
 * case the app runs on the REST-polling fallback and logs no WebSocket errors.
 *
 * The player session is attached as a header on every Data API request. RLS on
 * `room_messages` resolves the caller from exactly that header, so a direct read can
 * only ever return rows from the caller's own room.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getSessionToken } from "@/lib/client/api";

let browserClient: SupabaseClient | null | undefined;

export function getBrowserClient(): SupabaseClient | null {
  if (browserClient !== undefined) return browserClient;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key || !/^https:\/\//.test(url) || /127\.0\.0\.1|localhost/.test(url)) {
    browserClient = null;
    return browserClient;
  }

  browserClient = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { params: { eventsPerSecond: 5 } },
    global: {
      headers: { "x-player-session": getSessionToken() },
    },
  });
  return browserClient;
}
