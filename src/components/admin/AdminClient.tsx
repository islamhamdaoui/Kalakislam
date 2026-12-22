"use client";

/**
 * AdminClient — the admin shell: login gate + three tabs (questions, categories,
 * import/export). All data comes from the protected /api/admin/* routes.
 */
import { useCallback, useEffect, useState } from "react";
import { AdminApiError, adminApi, type AdminOverviewData } from "@/lib/client/adminApi";
import { AdminQuestions } from "@/components/admin/AdminQuestions";
import { AdminCategories } from "@/components/admin/AdminCategories";
import { AdminTransfer } from "@/components/admin/AdminTransfer";

type Tab = "questions" | "categories" | "transfer";

export function AdminClient() {
  const [checking, setChecking] = useState(true);
  const [session, setSession] = useState<{ email: string; role: string; mode: string } | null>(null);
  const [localAdminEnabled, setLocalAdminEnabled] = useState(false);
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);
  const [tab, setTab] = useState<Tab>("questions");
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const loadSession = useCallback(async () => {
    setChecking(true);
    try {
      const result = await adminApi.session();
      setSession(result.admin);
      setLocalAdminEnabled(result.localAdminEnabled);
      const data = await adminApi.overview();
      setOverview(data.overview);
    } catch (caught) {
      if (caught instanceof AdminApiError) {
        setLocalAdminEnabled(Boolean((caught.details as { localAdminEnabled?: boolean })?.localAdminEnabled));
      }
      setSession(null);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  const refreshOverview = useCallback(async () => {
    try {
      const data = await adminApi.overview();
      setOverview(data.overview);
    } catch {
      // keep previous numbers
    }
    setRefreshTick((tick) => tick + 1);
  }, []);

  async function handleLogin() {
    setLoggingIn(true);
    setLoginError(null);
    try {
      await adminApi.login(password);
      setPassword("");
      await loadSession();
    } catch (caught) {
      setLoginError(caught instanceof AdminApiError ? caught.message || "فشل تسجيل الدخول." : "فشل تسجيل الدخول.");
    } finally {
      setLoggingIn(false);
    }
  }

  async function handleLogout() {
    await adminApi.logout().catch(() => undefined);
    setSession(null);
  }

  if (checking) {
    return (
      <main className="app-shell">
        <div className="skeleton mt-10 h-16 w-full" />
        <div className="skeleton h-64 w-full" />
      </main>
    );
  }

  if (!session) {
    return (
      <main className="app-shell">
        <div className="card card-hero mt-8 flex flex-col gap-4">
          <div className="text-center">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[color:var(--color-blue-50)] text-2xl">
              🛠️
            </div>
            <h1 className="h2 mt-3">لوحة إدارة تحدّي</h1>
            <p className="muted mt-1 text-[0.86rem]">لإدارة التصنيفات وبنك الأسئلة.</p>
          </div>

          {localAdminEnabled ? (
            <>
              <div>
                <label className="label" htmlFor="admin-password">
                  كلمة مرور الإدارة المحلية
                </label>
                <input
                  id="admin-password"
                  type="password"
                  className="field"
                  value={password}
                  autoComplete="current-password"
                  onChange={(event) => setPassword(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void handleLogin();
                  }}
                />
                <p className="muted mt-2 text-[0.76rem]">
                  القيمة موجودة في متغير البيئة <span className="ltr-nums">ADMIN_LOCAL_PASSWORD</span> على الخادم فقط.
                </p>
              </div>

              {loginError && (
                <div className="rounded-2xl border border-[color:var(--color-coral-200)] bg-[color:var(--color-coral-50)] px-3.5 py-2.5 text-[0.85rem] font-semibold text-[color:var(--color-coral-700)]">
                  {loginError}
                </div>
              )}

              <button
                type="button"
                className="btn btn-primary btn-block"
                disabled={!password || loggingIn}
                onClick={() => void handleLogin()}
              >
                {loggingIn ? "جارٍ التحقق…" : "دخول"}
              </button>
            </>
          ) : (
            <div className="rounded-2xl border border-[color:var(--color-sun-200)] bg-[color:var(--color-sun-50)] px-3.5 py-3 text-[0.85rem] font-semibold leading-relaxed text-[color:var(--color-sun-700)]">
              لم يُهيَّأ دخول الإدارة بعد. أضف <span className="ltr-nums">ADMIN_LOCAL_PASSWORD</span> إلى ملف
              البيئة أو استخدم حساب Supabase Auth مضافاً إلى جدول{" "}
              <span className="ltr-nums">admin_users</span>. راجع دليل الإعداد.
            </div>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="app-shell !max-w-3xl">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h1 className="h2">لوحة الإدارة</h1>
          <p className="muted text-[0.78rem]">
            {session.email} · {session.mode === "local" ? "جلسة محلية" : "Supabase Auth"}
          </p>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void handleLogout()}>
          خروج
        </button>
      </header>

      {overview && (
        <section className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="التصنيفات" value={overview.categories.total} hint={`${overview.categories.active} مفعّل`} />
          <Stat label="الأسئلة" value={overview.questions.total} hint={`${overview.questions.active} مفعّل`} />
          <Stat label="البدائل" value={overview.aliases} hint="إجابات مقبولة" />
          <Stat
            label="آخر نبضة"
            value={overview.keepalive ? overview.keepalive.totalRuns : 0}
            hint={overview.keepalive?.lastRunAt ? overview.keepalive.lastRunAt.slice(0, 10) : "لم تُسجّل"}
          />
        </section>
      )}

      <nav className="flex gap-2">
        {(
          [
            ["questions", "الأسئلة"],
            ["categories", "التصنيفات"],
            ["transfer", "استيراد / تصدير"],
          ] as Array<[Tab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className="segment flex-1"
            aria-pressed={tab === key}
            data-active={tab === key}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === "questions" && <AdminQuestions key={refreshTick} onChanged={refreshOverview} />}
      {tab === "categories" && <AdminCategories onChanged={refreshOverview} />}
      {tab === "transfer" && <AdminTransfer onChanged={refreshOverview} />}
    </main>
  );
}

function Stat({ label, value, hint }: { label: string; value: number; hint: string }) {
  return (
    <div className="rounded-2xl border border-[color:var(--color-paper-200)] bg-[color:var(--color-paper-50)] px-3 py-3">
      <div className="text-[0.7rem] font-bold text-[color:var(--color-ink-500)]">{label}</div>
      <div className="ltr-nums mt-0.5 text-[1.35rem] font-black leading-none">{value}</div>
      <div className="mt-1 text-[0.68rem] font-semibold text-[color:var(--color-ink-500)]">{hint}</div>
    </div>
  );
}
