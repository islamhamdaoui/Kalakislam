"use client";

/**
 * QuestionEditor — the add/edit sheet for one question, with a duplicate preview.
 *
 * "Preview before activating": every save runs /api/admin/questions/duplicates first
 * and shows exact/near duplicates and similar answers. If any conflict is found the
 * admin can cancel, edit, or save anyway (force: true). Nothing is written until the
 * admin confirms.
 */
import { useMemo, useState } from "react";
import { AdminApiError, adminApi, type AdminCategoryNode, type AdminQuestionRow } from "@/lib/client/adminApi";

interface QuestionEditorProps {
  question: AdminQuestionRow | null;
  categories: AdminCategoryNode[];
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}

interface MatchPreview {
  candidate: { id: string; questionTextAr: string; correctAnswer: string; categoryName?: string | null };
  report: { exactQuestion: boolean; nearDuplicate: boolean; exactAnswer: boolean; similarAnswer: boolean; score: number };
}

export function QuestionEditor({ question, categories, onClose, onSaved }: QuestionEditorProps) {
  const [questionTextAr, setQuestionTextAr] = useState(question?.question_text_ar ?? "");
  const [correctAnswer, setCorrectAnswer] = useState(question?.correct_answer ?? "");
  const [categoryId, setCategoryId] = useState(question?.category_id ?? "");
  const [subcategoryId, setSubcategoryId] = useState(question?.subcategory_id ?? "");
  const [difficulty, setDifficulty] = useState(question?.difficulty ?? "medium");
  const [explanation, setExplanation] = useState(question?.explanation ?? "");
  const [sourceReference, setSourceReference] = useState(question?.source_reference ?? "");
  const [aliasesText, setAliasesText] = useState(
    (question?.aliases ?? []).map((alias) => alias.accepted_answer).join("\n"),
  );
  const [isActive, setIsActive] = useState(question?.is_active ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<Array<{ field: string; message: string }>>([]);
  const [matches, setMatches] = useState<MatchPreview[] | null>(null);
  const [checking, setChecking] = useState(false);

  const subcategories = useMemo(
    () => categories.filter((category) => category.parent_category_id === categoryId),
    [categories, categoryId],
  );

  const payload = useMemo(
    () => ({
      categoryId,
      subcategoryId: subcategoryId || null,
      questionTextAr: questionTextAr.trim(),
      correctAnswer: correctAnswer.trim(),
      difficulty,
      explanation: explanation.trim() || null,
      sourceReference: sourceReference.trim() || null,
      isActive,
      aliases: aliasesText
        .split(/[\n,،;؛]+/)
        .map((alias) => alias.trim())
        .filter(Boolean),
    }),
    [categoryId, subcategoryId, questionTextAr, correctAnswer, difficulty, explanation, sourceReference, isActive, aliasesText],
  );

  async function preview() {
    setIssues([]);
    setError(null);
    if (!categoryId || questionTextAr.trim().length < 6 || correctAnswer.trim().length < 1) {
      setError("املأ التصنيف ونص السؤال والإجابة أولاً.");
      return;
    }
    setChecking(true);
    try {
      const result = await adminApi.duplicates({
        ...payload,
        excludeId: question?.id,
      });
      setMatches(result.report.matches as MatchPreview[]);
      if (result.safe) setError(null);
    } catch (caught) {
      if (caught instanceof AdminApiError) {
        setIssues(((caught.details as { details?: Array<{ field: string; message: string }> })?.details ?? []));
        setError(caught.message || "تعذّر الفحص.");
      } else {
        setError("تعذّر الفحص.");
      }
    } finally {
      setChecking(false);
    }
  }

  async function save(force = false) {
    setSaving(true);
    setError(null);
    setIssues([]);
    try {
      if (question) {
        await adminApi.updateQuestion(question.id, { ...payload, isActive });
      } else {
        await adminApi.createQuestion({ ...payload, force });
      }
      await onSaved();
    } catch (caught) {
      if (caught instanceof AdminApiError) {
        if (caught.code === "possible_duplicate") {
          const duplicates = (caught.details as { duplicates?: MatchPreview[] })?.duplicates ?? [];
          setMatches(duplicates);
          setError("تم إيقاف الحفظ: يوجد تشابه. راجع الاقتراحات ثم اضغط «حفظ رغم التشابه» إن كان مقصوداً.");
        } else {
          setIssues(((caught.details as Array<{ field: string; message: string }>) ?? []));
          setError(caught.message || "فشل الحفظ.");
        }
      } else {
        setError("فشل الحفظ.");
      }
    } finally {
      setSaving(false);
    }
  }

  const hasConflict = (matches?.length ?? 0) > 0 || Boolean(error?.includes("تشابه"));

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-4">
      <div className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t-3xl border border-[color:var(--color-paper-200)] bg-[#0c1020] p-4 sm:rounded-3xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="h3">{question ? "تعديل السؤال" : "سؤال جديد"}</h2>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            إغلاق
          </button>
        </div>

        <div className="flex flex-col gap-3">
          <div>
            <label className="label">نص السؤال</label>
            <textarea
              className="field !min-h-20 !py-2.5 leading-relaxed"
              value={questionTextAr}
              maxLength={400}
              onChange={(event) => setQuestionTextAr(event.target.value)}
              placeholder="اكتب السؤال بالعربية…"
            />
          </div>

          <div>
            <label className="label">الإجابة الصحيحة (الشكل المعياري)</label>
            <input
              className="field"
              value={correctAnswer}
              maxLength={120}
              onChange={(event) => setCorrectAnswer(event.target.value)}
              placeholder="مثال: فرنسا"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="label">التصنيف</label>
              <select
                className="field !min-h-11 !py-2 text-[0.86rem]"
                value={categoryId}
                onChange={(event) => {
                  setCategoryId(event.target.value);
                  setSubcategoryId("");
                }}
              >
                <option value="">اختر تصنيفاً</option>
                {categories
                  .filter((category) => !category.parent_category_id)
                  .map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name_ar}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="label">التصنيف الفرعي (اختياري)</label>
              <select
                className="field !min-h-11 !py-2 text-[0.86rem]"
                value={subcategoryId}
                onChange={(event) => setSubcategoryId(event.target.value)}
                disabled={subcategories.length === 0}
              >
                <option value="">بدون</option>
                {subcategories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name_ar}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="label">الصعوبة</label>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ["easy", "سهل"],
                  ["medium", "متوسط"],
                  ["hard", "صعب"],
                ] as Array<[string, string]>
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className="segment"
                  aria-pressed={difficulty === value}
                  data-active={difficulty === value}
                  onClick={() => setDifficulty(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="label">الإجابات المقبولة (سطر لكل بديل)</label>
            <textarea
              className="field !min-h-24 !py-2.5 leading-relaxed"
              value={aliasesText}
              onChange={(event) => setAliasesText(event.target.value)}
              placeholder={"France\nFrancia\nفرانسا"}
            />
            <p className="muted mt-1.5 text-[0.74rem]">
              تُقارن هذه البدائل بعد التطبيع. أضف الترجمة والتهجئات الشائعة دون تغيير الشكل المعياري.
            </p>
          </div>

          <div>
            <label className="label">شرح قصير (يظهر بعد الكشف)</label>
            <textarea
              className="field !min-h-16 !py-2.5 leading-relaxed"
              value={explanation}
              onChange={(event) => setExplanation(event.target.value)}
            />
          </div>

          <div>
            <label className="label">المصدر (اختياري)</label>
            <input
              className="field"
              value={sourceReference}
              onChange={(event) => setSourceReference(event.target.value)}
              placeholder="مرجع أو رابط"
            />
          </div>

          <label className="flex items-center justify-between gap-3 rounded-2xl border border-[color:var(--color-paper-200)] bg-[color:var(--color-paper-50)] px-3.5 py-3">
            <span className="text-[0.86rem] font-bold">مفعّل</span>
            <input
              type="checkbox"
              className="h-5 w-5 accent-[color:var(--color-blue-500)]"
              checked={isActive}
              onChange={(event) => setIsActive(event.target.checked)}
            />
          </label>

          {issues.length > 0 && (
            <ul className="flex flex-col gap-1 text-[0.82rem] font-semibold text-[color:var(--color-coral-700)]">
              {issues.map((issue, index) => (
                <li key={index}>• {issue.message}</li>
              ))}
            </ul>
          )}
          {error && (
            <div className="rounded-2xl border border-[color:var(--color-sun-200)] bg-[color:var(--color-sun-50)] px-3.5 py-2.5 text-[0.82rem] font-semibold text-[color:var(--color-sun-700)]">
              {error}
            </div>
          )}

          {matches && matches.length > 0 && (
            <div className="flex flex-col gap-2 rounded-2xl border border-[color:var(--color-coral-200)] bg-[color:var(--color-coral-50)] p-3">
              <div className="text-[0.82rem] font-extrabold text-[color:var(--color-coral-700)]">أسئلة مشابهة مرشّحة</div>
              {matches.map((match, index) => (
                <div key={index} className="rounded-xl bg-black/25 px-3 py-2 text-[0.8rem]">
                  <div className="font-bold">{match.candidate.questionTextAr}</div>
                  <div className="text-[color:var(--color-ink-500)]">
                    الإجابة: {match.candidate.correctAnswer}
                    {match.report.exactQuestion
                      ? " · تكرار حرفي"
                      : match.report.nearDuplicate
                        ? ` · تشابه ${Math.round(match.report.score * 100)}%`
                        : match.report.exactAnswer
                          ? " · نفس الإجابة"
                          : " · إجابة مشابهة"}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex gap-2 pb-2">
            <button type="button" className="btn btn-ghost flex-1" disabled={checking} onClick={() => void preview()}>
              {checking ? "جارٍ الفحص…" : "فحص التشابه"}
            </button>
            {hasConflict ? (
              <button
                type="button"
                className="btn btn-danger flex-1"
                disabled={saving}
                onClick={() => void save(true)}
              >
                {saving ? "جارٍ الحفظ…" : "حفظ رغم التشابه"}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary flex-1"
                disabled={saving}
                onClick={() => void save(false)}
              >
                {saving ? "جارٍ الحفظ…" : "حفظ"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
