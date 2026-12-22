/**
 * POST /api/admin/logout — clears the local admin cookie.
 */
import { NextResponse } from "next/server";
import { jsonOk } from "@/lib/server/http";
import { ADMIN_COOKIE } from "@/lib/server/adminSession";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(): Promise<NextResponse> {
  const response = jsonOk({ loggedOut: true });
  response.cookies.set(ADMIN_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
  return response;
}
