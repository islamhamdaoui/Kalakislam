/**
 * GET  /api/admin/categories — the full tree with question counts (incl. inactive).
 * POST /api/admin/categories — create a category or subcategory.
 */
import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/server/adminAuth";
import { createCategory, listCategoriesWithCounts } from "@/lib/server/adminRepo";
import { validateCategoryDraft } from "@/lib/adminValidation";
import { handleRouteError, jsonError, jsonOk, readJson } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  try {
    return await withAdmin(request, async () =>
      jsonOk({ categories: await listCategoriesWithCounts() }),
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    return await withAdmin(request, async () => {
      const body = await readJson(request);
      const parsed = validateCategoryDraft(body);
      if (!parsed.ok || !parsed.draft) {
        return jsonError("invalid_input", 422, parsed.issues);
      }
      try {
        const category = await createCategory(parsed.draft);
        return jsonOk({ category });
      } catch (error) {
        const message = (error as Error).message;
        if (/categories_slug_key/.test(message)) {
          return jsonError("duplicate_slug", 409, "هذا المعرّف مستخدم بالفعل.");
        }
        if (/categories_name_en_unique/.test(message)) {
          return jsonError("duplicate_name", 409, "هذا الاسم الإنكليزي مستخدم بالفعل.");
        }
        throw error;
      }
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
