/**
 * GET /api/admin/session — who am I?
 *
 * Returns 200 with { admin: { email, role, mode } } when the caller is an admin, and
 * 401/403 otherwise. The admin UI calls this on load to decide whether to show the
 * login form.
 */
import { NextResponse } from "next/server";
import { AdminAuthError, requireAdmin } from "@/lib/server/adminAuth";
import { localAdminEnabled } from "@/lib/server/adminSession";
import { handleRouteError, jsonOk } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  try {
    const admin = await requireAdmin(request);
    return jsonOk({
      admin: {
        email: admin.email,
        role: admin.role,
        mode: admin.userId === "local-admin" ? "local" : "supabase",
      },
      localAdminEnabled: localAdminEnabled(),
    });
  } catch (error) {
    if (error instanceof AdminAuthError) {
      return NextResponse.json(
        { ok: false, error: error.code, message: "يجب تسجيل الدخول للوصول إلى لوحة الإدارة.", localAdminEnabled: localAdminEnabled() },
        { status: error.status },
      );
    }
    return handleRouteError(error);
  }
}
