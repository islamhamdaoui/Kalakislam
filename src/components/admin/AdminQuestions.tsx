"use client";

/**
 * AdminQuestions — search, filter, add/edit/delete/deactivate questions, manage
 * accepted-answer aliases, and preview duplicate conflicts before saving.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AdminApiError,
  adminApi,
  type AdminCategoryNode,
  type AdminQuestionRow,
} from "@/lib/client/adminApi";
import { QuestionEditor } from "@/components/admin/QuestionEditor";
import { flattenCategories } from "@/components/admin/categoryUtils";

interface AdminQuestionsProps {
  onChanged: () => void;
}

export function AdminQuestions({ onChanged }: AdminQuestionsProps) {
  const [rows, setRows] = useState<AdminQuestionRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [search, setSearch] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [difficulty, setDifficulty] = useState("");
  const [activeFilter, setActiveFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [categories, setCategories] = useState<AdminCategoryNode[]>([]);
  const [editing, setEditing] = useState<AdminQuestionRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const flatCategories = useMemo(() => flattenCategories(categories), [categories]);

  useEffect(() => {
    adminApi
      .categories()
      .then((result) => setCategories(result.categories))
      .catch(() => undefined);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await adminApi.questions({
        search: search.trim() || undefined,
        categoryId: categoryId || undefined,
        difficulty: difficulty || undefined,
        isActive: activeFilter || undefined,
        page,
        pageSize,
      });
      setRows(result.rows);
      setTotal(result.total);
    } catch (caught) {
      setError(caught instanceof AdminApiError ? caught.message : "فشل تحميل الأسئلة.");
    } finally {
      setLoading(false);
    }
  }, [search, categoryId, difficulty, activeFilter, page, pageSize]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 250);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function toggleActive(row: AdminQuestionRow) {
    try {
      await adminApi.updateQuestion(row.id, { isActive: !row.is_active });
      setNotice(row.is_active ? "تم تعطيل السؤال." : "تم تفعيل السؤال.");
      await load();
      onChanged();
    } catch (caught) {
      setError(caught instanceof AdminApiError ? caught.message : "فشل التحديث.");
    }
  }

  async function remove(row: AdminQuestionRow) {
    if (!window.confirm(`حذف السؤال؟\n${row.question_text_ar}`)) return;
    try {
      const result = await adminApi.deleteQuestion(row.id);
      setNotice(result.deleted ? "تم حذف السؤال." : result.message ?? "تم تعطيل السؤال.");
      await load();
      onChanged();
    } catch (caught) {
      setError(caught instanceof AdminApiError ? caught.message : "فشل الحذف.");
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <>
      <section className="card flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="h3">بنك الأسئلة</h2>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setCreating(true)}>
            + سؤال جديد
          </button>
        </div>

        <input
          className="field"
          placeholder="ابحث في نص السؤال أو الإجابة أو البدائل…"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(1);
          }}
        />

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <select
            className="field !min-h-11 !py-2 text-[0.86rem]"
            value={categoryId}
            onChange={(event) => {
              setCategoryId(event.target.value);
              setPage(1);
            }}
          >
            <option value="">كل التصنيفات</option>
            {flatCategories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.parent_category_id ? "↳ " : ""}
                {category.name_ar}
              </option>
            ))}
          </select>
          <select
            className="field !min-h-11 !py-2 text-[0.86rem]"
            value={difficulty}
            onChange={(event) => {
              setDifficulty(event.target.value);
              setPage(1);
            }}
          >
            <option value="">كل الصعوبات</option>
            <option value="easy">سهل</option>
            <option value="medium">متوسط</option>
            <option value="hard">صعب</option>
          </select>
          <select
            className="field !min-h-11 !py-2 text-[0.86rem]"
            value={activeFilter}
            onChange={(event) => {
              setActiveFilter(event.target.value);
              setPage(1);
            }}
          >
            <option value="">الكل</option>
            <option value="true">مفعّل</option>
            <option value="false">معطّل</option>
          </select>
        </div>

        <div className="flex items-center justify-between text-[0.78rem] font-semibold text-[color:var(--color-ink-500)]">
          <span>
            <span className="ltr-nums">{total}</span> سؤال
          </span>
          {loading && <span>جارٍ التحميل…</span>}
        </div>
      </section>

      {error && (
        <div className="rounded-2xl border border-[color:var(--color-coral-200)] bg-[color:var(--color-coral-50)] px-3.5 py-2.5 text-[0.85rem] font-semibold text-[color:var(--color-coral-700)]">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-2xl border border-[color:var(--color-leaf-200)] bg-[color:var(--color-leaf-50)] px-3.5 py-2.5 text-[0.85rem] font-semibold text-[color:var(--color-leaf-700)]">
          {notice}
        </div>
      )}

      <section className="flex flex-col gap-2.5">
        {rows.map((row) => (
          <article key={row.id} className="card flex flex-col gap-2 !py-3.5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-[0.98rem] font-extrabold leading-snug">{row.question_text_ar}</h3>
                <p className="mt-1 text-[0.86rem] font-bold text-[color:var(--color-leaf-700)]">
                  الإجابة: {row.correct_answer}
                </p>
              </div>
              <span
                className={`chip shrink-0 text-[0.7rem] ${
                  row.is_active ? "chip-leaf" : "chip-coral"
                }`}
              >
                {row.is_active ? "مفعّل" : "معطّل"}
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              <span className="chip text-[0.7rem]">{row.category_name_ar}</span>
              {row.subcategory_name_ar && (
                <span className="chip text-[0.7rem]">↳ {row.subcategory_name_ar}</span>
              )}
              <span className="chip text-[0.7rem]">
                {row.difficulty === "easy" ? "سهل" : row.difficulty === "medium" ? "متوسط" : "صعب"}
              </span>
              <span className="chip text-[0.7rem]">
                استُخدم <span className="ltr-nums">{row.usage_count}</span> مرة
              </span>
            </div>

            {row.aliases.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {row.aliases.map((alias) => (
                  <span key={alias.id} className="chip chip-blue text-[0.7rem]">
                    {alias.accepted_answer}
                  </span>
                ))}
              </div>
            )}

            <div className="mt-1 flex gap-2">
              <button type="button" className="btn btn-ghost btn-sm flex-1" onClick={() => setEditing(row)}>
                تعديل
              </button>
              <button type="button" className="btn btn-ghost btn-sm flex-1" onClick={() => void toggleActive(row)}>
                {row.is_active ? "تعطيل" : "تفعيل"}
              </button>
              <button type="button" className="btn btn-danger btn-sm flex-1" onClick={() => void remove(row)}>
                حذف
              </button>
            </div>
          </article>
        ))}

        {!loading && rows.length === 0 && (
          <div className="card text-center">
            <p className="muted">لا توجد أسئلة مطابقة للبحث.</p>
          </div>
        )}
      </section>

      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-3 pb-4">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={page <= 1}
            onClick={() => setPage((value) => Math.max(1, value - 1))}
          >
            السابق
          </button>
          <span className="ltr-nums text-[0.84rem] font-bold text-[color:var(--color-ink-400)]">
            {page} / {totalPages}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={page >= totalPages}
            onClick={() => setPage((value) => Math.min(totalPages, value + 1))}
          >
            التالي
          </button>
        </div>
      )}

      {(editing || creating) && (
        <QuestionEditor
          question={editing}
          categories={flatCategories}
          onClose={() => {
            setEditing(null);
            setCreating(false);
          }}
          onSaved={async () => {
            setEditing(null);
            setCreating(false);
            setNotice("تم حفظ السؤال.");
            await load();
            onChanged();
          }}
        />
      )}
    </>
  );
}

export type { AdminQuestionRow };
export { AdminApiError };
