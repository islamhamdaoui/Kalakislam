/**
 * GET/POST /api/cron/keepalive — the scheduled activity ping.
 *
 * WHAT THIS IS
 * A Supabase Free project is paused after 7 days without activity. This endpoint is
 * meant to be called by an EXTERNAL scheduler (Vercel Cron, GitHub Actions, cron-job.org)
 * every 3 days, but ONLY when there has been no real user activity for the last 3 days.
 *
 * WHAT IT DOES
 *   1. Checks the last real activity (rooms / players / events) and the last recorded ping.
 *   2. If real users have been active recently, it does nothing and says so.
 *   3. Otherwise it calls public.keepalive_ping(), which inserts one row into
 *      keepalive_runs. That single lightweight query is the activity.
 *   4. It never modifies game data and never touches categories/questions/rooms.
 *
 * WHAT IT DOES NOT DO
 *   - It does NOT fake traffic or spin up rooms. One row, once every 3 days.
 *   - It does NOT guarantee the project stays awake. An in-database cron cannot wake a
 *     paused project (the database is off). Only a request that reaches the Data API /
 *     the Postgres endpoint counts, so the scheduler must be external. See docs/DEPLOY.md.
 */
import { NextResponse } from "next/server";
import { callFunction, one } from "@/lib/server/db";
import { jsonError } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const IDLE_DAYS = 3;

interface PingResult {
  ok: boolean;
  id?: number;
  at?: string;
}

async function run(source: string): Promise<NextResponse> {
  try {
    // 1. Has a real user been active in the last 3 days?
    const activity = await one<{ last_activity: string | null }>(
      `select greatest(
         (select max(created_at) from public.rooms),
         (select max(last_seen_at) from public.room_players),
         (select max(created_at) from public.room_events)
       )::text as last_activity`,
    );
    const lastPing = await one<{ last_ping: string | null }>(
      `select max(checked_at)::text as last_ping from public.keepalive_runs`,
    );

    const now = Date.now();
    const lastActivityMs = activity?.last_activity ? new Date(activity.last_activity).getTime() : 0;
    const daysSinceActivity = lastActivityMs ? (now - lastActivityMs) / 86_400_000 : Infinity;
    const lastPingMs = lastPing?.last_ping ? new Date(lastPing.last_ping).getTime() : 0;
    const daysSincePing = lastPingMs ? (now - lastPingMs) / 86_400_000 : Infinity;

    if (daysSinceActivity < IDLE_DAYS) {
      return NextResponse.json({
        ok: true,
        action: "skipped",
        reason: "recent_user_activity",
        daysSinceActivity: Math.round(daysSinceActivity * 10) / 10,
        daysSincePing: Number.isFinite(daysSincePing) ? Math.round(daysSincePing * 10) / 10 : null,
      });
    }
    if (daysSincePing < IDLE_DAYS) {
      return NextResponse.json({
        ok: true,
        action: "skipped",
        reason: "already_pinged_recently",
        daysSinceActivity: Number.isFinite(daysSinceActivity) ? Math.round(daysSinceActivity * 10) / 10 : null,
        daysSincePing: Math.round(daysSincePing * 10) / 10,
      });
    }

    // 2. One lightweight write: the ping itself.
    const ping = await callFunction<PingResult>("public.keepalive_ping", [source]);
    return NextResponse.json({
      ok: true,
      action: "pinged",
      ping,
      daysSinceActivity: Number.isFinite(daysSinceActivity) ? Math.round(daysSinceActivity * 10) / 10 : null,
    });
  } catch (error) {
    console.error("[keepalive] failed:", (error as Error).message);
    return jsonError("service_unavailable", 503);
  }
}

/** Constant-time-ish secret check so a scheduler's token is not guessed or leaked. */
function authorize(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return true; // no secret configured: endpoint is safe to call (it only pings)
  const header = request.headers.get("authorization") ?? "";
  const provided = header.replace(/^Bearer\s+/i, "").trim();
  const url = new URL(request.url);
  const param = url.searchParams.get("secret") ?? "";
  const candidate = provided || param;
  if (!candidate || candidate.length !== secret.length) return false;
  let diff = 0;
  for (let i = 0; i < secret.length; i += 1) diff |= candidate.charCodeAt(i) ^ secret.charCodeAt(i);
  return diff === 0;
}

export async function GET(request: Request): Promise<NextResponse> {
  if (!authorize(request)) return jsonError("unauthorized", 401);
  return run("cron-get");
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!authorize(request)) return jsonError("unauthorized", 401);
  return run("cron-post");
}
