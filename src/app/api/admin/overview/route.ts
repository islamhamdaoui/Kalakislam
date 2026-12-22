/**
 * GET /api/admin/overview — dashboard counters.
 */
import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/server/adminAuth";
import { getOverview } from "@/lib/server/adminRepo";
import { handleRouteError, jsonOk } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  try {
    return await withAdmin(request, async () => jsonOk({ overview: await getOverview() }));
  } catch (error) {
    return handleRouteError(error);
  }
}
