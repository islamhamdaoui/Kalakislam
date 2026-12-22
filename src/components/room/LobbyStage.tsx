"use client";

/**
 * LobbyStage — the invite and the roster.
 *
 * Cleaned up to read like a game lobby rather than a settings page: the room code is
 * the hero, QR + share sit right under it, the roster fills in as people arrive, and
 * everything else is folded behind two small buttons (host settings, leave) or the
 * floating chat toggle at the bottom.
 */
import { useEffect, useMemo, useState } from "react";
import { PlayerSeats } from "@/components/room/PlayerSeats";
import { QrPanel } from "@/components/QrPanel";
import { ChatPanel } from "@/components/room/ChatPanel";
import { LobbySettingsSheet } from "@/components/room/LobbySettingsSheet";
import { kickPlayer, setLateJoin } from "@/lib/client/api";
import type { RoomSnapshot } from "@/lib/validation";
import type { CategoryNode } from "@/lib/client/api";

interface LobbyStageProps {
  snapshot: RoomSnapshot;
  meId: string;
  isHost: boolean;
  busy: boolean;
  categories: CategoryNode[];
  onStart: () => void;
  onRefresh: () => unknown;
}

export function LobbyStage({
  snapshot,
  meId,
  isHost,
  busy,
  categories,
  onStart,
  onRefresh,
}: LobbyStageProps) {
  const [origin, setOrigin] = useState("");
  const [copied, setCopied] = useState<"code" | "link" | null>(null);
  const [showQr, setShowQr] = useState(true);
  const [showSettings, setShowSettings] = useState(false);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const inviteUrl = useMemo(
    () => (origin ? `${origin}/join?code=${snapshot.code}` : `/join?code=${snapshot.code}`),
    [origin, snapshot.code],
  );

  const playerCount = snapshot.players.length;
  const maxPlayers = snapshot.settings.max_players;
  const enoughPlayers = playerCount >= 2;
  const activeCategories = categories.filter((category) => (category.question_count ?? 0) > 0);
  const noQuestions = activeCategories.length === 0;

  async function copy(value: string, kind: "code" | "link") {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      window.setTimeout(() => setCopied(null), 1600);
    } catch {
      setCopied(null);
    }
  }

  async function share() {
    const data = {
      title: "تحدّي — انضم إلى غرفتي",
      text: `انضم إلى غرفتي في لعبة تحدّي برمز ${snapshot.code}`,
      url: inviteUrl,
    };
    if (typeof navigator !== "undefined" && navigator.share) {
      try {
        await navigator.share(data);
        return;
      } catch {
        // the user cancelled: fall through to copying instead
      }
    }
    void copy(inviteUrl, "link");
  }

  async function handleKick(playerId: string) {
    await kickPlayer(snapshot.code, playerId).catch(() => undefined);
    await onRefresh();
  }

  async function toggleLateJoin(value: boolean) {
    await setLateJoin(snapshot.code, value).catch(() => undefined);
    await onRefresh();
  }

  function handleStart() {
    if (!enoughPlayers || noQuestions || busy || starting) return;
    setStarting(true);
    onStart();
  }

  return (
    <>
      <section className="card card-hero flex flex-col gap-4 animate-pop">
        <div className="text-center">
          <p className="text-[0.78rem] font-extrabold text-[color:var(--color-ink-500)]">رمز الغرفة</p>
          <button
            type="button"
            onClick={() => void copy(snapshot.code, "code")}
            className="ltr-nums mt-1 text-[2.7rem] font-black leading-none tracking-[0.22em] text-[color:var(--color-ink-900)] transition active:scale-95"
            aria-label="نسخ رمز الغرفة"
          >
            {snapshot.code}
          </button>
          <p className="mt-2 text-[0.78rem] font-bold text-[color:var(--color-ink-500)]">
            {copied === "code" ? "✓ نُسخ الرمز" : "اضغط الرمز لنسخه"}
          </p>
        </div>

        {showQr && (
          <div className="flex justify-center">
            <QrPanel url={inviteUrl} code={snapshot.code} />
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5">
          <button type="button" onClick={() => void share()} className="btn btn-primary">
            مشاركة الرابط
          </button>
          <button type="button" onClick={() => void copy(inviteUrl, "link")} className="btn btn-ghost">
            {copied === "link" ? "✓ نُسخ" : "نسخ الرابط"}
          </button>
        </div>

        <button
          type="button"
          onClick={() => setShowQr((value) => !value)}
          className="text-[0.78rem] font-extrabold text-[color:var(--color-ink-500)]"
        >
          {showQr ? "إخفاء رمز QR" : "إظهار رمز QR"}
        </button>
      </section>

      <section className="card flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="h3">اللاعبون</h2>
          <span className="chip chip-blue">
            <span className="ltr-nums">{playerCount}</span> /{" "}
            <span className="ltr-nums">{maxPlayers}</span>
          </span>
        </div>

        <PlayerSeats
          players={snapshot.players}
          meId={meId}
          isHost={isHost}
          inLobby
          onKick={isHost ? (id) => void handleKick(id) : undefined}
        />

        {playerCount < maxPlayers && (
          <p className="rounded-[var(--radius-tile)] border-[1.5px] border-dashed border-[color:var(--color-paper-300)] px-3 py-2.5 text-center text-[0.84rem] font-bold text-[color:var(--color-ink-500)]">
            بانتظار المزيد… شارك الرمز مع أصدقائك
          </p>
        )}
      </section>

      {isHost ? (
        <section className="card flex flex-col gap-3">
          {!enoughPlayers && (
            <p className="rounded-[var(--radius-tile)] border-[1.5px] border-[color:var(--color-sun-200)] bg-[color:var(--color-sun-50)] px-3.5 py-2.5 text-[0.86rem] font-bold text-[color:var(--color-sun-700)]">
              تحتاج إلى لاعبَين على الأقل. شارك الرمز أو رمز QR مع صديق.
            </p>
          )}
          {enoughPlayers && noQuestions && (
            <p className="rounded-[var(--radius-tile)] border-[1.5px] border-[color:var(--color-coral-200)] bg-[color:var(--color-coral-50)] px-3.5 py-2.5 text-[0.86rem] font-bold text-[color:var(--color-coral-700)]">
              لا توجد أسئلة في التصنيفات المختارة. أضف أسئلة من لوحة الإدارة أو أنشئ غرفة بتصنيفات
              أخرى.
            </p>
          )}

          <button
            type="button"
            className="btn btn-primary btn-block !min-h-14 !text-[1.05rem]"
            disabled={!enoughPlayers || noQuestions || busy || starting}
            onClick={handleStart}
          >
            {starting || busy ? "جارٍ البدء…" : "ابدأ اللعبة"}
          </button>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setShowSettings(true)}
            >
              ⚙️ الإعدادات
            </button>
            <label className="flex items-center justify-between gap-2 rounded-[var(--radius-tile)] border-[1.5px] border-[color:var(--color-paper-200)] bg-[color:var(--color-paper-50)] px-3 text-[0.8rem] font-extrabold">
              <span>الانضمام بعد البدء</span>
              <input
                type="checkbox"
                className="h-5 w-5 accent-[color:var(--color-blue-500)]"
                checked={snapshot.settings.allow_late_join}
                onChange={(event) => void toggleLateJoin(event.target.checked)}
              />
            </label>
          </div>
        </section>
      ) : (
        <section className="card flex flex-col items-center gap-2 text-center">
          <div className="flex items-center gap-1.5 py-1">
            <span className="dot" />
            <span className="dot" />
            <span className="dot" />
          </div>
          <p className="muted">بانتظار أن يبدأ المضيف اللعبة…</p>
        </section>
      )}

      {showSettings && isHost && (
        <LobbySettingsSheet
          snapshot={snapshot}
          categories={categories}
          onClose={() => setShowSettings(false)}
          onSaved={async () => {
            await onRefresh();
          }}
        />
      )}

      {/* Floating chat toggle + panel — lobby only, anchored to the bottom edge. */}
      <ChatPanel roomCode={snapshot.code} roomId={snapshot.id} meId={meId} disabled={starting} />

      {/* Room for the floating chat button so it never sits on top of the last controls. */}
      <div className="chat-spacer" aria-hidden />
    </>
  );
}
