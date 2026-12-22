"use client";

/**
 * LobbySettingsSheet — the host's settings drawer for a live room.
 *
 * Reuses the same bottom-sheet shell as the home screen (so the whole app speaks one
 * visual language) and the same `patch` endpoint the game uses mid-round: every change
 * is a partial update, so switching the difficulty or the number of seconds never wipes
 * the category list.
 *
 * Deliberately compact: category chips (multi-select), a 4-way rounds/seconds picker,
 * difficulty, and a save button pinned at the bottom. No explanatory paragraphs.
 */
import { useMemo, useRef, useState } from "react";
import { ApiFailure, patchSettings, type CategoryNode, type LiveSettingsPatch } from "@/lib/client/api";
import type { GameSettings, RoomSnapshot } from "@/lib/validation";

interface LobbySettingsSheetProps {
  snapshot: RoomSnapshot;
  categories: CategoryNode[];
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}

const ROUND_OPTIONS = [3, 5, 7];
const ANSWER_OPTIONS = [30, 45, 60, 90];
const VOTE_OPTIONS = [15, 20, 30, 45];
const DIFFICULTY_OPTIONS = [
  { value: "mixed", label: "مختلط" },
  { value: "easy", label: "سهل" },
  { value: "medium", label: "متوسط" },
  { value: "hard", label: "صعب" },
] as const;

export function LobbySettingsSheet({
  snapshot,
  categories,
  onClose,
  onSaved,
}: LobbySettingsSheetProps) {
  const settings = snapshot.settings;
  const [selected, setSelected] = useState<string[]>(settings.category_ids);
  const [rounds, setRounds] = useState(settings.rounds);
  const [answerSeconds, setAnswerSeconds] = useState(settings.answer_seconds);
  const [voteSeconds, setVoteSeconds] = useState(settings.vote_seconds);
  const [difficulty, setDifficulty] = useState(settings.difficulty);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const dirty = useMemo(() => {
    const diff: LiveSettingsPatch = {};
    if (rounds !== settings.rounds) diff.rounds = rounds;
    if (answerSeconds !== settings.answer_seconds) diff.answer_seconds = answerSeconds;
    if (voteSeconds !== settings.vote_seconds) diff.vote_seconds = voteSeconds;
    if (difficulty !== settings.difficulty) diff.difficulty = difficulty;
    const sameCategories =
      selected.length === settings.category_ids.length &&
      selected.every((id) => settings.category_ids.includes(id));
    if (!sameCategories) diff.category_ids = selected;
    return diff;
  }, [rounds, answerSeconds, voteSeconds, difficulty, selected, settings]);

  const hasChange = Object.keys(dirty).length > 0;
  const canSave = hasChange && selected.length > 0 && !saving;

  function toggleCategory(id: string) {
    setSelected((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  }

  async function save() {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      await patchSettings(snapshot.code, dirty);
      await onSaved();
      onClose();
    } catch (caught) {
      if (caught instanceof ApiFailure) {
        setError(
          caught.code === "not_host"
            ? "هذا الإجراء متاح للمضيف فقط."
            : caught.code === "invalid_settings"
              ? "إعدادات غير صالحة. راجع القيم المختارة."
              : "تعذّر حفظ الإعدادات. حاول مرة أخرى.",
        );
      } else {
        setError("تعذّر حفظ الإعدادات. حاول مرة أخرى.");
      }
      setSaving(false);
    }
  }

  return (
    <>
      <div className="sheet-backdrop" role="presentation" onClick={onClose} />
      <section className="sheet" role="dialog" aria-modal="true" aria-label="إعدادات الغرفة">
        <span className="sheet-grip" aria-hidden />

        <div className="flex items-center justify-between">
          <h2 className="text-[1.25rem] font-black">إعدادات الغرفة</h2>
          <button
            type="button"
            className="icon-btn !h-11 !w-11"
            aria-label="إغلاق"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className="flex flex-col gap-4">
          <div>
            <div className="mb-2 flex items-baseline justify-between">
              <span className="section-title">التصنيفات</span>
              <span className="ltr-nums text-[0.78rem] font-extrabold text-[color:var(--color-ink-500)]">
                {categories
                  .filter((node) => selected.includes(node.id))
                  .reduce((sum, node) => sum + (node.question_count ?? 0), 0)}{" "}
                سؤال
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {categories.map((node) => {
                const active = selected.includes(node.id);
                const none = (node.question_count ?? 0) === 0;
                return (
                  <button
                    key={node.id}
                    type="button"
                    disabled={none}
                    aria-pressed={active}
                    onClick={() => toggleCategory(node.id)}
                    className="pick pick-tile"
                  >
                    <span className="text-[1.15rem] leading-none" aria-hidden>
                      {node.icon ?? "🎯"}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[0.86rem] font-black leading-tight">
                        {node.name_ar}
                      </span>
                      <span
                        className={`ltr-nums block text-[0.66rem] font-extrabold ${
                          active ? "text-white/75" : "text-[color:var(--color-ink-500)]"
                        }`}
                      >
                        {node.question_count ?? 0} سؤال
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <PickRow label="الجولات" options={ROUND_OPTIONS} value={rounds} onChange={setRounds} />
          <PickRow
            label="ثواني الإجابة"
            options={ANSWER_OPTIONS}
            value={answerSeconds}
            onChange={setAnswerSeconds}
          />
          <PickRow
            label="ثواني التصويت"
            options={VOTE_OPTIONS}
            value={voteSeconds}
            onChange={setVoteSeconds}
          />

          <div>
            <span className="section-title">الصعوبة</span>
            <div className="mt-2 grid grid-cols-4 gap-2">
              {DIFFICULTY_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={difficulty === option.value}
                  onClick={() => setDifficulty(option.value as GameSettings["difficulty"])}
                  className="pick"
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <p className="muted text-[0.78rem]">
            {snapshot.status === "playing"
              ? "التغييرات تسري من الجولة القادمة. الجولة الجارية تحتفظ بوقتها."
              : "تُطبَّق فوراً على الغرفة."}
          </p>
        </div>

        {/* Room so the last row can scroll clear of the sticky save bar. */}
        <div aria-hidden className="h-12 shrink-0" />

        {error && (
          <p
            role="alert"
            className="rounded-[var(--radius-tile)] border-[1.5px] border-[color:var(--color-coral-200)] bg-[color:var(--color-coral-50)] px-3.5 py-2.5 text-[0.85rem] font-bold text-[color:var(--color-coral-700)]"
          >
            {error}
          </p>
        )}

        <div className="sheet-footer">
          <button
            type="button"
            className="btn-game btn-game-primary btn-game-sm"
            disabled={!canSave}
            onClick={() => void save()}
          >
            {saving ? "جارٍ الحفظ…" : "حفظ التغييرات"}
          </button>
        </div>
      </section>
    </>
  );
}

function PickRow({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: number[];
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <div>
      <span className="section-title">{label}</span>
      <div className="mt-2 grid grid-cols-4 gap-2">
        {options.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={value === option}
            onClick={() => onChange(option)}
            className="pick ltr-nums"
          >
            {option}
          </button>
        ))}
      </div>
    </div>
  );
}
