"use client";

/**
 * ChatPanel — the lobby chat, as a compact floating panel.
 *
 * Design rules it follows (and why):
 *  - It lives at the BOTTOM of the lobby, as a small button, and never opens by itself.
 *  - Opened, it is a floating sheet anchored above the bottom edge: it does not push
 *    the lobby around and does not sit on top of the room code, QR or Start button —
 *    it has its own bounded height (max 62dvh) and its own scroll.
 *  - The input and send button are pinned at the bottom of the panel.
 *  - Collapsing keeps the panel mounted (so messages keep arriving) and shows an
 *    unread counter on the button.
 *  - Motion is a short translate/fade; nothing bounces. Matches the light theme.
 */
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { ChatMessage } from "@/lib/client/api";
import { useChat } from "@/lib/client/useChat";

interface ChatPanelProps {
  roomCode: string;
  roomId: string;
  meId: string;
  /** Disabled while the game is starting, so nobody loses a message mid-transition. */
  disabled?: boolean;
}

const MAX_LENGTH = 300;

/** Arabic-friendly timestamp: "12:07" for today, "أمس 12:07" for yesterday. */
function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const time = date.toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit" });
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return sameDay ? time : `${date.toLocaleDateString("ar", { day: "numeric", month: "short" })} ${time}`;
}

function ChatPanelInner({ roomCode, roomId, meId, disabled = false }: ChatPanelProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  const { messages, loading, error, unread, sending, send, markRead, realtime } = useChat({
    roomCode,
    roomId,
    meId,
    open,
  });

  useEffect(() => {
    if (open) markRead();
  }, [open, markRead]);

  // Stick to the bottom on new messages while open (unless the player scrolled up).
  // Scroll the container directly instead of calling scrollIntoView(): on iOS Safari
  // scrollIntoView also moves the PAGE, which made the lobby jump behind the keyboard.
  useEffect(() => {
    if (!open) return;
    const node = scrollRef.current;
    if (!node) return;
    const nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 90;
    if (nearBottom || messages.length <= 1) {
      node.scrollTop = node.scrollHeight;
    }
  }, [messages, open]);

  async function handleSend() {
    const text = draft.trim();
    if (!text || sending || disabled) return;
    const ok = await send(text);
    if (ok) setDraft("");
  }

  // Bubbles only re-render when the message list or my identity changes — NOT on every
  // keystroke in the input, and NOT on the room's 250 ms timer tick.
  const bubbles = useMemo(
    () =>
      messages.map((message) => (
        <ChatBubble key={message.id} message={message} mine={message.player_id === meId} />
      )),
    [messages, meId],
  );

  return (
    <div className="chat-layer" aria-live="polite">
      {/* ── the floating panel ─────────────────────────────────────────── */}
      <div
        className={`chat-panel ${open ? "chat-panel-open" : "chat-panel-closed"}`}
        aria-hidden={!open}
        role="dialog"
        aria-label="محادثة الغرفة"
      >
        <div className="chat-head">
          <div className="flex min-w-0 items-center gap-2">
            <span className="chat-head-icon" aria-hidden>
              💬
            </span>
            <span className="truncate text-[0.95rem] font-black">المحادثة</span>
            {!realtime && (
              <span className="chip !px-2 !py-0.5 !text-[0.64rem]" title="التحديث دوري">
                تحديث دوري
              </span>
            )}
          </div>
          <button
            type="button"
            className="chat-close"
            aria-label="إغلاق المحادثة"
            onClick={() => setOpen(false)}
          >
            ✕
          </button>
        </div>

        <div className="chat-scroll" ref={scrollRef}>
          {loading ? (
            <div className="flex flex-col gap-2 p-3">
              <div className="skeleton h-9 w-2/3" />
              <div className="skeleton h-9 w-1/2" />
            </div>
          ) : messages.length === 0 ? (
            <p className="muted px-4 py-6 text-center text-[0.84rem]">
              لا رسائل بعد. قل شيئاً قبل أن تبدأ اللعبة!
            </p>
          ) : (
            <ul className="flex flex-col gap-2 p-3">
              {bubbles}
            </ul>
          )}
        </div>

        {error && (
          <p
            role="alert"
            className="mx-3 mt-2 rounded-xl border-[1.5px] border-[color:var(--color-coral-200)] bg-[color:var(--color-coral-50)] px-3 py-2 text-[0.78rem] font-bold text-[color:var(--color-coral-700)]"
          >
            {error}
          </p>
        )}

        <div className="chat-input-row">
          <input
            type="text"
            className="chat-input"
            placeholder="اكتب رسالة…"
            value={draft}
            maxLength={MAX_LENGTH}
            disabled={disabled || sending}
            dir="auto"
            enterKeyHint="send"
            autoComplete="off"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void handleSend();
              }
            }}
            aria-label="نص الرسالة"
          />
          <button
            type="button"
            className="chat-send"
            disabled={disabled || sending || draft.trim().length === 0}
            onClick={() => void handleSend()}
            aria-label="إرسال"
          >
            {sending ? "…" : "إرسال"}
          </button>
        </div>
        {draft.trim().length > 240 && (
          <p className="ltr-nums px-3 pb-2 text-end text-[0.68rem] font-bold text-[color:var(--color-ink-400)]">
            {MAX_LENGTH - draft.trim().length}
          </p>
        )}
      </div>

      {/* ── the collapsed toggle ───────────────────────────────────────── */}
      <button
        type="button"
        className={`chat-toggle ${open ? "chat-toggle-hidden" : ""}`}
        onClick={() => setOpen(true)}
        aria-label={unread > 0 ? `المحادثة — ${unread} رسائل جديدة` : "فتح المحادثة"}
        aria-expanded={open}
        disabled={disabled}
      >
        <ChatIcon />
        <span>المحادثة</span>
        {unread > 0 && (
          <span className="chat-badge" aria-hidden>
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
    </div>
  );
}

function ChatBubble({ message, mine }: { message: ChatMessage; mine: boolean }) {
  return (
    <li className={`chat-bubble ${mine ? "chat-bubble-mine" : ""}`}>
      {!mine && <span className="chat-sender">{message.sender_name}</span>}
      <span className="chat-body" dir="auto">
        {message.body}
      </span>
      <span className="chat-time ltr-nums">{formatTime(message.created_at)}</span>
    </li>
  );
}

function ChatIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M4.5 6.5A2.5 2.5 0 0 1 7 4h10a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 17 16H9.6L5 19.6V16.4A2.5 2.5 0 0 1 4.5 15V6.5Z"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * The chat is memoized: `useRoom` ticks a 250 ms clock that re-renders the whole game
 * screen, and without this every tick re-rendered every message bubble — which is what
 * made typing on a phone feel laggy. The panel now re-renders only when its own props
 * or its own state change.
 */
export const ChatPanel = memo(ChatPanelInner);
