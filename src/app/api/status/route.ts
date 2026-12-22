/**
 * GET /api/status — is the backend reachable, and is it awake?
 *
 * The UI calls this on boot and when a request fails, so a sleeping/paused Supabase
 * project produces an honest "service sleeping" screen with a retry button instead of
 * a broken interface.
 *
 * Statuses:
 *   ok       — database answered
 *   sleeping — the project looks paused (HTTP 540 from Supabase, or unreachable host)
 *   error    — something else went wrong
 */
import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Status = "ok" | "sleeping" | "error";

export async function GET(): Promise<NextResponse> {
  const startedAt = Date.now();
  try {
    const rows = await query<{ ok: number }>("select 1 as ok");
    return NextResponse.json({
      ok: true,
      status: "ok" satisfies Status,
      database: rows[0]?.ok === 1,
      latencyMs: Date.now() - startedAt,
      realtimeConfigured: Boolean(
        process.env.NEXT_PUBLIC_SUPABASE_URL &&
          process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY &&
          !/127\.0\.0\.1|localhost/.test(process.env.NEXT_PUBLIC_SUPABASE_URL),
      ),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const sleeping =
      /540|paused|ENOTFOUND|getaddrinfo|ECONNREFUSED|timeout|ETIMEDOUT|Connection terminated/i.test(message);

    return NextResponse.json(
      {
        ok: false,
        status: (sleeping ? "sleeping" : "error") satisfies Status,
        message: sleeping
          ? "قاعدة البيانات غير مستجيبة. قد يكون المشروع في وضع السكون."
          : "تعذّر الاتصال بالخادم.",
        latencyMs: Date.now() - startedAt,
      },
      { status: 503 },
    );
  }
}
