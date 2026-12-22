/**
 * GET /api/categories — active categories with question counts, plus the top-level
 * tree. Public: the landing page and the host's settings screen read this.
 */
import { NextResponse } from "next/server";
import { jsonOk, handleRouteError } from "@/lib/server/http";
import { query } from "@/lib/server/db";
import type { CategoryDto } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Row {
  id: string;
  slug: string;
  name_ar: string;
  name_en: string;
  description: string | null;
  icon: string | null;
  parent_category_id: string | null;
  sort_order: number;
  question_count: number;
}

export interface CategoryTree extends CategoryDto {
  children: CategoryDto[];
}

export async function GET(): Promise<NextResponse> {
  try {
    const rows = await query<Row>(
      `select c.id, c.slug, c.name_ar, c.name_en, c.description, c.icon,
              c.parent_category_id, c.sort_order,
              (select count(*)::int from public.questions q
                where q.is_active
                  and (q.category_id = c.id
                       or q.category_id in (select id from public.categories where parent_category_id = c.id))
              ) as question_count
         from public.categories c
        where c.is_active
        order by c.parent_category_id nulls first, c.sort_order, c.name_ar`,
    );

    const all: CategoryDto[] = rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      name_ar: row.name_ar,
      name_en: row.name_en,
      description: row.description,
      icon: row.icon,
      parent_category_id: row.parent_category_id,
      sort_order: row.sort_order,
      question_count: row.question_count,
    }));

    const mains = all.filter((c) => c.parent_category_id === null);
    const tree: CategoryTree[] = mains.map((main) => ({
      ...main,
      children: all.filter((c) => c.parent_category_id === main.id),
    }));

    return jsonOk({ categories: tree });
  } catch (error) {
    return handleRouteError(error);
  }
}
