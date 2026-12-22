"use client";

/**
 * PlayerSeats — the room roster as a compact grid of characters (Kalak-style).
 *
 * With up to 15 players a one-row-per-player list eats the whole screen, so the roster
 * is a 4-up grid of square avatars: initials inside a rounded tile, the name underneath,
 * and a small floating status label pinned to the avatar corner (ready / not yet / voted
 * / couldn't vote) instead of a text column per player.
 *
 * It only ever renders names, ids and *progress* — the server never tells the client
 * what anybody wrote or voted for until the reveal.
 */
import { useState } from "react";
import type { SnapshotPlayer } from "@/lib/validation";

export interface PlayerSeatsProps {
  players: SnapshotPlayer[];
  meId: string;
  /** Progress set: during answering, ids that submitted; during voting, ids that voted. */
  answeredIds?: Set<string>;
  /** During voting: players who cannot vote this round (they wrote every option). */
  notEligibleIds?: Set<string>;
  /** Label for a player who has acted ("تم" by default). */
  actionLabel?: string;
  /** Label for a player still acting ("…" by default; "لم يصوّت" during voting). */
  waitingLabel?: string;
  /** If set, the progress set means "voted" (blue accents instead of green). */
  voting?: boolean;
  showScores?: boolean;
  onKick?: (playerId: string) => void;
  isHost?: boolean;
  inLobby?: boolean;
}

function initials(name: string): string {
  const clean = name.trim();
  if (!clean) return "؟";
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return [...parts[0]!].slice(0, 2).join("");
  return [...parts[0]!][0]! + [...parts[1]!][0]!;
}

export function PlayerSeats({
  players,
  meId,
  answeredIds,
  notEligibleIds,
  actionLabel = "تم",
  waitingLabel = "لم يجب",
  voting = false,
  showScores = false,
  onKick,
  isHost = false,
  inLobby = false,
}: PlayerSeatsProps) {
  // Kick is two taps, not fifteen little ✕ badges: the host taps an avatar to select
  // it, then confirms. Keeps the grid clean with 15 players in it.
  const [pendingKick, setPendingKick] = useState<string | null>(null);
  const canManageKicks = Boolean(isHost && inLobby && onKick);

  return (
    <>
    <ul className="seats-grid">
      {players.map((player, index) => {
        const isMe = player.id === meId;
        const acted = answeredIds?.has(player.id) ?? false;
        const excluded = notEligibleIds?.has(player.id) ?? false;
        const canKick = canManageKicks && !player.is_host && !isMe;
        const selected = pendingKick === player.id;
        const tracking = Boolean(answeredIds);

        // Floating label: only when we are tracking progress in a phase.
        const statusLabel = tracking ? (acted ? actionLabel : excluded ? "لا يصوّت" : waitingLabel) : null;
        const statusTone = tracking ? (acted ? (voting ? "vote" : "ok") : excluded ? "off" : "wait") : null;

        return (
          <li
            key={player.id}
            className={`seat-cell animate-seat stagger ${isMe ? "seat-cell-me" : ""}`}
            style={{ ["--i" as string]: index }}
          >
            <span
              className={`seat-avatar ${player.is_host ? "seat-avatar-host" : ""} ${
                selected ? "seat-avatar-selected" : ""
              }`}
              aria-hidden
              onClick={canKick ? () => setPendingKick(selected ? null : player.id) : undefined}
              role={canKick ? "button" : undefined}
              aria-label={canKick ? `تحديد ${player.name}` : undefined}
            >
              {initials(player.name)}

              {player.is_host && (
                <span className="seat-crown" title="المضيف">
                  ★
                </span>
              )}

              {statusLabel && (
                <span className={`seat-tag seat-tag-${statusTone}`}>{statusLabel}</span>
              )}
            </span>

            <span className="seat-name" title={player.name}>
              {player.name}
            </span>

            {showScores ? (
              <span className="seat-score ltr-nums">{player.score}</span>
            ) : (
              <span className="flex items-center gap-1">
                <span
                  className={`dot-live seat-dot ${player.is_connected ? "" : "dot-off"}`}
                  aria-hidden
                />
                {isMe && <span className="seat-me-tag">أنت</span>}
              </span>
            )}
          </li>
        );
      })}
    </ul>

    {pendingKick && canManageKicks && (
      <div className="kick-confirm animate-pop">
        <span className="min-w-0 flex-1 truncate text-[0.82rem] font-extrabold">
          إزالة {players.find((player) => player.id === pendingKick)?.name}؟
        </span>
        <button
          type="button"
          className="btn btn-ghost btn-sm !min-h-9 !px-3 !text-[0.78rem]"
          onClick={() => setPendingKick(null)}
        >
          إلغاء
        </button>
        <button
          type="button"
          className="btn btn-danger btn-sm !min-h-9 !px-3 !text-[0.78rem]"
          onClick={() => {
            onKick!(pendingKick);
            setPendingKick(null);
          }}
        >
          إزالة
        </button>
      </div>
    )}
    </>
  );
}
