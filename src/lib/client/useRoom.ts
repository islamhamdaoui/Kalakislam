"use client";

/**
 * useRoom — one hook that owns everything a client needs to follow a room:
 * the snapshot, the realtime subscription, phase timers, reconnection and errors.
 *
 * Guarantees:
 *   - The database is the source of truth. A realtime ping only triggers a refetch;
 *     its payload is never trusted as state.
 *   - The countdown is derived from the server's `phase_ends_at` compared against the
 *     server clock offset, never from a local guess.
 *   - If realtime is unavailable (or a message is missed), a fallback poll keeps the
 *     room in sync. Polling is faster while a phase is running, calmer when idle.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getBrowserClient } from "@/lib/client/supabase";
import {
  ApiFailure,
  advanceRound,
  abandonRoom,
  fetchState,
  getSessionToken,
  heartbeat,
} from "@/lib/client/api";
import type { ApiErrorCode, RoomSnapshot } from "@/lib/validation";

type Connection = "connecting" | "live" | "polling" | "offline";

interface UseRoomOptions {
  roomCode: string;
  playerId: string | null;
  onFatalError?: (code: ApiErrorCode) => void;
}

interface UseRoomResult {
  snapshot: RoomSnapshot | null;
  me: { id: string; name: string; is_host: boolean; score: number } | null;
  connection: Connection;
  error: ApiErrorCode | null;
  /** serverNow - deviceNow in ms; hand it to <TimerBar> with the phase's end time. */
  clockOffset: number;
  refreshing: boolean;
  refresh: () => Promise<RoomSnapshot | null>;
  leave: () => Promise<void>;
  realtimeAvailable: boolean;
}

// The shared browser client lives in src/lib/client/supabase.ts so the room channel
// and the chat channel use ONE WebSocket. It is null when Supabase Realtime is not
// configured (local sandbox): the polling loop below is then the live channel.
export function useRoom({ roomCode, playerId, onFatalError }: UseRoomOptions): UseRoomResult {
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [connection, setConnection] = useState<Connection>("connecting");
  const [error, setError] = useState<ApiErrorCode | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [clockOffset, setClockOffset] = useState(0);

  const snapshotRef = useRef<RoomSnapshot | null>(null);
  const lastFetchRef = useRef(0);
  const advancingRef = useRef(false);
  const fatalRef = useRef(onFatalError);
  fatalRef.current = onFatalError;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async (): Promise<RoomSnapshot | null> => {
    if (!roomCode) return null;
    setRefreshing(true);
    lastFetchRef.current = Date.now();
    try {
      const { snapshot: fresh } = await fetchState(roomCode);
      if (!mountedRef.current) return fresh;
      snapshotRef.current = fresh;
      setSnapshot(fresh);
      setError(null);
      // Server time vs device time: used for the countdown and nothing else.
      const serverNow = new Date(fresh.server_time).getTime();
      if (!Number.isNaN(serverNow)) setClockOffset(serverNow - Date.now());
      // A successful fetch always means we are current. Without realtime that is
      // the polling channel; with realtime, "live" is kept only while the socket
      // is up (the channel's own status handler downgrades it).
      setConnection((prev) => (prev === "live" ? prev : "polling"));
      return fresh;
    } catch (caught) {
      if (!mountedRef.current) return null;
      if (caught instanceof ApiFailure) {
        if (caught.code === "room_not_found" || caught.code === "room_expired" || caught.code === "kicked") {
          setError(caught.code);
          fatalRef.current?.(caught.code);
        } else if (caught.code === "service_unavailable" || caught.status === 0) {
          setConnection("offline");
        } else {
          setError(caught.code);
        }
      } else {
        setConnection("offline");
      }
      return null;
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  }, [roomCode]);

  // ---- initial load ------------------------------------------------------
  useEffect(() => {
    if (!roomCode) return;
    setConnection("connecting");
    void refresh();
  }, [roomCode, refresh]);

  // ---- realtime subscription --------------------------------------------
  const client = useMemo(() => getBrowserClient(), []);
  const realtimeAvailable = client !== null;

  useEffect(() => {
    if (!client || !roomCode) return;
    let cancelled = false;

    const channel = client.channel(`room:${roomCode}`, {
      config: { broadcast: { self: false } },
    });

    channel
      .on("broadcast", { event: "room_update" }, () => {
        // Never trust the payload: refetch from the server.
        void refresh();
      })
      .subscribe((status) => {
        if (cancelled) return;
        if (status === "SUBSCRIBED") {
          setConnection("live");
          // Catch anything missed during the handshake.
          void refresh();
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          setConnection((prev) => (prev === "live" ? "polling" : prev));
        }
      });

    return () => {
      cancelled = true;
      void client.removeChannel(channel);
    };
  }, [client, roomCode, refresh]);

  // ---- fallback polling + heartbeat -------------------------------------
  useEffect(() => {
    if (!roomCode) return;

    const poll = window.setInterval(() => {
      const snap = snapshotRef.current;
      const timed = snap?.round?.phase === "answering" || snap?.round?.phase === "voting";
      const interval = timed ? 2500 : 7000;
      if (Date.now() - lastFetchRef.current >= interval - 400) void refresh();
    }, 1500);

    const beat = window.setInterval(() => {
      void heartbeat(roomCode).catch(() => undefined);
    }, 25_000);

    return () => {
      window.clearInterval(poll);
      window.clearInterval(beat);
    };
  }, [roomCode, refresh]);

  // ---- phase expiry ------------------------------------------------------
  // A single timer, armed for the exact moment the phase ends — NOT a 4 Hz render loop.
  // The countdown itself is animated inside <TimerBar>, which owns its own clock, so the
  // rest of the screen (answer form, chat, roster) no longer re-renders four times a
  // second while a timer runs. That re-render storm was the phone lag.
  //
  // When the server clock says the phase is over we ask the server to move on; the server
  // checks the time itself, so a client with a wrong clock cannot skip a phase.
  const phase = snapshot?.round?.phase ?? null;
  const endsAtIso = snapshot?.round?.phase_ends_at ?? null;

  useEffect(() => {
    if (!phase || (phase !== "answering" && phase !== "voting")) return;
    if (!endsAtIso) return;

    const ends = new Date(endsAtIso).getTime();
    if (Number.isNaN(ends)) return;

    const moveOn = () => {
      if (advancingRef.current) return;
      advancingRef.current = true;
      void advanceRound(roomCode, false)
        .catch(() => undefined)
        .finally(() => {
          advancingRef.current = false;
          void refresh();
        });
    };

    const delay = ends - (Date.now() + clockOffset);
    if (delay <= 0) {
      moveOn();
      return;
    }

    // +250 ms so we are strictly past the server's boundary, never a hair before it.
    const timer = window.setTimeout(moveOn, delay + 250);
    return () => window.clearTimeout(timer);
  }, [phase, endsAtIso, clockOffset, roomCode, refresh]);

  const me = useMemo(() => {
    if (!snapshot || !playerId) return null;
    const player = snapshot.players.find((entry) => entry.id === playerId);
    if (!player) return null;
    return { id: player.id, name: player.name, is_host: player.is_host, score: player.score };
  }, [snapshot, playerId]);

  // Pressing خروج is a decision, not a network blip: give the seat up for good so the
  // device is free to host or join something else straight away. (Reconnecting to the
  // same room after a refresh uses the join path, which does not come through here.)
  const leave = useCallback(async () => {
    try {
      await abandonRoom(roomCode);
    } catch {
      // Best effort: the host-transfer logic also runs on disconnect.
    }
    setSnapshot(null);
  }, [roomCode]);

  return {
    snapshot,
    me,
    connection,
    error,
    clockOffset,
    refreshing,
    refresh,
    leave,
    realtimeAvailable,
  };
}
