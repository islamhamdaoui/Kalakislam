/**
 * POST /api/admin/questions/duplicates — "preview before activating".
 *
 * Takes a draft (or a whole import array) and reports exact duplicates, near
 * duplicates and similar answers WITHOUT writing anything. The admin UI calls this
 * before saving, and the import screen calls it with dryRun before committing.
 */
import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/server/adminAuth";
import { compareDraftToExisting, validateQuestionDraft } from "@/lib/adminValidation";
import { findDuplicateCandidates } from "@/lib/server/adminRepo";
import { handleRouteError, jsonError, jsonOk, readJson } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  try {
    return await withAdmin(request, async () => {
      const body = await readJson(request);
      const parsed = validateQuestionDraft(body);
      if (!parsed.ok || !parsed.draft) return jsonError("invalid_input", 422, parsed.issues);

      const excludeId = typeof body.excludeId === "string" ? body.excludeId : undefined;
      const candidates = await findDuplicateCandidates(
        parsed.draft.questionTextAr,
        parsed.draft.categoryId,
        excludeId,
      );
      const comparison = compareDraftToExisting(
        {
          questionTextAr: parsed.draft.questionTextAr,
          correctAnswer: parsed.draft.correctAnswer,
          categoryId: parsed.draft.categoryId,
        },
        candidates,
      );

      return jsonOk({
        safe: !(comparison.exactQuestion || comparison.nearDuplicate || comparison.exactAnswer),
        report: comparison,
        checked: candidates.length,
      });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
