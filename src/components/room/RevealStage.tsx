"use client";

/**
 * RevealStage — the payoff, and the moment the round ENDS.
 *
 * This is the screen players wait for: the truth, everybody's lie, who fell for which,
 * and what it earned. Ordered so the next action is never buried under a long scroll:
 *
 *   1. the correct answer, stamped
 *   2. the points rise — this round's gain and the new totals, animated
 *   3. the next action: pick the next category, or the host's «أعلن الفائز»
 *   4. the answers, each with its author and the names of everyone who voted for it
 *   5. the full standings for the round
 *
 * The stage scrolls itself so a long round cannot push the next round's picker away.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { RoomSnapshot, SnapshotOption, SnapshotRound } from "@/lib/validation";
import type { CategoryNode } from "@/lib/client/api";

interface RevealStageProps {
  snapshot: RoomSnapshot;
  round: SnapshotRound;
  meId: string;
  isHost: boolean;
  busy: boolean;
  isFinalRound: boolean;
  canChooseNext: boolean;
  categories: CategoryNode[];
  onNext: (categoryId: string) => void;
  onEnd: () => void;
}

type Voter = { player_id: string; player_name: string; answer_id: string; is_correct_vote: boolean };

export function RevealStage({
  snapshot,
  round,
  meId,
  isHost,
  busy,
  isFinalRound,
  canChooseNext,
  categories,
  onNext,
  onEnd,
}: RevealStageProps) {
  const [showStandings, setShowStandings] = useState(false);
  const scroller = useRef<HTMLElement | null>(null);

  // A round that ended may be taller than the phone. Scroll its own container, not the
  // page, so the header and the chat stay where they are.
  useEffect(() => {
    const node = scroller.current;
    if (node) node.scrollTop = 0;
  }, [round.id]);

  const voters = round.voters ?? [];
  const results = round.results ?? [];

  const options = useMemo(
    () =>
      [...(round.options ?? [])].sort((a, b) => {
        // The real answer first, then by how many people fell for the lie.
        const correct = Number(b.id === round.correct_option_id) - Number(a.id === round.correct_option_id);
        if (correct !== 0) return correct;
        return (b.vote_count ?? 0) - (a.vote_count ?? 0);
      }),
    [round.options, round.correct_option_id],
  );

  const myResult = results.find((row) => row.player_id === meId) ?? null;
  const byId = useMemo(() => new Map(snapshot.players.map((player) => [player.id, player])), [snapshot.players]);
  const pickable = categories.filter((category) => (category.question_count ?? 0) > 0);

  const gains = useMemo(
    () =>
      results
        .filter((row) => row.total_points > 0)
        .map((row) => ({
          playerId: row.player_id,
          name: byId.get(row.player_id)?.name ?? row.player_name,
          points: row.total_points,
          isMe: row.player_id === meId,
        }))
        .sort((a, b) => b.points - a.points),
    [results, byId, meId],
  );

  const climbed = useMemo(
    () =>
      [...results]
        .filter((row) => row.points_correct > 0 || row.points_bluff > 0)
        .sort((a, b) => b.total_points - a.total_points),
    [results],
  );

  return (
    <section
      ref={scroller}
      className="reveal-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-2"
      aria-label="نتيجة الجولة"
    >
      {/* 1 — the truth, stamped */}
      <div className="card card-hero flex flex-col items-center gap-1.5 text-center animate-pop">
        <span className="chip chip-leaf">الإجابة الصحيحة</span>
        <p className="animate-stamp text-[1.65rem] font-black leading-tight text-[color:var(--color-leaf-700)]">
          {round.correct_answer ?? "—"}
        </p>
        {round.question_text_ar && (
          <p className="text-[0.8rem] font-semibold text-[color:var(--color-ink-500)]">
            {round.question_text_ar}
          </p>
        )}
      </div>

      {/* 2 — the points rise */}
      {myResult && (
        <div
          className={`card flex items-center gap-3 !py-3 ${
            myResult.total_points > 0 ? "!border-[color:var(--color-sun-200)]" : ""
          }`}
        >
          <span
            className={`grid h-12 w-12 shrink-0 place-items-center rounded-[var(--radius-tile)] border-2 border-[color:var(--color-ink-900)] text-[1.05rem] font-black ${
              myResult.total_points > 0
                ? "bg-[color:var(--color-sun-100)] text-[color:var(--color-sun-700)]"
                : "bg-[color:var(--color-paper-100)] text-[color:var(--color-ink-500)]"
            }`}
          >
            أنت
          </span>

          <div className="min-w-0 flex-1">
            <span className="block text-[0.86rem] font-black">
              {myResult.total_points > 0 ? "نقاطك هذه الجولة" : "لا نقاط هذه الجولة"}
            </span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[0.74rem] font-bold text-[color:var(--color-ink-500)]">
              {myResult.points_correct > 0 && <span>تصويت صحيح +{myResult.points_correct}</span>}
              {myResult.points_bluff > 0 && <span>خدعت +{myResult.points_bluff}</span>}
            </span>
          </div>

          <span
            className={`animate-score ltr-nums shrink-0 text-[1.7rem] font-black leading-none ${
              myResult.total_points > 0
                ? "text-[color:var(--color-sun-600)]"
                : "text-[color:var(--color-ink-400)]"
            }`}
          >
            {myResult.total_points > 0 ? `+${myResult.total_points}` : "0"}
          </span>
        </div>
      )}

      {/* 2b — the whole board moved: who gained what */}
      {gains.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {gains.map((gain, index) => {
            const player = byId.get(gain.playerId);
            return (
              <div
                key={gain.playerId}
                className={`animate-rise stagger flex items-center gap-2.5 rounded-[var(--radius-pill)] border-[1.5px] px-3 py-1.5 ${
                  gain.isMe
                    ? "border-[color:var(--color-blue-200)] bg-[color:var(--color-blue-50)]"
                    : "border-[color:var(--color-paper-200)] bg-[color:var(--color-paper-0)]"
                }`}
                style={{ ["--i" as string]: index }}
              >
                <span className="min-w-0 flex-1 truncate text-[0.86rem] font-extrabold">
                  {gain.name}
                </span>
                <span className="chip chip-leaf !px-2 !py-0.5 !text-[0.74rem]">+{gain.points}</span>
                <span className="ltr-nums shrink-0 text-[0.9rem] font-black text-[color:var(--color-ink-700)]">
                  {player?.score ?? 0}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* 3 — the next action, always within reach */}
      {isFinalRound ? (
        <div className="card flex flex-col gap-3">
          {isHost ? (
            <>
              <p className="text-center text-[0.94rem] font-black text-[color:var(--color-ink-800)]">
                انتهت الجولات. أعلن الفائز!
              </p>
              <button
                type="button"
                className="btn btn-primary btn-block !min-h-14"
                disabled={busy}
                onClick={onEnd}
              >
                {busy ? "جارٍ الإعلان…" : "أعلن الفائز"}
              </button>
            </>
          ) : (
            <p className="muted text-center">بانتظار أن يعلن المضيف النتيجة النهائية…</p>
          )}
        </div>
      ) : (
        <div className="card flex flex-col gap-3">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="h3">الجولة {round.round_number + 1}</h2>
            <span className="muted text-[0.76rem]">
              {canChooseNext ? "اختر تصنيفاً" : "بانتظار صاحب الدور…"}
            </span>
          </div>

          {canChooseNext ? (
            <div className="grid grid-cols-2 gap-2">
              {pickable.map((category) => (
                <button
                  key={category.id}
                  type="button"
                  className="pick pick-tile"
                  disabled={busy}
                  onClick={() => onNext(category.id)}
                >
                  <span className="text-[1.15rem] leading-none" aria-hidden>
                    {category.icon ?? "🎯"}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[0.86rem] font-black leading-tight">
                      {category.name_ar}
                    </span>
                    <span className="ltr-nums block text-[0.66rem] font-extrabold opacity-75">
                      {category.question_count ?? 0} سؤال
                    </span>
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="flex items-center justify-center gap-1.5 py-2">
              <span className="dot" />
              <span className="dot" />
              <span className="dot" />
            </div>
          )}
        </div>
      )}

      {/* 4 — every answer, its author, and who voted for it */}
      <div className="card flex flex-col gap-2.5">
        <h2 className="h3">الإجابات والتصويت</h2>

        {options.map((option, index) => (
          <OptionRow
            key={option.id}
            option={option}
            isCorrect={option.id === round.correct_option_id}
            votedBy={voters.filter((vote) => vote.answer_id === option.id)}
            index={index}
            meId={meId}
          />
        ))}

        {options.length === 0 && (
          <p className="muted text-center text-[0.8rem]">لم تُسجَّل إجابات في هذه الجولة.</p>
        )}

        {options.length > 0 && (
          <p className="text-center text-[0.72rem] font-bold text-[color:var(--color-ink-400)]">
            نقطة لمن خدع لاعباً · نقطتان لمن اختار الصحيحة
          </p>
        )}
      </div>

      {/* 5 — the standings for the round */}
      <div className="card flex flex-col gap-2">
        <button
          type="button"
          className="flex items-center justify-between gap-2 text-start"
          aria-expanded={showStandings}
          onClick={() => setShowStandings((value) => !value)}
        >
          <span className="h3">ترتيب اللاعبين</span>
          <span className="chip chip-blue">{showStandings ? "إخفاء" : "إظهار"}</span>
        </button>

        <div className="flex flex-wrap gap-1.5">
          {climbed.slice(0, 3).map((row) => (
            <span key={row.player_id} className="chip chip-sun">
              {byId.get(row.player_id)?.name ?? row.player_name} ·{" "}
              <span className="ltr-nums">+{row.total_points}</span>
            </span>
          ))}
        </div>

        {showStandings && (
          <div className="flex flex-col gap-1.5">
            {[...snapshot.players]
              .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "ar"))
              .map((player, index) => {
                const row = results.find((result) => result.player_id === player.id);
                return (
                  <div
                    key={player.id}
                    className={`flex items-center gap-2.5 rounded-[var(--radius-tile)] px-3 py-1.5 ${
                      player.id === meId
                        ? "bg-[color:var(--color-blue-50)]"
                        : "bg-[color:var(--color-paper-50)]"
                    }`}
                  >
                    <span className="ltr-nums w-5 text-[0.78rem] font-black text-[color:var(--color-ink-500)]">
                      {index + 1}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[0.9rem] font-extrabold">
                      {player.name}
                    </span>
                    {row && row.total_points > 0 && (
                      <span className="chip chip-leaf !px-2 !py-0.5 !text-[0.68rem]">
                        +{row.total_points}
                      </span>
                    )}
                    <span className="ltr-nums shrink-0 text-[1rem] font-black">{player.score}</span>
                  </div>
                );
              })}
          </div>
        )}
      </div>
    </section>
  );
}

interface OptionRowProps {
  option: SnapshotOption;
  isCorrect: boolean;
  votedBy: Voter[];
  index: number;
  meId: string;
}

function OptionRow({ option, isCorrect, votedBy, index, meId }: OptionRowProps) {
  const authors = option.authors ?? [];
  const mine = authors.some((author) => author.player_id === meId);
  const iVotedHere = votedBy.some((vote) => vote.player_id === meId);

  const tone = isCorrect
    ? "border-[color:var(--color-leaf-500)] bg-[color:var(--color-leaf-50)]"
    : votedBy.length > 0
      ? "border-[color:var(--color-blue-200)] bg-[color:var(--color-blue-50)]"
      : "border-[color:var(--color-paper-200)] bg-[color:var(--color-paper-50)]";

  return (
    <div
      className={`animate-rise stagger relative rounded-[var(--radius-tile)] border-[1.5px] px-3.5 py-2.5 ${tone}`}
      style={{ ["--i" as string]: index }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-[0.98rem] font-extrabold leading-relaxed text-[color:var(--color-ink-900)]">
            {option.text}
          </p>
          <p className="mt-0.5 text-[0.74rem] font-bold text-[color:var(--color-ink-500)]">
            {isCorrect ? (
              <span className="text-[color:var(--color-leaf-700)]">الإجابة الصحيحة</span>
            ) : authors.length > 0 ? (
              <>
                {mine ? "إجابتك الكاذبة" : `كذبة ${authors.map((author) => author.player_name).join("، ")}`}
              </>
            ) : (
              "بلا كاتب"
            )}
          </p>
        </div>

        <span
          className={`chip shrink-0 !text-[0.72rem] ${
            isCorrect ? "chip-leaf" : votedBy.length > 0 ? "chip-blue" : ""
          }`}
        >
          <span className="ltr-nums">{isCorrect ? (option.vote_count ?? 0) : votedBy.length}</span> صوت
        </span>
      </div>

      {votedBy.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {votedBy.map((vote) => (
            <span
              key={vote.player_id}
              className={`chip !text-[0.7rem] ${
                vote.player_id === meId ? "chip-sun" : vote.is_correct_vote ? "chip-leaf" : ""
              }`}
            >
              {vote.player_name}
              {vote.player_id === meId ? " (أنت)" : ""}
            </span>
          ))}
        </div>
      )}

      {iVotedHere && !isCorrect && (
        <p className="mt-1.5 text-[0.7rem] font-black text-[color:var(--color-sun-700)]">
          اختَرتها أنت
        </p>
      )}
    </div>
  );
}
