"use client";

/**
 * ChoosingStage — the category picker.
 *
 * Shown before round 1 and after every reveal. Everyone sees the list; only the
 * current challenger (or the host as a fallback) can tap. That is the "rotating
 * challenger picks the category" rule, made visible: the challenger's name is the
 * headline, so it is obvious whose turn it is.
 */
import { useMemo } from "react";
import type { RoomSnapshot } from "@/lib/validation";
import type { CategoryNode } from "@/lib/client/api";

interface ChoosingStageProps {
  snapshot: RoomSnapshot;
  meId: string;
  canChoose: boolean;
  isHost: boolean;
  busy: boolean;
  categories: CategoryNode[];
  onPick: (categoryId: string) => void;
}

export function ChoosingStage({
  snapshot,
  meId,
  canChoose,
  busy,
  categories,
  onPick,
}: ChoosingStageProps) {
  const phase = snapshot.round?.phase ?? null;
  const currentChallenger =
    snapshot.players.find((player) => player.id === snapshot.round?.challenger_player_id) ?? null;
  const roomChallenger =
    snapshot.players.find((player) => player.id === snapshot.challenger_player_id) ?? null;

  // After a reveal, the next challenger is the next player in join order.
  const nextChallenger = useMemo(() => {
    if (phase !== "reveal") return roomChallenger;
    const order = snapshot.players;
    const base = currentChallenger ?? roomChallenger;
    if (!base) return roomChallenger;
    const at = order.findIndex((player) => player.id === base.id);
    return at < 0 ? base : (order[(at + 1) % order.length] ?? base);
  }, [phase, roomChallenger, currentChallenger, snapshot.players]);

  const nextRoundNumber = snapshot.round_number + 1;
  const totalRounds = snapshot.settings.rounds;
  const pickable = categories.filter((category) => (category.question_count ?? 0) > 0);
  const challengerIsMe = nextChallenger?.id === meId;

  return (
    <>
      <section className="card card-hero flex flex-col items-center gap-2 text-center animate-pop">
        <span className="chip chip-blue">
          الجولة <span className="ltr-nums">{nextRoundNumber}</span> من{" "}
          <span className="ltr-nums">{totalRounds}</span>
        </span>

        {nextChallenger ? (
          <>
            <span className="avatar !h-14 !w-14 !rounded-2xl !text-[1.05rem] animate-pop" aria-hidden>
              {[...nextChallenger.name.trim()].slice(0, 2).join("")}
            </span>
            <h1 className="h2">
              {challengerIsMe ? "دورك في اختيار التصنيف" : `${nextChallenger.name} يختار التصنيف`}
            </h1>
            <p className="muted max-w-[22rem]">
              {canChoose
                ? "اختر التصنيف الذي ستُسحب منه أسئلة هذه الجولة."
                : "كل لاعب يختار التصنيف بالترتيب. انتظر دورك."}
            </p>
          </>
        ) : (
          <h1 className="h2">اختيار التصنيف</h1>
        )}
      </section>

      <ul className="flex flex-col gap-2.5">
        {pickable.map((category, index) => (
          <li key={category.id} className="animate-rise stagger" style={{ ["--i" as string]: index }}>
            <button
              type="button"
              disabled={!canChoose || busy}
              onClick={() => onPick(category.id)}
              className="choice flex items-center gap-3 !py-3.5 disabled:opacity-50"
            >
              <span
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[color:var(--color-paper-100)] text-xl"
                aria-hidden
              >
                {category.icon ?? "🎯"}
              </span>
              <span className="min-w-0 flex-1 text-start">
                <span className="block truncate text-[1.02rem] font-extrabold">{category.name_ar}</span>
                <span className="block text-[0.76rem] font-semibold text-[color:var(--color-ink-500)]">
                  <span className="ltr-nums">{category.question_count ?? 0}</span> سؤال متاح
                </span>
              </span>
              {canChoose && <span className="text-[1.2rem] text-[color:var(--color-blue-600)]">‹</span>}
            </button>
          </li>
        ))}

        {pickable.length === 0 && (
          <li className="card text-center">
            <p className="muted">
              لا توجد أسئلة في تصنيفات هذه الغرفة. أضف أسئلة من لوحة الإدارة ثم أعد إنشاء الغرفة.
            </p>
          </li>
        )}
      </ul>

      {canChoose && pickable.length > 0 && (
        <p className="muted text-center text-[0.78rem]">
          يبدأ وقت الإجابة فور اختيارك للتصنيف.
        </p>
      )}
    </>
  );
}
