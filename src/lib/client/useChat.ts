"use client";

/**
 * useChat — room chat for the lobby.
 *
 * READ PATH (the default): the browser queries `public.room_messages` straight through
 * the Supabase Data API. RLS on that table checks the `x-player-session` header and
 * only returns rows for a room the caller is a member of — the database, not this hook,
 * decides who can see what. Initial load is the newest 15 rows.
 * If a direct read fails (Realtime/Data API unreachable) it falls back to
 * GET /api/room/[code]/chat, which returns the same shape from the server.
 *
 * WRITE PATH: always POST /api/room/[code]/chat. The server resolves the player, strips
 * control characters / angle brackets, bounds the body to 1..300 chars and rate-limits
 * per seat. The browser has no insert grant on the table at all.
 *
 * SIGNAL: Supabase Realtime broadcast on `chat:{ROOM}` carrying only the message id
 * (never the body). On a signal the hook fetches only rows newer than the newest id it
 * already has, so a message body never fans out through Realtime.
 *
 * `unread` counts messages from other players that arrived while the panel was closed;
 * opening the panel clears it. The hook never opens the panel by itself.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiFailure, fetchChatMessages, sendChatMessage } from "@/lib/client/api";
import type { ChatMessage } from "@/lib/client/api";
import { getBrowserClient } from "@/lib/client/supabase";

export interface UseChatOptions {
  roomCode: string;
  /** rooms.id — what room_messages.room_id points at (the RLS predicate column). */
  roomId: string;
  meId: string;
  /** True while the panel is open — unread stays at zero. */
  open: boolean;
}

export interface UseChatResult {
  messages: ChatMessage[];
  loading: boolean;
  error: string | null;
  unread: number;
  sending: boolean;
  send: (text: string) => Promise<boolean>;
  markRead: () => void;
  realtime: boolean;
}

const HISTORIC_LIMIT = 15;

export function useChat({ roomCode, roomId, meId, open }: UseChatOptions): UseChatResult {
  const client = useMemo(() => getBrowserClient(), []);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unread, setUnread] = useState(0);
  const [sending, setSending] = useState(false);
  const [realtime, setRealtime] = useState(false);

  const newestIdRef = useRef(0);
  const loadedRef = useRef(false);
  const openRef = useRef(open);
  openRef.current = open;
  const mountedRef = useRef(true);
  const fetchingRef = useRef(false);
  const lastFetchRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** Merge rows into state; count what is new and unseen-by-me as unread. */
  const merge = useCallback((incoming: ChatMessage[], countUnread: boolean) => {
    if (!incoming.length) return;
    setMessages((current) => {
      const known = new Set(current.map((message) => message.id));
      const added = incoming.filter((message) => !known.has(message.id));
      if (!added.length) return current;
      const merged = [...current, ...added];
      merged.sort((a, b) => a.id - b.id);
      return merged;
    });
    const maxId = incoming.reduce((max, message) => Math.max(max, message.id), 0);
    if (maxId > newestIdRef.current) {
      newestIdRef.current = maxId;
      if (countUnread && !openRef.current) {
        setUnread((count) => count + incoming.filter((message) => message.player_id !== meId).length);
      }
    }
  }, [meId]);

  // ---- initial load: newest 15 only --------------------------------------
  useEffect(() => {
    if (!roomCode) return;
    let cancelled = false;
    setLoading(true);

    const viaApi = () =>
      fetchChatMessages(roomCode)
        .then(({ messages: rows }) => rows)
        .catch(() => null);

    (async () => {
      let rows: ChatMessage[] | null = null;

      // 1) straight to PostgREST (RLS-restricted) when the client is configured
      if (client) {
        try {
          const { data, error: readError } = await client
            .from("room_messages")
            .select("id, room_id, player_id, sender_name, body, created_at")
            .eq("room_id", roomId)
            .order("id", { ascending: false })
            .limit(HISTORIC_LIMIT);
          if (!readError && Array.isArray(data)) {
            rows = (data as ChatMessage[]).slice().reverse();
          }
        } catch {
          rows = null;
        }
      }

      // 2) fallback: the server endpoint returns the same newest-15 window
      if (rows === null) rows = await viaApi();
      if (cancelled || !mountedRef.current) return;

      if (rows === null) {
        setLoading(false);
        return;
      }
      setMessages(rows);
      newestIdRef.current = rows.length ? rows[rows.length - 1]!.id : 0;
      loadedRef.current = true;
      setUnread(0);
      setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [client, roomCode, roomId]);

  // ---- fetch rows newer than what we have --------------------------------
  const pullNew = useCallback(async () => {
    if (!roomCode || fetchingRef.current) return;
    fetchingRef.current = true;
    lastFetchRef.current = Date.now();
    try {
      const { messages: fresh } = await fetchChatMessages(roomCode, newestIdRef.current || null);
      if (!mountedRef.current) return;
      merge(fresh, true);
    } catch {
      // A failed poll is not worth an error banner; the next pull repairs it.
    } finally {
      fetchingRef.current = false;
    }
  }, [roomCode, merge]);

  // ---- realtime signal (payload is only an id) ---------------------------
  useEffect(() => {
    if (!client || !roomCode) return;
    let cancelled = false;
    const channel = client.channel(`chat:${roomCode}`, { config: { broadcast: { self: false } } });
    channel
      .on("broadcast", { event: "room_chat" }, () => {
        void pullNew();
      })
      .subscribe((status) => {
        if (cancelled) return;
        setRealtime(status === "SUBSCRIBED");
      });
    return () => {
      cancelled = true;
      setRealtime(false);
      void client.removeChannel(channel);
    };
  }, [client, roomCode, pullNew]);

  // ---- fallback poll when Realtime is not available -----------------------
  useEffect(() => {
    if (realtime || !roomCode) return;
    const timer = window.setInterval(() => {
      if (Date.now() - lastFetchRef.current >= 3000) void pullNew();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [realtime, roomCode, pullNew]);

  // ---- catch up whenever the panel opens ---------------------------------
  useEffect(() => {
    if (open && loadedRef.current) void pullNew();
  }, [open, pullNew]);

  const markRead = useCallback(() => setUnread(0), []);

  const send = useCallback(
    async (text: string): Promise<boolean> => {
      const trimmed = text.trim();
      if (!trimmed || sending || trimmed.length > 300) return false;
      setSending(true);
      setError(null);
      try {
        const { message } = await sendChatMessage(roomCode, trimmed);
        if (!mountedRef.current) return true;
        merge([message], false);
        if (message.id > newestIdRef.current) newestIdRef.current = message.id;
        return true;
      } catch (caught) {
        if (mountedRef.current) {
          if (caught instanceof ApiFailure) {
            if (caught.code === "empty_message") setError("لا يمكن إرسال رسالة فارغة.");
            else if (caught.code === "message_too_long")
              setError("الرسالة طويلة جداً. الحد الأقصى 300 حرف.");
            else if (caught.code === "rate_limited") setError("تمهل قليلاً قبل إرسال رسالة أخرى.");
            else setError("تعذّر إرسال الرسالة. حاول مرة أخرى.");
          } else {
            setError("تعذّر إرسال الرسالة. حاول مرة أخرى.");
          }
        }
        return false;
      } finally {
        if (mountedRef.current) setSending(false);
      }
    },
    [roomCode, sending, merge],
  );

  return { messages, loading, error, unread, sending, send, markRead, realtime };
}
