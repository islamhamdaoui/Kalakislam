"use client";

/**
 * AnswerStage — the question and the answer box.
 *
 * Flow the player actually experiences:
 *   1. Type an answer, send.
 *   2. If it is WRONG -> you are done. Wait for the others.
 *      If it is RIGHT -> a green card tells you so, and asks for a BLUFF: you must
 *      write one more answer that will fool the others. (A correct answer is never
 *      stored as your option, so you can still vote for the real one at voting time.)
 *   3. Once your bluff is in, you are done.
 *
 * Only the submitter sees the green state: the answer response is personal, and the
 * room-wide snapshot never says who guessed correctly.
 */
import { useMemo, useRef, useState } from "react";
import { ApiFailure, submitAnswer } from "@/lib/client/api";
import { ERROR_MESSAGES, type RoomSnapshot, type SnapshotRound } from "@/lib/validation";
import { TimerBar, remainingMs } from "@/components/TimerRing";
import { PlayerSeats } from "@/components/room/PlayerSeats";

interface AnswerStageProps {
  snapshot: RoomSnapshot;
  round: SnapshotRound;
  meId: string;
  isHost: boolean;
  /** serverNow - deviceNow, ms (for the countdown). */
  clockOffset: number;
  busy: boolean;
  onAdvance: () => void;
}

export function AnswerStage({
  snapshot,
  round,
  meId,
  clockOffset,
}: AnswerStageProps) {
  const [answer, setAnswer] = useState("");
  const [submitting, setSubmitting] = useState(false);
  /** true once the server told us our first submission was the real answer */
  const [guessedCorrect, setGuessedCorrect] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const roundIdRef = useRef(round.id);

  // A new round resets the form IN THE SAME RENDER, not in an effect: a stale
  // `submitted` flag from the previous round used to survive one render and leave the
  // fresh answer box disabled with the old answer still typed in it.
  if (roundIdRef.current !== round.id) {
    roundIdRef.current = round.id;
    setAnswer("");
    setSubmitted(false);
    setGuessedCorrect(false);
    setError(null);
    setSubmitting(false);
  }

  const answeredIds = useMemo(
    () => new Set<string>(round.answered_player_ids ?? []),
    [round.answered_player_ids],
  );
  const iAnswered = answeredIds.has(meId);
  const activePlayers = snapshot.players.filter(
    (player) => player.is_connected || answeredIds.has(player.id),
  );
  const answeredCount = snapshot.players.filter((player) => answeredIds.has(player.id)).length;
  const allAnswered = snapshot.players.length > 0 && answeredCount >= snapshot.players.length;

  const timeUp = remainingMs(round.phase_ends_at, clockOffset) <= 0;

  async function handleSubmit() {
    const trimmed = answer.trim();
    if (!trimmed || submitting || submitted || timeUp) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await submitAnswer(snapshot.code, trimmed);
      if (result.correct) {
        // The real answer: ack it in green and ask for a bluff. The slot is still open.
        setGuessedCorrect(true);
        setAnswer("");
        inputRef.current?.focus();
        return;
      }
      setSubmitted(true);
    } catch (caught) {
      if (caught instanceof ApiFailure) {
        if (caught.code === "phase_ended") {
          setError("انتقلت الجولة إلى التصويت قبل إرسال إجابتك.");
        } else if (caught.code === "already_answered") {
          setSubmitted(true);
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

  const locked = submitted || iAnswered;
  const canHitEnter = answer.trim().length > 0 && !locked && !timeUp && !submitting;

  /** True on the "write a bluff" step: the first answer was correct. */
  const writingBluff = guessedCorrect && !locked;

  return (
    <>
      <section className="card card-hero flex flex-col gap-4 animate-pop">
        <div className="flex items-center gap-2">
          {round.category && (
            <span className="chip chip-blue">
              <span aria-hidden>{round.category.icon ?? "🎯"}</span>
              {round.category.name_ar}
            </span>
          )}
          <span className="chip chip-sun">
            دور <span className="font-black">{round.challenger_player_id === meId ? "أنت" : "لاعب"}</span>
          </span>
        </div>

        <p className="text-[1.35rem] font-black leading-[1.55] text-[color:var(--color-ink-900)]">
          {round.question_text_ar ?? "…"}
        </p>

        <TimerBar
          endsAt={round.phase_ends_at}
          clockOffset={clockOffset}
          totalSeconds={round.answer_seconds}
        />
      </section>

      {locked ? (
        <section className="card flex flex-col items-center gap-2 text-center animate-pop">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[color:var(--color-leaf-50)] text-3xl">
            ✓
          </span>
          <h2 className="h2 text-[color:var(--color-leaf-700)]">
            {guessedCorrect ? "أجبت بشكل صحيح" : "تم إرسال إجابتك"}
          </h2>
          <p className="muted max-w-[22rem]">
            {allAnswered ? "أجاب الجميع. جاهزون للتصويت." : "بانتظار بقية اللاعبين…"}
          </p>
        </section>
      ) : (
        <section className="card flex flex-col gap-3">
          {writingBluff && (
            <div className="flex items-start gap-3 rounded-[var(--radius-tile)] border-[1.5px] border-[color:var(--color-leaf-200)] bg-[color:var(--color-leaf-50)] px-3.5 py-3">
              <span className="text-2xl leading-none" aria-hidden>
                🎯
              </span>
              <div className="min-w-0">
                <p className="text-[0.98rem] font-black text-[color:var(--color-leaf-700)]">
                  إجابتك صحيحة!
                </p>
                <p className="text-[0.82rem] font-bold leading-relaxed text-[color:var(--color-leaf-700)] opacity-90">
                  اكتب إجابة كاذبة لتخدع الآخرين.
                </p>
              </div>
            </div>
          )}

          <label className="label" htmlFor="answer-input">
            {writingBluff ? "اكتب إجابتك الكاذبة" : "إجابتك"}
          </label>
          <input
            id="answer-input"
            ref={inputRef}
            className="field !min-h-14 !text-[1.15rem]"
            placeholder={writingBluff ? "إجابة تبدو معقولة…" : "اكتب هنا…"}
            value={answer}
            maxLength={120}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="send"
            disabled={timeUp || submitting}
            onChange={(event) => setAnswer(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && canHitEnter) void handleSubmit();
            }}
          />

          <button
            type="button"
            className="btn btn-primary btn-block !min-h-14 !text-[1.05rem]"
            disabled={!canHitEnter}
            onClick={() => void handleSubmit()}
          >
            {submitting
              ? "جارٍ الإرسال…"
              : timeUp
                ? "انتهى الوقت"
                : writingBluff
                  ? "أرسل الإجابة الكاذبة"
                  : "إرسال الإجابة"}
          </button>

          {error && (
            <p
              role="alert"
              className="rounded-2xl border-[1.5px] border-[color:var(--color-coral-200)] bg-[color:var(--color-coral-50)] px-3.5 py-2.5 text-[0.85rem] font-bold text-[color:var(--color-coral-700)]"
            >
              {error}
            </p>
          )}
        </section>
      )}

      <section className="card flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="h3">من أجاب؟</h2>
          <span className="muted text-[0.78rem]">
            <span className="ltr-nums">{answeredCount}</span> من{" "}
            <span className="ltr-nums">{snapshot.players.length}</span>
          </span>
        </div>

        <PlayerSeats players={activePlayers} meId={meId} answeredIds={answeredIds} />
      </section>
    </>
  );
}
