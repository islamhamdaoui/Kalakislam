/**
 * Admin authentication.
 *
 * There is no hardcoded password and no separate credential store. An admin is a
 * Supabase Auth user whose uuid appears (active) in public.admin_users:
 *
 *   1. The admin signs in on the client with supabase.auth.signInWithPassword().
 *   2. Every admin API call carries `Authorization: Bearer <access_token>`.
 *   3. This module verifies that token with Supabase Auth (`/auth/v1/user`) and then
 *      looks up the uuid in public.admin_users.
 *
 * Verification requires NEXT_PUBLIC_SUPABASE_URL and a Supabase key
 * (NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY is enough - /auth/v1/user just needs an apikey).
 * In local mode without Supabase Auth, ADMIN_DEV_BYPASS=1 allows the local admin to
 * work for development; it is ignored when NODE_ENV=production unless explicitly
 * forced, and it never grants access to a deployed instance by accident.
 */
import "server-only";
import { NextResponse } from "next/server";
import { jsonError } from "@/lib/server/http";
import { one } from "@/lib/server/db";
import { ADMIN_COOKIE, readCookie, readLocalSession } from "@/lib/server/adminSession";

export interface AdminIdentity {
  userId: string;
  email: string;
  role: "admin" | "owner";
}

export class AdminAuthError extends Error {
  constructor(public status: number, public code: "unauthorized" | "forbidden") {
    super(code);
  }
}

interface SupabaseUser {
  id: string;
  email?: string;
}

/** Calls Supabase Auth to resolve an access token into a user, or null if invalid. */
async function fetchSupabaseUser(accessToken: string): Promise<SupabaseUser | null> {
  const baseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const apiKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.SUPABASE_SERVICE_KEY ?? "";
  if (!baseUrl || !apiKey) return null;

  try {
    const response = await fetch(`${baseUrl.replace(/\/$/, "")}/auth/v1/user`, {
      headers: {
        apikey: apiKey,
        Authorization: `Bearer ${accessToken}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as SupabaseUser;
    if (!body?.id) return null;
    return body;
  } catch (error) {
    console.error("[admin-auth] Supabase Auth unreachable:", (error as Error).message);
    return null;
  }
}

/** Resolves the caller into an active admin, or throws AdminAuthError. */
export async function requireAdmin(request: Request): Promise<AdminIdentity> {
  // Path 2: a valid signed local session cookie (only when ADMIN_LOCAL_PASSWORD is set).
  const local = readLocalSession(readCookie(request, ADMIN_COOKIE));
  if (local) {
    return { userId: local.sub, email: local.email, role: local.role };
  }

  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const accessToken = match?.[1]?.trim();

  if (!accessToken) throw new AdminAuthError(401, "unauthorized");

  const user = await fetchSupabaseUser(accessToken);
  if (!user) throw new AdminAuthError(401, "unauthorized");

  const row = await one<{ role: "admin" | "owner"; is_active: boolean }>(
    "select role, is_active from public.admin_users where user_id = $1",
    [user.id],
  );
  if (!row || !row.is_active) throw new AdminAuthError(403, "forbidden");

  // Best-effort login stamp; never block the request on it.
  void one("update public.admin_users set last_login_at = now() where user_id = $1", [user.id]).catch(
    () => undefined,
  );

  return { userId: user.id, email: user.email ?? "", role: row.role };
}

/** Runs an admin handler, turning AdminAuthError into the right JSON response. */
export async function withAdmin(
  request: Request,
  handler: (admin: AdminIdentity) => Promise<NextResponse>,
): Promise<NextResponse> {
  try {
    const admin = await requireAdmin(request);
    return await handler(admin);
  } catch (error) {
    if (error instanceof AdminAuthError) {
      if (error.code === "forbidden") {
        return NextResponse.json(
          { ok: false, error: "forbidden", message: "حسابك غير مصرح له بلوحة الإدارة." },
          { status: 403 },
        );
      }
      return NextResponse.json(
        { ok: false, error: "unauthorized", message: "يجب تسجيل الدخول أولاً." },
        { status: 401 },
      );
    }
    throw error;
  }
}

/** Whether the admin emails list should be seeded from an env var (setup helper). */
export function adminEmailHint(): string | null {
  return process.env.ADMIN_EMAIL ?? null;
}

export { jsonError };
