"use client";

/**
 * TimerBar — the countdown. A full-width bar with the seconds printed beside it,
 * because the countdown is the single most important thing on a timed screen and a
 * thin ring in a corner is easy to miss on a phone.
 *
 * PERFORMANCE: the bar owns its own clock. It takes the server's `phaseEndsAt` and the
 * clock offset, ticks internally, and never asks the parent to re-render — so the 4 Hz
 * countdown animated in the corner no longer re-renders the answer form, the chat and
 * the roster on every tick (which is what made typing on a phone feel laggy).
 */
import { useEffect, useState } from "react";

interface TimerBarProps {
  /** ISO timestamp from the server snapshot (round.phase_ends_at). */
  endsAt: string | null | undefined;
  /** serverNow - deviceNow, in ms (snapshot.server_time vs Date.now()). */
  clockOffset: number;
  /** Length of the phase in seconds; only used for the bar's full width. */
  totalSeconds?: number;
  /** Called once when the countdown reaches zero. */
  onExpire?: () => void;
}

export function TimerBar({ endsAt, clockOffset, totalSeconds, onExpire }: TimerBarProps) {
  const [msLeft, setMsLeft] = useState(() => computeRemaining(endsAt, clockOffset));
  const [fired, setFired] = useState(false);

  useEffect(() => {
    // Recompute immediately when the phase (or the offset) changes.
    setFired(false);
    setMsLeft(computeRemaining(endsAt, clockOffset));
    if (!endsAt) return;

    const tick = window.setInterval(() => {
      setMsLeft(computeRemaining(endsAt, clockOffset));
    }, 250);
    return () => window.clearInterval(tick);
  }, [endsAt, clockOffset]);

  const seconds = Math.ceil(msLeft / 1000);

  useEffect(() => {
    if (!endsAt || fired) return;
    if (msLeft <= 0) {
      setFired(true);
      onExpire?.();
    }
  }, [endsAt, fired, msLeft, onExpire]);

  const total = Math.max(1, totalSeconds ?? Math.max(seconds, 1));
  const ratio = Math.max(0, Math.min(1, msLeft / (total * 1000)));
  const urgent = seconds <= 5 && msLeft > 0;

  return (
    <div className="flex items-center gap-3">
      <div className="timer-track flex-1" role="presentation">
        <div
          className="timer-fill"
          data-urgent={urgent}
          style={{ width: `${(ratio * 100).toFixed(2)}%` }}
        />
      </div>
      <span
        className={`ltr-nums w-12 shrink-0 text-end text-[1.05rem] font-black leading-none ${
          urgent ? "text-[color:var(--color-coral-600)]" : "text-[color:var(--color-ink-700)]"
        }`}
        aria-live="off"
      >
        {Math.max(0, seconds)}ث
      </span>
    </div>
  );
}

/** Milliseconds left in the phase, from the server's timestamp and the clock offset. */
function computeRemaining(endsAt: string | null | undefined, clockOffset: number): number {
  if (!endsAt) return 0;
  const ends = new Date(endsAt).getTime();
  if (Number.isNaN(ends)) return 0;
  return Math.max(0, ends - (Date.now() + clockOffset));
}

/** Exported for callers that need the same number without mounting the bar. */
export function remainingMs(endsAt: string | null | undefined, clockOffset: number): number {
  return computeRemaining(endsAt, clockOffset);
}
