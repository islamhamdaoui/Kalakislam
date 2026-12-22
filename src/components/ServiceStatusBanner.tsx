"use client";

/**
 * ServiceStatusBanner — the honest "the database is asleep" screen.
 *
 * A Supabase Free project can pause after a week of inactivity. When that happens the
 * API answers 540 / unreachable, and the app shows this instead of a broken page. It
 * explains what happened, what to do about it, and retries automatically.
 */
import { useCallback, useEffect, useState } from "react";
import { fetchServiceStatus, type ServiceStatus } from "@/lib/client/api";

interface ServiceStatusBannerProps {
  onRecovered?: () => void;
  autoRetrySeconds?: number;
}

export function ServiceStatusBanner({
  onRecovered,
  autoRetrySeconds = 20,
}: ServiceStatusBannerProps) {
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [countdown, setCountdown] = useState(autoRetrySeconds);

  const check = useCallback(async () => {
    setChecking(true);
    const result = await fetchServiceStatus();
    setStatus(result);
    setChecking(false);
    if (result.ok) onRecovered?.();
    else setCountdown(autoRetrySeconds);
  }, [autoRetrySeconds, onRecovered]);

  useEffect(() => {
    void check();
  }, [check]);

  useEffect(() => {
    if (status?.ok) return;
    const timer = window.setInterval(() => {
      setCountdown((value) => {
        if (value <= 1) {
          void check();
          return autoRetrySeconds;
        }
        return value - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [status?.ok, autoRetrySeconds, check]);

  const sleeping = status?.status === "sleeping";

  return (
    <div className="app-shell">
      <div className="card card-hero animate-pop mt-10 flex flex-col items-center gap-4 text-center">
        <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-[color:var(--color-sun-50)] text-3xl">
          {sleeping ? "😴" : "⚠️"}
        </span>

        <h1 className="h2">{sleeping ? "الخدمة نائمة حالياً" : "تعذّر الاتصال بالخادم"}</h1>

        <p className="muted max-w-[24rem]">
          {sleeping
            ? "قاعدة البيانات غير مستجيبة الآن. إذا كنت تستخدم خطة Supabase المجانية فقد يكون المشروع في وضع السكون بعد فترة من عدم الاستخدام. لا تُفقد أي بيانات: افتح لوحة تحكم Supabase واضغط Resume project، ثم أعد المحاولة."
            : "لم نتمكن من الوصول إلى الخادم. تحقق من اتصالك بالإنترنت ثم أعد المحاولة."}
        </p>

        {status?.latencyMs !== undefined && (
          <p className="text-[0.74rem] font-bold text-[color:var(--color-ink-400)]">
            آخر محاولة: <span className="ltr-nums">{status.latencyMs}ms</span>
          </p>
        )}

        <button
          type="button"
          onClick={() => void check()}
          disabled={checking}
          className="btn btn-primary btn-block"
        >
          {checking ? "جارٍ إعادة المحاولة…" : "إعادة المحاولة الآن"}
        </button>

        {!status?.ok && (
          <p className="text-[0.76rem] font-bold text-[color:var(--color-ink-500)]">
            محاولة تلقائية بعد <span className="ltr-nums">{countdown}</span> ثانية
          </p>
        )}

        <a
          href="https://supabase.com/dashboard/projects"
          target="_blank"
          rel="noreferrer noopener"
          className="btn btn-ghost btn-sm"
        >
          فتح لوحة Supabase
        </a>
      </div>
    </div>
  );
}
