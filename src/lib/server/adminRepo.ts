/**
 * Admin data access. Server-only: every function here runs with the owner connection
 * (which bypasses RLS), always *after* requireAdmin() has verified the caller.
 */
import "server-only";
import { query, one, withTransaction } from "@/lib/server/db";
import { escapeLike } from "@/lib/server/db";
import { normalizeAnswer } from "@/lib/normalize";
import {
  compareDraftToExisting,
  type QuestionDraft,
  type CategoryDraft,
  type DuplicateCandidate,
} from "@/lib/adminValidation";

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

export interface AdminOverview {
  categories: { total: number; active: number; main: number };
  questions: { total: number; active: number; byDifficulty: Record<string, number> };
  aliases: number;
  rooms: { total: number; active: number };
  keepalive: { lastRunAt: string | null; totalRuns: number } | null;
  generatedAt: string;
}

export async function getOverview(): Promise<AdminOverview> {
  const [categories, questions, byDifficulty, aliases, rooms, keepalive] = await Promise.all([
    one<{ total: number; active: number; main: number }>(
      `select count(*)::int as total,
              count(*) filter (where is_active)::int as active,
              count(*) filter (where parent_category_id is null)::int as main
       from public.categories`,
    ),
    one<{ total: number; active: number }>(
      `select count(*)::int as total, count(*) filter (where is_active)::int as active from public.questions`,
    ),
    query<{ difficulty: string; count: number }>(
      `select difficulty, count(*)::int as count from public.questions group by difficulty`,
    ),
    one<{ total: number }>(`select count(*)::int as total from public.accepted_answers`),
    one<{ total: number; active: number }>(
      `select count(*)::int as total,
              count(*) filter (where status in ('lobby','playing'))::int as active
       from public.rooms`,
    ),
    one<{ last: string | null; total: number }>(
      `select max(checked_at)::text as last, count(*)::int as total from public.keepalive_runs`,
    ),
  ]);

  const difficultyMap: Record<string, number> = { easy: 0, medium: 0, hard: 0 };
  for (const row of byDifficulty) difficultyMap[row.difficulty] = row.count;

  return {
    categories: categories ?? { total: 0, active: 0, main: 0 },
    questions: {
      total: questions?.total ?? 0,
      active: questions?.active ?? 0,
      byDifficulty: difficultyMap,
    },
    aliases: aliases?.total ?? 0,
    rooms: rooms ?? { total: 0, active: 0 },
    keepalive:
      keepalive && keepalive.total > 0
        ? { lastRunAt: keepalive.last, totalRuns: keepalive.total }
        : null,
    generatedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

export interface AdminCategory {
  id: string;
  slug: string;
  name_ar: string;
  name_en: string;
  description: string | null;
  icon: string | null;
  parent_category_id: string | null;
  is_active: boolean;
  sort_order: number;
  question_count: number;
  children: AdminCategory[];
}

export async function listCategoriesWithCounts(): Promise<AdminCategory[]> {
  const rows = await query<
    Omit<AdminCategory, "children"> & { question_count: number }
  >(
    `select c.id, c.slug, c.name_ar, c.name_en, c.description, c.icon,
            c.parent_category_id, c.is_active, c.sort_order,
            (select count(*)::int from public.questions q where q.category_id = c.id or q.subcategory_id = c.id) as question_count
     from public.categories c
     order by c.parent_category_id nulls first, c.sort_order asc, c.name_ar asc`,
  );
  const byId = new Map<string, AdminCategory>();
  for (const row of rows) byId.set(row.id, { ...row, children: [] });
  const roots: AdminCategory[] = [];
  for (const node of byId.values()) {
    if (node.parent_category_id && byId.has(node.parent_category_id)) {
      byId.get(node.parent_category_id)!.children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

export async function createCategory(draft: CategoryDraft): Promise<AdminCategory> {
  const row = await one<{ id: string }>(
    `insert into public.categories (slug, name_ar, name_en, description, icon, parent_category_id, is_active, sort_order)
     values ($1,$2,$3,$4,$5,$6,$7,$8)
     returning id`,
    [
      draft.slug,
      draft.nameAr,
      draft.nameEn,
      draft.description,
      draft.icon,
      draft.parentCategoryId,
      draft.isActive,
      draft.sortOrder,
    ],
  );
  const all = await listCategoriesWithCounts();
  return flatten(all).find((node) => node.id === row!.id)!;
}

export async function updateCategory(
  id: string,
  patch: Partial<CategoryDraft>,
): Promise<AdminCategory | null> {
  const fields: string[] = [];
  const params: unknown[] = [];
  const map: Array<[keyof CategoryDraft, string]> = [
    ["slug", "slug"],
    ["nameAr", "name_ar"],
    ["nameEn", "name_en"],
    ["description", "description"],
    ["icon", "icon"],
    ["parentCategoryId", "parent_category_id"],
    ["isActive", "is_active"],
    ["sortOrder", "sort_order"],
  ];
  for (const [key, column] of map) {
    if (patch[key] !== undefined) {
      params.push(patch[key]);
      fields.push(`${column} = $${params.length}`);
    }
  }
  if (fields.length === 0) return getCategory(id);
  params.push(id);
  await query(`update public.categories set ${fields.join(", ")} where id = $${params.length}`, params);
  if (patch.isActive === false) {
    // Deactivating a category also deactivates its questions so it stops being drawn.
    await query(`update public.questions set is_active = false where category_id = $1 or subcategory_id = $1`, [
      id,
    ]);
  }
  return getCategory(id);
}

export async function getCategory(id: string): Promise<AdminCategory | null> {
  const all = await listCategoriesWithCounts();
  return flatten(all).find((node) => node.id === id) ?? null;
}

export async function deleteCategory(id: string): Promise<{ deleted: boolean; reason?: string }> {
  const used = await one<{ questions: number; children: number }>(
    `select
       (select count(*)::int from public.questions where category_id = $1 or subcategory_id = $1) as questions,
       (select count(*)::int from public.categories where parent_category_id = $1) as children`,
    [id],
  );
  if ((used?.questions ?? 0) > 0 || (used?.children ?? 0) > 0) {
    return { deleted: false, reason: "category_in_use" };
  }
  await query(`delete from public.categories where id = $1`, [id]);
  return { deleted: true };
}

function flatten(nodes: AdminCategory[]): AdminCategory[] {
  const out: AdminCategory[] = [];
  const walk = (list: AdminCategory[]) => {
    for (const node of list) {
      out.push(node);
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

// ---------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------

export interface AdminQuestion {
  id: string;
  category_id: string;
  category_name_ar: string;
  subcategory_id: string | null;
  subcategory_name_ar: string | null;
  question_text_ar: string;
  correct_answer: string;
  normalized_answer: string;
  explanation: string | null;
  difficulty: string;
  source_reference: string | null;
  is_active: boolean;
  usage_count: number;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
  aliases: Array<{ id: string; accepted_answer: string; normalized: string; language: string; answer_type: string }>;
}

export interface QuestionQuery {
  search?: string;
  categoryId?: string;
  difficulty?: string;
  isActive?: boolean | undefined;
  page?: number;
  pageSize?: number;
}

export async function listQuestions(options: QuestionQuery): Promise<{
  rows: AdminQuestion[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(100, Math.max(5, options.pageSize ?? 20));
  const where: string[] = [];
  const params: unknown[] = [];

  if (options.search) {
    params.push(`%${escapeLike(options.search)}%`);
    where.push(
      `(q.question_text_ar ilike $${params.length} or q.correct_answer ilike $${params.length}
        or exists (select 1 from public.accepted_answers aa
                   where aa.question_id = q.id and aa.accepted_answer ilike $${params.length}))`,
    );
  }
  if (options.categoryId) {
    params.push(options.categoryId);
    where.push(`(q.category_id = $${params.length} or q.subcategory_id = $${params.length})`);
  }
  if (options.difficulty) {
    params.push(options.difficulty);
    where.push(`q.difficulty = $${params.length}`);
  }
  if (options.isActive !== undefined) {
    params.push(options.isActive);
    where.push(`q.is_active = $${params.length}`);
  }
  const whereSql = where.length > 0 ? `where ${where.join(" and ")}` : "";

  const totalRow = await one<{ total: number }>(
    `select count(*)::int as total from public.questions q ${whereSql}`,
    params,
  );

  const rows = await query<AdminQuestion>(
    `select q.id, q.category_id, c.name_ar as category_name_ar,
            q.subcategory_id, sc.name_ar as subcategory_name_ar,
            q.question_text_ar, q.correct_answer, q.normalized_answer, q.explanation,
            q.difficulty, q.source_reference, q.is_active, q.usage_count,
            q.last_used_at::text as last_used_at, q.created_at::text as created_at,
            q.updated_at::text as updated_at,
            coalesce((select jsonb_agg(jsonb_build_object(
                       'id', aa.id, 'accepted_answer', aa.accepted_answer,
                       'normalized', aa.normalized, 'language', aa.language,
                       'answer_type', aa.answer_type) order by aa.accepted_answer)
                      from public.accepted_answers aa where aa.question_id = q.id), '[]'::jsonb) as aliases
       from public.questions q
       join public.categories c on c.id = q.category_id
       left join public.categories sc on sc.id = q.subcategory_id
       ${whereSql}
       order by q.updated_at desc, q.id
       limit ${pageSize} offset ${(page - 1) * pageSize}`,
    params,
  );

  return { rows, total: totalRow?.total ?? 0, page, pageSize };
}

export async function getQuestion(id: string): Promise<AdminQuestion | null> {
  const row = await one<AdminQuestion>(
    `select q.id, q.category_id, c.name_ar as category_name_ar,
            q.subcategory_id, sc.name_ar as subcategory_name_ar,
            q.question_text_ar, q.correct_answer, q.normalized_answer, q.explanation,
            q.difficulty, q.source_reference, q.is_active, q.usage_count,
            q.last_used_at::text as last_used_at, q.created_at::text as created_at,
            q.updated_at::text as updated_at,
            coalesce((select jsonb_agg(jsonb_build_object(
                       'id', aa.id, 'accepted_answer', aa.accepted_answer,
                       'normalized', aa.normalized, 'language', aa.language,
                       'answer_type', aa.answer_type) order by aa.accepted_answer)
                      from public.accepted_answers aa where aa.question_id = q.id), '[]'::jsonb) as aliases
     from public.questions q
     join public.categories c on c.id = q.category_id
     left join public.categories sc on sc.id = q.subcategory_id
     where q.id = $1`,
    [id],
  );
  return row;
}

/** Creates a question + its aliases in one transaction. */
export async function createQuestion(draft: QuestionDraft): Promise<AdminQuestion> {
  const id = await withTransaction(async (client) => {
    const inserted = await client.query<{ id: string }>(
      `insert into public.questions
         (category_id, subcategory_id, question_text_ar, correct_answer, normalized_answer, explanation, difficulty, source_reference, is_active)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       returning id`,
      [
        draft.categoryId,
        draft.subcategoryId ?? null,
        draft.questionTextAr,
        draft.correctAnswer,
        normalizeAnswer(draft.correctAnswer),
        draft.explanation ?? null,
        draft.difficulty,
        draft.sourceReference ?? null,
        draft.isActive ?? true,
      ],
    );
    const questionId = inserted.rows[0]!.id;
    await replaceAliases(client, questionId, draft.aliases ?? []);
    return questionId;
  });
  return (await getQuestion(id))!;
}

export async function updateQuestion(
  id: string,
  draft: Partial<QuestionDraft>,
): Promise<AdminQuestion | null> {
  await withTransaction(async (client) => {
    const fields: string[] = [];
    const params: unknown[] = [];
    const map: Array<[string, string, unknown]> = [
      ["category_id", "category_id", draft.categoryId],
      ["subcategory_id", "subcategory_id", draft.subcategoryId],
      ["question_text_ar", "question_text_ar", draft.questionTextAr],
      ["correct_answer", "correct_answer", draft.correctAnswer],
      ["explanation", "explanation", draft.explanation],
      ["difficulty", "difficulty", draft.difficulty],
      ["source_reference", "source_reference", draft.sourceReference],
      ["is_active", "is_active", draft.isActive],
      ["normalized_answer", "normalized_answer", draft.correctAnswer ? normalizeAnswer(draft.correctAnswer) : undefined],
    ];
    for (const [column, , value] of map) {
      if (value !== undefined) {
        params.push(value);
        fields.push(`${column} = $${params.length}`);
      }
    }
    if (fields.length > 0) {
      params.push(id);
      await client.query(
        `update public.questions set ${fields.join(", ")}, updated_at = now() where id = $${params.length}`,
        params,
      );
    }
    if (draft.aliases !== undefined) {
      await replaceAliases(client, id, draft.aliases);
    }
  });
  return getQuestion(id);
}

async function replaceAliases(
  client: { query: (text: string, params?: unknown[]) => Promise<unknown> },
  questionId: string,
  aliases: string[],
): Promise<void> {
  await client.query(`delete from public.accepted_answers where question_id = $1`, [questionId]);
  for (const alias of aliases) {
    await client.query(
      `insert into public.accepted_answers (question_id, accepted_answer, normalized, language, answer_type)
       values ($1,$2,$3,$4,'alias')
       on conflict (question_id, normalized) do nothing`,
      [questionId, alias, normalizeAnswer(alias), guessLanguage(alias)],
    );
  }
}

export function guessLanguage(value: string): "ar" | "en" | "fr" | "other" {
  if (/[\u0600-\u06FF]/.test(value)) return "ar";
  if (/^[a-z\s'-]+$/i.test(value)) return "en";
  if (/[àâäéèêëîïôöùûüç]/i.test(value)) return "fr";
  return "other";
}

export async function deleteQuestion(id: string): Promise<{ deleted: boolean; reason?: string }> {
  const used = await one<{ rounds: number }>(
    `select count(*)::int as rounds from public.rounds where question_id = $1`,
    [id],
  );
  if ((used?.rounds ?? 0) > 0) {
    // A question that has been played is referenced by history; deactivate instead.
    await query(`update public.questions set is_active = false where id = $1`, [id]);
    return { deleted: false, reason: "question_played_deactivated" };
  }
  await query(`delete from public.questions where id = $1`, [id]);
  return { deleted: true };
}

export async function setQuestionActive(id: string, isActive: boolean): Promise<AdminQuestion | null> {
  await query(`update public.questions set is_active = $2, updated_at = now() where id = $1`, [id, isActive]);
  return getQuestion(id);
}

/** Candidates for duplicate detection: same category or a text prefilter. */
export async function findDuplicateCandidates(
  questionTextAr: string,
  categoryId: string | undefined,
  excludeId?: string,
): Promise<Array<DuplicateCandidate & { categoryId: string | null }>> {
  const tokens = questionTextAr
    .split(/\s+/)
    .filter((token) => token.length > 2)
    .slice(0, 4);
  const params: unknown[] = [];
  const clauses: string[] = [];
  if (categoryId) {
    params.push(categoryId);
    clauses.push(`q.category_id = $${params.length}`);
  }
  for (const token of tokens) {
    params.push(`%${escapeLike(token)}%`);
    clauses.push(`q.question_text_ar ilike $${params.length}`);
  }
  if (excludeId) {
    params.push(excludeId);
    clauses.push(`q.id <> $${params.length}`);
  }
  const where = clauses.length > 0 ? clauses.join(" or ") : "true";
  const rows = await query<DuplicateCandidate & { categoryId: string | null }>(
    `select q.id, q.question_text_ar as "questionTextAr", q.correct_answer as "correctAnswer",
            c.name_ar as "categoryName", q.difficulty, q.is_active as "isActive",
            q.category_id as "categoryId"
     from public.questions q join public.categories c on c.id = q.category_id
     where ${where}
     limit 200`,
    params,
  );
  return rows;
}

// ---------------------------------------------------------------------------
// Import / export
// ---------------------------------------------------------------------------

export interface ImportQuestion {
  question_text_ar: string;
  correct_answer: string;
  category_slug: string;
  subcategory_slug?: string | null;
  difficulty?: string;
  explanation?: string | null;
  source_reference?: string | null;
  is_active?: boolean;
  aliases?: string[];
}

export interface ImportReport {
  received: number;
  inserted: number;
  skippedExact: number;
  skippedSimilar: number;
  errors: Array<{ index: number; message: string }>;
  similar: Array<{ index: number; question_text_ar: string; match: string; score: number }>;
  dryRun: boolean;
}

export async function exportQuestions(categoryId?: string): Promise<ImportQuestion[]> {
  const params: unknown[] = [];
  const where = categoryId ? `where q.category_id = $1` : "";
  if (categoryId) params.push(categoryId);
  const rows = await query<ImportQuestion>(
    `select q.question_text_ar, q.correct_answer, c.slug as category_slug,
            sc.slug as subcategory_slug, q.difficulty, q.explanation, q.source_reference,
            q.is_active,
            coalesce((select jsonb_agg(aa.accepted_answer order by aa.accepted_answer)
                      from public.accepted_answers aa where aa.question_id = q.id), '[]'::jsonb) as aliases
     from public.questions q
     join public.categories c on c.id = q.category_id
     left join public.categories sc on sc.id = q.subcategory_id
     ${where}
     order by c.sort_order, q.question_text_ar`,
    params,
  );
  return rows;
}

/**
 * Imports a JSON array of questions. Idempotent-ish: exact duplicates are skipped,
 * near duplicates are reported; with `dryRun: true` nothing is written.
 */
export async function importQuestions(
  payload: ImportQuestion[],
  options: { dryRun?: boolean } = {},
): Promise<ImportReport> {
  const report: ImportReport = {
    received: payload.length,
    inserted: 0,
    skippedExact: 0,
    skippedSimilar: 0,
    errors: [],
    similar: [],
    dryRun: Boolean(options.dryRun),
  };

  const categories = await query<{ id: string; slug: string; parent_category_id: string | null }>(
    `select id, slug, parent_category_id from public.categories`,
  );
  const bySlug = new Map(categories.map((category) => [category.slug, category]));

  const valid: Array<{ index: number; draft: QuestionDraft; categoryId: string }> = [];

  for (let index = 0; index < payload.length; index += 1) {
    const row = payload[index] as Partial<ImportQuestion>;
    const text = (row.question_text_ar ?? "").toString().trim();
    const answer = (row.correct_answer ?? "").toString().trim();
    const slug = (row.category_slug ?? "").toString().trim().toLowerCase();
    if (!text || !answer || !slug) {
      report.errors.push({ index, message: "الحقول المطلوبة ناقصة: النص، الإجابة، التصنيف." });
      continue;
    }
    const category = bySlug.get(slug);
    if (!category) {
      report.errors.push({ index, message: `التصنيف غير موجود: ${slug}` });
      continue;
    }
    const difficulty = (row.difficulty ?? "medium").toString().toLowerCase();
    if (!["easy", "medium", "hard"].includes(difficulty)) {
      report.errors.push({ index, message: `صعوبة غير صالحة: ${difficulty}` });
      continue;
    }
    valid.push({
      index,
      categoryId: category.id,
      draft: {
        categoryId: category.id,
        subcategoryId: row.subcategory_slug ? (bySlug.get(row.subcategory_slug.trim().toLowerCase())?.id ?? null) : null,
        questionTextAr: text,
        correctAnswer: answer,
        explanation: row.explanation ?? null,
        difficulty: difficulty as "easy" | "medium" | "hard",
        sourceReference: row.source_reference ?? null,
        isActive: row.is_active ?? true,
        aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
      },
    });
  }

  // Detect duplicates among the incoming batch and against the database.
  for (const entry of valid) {
    const candidates = await findDuplicateCandidates(entry.draft.questionTextAr, entry.categoryId);
    const comparison = compareDraftToExisting(
      { questionTextAr: entry.draft.questionTextAr, correctAnswer: entry.draft.correctAnswer, categoryId: entry.categoryId },
      candidates,
    );
    if (comparison.exactQuestion || comparison.exactAnswer) {
      report.skippedExact += 1;
      continue;
    }
    if (comparison.nearDuplicate || comparison.similarAnswer) {
      report.skippedSimilar += 1;
      const match = comparison.matches[0];
      if (match) {
        report.similar.push({
          index: entry.index,
          question_text_ar: entry.draft.questionTextAr,
          match: match.candidate.questionTextAr,
          score: match.report.score,
        });
      }
      continue;
    }
    if (options.dryRun) {
      report.inserted += 1;
      continue;
    }
    try {
      await createQuestion(entry.draft);
      report.inserted += 1;
    } catch (error) {
      report.errors.push({ index: entry.index, message: (error as Error).message.slice(0, 200) });
    }
  }

  return report;
}
