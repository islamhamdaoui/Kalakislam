/**
 * Admin-side validation and question similarity helpers.
 *
 * Everything here is pure and unit-tested: no database, no network, no AI. The
 * duplicate detector is deterministic:
 *   - exact duplicate  : same normalized question text, or same normalized answer +
 *                        same category
 *   - near duplicate   : token overlap (Jaccard) on normalized question text >= 0.75
 *   - similar answer   : normalized answers with edit distance <= 2 (>= 4 chars)
 *
 * "Preview before activating" uses these on the draft payload so an admin can see the
 * conflicts before a row is written.
 */
import { normalizeAnswer } from "@/lib/normalize";

export const DIFFICULTIES = ["easy", "medium", "hard"] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,48}$/;

export interface QuestionDraft {
  categoryId: string;
  subcategoryId?: string | null;
  questionTextAr: string;
  correctAnswer: string;
  explanation?: string | null;
  difficulty: Difficulty;
  sourceReference?: string | null;
  isActive?: boolean;
  aliases?: string[];
}

export interface ValidationIssue {
  field: string;
  message: string;
}

export function validateQuestionDraft(input: unknown): {
  ok: boolean;
  issues: ValidationIssue[];
  draft?: QuestionDraft;
} {
  const issues: ValidationIssue[] = [];
  const raw = (input ?? {}) as Record<string, unknown>;

  const questionTextAr = str(raw.questionTextAr ?? raw.question_text_ar);
  const correctAnswer = str(raw.correctAnswer ?? raw.correct_answer);
  const categoryId = str(raw.categoryId ?? raw.category_id);
  const subcategoryId = str(raw.subcategoryId ?? raw.subcategory_id) || null;
  const explanation = str(raw.explanation) || null;
  const sourceReference = str(raw.sourceReference ?? raw.source_reference) || null;
  const difficultyRaw = str(raw.difficulty).toLowerCase() || "medium";
  const aliases = toAliasList(raw.aliases ?? raw.accepted_answers);

  if (!categoryId) issues.push({ field: "categoryId", message: "التصنيف مطلوب." });
  if (questionTextAr.length < 6 || questionTextAr.length > 400) {
    issues.push({ field: "questionTextAr", message: "نص السؤال يجب أن يكون بين 6 و400 حرف." });
  }
  if (correctAnswer.length < 1 || correctAnswer.length > 120) {
    issues.push({ field: "correctAnswer", message: "الإجابة الصحيحة يجب أن تكون بين 1 و120 حرف." });
  }
  if (!DIFFICULTIES.includes(difficultyRaw as Difficulty)) {
    issues.push({ field: "difficulty", message: "الصعوبة يجب أن تكون easy أو medium أو hard." });
  }
  if (subcategoryId && subcategoryId === categoryId) {
    issues.push({ field: "subcategoryId", message: "التصنيف الفرعي يجب أن يختلف عن التصنيف الرئيسي." });
  }
  for (const alias of aliases) {
    if (alias.length < 1 || alias.length > 120) {
      issues.push({ field: "aliases", message: "كل بديل يجب أن يكون بين 1 و120 حرف." });
      break;
    }
  }

  if (issues.length > 0) return { ok: false, issues };

  return {
    ok: true,
    issues,
    draft: {
      categoryId,
      subcategoryId,
      questionTextAr,
      correctAnswer,
      explanation,
      difficulty: difficultyRaw as Difficulty,
      sourceReference,
      isActive: raw.isActive === undefined ? true : Boolean(raw.isActive),
      aliases: dedupeAliases(aliases, correctAnswer),
    },
  };
}

export interface CategoryDraft {
  slug: string;
  nameAr: string;
  nameEn: string;
  description?: string | null;
  icon?: string | null;
  parentCategoryId?: string | null;
  isActive: boolean;
  sortOrder: number;
}

export function validateCategoryDraft(input: unknown): {
  ok: boolean;
  issues: ValidationIssue[];
  draft?: CategoryDraft;
} {
  const issues: ValidationIssue[] = [];
  const raw = (input ?? {}) as Record<string, unknown>;

  const slug = str(raw.slug).toLowerCase();
  const nameAr = str(raw.nameAr ?? raw.name_ar);
  const nameEn = str(raw.nameEn ?? raw.name_en);
  const description = str(raw.description) || null;
  const icon = str(raw.icon) || null;
  const parentCategoryId = str(raw.parentCategoryId ?? raw.parent_category_id) || null;
  const isActive = raw.isActive === undefined ? true : Boolean(raw.isActive);
  const sortOrderRaw = Number(raw.sortOrder ?? raw.sort_order ?? 0);
  const sortOrder = Number.isFinite(sortOrderRaw) ? Math.trunc(sortOrderRaw) : 0;

  if (!SLUG_PATTERN.test(slug)) {
    issues.push({
      field: "slug",
      message: "المعرّف يجب أن يكون بأحرف إنكليزية صغيرة وأرقام وشرطات (2–49 حرفاً).",
    });
  }
  if (nameAr.length < 2 || nameAr.length > 80) {
    issues.push({ field: "nameAr", message: "الاسم العربي يجب أن يكون بين 2 و80 حرفاً." });
  }
  if (nameEn.length < 2 || nameEn.length > 80) {
    issues.push({ field: "nameEn", message: "الاسم الإنكليزي يجب أن يكون بين 2 و80 حرفاً." });
  }
  if (description && description.length > 400) {
    issues.push({ field: "description", message: "الوصف يجب ألا يتجاوز 400 حرف." });
  }
  if (icon && [...icon].length > 4) {
    issues.push({ field: "icon", message: "الأيقونة يجب أن تكون رمزاً تعبيرياً قصيراً." });
  }

  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    issues,
    draft: { slug, nameAr, nameEn, description, icon, parentCategoryId, isActive, sortOrder },
  };
}

// ---------------------------------------------------------------------------
// Similarity helpers
// ---------------------------------------------------------------------------

/** Normalizes question text for comparison: answer normalization + light stemming. */
export function normalizeQuestionText(text: string): string {
  return normalizeAnswer(text)
    .split(" ")
    .map((token) => token.replace(/^(ال|وال|بال|لل|في|من)/, ""))
    .filter(Boolean)
    .join(" ")
    .trim();
}

export function tokenSet(text: string): Set<string> {
  return new Set(normalizeQuestionText(text).split(" ").filter((token) => token.length > 1));
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  const union = a.size + b.size - shared;
  return union === 0 ? 0 : shared / union;
}

/** Levenshtein distance with an early-exit budget. */
export function editDistance(a: string, b: string, budget = 3): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > budget) return budget + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
      current[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > budget) return budget + 1;
    previous = current;
  }
  return previous[b.length]!;
}

export interface DuplicateCandidate {
  id: string;
  questionTextAr: string;
  correctAnswer: string;
  categoryName?: string | null;
  difficulty?: string | null;
  isActive?: boolean | null;
}

export interface DuplicateReport {
  exactQuestion: boolean;
  exactAnswer: boolean;
  nearDuplicate: boolean;
  similarAnswer: boolean;
  score: number;
}

/**
 * Compares a draft against existing questions. `existing` should hold the candidates
 * the caller fetched (a same-category / full-text prefiltered set), never the whole
 * bank, so the cost stays proportional to the working set.
 */
export function compareDraftToExisting(
  draft: { questionTextAr: string; correctAnswer: string; categoryId?: string },
  existing: Array<DuplicateCandidate & { categoryId?: string | null }>,
): DuplicateReport & { matches: Array<{ candidate: DuplicateCandidate; report: DuplicateReport }> } {
  const draftQuestionNorm = normalizeQuestionText(draft.questionTextAr);
  const draftAnswerNorm = normalizeAnswer(draft.correctAnswer);
  const draftTokens = tokenSet(draft.questionTextAr);
  const draftExactText = draft.questionTextAr.trim().toLowerCase().replace(/\s+/g, " ");

  let best: DuplicateReport = {
    exactQuestion: false,
    exactAnswer: false,
    nearDuplicate: false,
    similarAnswer: false,
    score: 0,
  };
  const matches: Array<{ candidate: DuplicateCandidate; report: DuplicateReport }> = [];

  for (const candidate of existing) {
    const candidateText = candidate.questionTextAr.trim().toLowerCase().replace(/\s+/g, " ");
    const sameCategory = !draft.categoryId || !candidate.categoryId || draft.categoryId === candidate.categoryId;
    const exactQuestion = sameCategory && candidateText === draftExactText;
    const candidateAnswerNorm = normalizeAnswer(candidate.correctAnswer);
    const exactAnswer =
      sameCategory &&
      candidateAnswerNorm === draftAnswerNorm &&
      jaccard(draftTokens, tokenSet(candidate.questionTextAr)) >= 0.4;

    let overlap = 0;
    if (!exactQuestion) overlap = jaccard(draftTokens, tokenSet(candidate.questionTextAr));
    const nearDuplicate = !exactQuestion && overlap >= 0.75;

    let similarAnswer = false;
    if (!exactAnswer && draftAnswerNorm.length >= 4 && candidateAnswerNorm.length >= 4) {
      similarAnswer = editDistance(draftAnswerNorm, candidateAnswerNorm, 2) <= 2;
    }

    const score = exactQuestion ? 1 : nearDuplicate ? Math.max(overlap, 0.8) : similarAnswer ? 0.6 : overlap * 0.5;
    const report: DuplicateReport = {
      exactQuestion,
      exactAnswer,
      nearDuplicate,
      similarAnswer,
      score: Math.round(score * 100) / 100,
    };

    if (report.exactQuestion || report.nearDuplicate || report.exactAnswer || report.similarAnswer) {
      matches.push({ candidate, report });
    }
    if (report.score > best.score) best = report;
  }

  matches.sort((a, b) => b.report.score - a.report.score);
  return { ...best, matches: matches.slice(0, 10) };
}

/** Normalizes a request's aliases: split on newlines/commas/semicolons, trim, dedupe. */
export function toAliasList(input: unknown): string[] {
  if (Array.isArray(input)) {
    return input.map((item) => String(item ?? "").trim()).filter(Boolean);
  }
  if (typeof input === "string") {
    return input
      .split(/[\n,;،؛]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

/** Drops aliases that duplicate the canonical answer or each other after normalization. */
export function dedupeAliases(aliases: string[], canonical: string): string[] {
  const seen = new Set<string>([normalizeAnswer(canonical)]);
  const out: string[] = [];
  for (const alias of aliases) {
    const key = normalizeAnswer(alias);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(alias.trim());
  }
  return out;
}

function str(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  return "";
}
