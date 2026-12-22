"use client";

/**
 * JoinClient — the "enter the code" screen.
 *
 * Same game shell as the title screen: chunky outlined field, one big thumb
 * button, almost no copy. Arriving from a shared link or QR prefills the code.
 */
import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ApiFailure, abandonRoom, currentRoom, joinRoom, type CurrentRoomSeat } from "@/lib/client/api";
import { loadName, saveName, savePlayer } from "@/lib/client/storage";
import { ERROR_MESSAGES } from "@/lib/validation";

export function JoinClient() {
  const router = useRouter();
  const params = useSearchParams();
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seat, setSeat] = useState<CurrentRoomSeat | null>(null);
  const [leavingSeat, setLeavingSeat] = useState(false);

  useEffect(() => {
    const prefill = params.get("code") ?? params.get("room") ?? "";
    if (prefill) setCode(prefill.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6));
    const stored = loadName();
    if (stored) setName(stored);
  }, [params]);

  // Already in a game on this device? Say so, and offer the way back in — instead of
  // failing after the player has typed the code and their name.
  useEffect(() => {
    let cancelled = false;
    currentRoom()
      .then((result) => {
        if (!cancelled && result.room) setSeat(result.room);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const codeReady = code.length === 6;
  const canJoin = codeReady && name.trim().length >= 1 && !joining;

  async function handleJoin() {
    if (!canJoin) return;
    setJoining(true);
    setError(null);
    try {
      const trimmed = name.trim();
      saveName(trimmed);
      const result = await joinRoom(code, trimmed);
      savePlayer({ roomCode: result.roomCode, playerId: result.playerId, name: trimmed });
      router.push(`/room/${result.roomCode}`);
    } catch (caught) {
      setJoining(false);
      if (caught instanceof ApiFailure && caught.code === "in_other_room") {
        // The seat is live in another room: show it and offer the way back.
        const current = await currentRoom().catch(() => null);
        if (current?.room) setSeat(current.room);
      }
      setError(
        caught instanceof ApiFailure
          ? (ERROR_MESSAGES[caught.code] ?? ERROR_MESSAGES.unknown)
          : ERROR_MESSAGES.service_unavailable,
      );
    }
  }

  // Explicitly abandon the old seat, then take the code the player typed.
  async function handleLeaveSeatAndJoin() {
    if (!seat || !canJoin || leavingSeat) return;
    setLeavingSeat(true);
    setError(null);
    try {
      await abandonRoom(seat.roomCode);
      setSeat(null);
      setLeavingSeat(false);
      await handleJoin();
    } catch {
      setLeavingSeat(false);
    }
  }

  return (
    <main className="game-screen dot-field">
      <div className="flex justify-start">
        <button type="button" className="icon-btn" aria-label="رجوع" onClick={() => router.push("/")}>
          <ArrowIcon />
        </button>
      </div>

      <div className="flex flex-1 flex-col justify-center gap-5">
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="hero-tile !h-20 !w-20 !rounded-[1.5rem] !text-[2.4rem]" aria-hidden>
            #
          </span>
          <h1 className="text-[2rem] font-black leading-tight">عندك رمز؟</h1>
        </div>

        {seat && (
          <div className="card card-hero flex flex-col items-center gap-2.5 text-center animate-pop">
            <span className="chip chip-sun">أنت داخل لعبة</span>
            <p className="ltr-nums text-[1.9rem] font-black leading-none tracking-wide">
              {seat.roomCode}
            </p>
            <p className="muted text-[0.82rem]">
              {seat.status === "playing" ? "اللعبة جارية الآن" : "الغرفة في الانتظار"}
              {seat.playerName ? ` · ${seat.playerName}` : ""}
            </p>
            <button
              type="button"
              className="btn btn-primary btn-block !min-h-14"
              onClick={() => router.push(`/room/${seat.roomCode}`)}
            >
              متابعة اللعب
            </button>
          </div>
        )}

        <div className="flex flex-col gap-3">
          <input
            className="game-field game-field-code"
            placeholder="ABC234"
            value={code}
            aria-label="رمز الغرفة"
            inputMode="text"
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={6}
            onChange={(event) =>
              setCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))
            }
            onKeyDown={(event) => {
              if (event.key === "Enter" && canJoin) void handleJoin();
            }}
          />

          <input
            className="game-field"
            placeholder="اسمك"
            value={name}
            aria-label="اسمك"
            maxLength={24}
            autoComplete="nickname"
            enterKeyHint="go"
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && canJoin) void handleJoin();
            }}
          />
        </div>

        {error && (
          <div className="flex flex-col gap-2.5">
            <p
              role="alert"
              className="rounded-[1.1rem] border-[2.5px] border-[color:var(--color-ink-900)] bg-[color:var(--color-coral-50)] px-4 py-2.5 text-center text-[0.9rem] font-extrabold text-[color:var(--color-coral-700)]"
            >
              {error}
            </p>
            {seat && seat.roomCode !== code && (
              <button
                type="button"
                className="btn btn-ghost btn-block"
                disabled={!canJoin || leavingSeat}
                onClick={() => void handleLeaveSeatAndJoin()}
              >
                {leavingSeat ? "…" : "اخرج من لعبتي الحالية وانضم إلى هذه الغرفة"}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="pb-1">
        <button
          type="button"
          className="btn-game btn-game-primary"
          disabled={!canJoin}
          onClick={() => void handleJoin()}
        >
          {joining ? "…" : "انضم"}
        </button>
      </div>
    </main>
  );
}

function ArrowIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M9 5l7 7-7 7"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
