/**
 * PATCH  /api/admin/categories/[id] — edit / enable / disable a category.
 * DELETE /api/admin/categories/[id] — delete only when unused (otherwise deactivate).
 */
import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/server/adminAuth";
import { deleteCategory, updateCategory } from "@/lib/server/adminRepo";
import { validateCategoryDraft } from "@/lib/adminValidation";
import { handleRouteError, jsonError, jsonOk, readJson } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    return await withAdmin(request, async () => {
      const { id } = await context.params;
      const body = await readJson(request);

      // Partial update: validate only the fields that were provided.
      const patch: Record<string, unknown> = {};
      const parsedFull = validateCategoryDraft({
        slug: body.slug ?? "placeholder",
        nameAr: body.nameAr ?? "placeholder",
        nameEn: body.nameEn ?? "placeholder",
        description: body.description,
        icon: body.icon,
        parentCategoryId: body.parentCategoryId,
        isActive: body.isActive,
        sortOrder: body.sortOrder,
      });
      if (!parsedFull.ok) return jsonError("invalid_input", 422, parsedFull.issues);
      const draft = parsedFull.draft!;
      if (body.slug !== undefined) patch.slug = draft.slug;
      if (body.nameAr !== undefined) patch.nameAr = draft.nameAr;
      if (body.nameEn !== undefined) patch.nameEn = draft.nameEn;
      if (body.description !== undefined) patch.description = draft.description;
      if (body.icon !== undefined) patch.icon = draft.icon;
      if (body.parentCategoryId !== undefined) patch.parentCategoryId = body.parentCategoryId || null;
      if (body.isActive !== undefined) patch.isActive = Boolean(body.isActive);
      if (body.sortOrder !== undefined) patch.sortOrder = draft.sortOrder;

      try {
        const category = await updateCategory(id, patch);
        if (!category) return jsonError("not_found", 404, "التصنيف غير موجود.");
        return jsonOk({ category });
      } catch (error) {
        const message = (error as Error).message;
        if (/categories_slug_key/.test(message)) {
          return jsonError("duplicate_slug", 409, "هذا المعرّف مستخدم بالفعل.");
        }
        if (/categories_name_en_unique/.test(message)) {
          return jsonError("duplicate_name", 409, "هذا الاسم الإنكليزي مستخدم بالفعل.");
        }
        if (/categories_not_self_parent|parent_category_id/.test(message)) {
          return jsonError("invalid_parent", 422, "التصنيف الأب غير صالح.");
        }
        throw error;
      }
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
      const result = await deleteCategory(id);
      if (!result.deleted) {
        return jsonError(
          "category_in_use",
          409,
          "لا يمكن حذف تصنيف يحتوي أسئلة أو تصنيفات فرعية. يمكنك تعطيله بدلاً من ذلك.",
        );
      }
      return jsonOk({ deleted: true });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
