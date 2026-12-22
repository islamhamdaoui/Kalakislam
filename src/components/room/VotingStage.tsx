"use client";

/**
 * VotingStage — the suspense screen.
 *
 * Every option is a large card you can hit with a thumb. The list is shuffled on the
 * server (one order, fixed for everyone) and carries no author names, no correctness
 * and no vote counts, so nothing on screen or in the payload points at the answer.
 *
 * Live progress: the snapshot exposes WHO has voted and WHO may vote (never for what),
 * so the roster fills in as people vote and the host gets a "show results" button the
 * moment everybody eligible has voted.
 *
 * The real answer is ALWAYS one of these cards — the engine seeds it when the round
 * starts (see migration 0006). A player may vote once and never for their own answer.
 */
import { useEffect, useMemo, useState } from "react";
import { ApiFailure, castVote } from "@/lib/client/api";
import { ERROR_MESSAGES, type RoomSnapshot, type SnapshotRound } from "@/lib/validation";
import { TimerBar, remainingMs } from "@/components/TimerRing";
import { PlayerSeats } from "@/components/room/PlayerSeats";

interface VotingStageProps {
  snapshot: RoomSnapshot;
  round: SnapshotRound;
  meId: string;
  isHost: boolean;
  /** serverNow - deviceNow, ms (for the countdown). */
  clockOffset: number;
  busy: boolean;
  onAdvance: () => void;
}

export function VotingStage({
  snapshot,
  round,
  meId,
  isHost,
  clockOffset,
  busy,
  onAdvance,
}: VotingStageProps) {
  const [selected, setSelected] = useState<string | null>(null);
  const [voted, setVoted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const options = useMemo(
    () => [...(round.options ?? [])].sort((a, b) => a.display_order - b.display_order),
    [round.options],
  );

  useEffect(() => {
    setSelected(null);
    setVoted(false);
    setError(null);
  }, [round.id]);

  const votedIds = useMemo(() => new Set<string>(round.voted_player_ids ?? []), [round.voted_player_ids]);
  const eligibleIds = useMemo(
    () => new Set<string>(round.eligible_player_ids ?? []),
    [round.eligible_player_ids],
  );
  const iVoted = voted || votedIds.has(meId);
  const iEligible = eligibleIds.size === 0 || eligibleIds.has(meId);

  const voters = snapshot.players.filter((player) => votedIds.has(player.id));
  const pending = snapshot.players.filter(
    (player) => !votedIds.has(player.id) && (eligibleIds.size === 0 || eligibleIds.has(player.id)),
  );
  const everyoneVoted =
    eligibleIds.size > 0 && [...eligibleIds].every((id) => votedIds.has(id));
  const votedCount = voters.length;
  const eligibleCount = eligibleIds.size || snapshot.players.length;

  async function handleVote(answerId: string) {
    if (iVoted || submitting) return;
    setSelected(answerId);
    setSubmitting(true);
    setError(null);
    try {
      await castVote(snapshot.code, answerId);
      setVoted(true);
    } catch (caught) {
      setSelected(null);
      if (caught instanceof ApiFailure) {
        if (caught.code === "own_answer") {
          setError("لا يمكنك التصويت على إجابتك. اختر إجابة أخرى.");
        } else if (caught.code === "phase_ended") {
          setError("انتهى وقت التصويت.");
        } else if (caught.code === "already_voted") {
          setVoted(true);
        } else {
          setError(ERROR_MESSAGES[caught.code] ?? ERROR_MESSAGES.unknown);
        }
      } else {
        setError(ERROR_MESSAGES.service_unavailable);
      }
    } finally {
      setSubmitting(false);
    }
  }

  const timeUp = remainingMs(round.phase_ends_at, clockOffset) <= 0;
  const locked = iVoted || submitting || timeUp;

  return (
    <>
      <section className="card flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-3">
          <h1 className="h2">أي إجابة هي الصحيحة؟</h1>
          <span className="muted text-[0.76rem]">صوّت مرة واحدة</span>
        </div>

        <p className="rounded-[var(--radius-tile)] bg-[color:var(--color-paper-50)] px-3.5 py-3 text-[0.98rem] font-extrabold leading-relaxed text-[color:var(--color-ink-800)]">
          {round.question_text_ar}
        </p>

        <TimerBar
          endsAt={round.phase_ends_at}
          clockOffset={clockOffset}
          totalSeconds={round.vote_seconds}
        />
      </section>

      <ul className="flex flex-col gap-2.5">
        {options.map((option, index) => {
          const isSelected = selected === option.id;
          return (
            <li key={option.id} className="animate-rise stagger" style={{ ["--i" as string]: index }}>
              <button
                type="button"
                className={`choice flex items-center gap-3 ${isSelected ? "choice-selected" : ""}`}
                disabled={locked}
                onClick={() => void handleVote(option.id)}
                aria-pressed={isSelected}
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[color:var(--color-paper-100)] text-[0.82rem] font-black text-[color:var(--color-ink-600)] ltr-nums">
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1 text-start text-[1.05rem] font-extrabold leading-relaxed">
                  {option.text}
                </span>
                {isSelected && (
                  <span className="shrink-0 text-[1.1rem] text-[color:var(--color-blue-600)]">✓</span>
                )}
              </button>
            </li>
          );
        })}
      </ul>

      {iVoted && (
        <section className="animate-pop flex flex-col items-center gap-1 rounded-[var(--radius-card)] border-[1.5px] border-[color:var(--color-leaf-200)] bg-[color:var(--color-leaf-50)] px-4 py-4 text-center">
          <span className="text-2xl" aria-hidden>
            🔒
          </span>
          <p className="text-[0.98rem] font-black text-[color:var(--color-leaf-700)]">تم تسجيل صوتك</p>
          <p className="text-[0.82rem] font-semibold text-[color:var(--color-leaf-700)] opacity-80">
            لن تُعرض النتائج قبل انتهاء التصويت.
          </p>
        </section>
      )}

      {error && (
        <p
          role="alert"
          className="rounded-[var(--radius-tile)] border-[1.5px] border-[color:var(--color-sun-200)] bg-[color:var(--color-sun-50)] px-3.5 py-2.5 text-[0.85rem] font-bold text-[color:var(--color-sun-700)]"
        >
          {error}
        </p>
      )}

      {/* Live progress: who voted (names only), never for what. The round only moves on
          once everybody eligible has voted (or the clock runs out) — the host cannot skip
          a player who is still deciding. */}
      <section className="card flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="h3">من صوّت؟</h2>
          <span className="muted text-[0.78rem]">
            <span className="ltr-nums">{votedCount}</span> من{" "}
            <span className="ltr-nums">{eligibleCount}</span>
          </span>
        </div>

        <PlayerSeats
          players={snapshot.players}
          meId={meId}
          answeredIds={votedIds}
          notEligibleIds={new Set(snapshot.players.filter((p) => !eligibleIds.has(p.id)).map((p) => p.id))}
          voting
          actionLabel="صوّت"
          waitingLabel="لم يصوّت"
        />

        {everyoneVoted ? (
          isHost ? (
            <button
              type="button"
              className="btn btn-primary btn-block !min-h-13 !text-[1rem]"
              disabled={busy}
              onClick={onAdvance}
            >
              {busy ? "جارٍ كشف النتائج…" : "أظهر النتائج"}
            </button>
          ) : (
            <p className="muted text-[0.8rem] text-center">صوّت الجميع! بانتظار النتيجة…</p>
          )
        ) : pending.length > 0 ? (
          <p className="muted text-[0.78rem]">
            بانتظار: {pending.map((player) => player.name).join("، ")}
          </p>
        ) : null}
      </section>
    </>
  );
}
