"use client";

/**
 * HomeScreen — the title screen of a phone game.
 *
 * Deliberately not a landing page: no paragraphs, no feature list, no marketing
 * copy. One wordmark, two thumb-sized actions, and a settings sheet that stays
 * out of the way until you open it. Anyone who has played a party quiz knows
 * what the buttons do.
 */
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ApiFailure,
  createRoom,
  currentRoom,
  fetchCategories,
  type CategoryNode,
  type CurrentRoomSeat,
} from "@/lib/client/api";
import { loadLastRoom, loadName, saveName, savePlayer } from "@/lib/client/storage";
import { ERROR_MESSAGES, type ApiErrorCode } from "@/lib/validation";
import { ServiceStatusBanner } from "@/components/ServiceStatusBanner";

const ROUND_OPTIONS = [3, 5, 7];
const ANSWER_OPTIONS = [30, 45, 60, 90];
const VOTE_OPTIONS = [15, 20, 30, 45];
const PLAYER_OPTIONS = [4, 8, 12, 15];
const DIFFICULTY_OPTIONS = [
  { value: "mixed", label: "مختلط" },
  { value: "easy", label: "سهل" },
  { value: "medium", label: "متوسط" },
  { value: "hard", label: "صعب" },
] as const;

type Sheet = "menu" | "name" | null;

export function HomeScreen() {
  const router = useRouter();

  const [sheet, setSheet] = useState<Sheet>(null);
  const [name, setName] = useState("");
  const [resumable, setResumable] = useState<string | null>(null);
  const [seat, setSeat] = useState<CurrentRoomSeat | null>(null);

  const [categories, setCategories] = useState<CategoryNode[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [rounds, setRounds] = useState(3);
  const [answerSeconds, setAnswerSeconds] = useState(60);
  const [voteSeconds, setVoteSeconds] = useState(30);
  const [maxPlayers, setMaxPlayers] = useState(15);
  const [difficulty, setDifficulty] = useState<(typeof DIFFICULTY_OPTIONS)[number]["value"]>("mixed");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<ApiErrorCode | null>(null);

  // Remembered identity, so returning players skip the name prompt entirely.
  useEffect(() => {
    setName(loadName());
    setResumable(loadLastRoom());
  }, []);

  // A device that still holds a seat in a live game gets «متابعة اللعب» up front, rather
  // than discovering it only after tapping ابدأ لعبة.
  useEffect(() => {
    let cancelled = false;
    currentRoom()
      .then((result) => {
        if (!cancelled) setSeat(result.room);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchCategories()
      .then((nodes) => {
        if (cancelled) return;
        setCategories(nodes);
        const playable = nodes.filter((node) => (node.question_count ?? 0) > 0);
        setSelected(playable.slice(0, 3).map((node) => node.id));
      })
      .catch((caught) => {
        if (cancelled) return;
        setLoadError(caught instanceof ApiFailure ? caught.code : "service_unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const totalQuestions = useMemo(
    () =>
      (categories ?? [])
        .filter((node) => selected.includes(node.id))
        .reduce((sum, node) => sum + (node.question_count ?? 0), 0),
    [categories, selected],
  );

  const nameIsSet = name.trim().length > 0;

  if (loadError === "service_unavailable") return <ServiceStatusBanner />;

  async function handleCreate() {
    if (busy || selected.length === 0) return;
    // First launch: ask for a name, then continue straight into the room.
    if (!nameIsSet) {
      setSheet("name");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const trimmed = name.trim();
      saveName(trimmed);
      const result = await createRoom(trimmed, {
        rounds,
        answer_seconds: answerSeconds,
        vote_seconds: voteSeconds,
        max_players: maxPlayers,
        difficulty,
        category_ids: selected,
      });
      savePlayer({ roomCode: result.roomCode, playerId: result.playerId, name: trimmed });
      router.push(`/room/${result.roomCode}`);
    } catch (caught) {
      setBusy(false);
      setError(
        caught instanceof ApiFailure
          ? (ERROR_MESSAGES[caught.code] ?? ERROR_MESSAGES.unknown)
          : ERROR_MESSAGES.service_unavailable,
      );
    }
  }

  function handleNameConfirm() {
    if (!nameIsSet) return;
    saveName(name.trim());
    if (sheet === "name") {
      setSheet(null);
      void handleCreate();
    } else {
      setSheet(null);
    }
  }

  function toggleCategory(id: string) {
    setSelected((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  }

  return (
    <main className="game-screen dot-field">
      {/* ── top strip: settings, on the far edge ─────────────────────── */}
      <div className="flex justify-end">
        <button
          type="button"
          className="icon-btn"
          aria-label="الإعدادات"
          onClick={() => setSheet("menu")}
        >
          <GearIcon />
        </button>
      </div>

      {/* ── middle: the whole identity, one lockup ───────────────────── */}
      <div className="flex flex-1 flex-col items-center justify-center gap-5 text-center">
        <span className="relative inline-grid">
          <span className="hero-tile animate-bob" aria-hidden>
            ؟
            <span className="hero-badge">+2</span>
          </span>
        </span>

        <div className="flex flex-col items-center gap-2.5">
          <h1 className="wordmark animate-pop">
            <span className="text-[color:var(--color-blue-600)]">ت</span>
            <span className="text-[color:var(--color-ink-900)]">حَدّي</span>
          </h1>
          <p className="text-[0.98rem] font-extrabold text-[color:var(--color-ink-500)]">
            اكذب… وإلا فضحك التصويت
          </p>
        </div>
      </div>

      {/* ── bottom: the two actions ──────────────────────────────────── */}
      <div className="flex flex-col gap-3 pb-1">
        {seat && (
          <div className="flex items-center justify-between gap-3 rounded-[1.1rem] border-[2.5px] border-[color:var(--color-ink-900)] bg-[color:var(--color-sun-50)] px-3.5 py-2.5">
            <span className="min-w-0">
              <span className="block text-[0.7rem] font-extrabold text-[color:var(--color-ink-500)]">
                {seat.status === "playing" ? "لعبتك جارية" : "غرفتك في الانتظار"}
              </span>
              <span className="ltr-nums block text-[1.05rem] font-black">{seat.roomCode}</span>
            </span>
            <button
              type="button"
              className="btn btn-primary !min-h-10 shrink-0 !px-4 !text-[0.84rem]"
              onClick={() => router.push(`/room/${seat.roomCode}`)}
            >
              متابعة اللعب
            </button>
          </div>
        )}

        {error && (
          <p
            role="alert"
            className="rounded-[1.1rem] border-[2.5px] border-[color:var(--color-ink-900)] bg-[color:var(--color-coral-50)] px-4 py-2.5 text-center text-[0.9rem] font-extrabold text-[color:var(--color-coral-700)]"
          >
            {error}
          </p>
        )}

        <button
          type="button"
          className="btn-game btn-game-primary"
          disabled={busy}
          onClick={() => void handleCreate()}
        >
          {busy ? (
            "…"
          ) : (
            <>
              <PlayIcon />
              ابدأ لعبة
            </>
          )}
        </button>

        <button
          type="button"
          className="btn-game"
          onClick={() => router.push(resumable ? `/join?code=${resumable}` : "/join")}
        >
          <KeyIcon />
          انضم برمز
        </button>
      </div>

      {/* ── settings sheet ───────────────────────────────────────────── */}
      {sheet === "menu" && (
        <>
          <div
            className="sheet-backdrop"
            role="presentation"
            onClick={() => setSheet(null)}
          />
          <section
            className="sheet"
            role="dialog"
            aria-modal="true"
            aria-label="إعدادات الغرفة"
          >
            <span className="sheet-grip" aria-hidden />

            <div className="flex items-center justify-between">
              <h2 className="text-[1.3rem] font-black">إعدادات الغرفة</h2>
              <button
                type="button"
                className="icon-btn !h-11 !w-11"
                aria-label="إغلاق"
                onClick={() => setSheet(null)}
              >
                <CloseIcon />
              </button>
            </div>

            {/* Who is playing — one tap to change the remembered name */}
            <button
              type="button"
              onClick={() => setSheet("name")}
              className="flex items-center justify-between gap-3 rounded-[1.15rem] border-[2.5px] border-[color:var(--color-ink-900)] bg-[color:var(--color-paper-0)] px-3.5 py-3 text-start"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <span className="avatar !h-10 !w-10 !rounded-[0.8rem] !bg-[color:var(--color-blue-500)] !text-[0.95rem]">
                  {nameIsSet ? [...name.trim()].slice(0, 2).join("") : "؟"}
                </span>
                <span className="min-w-0">
                  <span className="block text-[0.7rem] font-extrabold text-[color:var(--color-ink-500)]">
                    اسمك
                  </span>
                  <span className="block truncate text-[1.02rem] font-black">
                    {nameIsSet ? name : "اضغط للكتابة"}
                  </span>
                </span>
              </span>
              <span className="shrink-0 text-[0.78rem] font-extrabold text-[color:var(--color-blue-600)]">
                تعديل
              </span>
            </button>

            {/* Categories */}
            <div>
              <div className="mb-2 flex items-baseline justify-between">
                <span className="section-title">التصنيفات</span>
                <span className="ltr-nums text-[0.78rem] font-extrabold text-[color:var(--color-ink-500)]">
                  {totalQuestions} سؤال
                </span>
              </div>

              {categories === null ? (
                <div className="grid grid-cols-2 gap-2">
                  {Array.from({ length: 6 }).map((_, index) => (
                    <div key={index} className="skeleton h-[3.6rem] w-full" />
                  ))}
                </div>
              ) : (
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
                              active
                                ? "text-white/75"
                                : "text-[color:var(--color-ink-500)]"
                            }`}
                          >
                            {node.question_count ?? 0} سؤال
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {selected.length === 0 && (
                <p className="mt-2 text-[0.82rem] font-extrabold text-[color:var(--color-sun-700)]">
                  اختر تصنيفاً واحداً على الأقل.
                </p>
              )}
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
            <PickRow
              label="اللاعبون"
              options={PLAYER_OPTIONS}
              value={maxPlayers}
              onChange={setMaxPlayers}
            />

            <div>
              <span className="section-title">الصعوبة</span>
              <div className="mt-2 grid grid-cols-4 gap-2">
                {DIFFICULTY_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={difficulty === option.value}
                    onClick={() => setDifficulty(option.value)}
                    className="pick"
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="sheet-footer">
              <button
                type="button"
                className="btn-game btn-game-primary btn-game-sm"
                onClick={() => {
                  setSheet(null);
                  void handleCreate();
                }}
                disabled={busy || selected.length === 0}
              >
                ابدأ لعبة
              </button>
            </div>
          </section>
        </>
      )}

      {/* ── name sheet (also used on first launch) ───────────────────── */}
      {sheet === "name" && (
        <>
          <div
            className="sheet-backdrop"
            role="presentation"
            onClick={() => setSheet(null)}
          />
          <section
            className="sheet"
            role="dialog"
            aria-modal="true"
            aria-label="اسمك"
          >
            <span className="sheet-grip" aria-hidden />
            <h2 className="text-[1.3rem] font-black">بأي اسم تلعب؟</h2>
            <input
              className="field !min-h-16 !text-[1.3rem] !font-black"
              placeholder="اسمك"
              value={name}
              maxLength={24}
              autoFocus
              autoComplete="nickname"
              enterKeyHint="go"
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") handleNameConfirm();
              }}
            />
            <button
              type="button"
              className="btn-game btn-game-primary btn-game-sm"
              disabled={!nameIsSet}
              onClick={handleNameConfirm}
            >
              تم
            </button>
          </section>
        </>
      )}
    </main>
  );
}

/* ──────────────────────────────────────────────────────────────────────── */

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

/* Small inline SVGs: no icon font, no image request, no emoji rendering
   differences between Android and iOS. */

function GearIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"
        stroke="currentColor"
        strokeWidth="2.4"
      />
      <path
        d="M19.4 13.4a7.7 7.7 0 0 0 0-2.8l1.7-1.2-1.9-3.3-2 .8a7.9 7.9 0 0 0-2.4-1.4L14.4 3h-3.8l-.4 2.5c-.9.3-1.7.8-2.4 1.4l-2-.8L3.9 9.4l1.7 1.2a7.7 7.7 0 0 0 0 2.8L3.9 14.6l1.9 3.3 2-.8c.7.6 1.5 1.1 2.4 1.4l.4 2.5h3.8l.4-2.5c.9-.3 1.7-.8 2.4-1.4l2 .8 1.9-3.3-1.7-1.2Z"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M8 5.5v13l11-6.5L8 5.5Z" fill="currentColor" />
    </svg>
  );
}

function KeyIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="8" cy="12" r="4.2" stroke="currentColor" strokeWidth="2.4" />
      <path d="M12.2 12H21m-3 0v3.4M21 12v3.4" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
