"use client";

/**
 * FinalStage — the winner screen: the podium, the full standings and Play Again.
 */
import { useMemo } from "react";
import Link from "next/link";
import type { RoomSnapshot } from "@/lib/validation";

interface FinalStageProps {
  snapshot: RoomSnapshot;
  meId: string;
  isHost: boolean;
  busy: boolean;
  onPlayAgain: () => void;
}

const MEDALS = ["🥇", "🥈", "🥉"];

export function FinalStage({ snapshot, meId, isHost, busy, onPlayAgain }: FinalStageProps) {
  const leaderboard = useMemo(
    () => [...snapshot.players].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "ar")),
    [snapshot.players],
  );
  const winner = leaderboard[0];
  const iWon = winner?.id === meId;
  const myPlace = leaderboard.findIndex((player) => player.id === meId) + 1;
  const myScore = myPlace > 0 ? (leaderboard[myPlace - 1]?.score ?? 0) : 0;

  return (
    <>
      <section className="card card-hero flex flex-col items-center gap-2.5 text-center animate-pop">
        <span className="text-5xl animate-drift" aria-hidden>
          {iWon ? "🏆" : "🎯"}
        </span>

        {winner ? (
          <>
            <p className="text-[0.88rem] font-extrabold text-[color:var(--color-ink-500)]">الفائز</p>
            <h1 className="animate-stamp text-[1.9rem] font-black leading-tight text-[color:var(--color-blue-700)]">
              {winner.name}
            </h1>
            <p className="muted">
              {iWon
                ? "مبروك! جمعت أعلى عدد من النقاط."
                : myPlace > 0
                  ? `أنهيت اللعبة في المركز ${myPlace} برصيد ${myScore} نقطة.`
                  : "شكراً للعب مع أصدقائك."}
            </p>
          </>
        ) : (
          <h1 className="h1">انتهت اللعبة</h1>
        )}

        <span className="chip chip-sun !px-3.5 !py-1.5 !text-[0.92rem]">
          أعلى رصيد: <span className="ltr-nums font-black">{winner?.score ?? 0}</span> نقطة
        </span>
      </section>

      <section className="card flex flex-col gap-2">
        <h2 className="h3">الترتيب النهائي</h2>
        {leaderboard.map((player, index) => (
          <div
            key={player.id}
            className={`flex items-center gap-3 rounded-[var(--radius-tile)] px-3 py-2.5 ${
              player.id === meId
                ? "bg-[color:var(--color-blue-50)]"
                : "bg-[color:var(--color-paper-50)]"
            }`}
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[color:var(--color-paper-200)] text-[0.9rem] font-black ltr-nums">
              {MEDALS[index] ?? index + 1}
            </span>
            <span className="min-w-0 flex-1 truncate text-[1rem] font-extrabold">
              {player.name}
              {player.is_host ? " (المضيف)" : ""}
            </span>
            <span className="ltr-nums shrink-0 text-[1.2rem] font-black">{player.score}</span>
          </div>
        ))}
      </section>

      {isHost ? (
        <div className="flex flex-col gap-2.5">
          <button
            type="button"
            className="btn btn-primary btn-block !min-h-14"
            disabled={busy}
            onClick={onPlayAgain}
          >
            {busy ? "جارٍ التحضير…" : "العب مرة أخرى مع نفس المجموعة"}
          </button>
          <Link href="/" className="btn btn-ghost btn-block">
            غرفة جديدة
          </Link>
        </div>
      ) : (
        <section className="card flex flex-col items-center gap-3 text-center">
          <div className="flex items-center gap-1.5 py-1">
            <span className="dot" />
            <span className="dot" />
            <span className="dot" />
          </div>
          <p className="muted">بانتظار قرار المضيف: جولة أخرى أو غرفة جديدة.</p>
          <Link href="/" className="btn btn-ghost btn-block">
            الصفحة الرئيسية
          </Link>
        </section>
      )}
    </>
  );
}
