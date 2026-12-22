"use client";

/**
 * ScreenHeader — the top bar of every room screen: the room code, the round
 * progress and a quiet connection indicator.
 */
interface ScreenHeaderProps {
  roomCode: string;
  roundNumber?: number;
  totalRounds?: number;
  connection?: "connecting" | "live" | "polling" | "offline";
  onLeave?: () => void;
  showLeave?: boolean;
  /** Host only: opens the room settings drawer (available mid-game too). */
  onSettings?: () => void;
}

const CONNECTION_LABEL: Record<string, string> = {
  live: "متصل",
  polling: "تحديث دوري",
  connecting: "جارٍ الاتصال",
  offline: "انقطع الاتصال",
};

export function ScreenHeader({
  roomCode,
  roundNumber,
  totalRounds,
  connection,
  onLeave,
  showLeave = true,
  onSettings,
}: ScreenHeaderProps) {
  const live = connection === "live";
  const offline = connection === "offline";

  return (
    <header className="flex items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <span className="chip ltr-nums" title="رمز الغرفة">
          {roomCode}
        </span>

        {typeof roundNumber === "number" && roundNumber > 0 && totalRounds ? (
          <span className="chip chip-blue">
            الجولة <span className="ltr-nums">{roundNumber}</span> من{" "}
            <span className="ltr-nums">{totalRounds}</span>
          </span>
        ) : null}
      </div>

      <div className="flex items-center gap-2">
        {connection && !live && (
          <span
            className={`chip text-[0.72rem] ${offline ? "chip-coral" : "chip-sun"}`}
            title={offline ? "سيُستأنف الاتصال تلقائياً" : undefined}
          >
            <span className={`dot-live ${offline ? "dot-off" : ""}`} aria-hidden />
            {CONNECTION_LABEL[connection]}
          </span>
        )}

        {onSettings && (
          <button
            type="button"
            onClick={onSettings}
            className="btn btn-ghost btn-sm !min-h-9 !px-3 !text-[0.82rem]"
            aria-label="إعدادات الغرفة"
            title="إعدادات الغرفة"
          >
            ⚙️
          </button>
        )}

        {showLeave && onLeave && (
          <button
            type="button"
            onClick={onLeave}
            className="btn btn-ghost btn-sm !min-h-9 !px-3 !text-[0.82rem]"
            aria-label="مغادرة الغرفة"
          >
            خروج
          </button>
        )}
      </div>
    </header>
  );
}
