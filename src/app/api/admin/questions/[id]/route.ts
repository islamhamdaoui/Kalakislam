/**
 * GET    /api/admin/questions/[id] — one question with aliases.
 * PATCH  /api/admin/questions/[id] — edit text/answer/difficulty/aliases/active.
 * DELETE /api/admin/questions/[id] — delete if never played, otherwise deactivate.
 */
import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/server/adminAuth";
import { validateQuestionDraft } from "@/lib/adminValidation";
import {
  deleteQuestion,
  getQuestion,
  setQuestionActive,
  updateQuestion,
} from "@/lib/server/adminRepo";
import { handleRouteError, jsonError, jsonOk, readJson } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    return await withAdmin(request, async () => {
      const { id } = await context.params;
      const question = await getQuestion(id);
      if (!question) return jsonError("not_found", 404, "السؤال غير موجود.");
      return jsonOk({ question });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    return await withAdmin(request, async () => {
      const { id } = await context.params;
      const existing = await getQuestion(id);
      if (!existing) return jsonError("not_found", 404, "السؤال غير موجود.");

      const body = await readJson(request);
      if (body.isActive !== undefined && Object.keys(body).length === 1) {
        const updated = await setQuestionActive(id, Boolean(body.isActive));
        return jsonOk({ question: updated });
      }

      const merged = {
        categoryId: body.categoryId ?? existing.category_id,
        subcategoryId: body.subcategoryId !== undefined ? body.subcategoryId : existing.subcategory_id,
        questionTextAr: body.questionTextAr ?? existing.question_text_ar,
        correctAnswer: body.correctAnswer ?? existing.correct_answer,
        explanation: body.explanation !== undefined ? body.explanation : existing.explanation,
        difficulty: body.difficulty ?? existing.difficulty,
        sourceReference:
          body.sourceReference !== undefined ? body.sourceReference : existing.source_reference,
        isActive: body.isActive !== undefined ? Boolean(body.isActive) : existing.is_active,
        aliases:
          body.aliases !== undefined
            ? body.aliases
            : existing.aliases.map((alias) => alias.accepted_answer),
      };

      const parsed = validateQuestionDraft(merged);
      if (!parsed.ok || !parsed.draft) return jsonError("invalid_input", 422, parsed.issues);

      const updated = await updateQuestion(id, parsed.draft);
      return jsonOk({ question: updated });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    return await withAdmin(request, async () => {
      const { id } = await context.params;
      const existing = await getQuestion(id);
      if (!existing) return jsonError("not_found", 404, "السؤال غير موجود.");
      const result = await deleteQuestion(id);
      if (!result.deleted) {
        return jsonOk({
          deleted: false,
          deactivated: true,
          reason: result.reason,
          message: "سبق استخدام هذا السؤال في جولة، لذا تم تعطيله بدلاً من حذفه للحفاظ على السجل.",
        });
      }
      return jsonOk({ deleted: true });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
