"use client";

/**
 * RoomClient — the game screen.
 *
 * It owns no game rules: it renders the server snapshot, forwards player intents to
 * the API, and picks a stage from (room.status, round.phase). That pure mapping is
 * what makes refresh, reconnect and tab-switching safe: reload at any moment and you
 * land exactly where the game is.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useRoom } from "@/lib/client/useRoom";
import { clearPlayer, loadPlayer } from "@/lib/client/storage";
import {
  ApiFailure,
  advanceRound,
  endGame,
  fetchCategories,
  playAgain,
  startRound,
  type CategoryNode,
} from "@/lib/client/api";
import { ERROR_MESSAGES, type ApiErrorCode } from "@/lib/validation";
import { ScreenHeader } from "@/components/ScreenHeader";
import { ServiceStatusBanner } from "@/components/ServiceStatusBanner";
import { LobbyStage } from "@/components/room/LobbyStage";
import { ChoosingStage } from "@/components/room/ChoosingStage";
import { AnswerStage } from "@/components/room/AnswerStage";
import { VotingStage } from "@/components/room/VotingStage";
import { RevealStage } from "@/components/room/RevealStage";
import { FinalStage } from "@/components/room/FinalStage";
import { LobbySettingsSheet } from "@/components/room/LobbySettingsSheet";

export function RoomClient({ roomCode }: { roomCode: string }) {
  const router = useRouter();
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [identityChecked, setIdentityChecked] = useState(false);
  const [fatal, setFatal] = useState<ApiErrorCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [categories, setCategories] = useState<CategoryNode[]>([]);
  const [showSettings, setShowSettings] = useState(false);

  // Identity: which player this device is in this room.
  useEffect(() => {
    const stored = loadPlayer();
    setPlayerId(stored && stored.roomCode === roomCode ? stored.playerId : null);
    setIdentityChecked(true);
  }, [roomCode]);

  const handleFatal = useCallback((code: ApiErrorCode) => {
    setFatal(code);
    if (code === "kicked" || code === "room_expired") clearPlayer();
  }, []);

  const { snapshot, me, connection, error, clockOffset, refresh, leave, realtimeAvailable } =
    useRoom({ roomCode, playerId, onFatalError: handleFatal });

  // The category list for the picker.
  useEffect(() => {
    let cancelled = false;
    fetchCategories()
      .then((nodes) => {
        if (!cancelled) setCategories(nodes);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const enabledCategories = useMemo(() => {
    const ids = snapshot?.settings.category_ids ?? [];
    return categories.filter((node) => ids.includes(node.id));
  }, [categories, snapshot?.settings.category_ids]);

  const isHost = Boolean(me?.is_host);
  const round = snapshot?.round ?? null;
  const phase = round?.phase ?? null;
  const totalRounds = snapshot?.settings.rounds ?? 0;
  const roundNumber = snapshot?.round_number ?? 0;
  const gameOver = roundNumber >= totalRounds && phase === "reveal";

  // Who may choose the next category: the rotating challenger, with the host as fallback.
  const canChooseNext = useMemo(() => {
    if (!snapshot || !me) return false;
    return isHost || snapshot.challenger_player_id === me.id;
  }, [snapshot, me, isHost]);

  const run = useCallback(
    async (action: () => Promise<unknown>) => {
      setBusy(true);
      setActionError(null);
      try {
        await action();
        await refresh();
      } catch (caught) {
        if (caught instanceof ApiFailure) {
          setActionError(ERROR_MESSAGES[caught.code] ?? ERROR_MESSAGES.unknown);
        } else {
          setActionError(ERROR_MESSAGES.service_unavailable);
        }
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const handleLeave = useCallback(async () => {
    await leave();
    clearPlayer();
    router.push("/");
  }, [leave, router]);

  const startWithCategory = useCallback(
    (categoryId: string) => run(() => startRound(roomCode, categoryId)),
    [roomCode, run],
  );

  // ---- gates -----------------------------------------------------------
  if (!identityChecked) {
    return (
      <main className="app-shell">
        <div className="skeleton mt-3 h-12 w-full" />
        <div className="skeleton h-56 w-full" />
      </main>
    );
  }

  if (!playerId) {
    return (
      <main className="app-shell">
        <div className="card card-hero mt-8 flex flex-col items-center gap-3 text-center">
          <span className="text-4xl" aria-hidden>
            🔑
          </span>
          <h1 className="h2">أنت لست في هذه الغرفة بعد</h1>
          <p className="muted">
            هذا الجهاز لا يملك جلسة لاعب في الغرفة{" "}
            <span className="ltr-nums font-black">{roomCode}</span>. أدخل اسمك للانضمام.
          </p>
          <Link href={`/join?code=${roomCode}`} className="btn btn-primary btn-block">
            الانضمام إلى الغرفة
          </Link>
          <Link href="/" className="btn btn-ghost btn-block">
            الصفحة الرئيسية
          </Link>
        </div>
      </main>
    );
  }

  if (fatal) {
    const title =
      fatal === "kicked"
        ? "تم استبعادك من الغرفة"
        : fatal === "room_expired"
          ? "انتهت صلاحية الغرفة"
          : "الغرفة غير موجودة";
    return (
      <main className="app-shell">
        <div className="card card-hero mt-8 flex flex-col items-center gap-3 text-center">
          <span className="text-4xl" aria-hidden>
            {fatal === "kicked" ? "🚪" : "⌛"}
          </span>
          <h1 className="h2">{title}</h1>
          <p className="muted">{ERROR_MESSAGES[fatal]}</p>
          <Link href="/" className="btn btn-primary btn-block">
            العودة إلى الصفحة الرئيسية
          </Link>
        </div>
      </main>
    );
  }

  if (error === "service_unavailable" || connection === "offline") {
    return (
      <ServiceStatusBanner
        onRecovered={() => {
          void refresh();
        }}
      />
    );
  }

  if (!snapshot || !me) {
    return (
      <main className="app-shell">
        <ScreenHeader roomCode={roomCode} connection={connection} showLeave={false} />
        <div className="skeleton h-40 w-full" />
        <p className="muted text-center">جارٍ تحميل حالة الغرفة…</p>
      </main>
    );
  }

  // ---- stage -----------------------------------------------------------
  let stage: React.ReactNode;

  if (snapshot.status === "lobby") {
    stage = (
      <LobbyStage
        snapshot={snapshot}
        meId={me.id}
        isHost={isHost}
        busy={busy}
        categories={enabledCategories}
        onStart={() => {
          const first = enabledCategories.find((category) => (category.question_count ?? 0) > 0);
          if (first) startWithCategory(first.id);
        }}
        onRefresh={refresh}
      />
    );
  } else if (snapshot.status === "ended") {
    stage = (
      <FinalStage
        snapshot={snapshot}
        meId={me.id}
        isHost={isHost}
        busy={busy}
        onPlayAgain={() => run(() => playAgain(roomCode))}
      />
    );
  } else if (!round || phase === "choosing") {
    stage = (
      <ChoosingStage
        snapshot={snapshot}
        meId={me.id}
        canChoose={canChooseNext}
        isHost={isHost}
        busy={busy}
        categories={enabledCategories}
        onPick={startWithCategory}
      />
    );
  } else if (phase === "answering") {
    stage = (
      <AnswerStage
        snapshot={snapshot}
        round={round}
        meId={me.id}
        isHost={isHost}
        clockOffset={clockOffset}
        busy={busy}
        onAdvance={() => run(() => advanceRound(roomCode, true))}
      />
    );
  } else if (phase === "voting") {
    stage = (
      <VotingStage
        snapshot={snapshot}
        round={round}
        meId={me.id}
        isHost={isHost}
        clockOffset={clockOffset}
        busy={busy}
        onAdvance={() => run(() => advanceRound(roomCode, true))}
      />
    );
  } else if (phase === "reveal") {
    stage = (
      <RevealStage
        snapshot={snapshot}
        round={round}
        meId={me.id}
        isHost={isHost}
        busy={busy}
        isFinalRound={gameOver}
        canChooseNext={canChooseNext}
        categories={enabledCategories}
        onNext={startWithCategory}
        onEnd={() => run(() => endGame(roomCode))}
      />
    );
  } else {
    stage = (
      <ChoosingStage
        snapshot={snapshot}
        meId={me.id}
        canChoose={canChooseNext}
        isHost={isHost}
        busy={busy}
        categories={enabledCategories}
        onPick={startWithCategory}
      />
    );
  }

  return (
    <main className="app-shell app-shell-room">
      <ScreenHeader
        roomCode={snapshot.code}
        connection={connection}
        roundNumber={snapshot.round_number}
        totalRounds={snapshot.settings.rounds}
        onLeave={handleLeave}
        // Host may open settings at any point in the game; the lobby has its own button.
        onSettings={
          isHost && snapshot.status !== "lobby" ? () => setShowSettings(true) : undefined
        }
      />

      {actionError && (
        <p
          role="alert"
          className="rounded-[var(--radius-tile)] border-[1.5px] border-[color:var(--color-coral-200)] bg-[color:var(--color-coral-50)] px-3.5 py-2.5 text-[0.86rem] font-bold text-[color:var(--color-coral-700)]"
        >
          {actionError}
        </p>
      )}

      {stage}

      {showSettings && isHost && snapshot && (
        <LobbySettingsSheet
          snapshot={snapshot}
          categories={categories}
          onClose={() => setShowSettings(false)}
          onSaved={async () => {
            await refresh();
          }}
        />
      )}

      {!realtimeAvailable && (
        <p className="text-center text-[0.72rem] font-bold text-[color:var(--color-ink-400)]">
          يعمل التحديث الدوري. أضف مفاتيح Supabase لتشغيل البث اللحظي.
        </p>
      )}
    </main>
  );
}
