"use client";

/**
 * Typed fetchers for the admin API. Every call attaches the cookie session (local
 * mode) or, if present, a Supabase access token from a signed-in supabase client.
 */

export interface AdminCategoryNode {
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
  children: AdminCategoryNode[];
}

export interface AdminQuestionRow {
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
  aliases: Array<{
    id: string;
    accepted_answer: string;
    normalized: string;
    language: string;
    answer_type: string;
  }>;
}

export interface AdminOverviewData {
  categories: { total: number; active: number; main: number };
  questions: { total: number; active: number; byDifficulty: Record<string, number> };
  aliases: number;
  rooms: { total: number; active: number };
  keepalive: { lastRunAt: string | null; totalRuns: number } | null;
  generatedAt: string;
}

export class AdminApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
    credentials: "same-origin",
    cache: "no-store",
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body?.ok === false) {
    throw new AdminApiError(response.status, body?.error ?? "unknown", body?.message ?? "", body);
  }
  return body.data as T;
}

export const adminApi = {
  session: () =>
    request<{ admin: { email: string; role: string; mode: string }; localAdminEnabled: boolean }>(
      "/api/admin/session",
    ),
  login: (password: string) =>
    request<{ admin: boolean; mode: string; expiresIn: number }>("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  logout: () => request<{ loggedOut: boolean }>("/api/admin/logout", { method: "POST" }),
  overview: () => request<{ overview: AdminOverviewData }>("/api/admin/overview"),
  categories: () => request<{ categories: AdminCategoryNode[] }>("/api/admin/categories"),
  createCategory: (payload: Record<string, unknown>) =>
    request<{ category: AdminCategoryNode }>("/api/admin/categories", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateCategory: (id: string, payload: Record<string, unknown>) =>
    request<{ category: AdminCategoryNode }>(`/api/admin/categories/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteCategory: (id: string) =>
    request<{ deleted: boolean }>(`/api/admin/categories/${id}`, { method: "DELETE" }),
  questions: (params: Record<string, string | number | undefined>) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== "") query.set(key, String(value));
    }
    return request<{ rows: AdminQuestionRow[]; total: number; page: number; pageSize: number }>(
      `/api/admin/questions?${query.toString()}`,
    );
  },
  createQuestion: (payload: Record<string, unknown>) =>
    request<{ question: AdminQuestionRow }>("/api/admin/questions", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateQuestion: (id: string, payload: Record<string, unknown>) =>
    request<{ question: AdminQuestionRow }>(`/api/admin/questions/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteQuestion: (id: string) =>
    request<{ deleted: boolean; deactivated?: boolean; message?: string }>(`/api/admin/questions/${id}`, {
      method: "DELETE",
    }),
  duplicates: (payload: Record<string, unknown>) =>
    request<{
      safe: boolean;
      report: {
        exactQuestion: boolean;
        exactAnswer: boolean;
        nearDuplicate: boolean;
        similarAnswer: boolean;
        score: number;
        matches: Array<{
          candidate: { id: string; questionTextAr: string; correctAnswer: string; categoryName?: string | null };
          report: { exactQuestion: boolean; nearDuplicate: boolean; exactAnswer: boolean; similarAnswer: boolean; score: number };
        }>;
      };
      checked: number;
    }>("/api/admin/questions/duplicates", { method: "POST", body: JSON.stringify(payload) }),
  importQuestions: (questions: unknown[], dryRun: boolean) =>
    request<{ report: ImportReportData }>("/api/admin/questions/import", {
      method: "POST",
      body: JSON.stringify({ questions, dryRun }),
    }),
};

export interface ImportReportData {
  received: number;
  inserted: number;
  skippedExact: number;
  skippedSimilar: number;
  errors: Array<{ index: number; message: string }>;
  similar: Array<{ index: number; question_text_ar: string; match: string; score: number }>;
  dryRun: boolean;
}

export async function downloadExport(categoryId?: string): Promise<void> {
  const url = categoryId
    ? `/api/admin/questions/export?categoryId=${categoryId}`
    : "/api/admin/questions/export";
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) throw new AdminApiError(response.status, "export_failed", "فشل التصدير.");
  const blob = await response.blob();
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `questions-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
}
