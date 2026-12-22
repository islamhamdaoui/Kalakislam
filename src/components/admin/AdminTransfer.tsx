"use client";

/**
 * AdminTransfer — JSON import/export for the question bank.
 *
 * Import is two-phase by design: paste JSON -> "فحص أولي" (dryRun: true, writes
 * nothing) shows what would be inserted / skipped as exact duplicates / flagged as
 * similar -> then "استيراد فعلي" commits the clean rows.
 */
import { useState } from "react";
import { AdminApiError, adminApi, downloadExport, type ImportReportData } from "@/lib/client/adminApi";

interface AdminTransferProps {
  onChanged: () => void;
}

const SAMPLE = `[
  {
    "question_text_ar": "ما هي عاصمة اليابان؟",
    "correct_answer": "طوكيو",
    "category_slug": "general-knowledge",
    "difficulty": "easy",
    "aliases": ["Tokyo", "توكيو"]
  }
]`;

export function AdminTransfer({ onChanged }: AdminTransferProps) {
  const [json, setJson] = useState("");
  const [report, setReport] = useState<ImportReportData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);

  function parse(): unknown[] | null {
    setError(null);
    try {
      const parsed = JSON.parse(json);
      const list = Array.isArray(parsed) ? parsed : parsed?.questions;
      if (!Array.isArray(list)) {
        setError("الصيغة يجب أن تكون مصفوفة أسئلة، أو كائناً فيه الحقل questions.");
        return null;
      }
      return list;
    } catch (caught) {
      setError(`JSON غير صالح: ${(caught as Error).message}`);
      return null;
    }
  }

  async function runImport(dryRun: boolean) {
    const list = parse();
    if (!list) return;
    setBusy(true);
    try {
      const result = await adminApi.importQuestions(list, dryRun);
      setReport(result.report);
      if (!dryRun) onChanged();
    } catch (caught) {
      setError(caught instanceof AdminApiError ? caught.message : "فشل الاستيراد.");
    } finally {
      setBusy(false);
    }
  }

  async function handleExport() {
    setExporting(true);
    setError(null);
    try {
      await downloadExport();
    } catch (caught) {
      setError(caught instanceof AdminApiError ? caught.message : "فشل التصدير.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      <section className="card flex flex-col gap-3">
        <h2 className="h3">تصدير بنك الأسئلة</h2>
        <p className="muted text-[0.82rem]">
          نزّل كل الأسئلة بصيغة JSON (مع التصنيفات والبدائل). هذا نسخة احتياطية قابلة لإعادة الاستيراد.
        </p>
        <button type="button" className="btn btn-ghost btn-block" disabled={exporting} onClick={() => void handleExport()}>
          {exporting ? "جارٍ التصدير…" : "تنزيل JSON"}
        </button>
      </section>

      <section className="card flex flex-col gap-3">
        <h2 className="h3">استيراد أسئلة</h2>
        <p className="muted text-[0.82rem]">
          الصق مصفوفة JSON. الحقول المطلوبة: <span className="ltr-nums">question_text_ar</span>،{" "}
          <span className="ltr-nums">correct_answer</span>، <span className="ltr-nums">category_slug</span>.
          الحقول الاختيارية: <span className="ltr-nums">subcategory_slug</span>،{" "}
          <span className="ltr-nums">difficulty</span>، <span className="ltr-nums">explanation</span>،{" "}
          <span className="ltr-nums">source_reference</span>، <span className="ltr-nums">is_active</span>،{" "}
          <span className="ltr-nums">aliases</span>.
        </p>

        <textarea
          className="field ltr-nums !min-h-40 !py-2.5 text-start text-[0.8rem] leading-relaxed"
          dir="ltr"
          value={json}
          placeholder={SAMPLE}
          onChange={(event) => {
            setJson(event.target.value);
            setReport(null);
          }}
        />

        {error && (
          <div className="rounded-2xl border border-[color:var(--color-coral-200)] bg-[color:var(--color-coral-50)] px-3.5 py-2.5 text-[0.84rem] font-semibold text-[color:var(--color-coral-700)]">
            {error}
          </div>
        )}

        <div className="flex gap-2">
          <button type="button" className="btn btn-ghost flex-1" disabled={busy || !json.trim()} onClick={() => void runImport(true)}>
            {busy ? "…" : "فحص أولي (بدون حفظ)"}
          </button>
          <button
            type="button"
            className="btn btn-primary flex-1"
            disabled={busy || !json.trim()}
            onClick={() => void runImport(false)}
          >
            {busy ? "…" : "استيراد فعلي"}
          </button>
        </div>

        {report && (
          <div className="flex flex-col gap-2 rounded-2xl border border-[color:var(--color-paper-200)] bg-[color:var(--color-paper-50)] p-3.5">
            <div className="text-[0.86rem] font-extrabold">
              {report.dryRun ? "نتيجة الفحص الأولي (لم يُحفظ شيء)" : "نتيجة الاستيراد"}
            </div>
            <div className="grid grid-cols-2 gap-2 text-[0.8rem] font-bold sm:grid-cols-4">
              <Mini label="المستلمة" value={report.received} />
              <Mini label={report.dryRun ? "ستُضاف" : "أُضيفت"} value={report.inserted} />
              <Mini label="مكرّرة (تُخطّى)" value={report.skippedExact} />
              <Mini label="مشابهة (تُخطّى)" value={report.skippedSimilar} />
            </div>

            {report.errors.length > 0 && (
              <div className="flex flex-col gap-1">
                <div className="text-[0.82rem] font-extrabold text-[color:var(--color-coral-700)]">أخطاء</div>
                {report.errors.slice(0, 20).map((item, index) => (
                  <div key={index} className="text-[0.78rem] text-[color:var(--color-coral-700)]">
                    #{item.index + 1}: {item.message}
                  </div>
                ))}
              </div>
            )}

            {report.similar.length > 0 && (
              <div className="flex flex-col gap-1">
                <div className="text-[0.82rem] font-extrabold text-[color:var(--color-sun-700)]">أسئلة مشابهة (لم تُضف)</div>
                {report.similar.slice(0, 10).map((item, index) => (
                  <div key={index} className="text-[0.78rem] text-[color:var(--color-sun-700)]">
                    #{item.index + 1}: {item.question_text_ar} ← يشبه: {item.match}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </>
  );
}

function Mini({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl bg-black/25 px-2.5 py-2">
      <div className="text-[0.66rem] font-bold text-[color:var(--color-ink-500)]">{label}</div>
      <div className="ltr-nums text-[1.05rem] font-black">{value}</div>
    </div>
  );
}
