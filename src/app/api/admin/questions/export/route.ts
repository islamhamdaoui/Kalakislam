/**
 * GET /api/admin/questions/export — the whole question bank (or one category) as JSON.
 *
 * Output shape is the import format: an array of
 *   { question_text_ar, correct_answer, category_slug, subcategory_slug, difficulty,
 *     explanation, source_reference, is_active, aliases }
 * so it can be used as a backup and re-imported directly.
 */
import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/server/adminAuth";
import { exportQuestions } from "@/lib/server/adminRepo";
import { handleRouteError } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  try {
    return await withAdmin(request, async () => {
      const url = new URL(request.url);
      const categoryId = url.searchParams.get("categoryId") ?? undefined;
      const questions = await exportQuestions(categoryId || undefined);
      const filename = `questions-${new Date().toISOString().slice(0, 10)}.json`;
      return new NextResponse(JSON.stringify({ exportedAt: new Date().toISOString(), questions }, null, 2), {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "content-disposition": `attachment; filename="${filename}"`,
        },
      });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
