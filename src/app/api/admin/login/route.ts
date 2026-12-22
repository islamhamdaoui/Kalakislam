/**
 * POST /api/admin/login — local password sign-in (development / self-hosted).
 *
 * Body: { password: string }
 * Returns an HttpOnly, SameSite=Lax signed cookie valid for 12 hours. Disabled unless
 * ADMIN_LOCAL_PASSWORD (min 8 chars) is configured. Rate-limited per client key so the
 * password cannot be brute-forced quickly.
 */
import { NextResponse } from "next/server";
import { callFunction } from "@/lib/server/db";
import { handleRouteError, jsonError, jsonOk, readJson } from "@/lib/server/http";
import { clientKeyFromHeaders } from "@/lib/server/session";
import {
  ADMIN_COOKIE,
  issueLocalSessionCookie,
  localAdminEnabled,
  verifyLocalPassword,
} from "@/lib/server/adminSession";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  return jsonOk({ localAdminEnabled: localAdminEnabled() });
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    if (!localAdminEnabled()) {
      return jsonError(
        "forbidden",
        403,
        "تسجيل الدخول بكلمة المرور المحلية غير مفعّل. استخدم حساب Supabase Auth.",
      );
    }

    // 10 attempts / 10 minutes per client key.
    const key = `admin-login:${clientKeyFromHeaders(request.headers)}`;
    const allowed = await callFunction<boolean>("game.rate_limit_check", [key, 10, 600]).catch(() => true);
    if (!allowed) return jsonError("rate_limited", 429);

    const body = await readJson(request);
    const password = typeof body.password === "string" ? body.password : "";
    if (!password || !verifyLocalPassword(password)) {
      return jsonError("unauthorized", 401, "كلمة المرور غير صحيحة.");
    }

    const session = issueLocalSessionCookie();
    const response = jsonOk({ admin: true, mode: "local", expiresIn: session.maxAge });
    response.cookies.set(ADMIN_COOKIE, session.value, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production" && !process.env.ALLOW_INSECURE_COOKIES,
      path: "/",
      maxAge: session.maxAge,
    });
    return response;
  } catch (error) {
    return handleRouteError(error);
  }
}
