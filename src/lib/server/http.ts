/**
 * Small helpers shared by every route handler: JSON responses, error mapping, and
 * turning a Postgres error into a safe API error.
 */
import "server-only";
import { NextResponse } from "next/server";
import { mapDatabaseError, ERROR_MESSAGES, type ApiErrorCode } from "@/lib/validation";

export function jsonOk<T>(data: T, init?: ResponseInit): NextResponse {
  return NextResponse.json({ ok: true, data }, { status: 200, ...init });
}

export function jsonError(code: ApiErrorCode, status = 400, details?: unknown): NextResponse {
  return NextResponse.json(
    { ok: false, error: code, message: ERROR_MESSAGES[code], details },
    { status },
  );
}

const STATUS_BY_CODE: Partial<Record<ApiErrorCode, number>> = {
  unauthorized: 401,
  not_host: 403,
  not_challenger: 403,
  kicked: 403,
  room_not_found: 404,
  room_expired: 410,
  room_full: 409,
  name_taken: 409,
  game_in_progress: 409,
  round_in_progress: 409,
  already_answered: 409,
  already_voted: 409,
  own_answer: 403,
  phase_ended: 409,
  rate_limited: 429,
  service_unavailable: 503,
};

/** Converts a thrown database/engine error into the right HTTP response. */
export function handleRouteError(error: unknown): NextResponse {
  const message = error instanceof Error ? error.message : String(error);

  // Connectivity problems: report them as a service problem, not as a game rule.
  if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|timeout|Connection terminated|ECONNRESET|getaddrinfo|fetch failed|540/i.test(message)) {
    console.error("[api] database unreachable:", message);
    return jsonError("service_unavailable", 503);
  }

  const code = mapDatabaseError(message);
  if (code !== "unknown") {
    return jsonError(code, STATUS_BY_CODE[code] ?? 400);
  }

  console.error("[api] unexpected error:", message);
  return jsonError("unknown", 500);
}

/** Parses a JSON body defensively. */
export async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
