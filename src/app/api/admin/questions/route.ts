/**
 * GET  /api/admin/questions — search + filter + paginate the question bank.
 * POST /api/admin/questions — create a question with its accepted-answer aliases.
 */
import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/server/adminAuth";
import { compareDraftToExisting, validateQuestionDraft } from "@/lib/adminValidation";
import { createQuestion, findDuplicateCandidates, listQuestions } from "@/lib/server/adminRepo";
import { handleRouteError, jsonError, jsonOk, readJson } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  try {
    return await withAdmin(request, async () => {
      const url = new URL(request.url);
      const page = Number(url.searchParams.get("page") ?? "1") || 1;
      const pageSize = Number(url.searchParams.get("pageSize") ?? "20") || 20;
      const search = url.searchParams.get("search") ?? undefined;
      const categoryId = url.searchParams.get("categoryId") ?? undefined;
      const difficulty = url.searchParams.get("difficulty") ?? undefined;
      const activeParam = url.searchParams.get("isActive");

      const result = await listQuestions({
        search: search?.trim() || undefined,
        categoryId: categoryId || undefined,
        difficulty: difficulty || undefined,
        isActive: activeParam === "true" ? true : activeParam === "false" ? false : undefined,
        page,
        pageSize,
      });

      return jsonOk(result);
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    return await withAdmin(request, async () => {
      const body = await readJson(request);
      const parsed = validateQuestionDraft(body);
      if (!parsed.ok || !parsed.draft) return jsonError("invalid_input", 422, parsed.issues);

      const force = Boolean(body.force);
      const candidates = await findDuplicateCandidates(
        parsed.draft.questionTextAr,
        parsed.draft.categoryId,
      );
      const comparison = compareDraftToExisting(
        {
          questionTextAr: parsed.draft.questionTextAr,
          correctAnswer: parsed.draft.correctAnswer,
          categoryId: parsed.draft.categoryId,
        },
        candidates,
      );

      if (!force && (comparison.exactQuestion || comparison.nearDuplicate || comparison.exactAnswer)) {
        return NextResponse.json(
          {
            ok: false,
            error: "possible_duplicate",
            message: "يوجد سؤال مشابه أو مطابق في قاعدة البيانات. راجع الاقتراحات ثم أعد المحاولة مع force.",
            duplicates: comparison.matches,
          },
          { status: 409 },
        );
      }

      try {
        const question = await createQuestion(parsed.draft);
        return jsonOk({ question });
      } catch (error) {
        const message = (error as Error).message;
        if (/questions_category_id_fkey|questions_subcategory_id_fkey/.test(message)) {
          return jsonError("invalid_category", 422, "التصنيف المحدد غير موجود.");
        }
        if (/questions_subcat_differs/.test(message)) {
          return jsonError("invalid_input", 422, "التصنيف الفرعي يجب أن يختلف عن الرئيسي.");
        }
        throw error;
      }
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
