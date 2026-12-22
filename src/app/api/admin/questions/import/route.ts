/**
 * POST /api/admin/questions/import — JSON import.
 *
 * Body: { questions: ImportQuestion[], dryRun?: boolean }
 *   - dryRun: true  → nothing is written; you get the full would-be report.
 *   - dryRun: false → inserts the clean rows, skips exact duplicates, reports similar.
 *
 * The format is the same JSON that /api/admin/questions/export produces, so a backup
 * can be edited and re-imported. Unknown category slugs are reported, never invented.
 */
import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/server/adminAuth";
import { importQuestions, type ImportQuestion } from "@/lib/server/adminRepo";
import { handleRouteError, jsonError, jsonOk, readJson } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BATCH = 500;

export async function POST(request: Request): Promise<NextResponse> {
  try {
    return await withAdmin(request, async () => {
      const body = await readJson(request);
      const list = body.questions;
      if (!Array.isArray(list)) {
        return jsonError("invalid_input", 422, "أرسل مصفوفة questions.");
      }
      if (list.length === 0) return jsonError("invalid_input", 422, "المصفوفة فارغة.");
      if (list.length > MAX_BATCH) {
        return jsonError("invalid_input", 422, `الحد الأقصى ${MAX_BATCH} سؤالاً في الدفعة الواحدة.`);
      }
      const dryRun = body.dryRun !== false; // safe default: preview first
      const report = await importQuestions(list as ImportQuestion[], { dryRun });
      return jsonOk({ report });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
