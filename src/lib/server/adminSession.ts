/**
 * Local admin session (signed cookie).
 *
 * Two ways to be an admin:
 *   1. Supabase Auth (production): sign in with email/password through supabase-js,
 *      send `Authorization: Bearer <access_token>`; the backend verifies the token
 *      with Supabase Auth and checks public.admin_users.
 *   2. Local password (before Supabase Auth exists, or self-hosted without it):
 *      set ADMIN_LOCAL_PASSWORD in .env.local (never committed), POST it to
 *      /api/admin/login, receive an HttpOnly signed cookie. The password is never
 *      stored anywhere; only its constant-time comparison and an HMAC of the
 *      session payload (keyed by the password) are used.
 *
 * The secret is read from the environment at request time, so rotating it logs
 * everyone out.
 */
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

export const ADMIN_COOKIE = "tahaddi_admin";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

function localPassword(): string | null {
  const value = process.env.ADMIN_LOCAL_PASSWORD;
  return value && value.length >= 8 ? value : null;
}

function signingKey(password: string): Buffer {
  return createHmac("sha256", "tahaddi-admin-session-v1").update(password, "utf8").digest();
}

export function localAdminEnabled(): boolean {
  return localPassword() !== null;
}

/** Constant-time password comparison. */
export function verifyLocalPassword(candidate: string): boolean {
  const expected = localPassword();
  if (!expected) return false;
  const a = Buffer.from(candidate, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export interface AdminSessionPayload {
  /** "local" for the password session, or the Supabase user id. */
  sub: string;
  email: string;
  role: "admin" | "owner";
  exp: number;
}

export function issueLocalSessionCookie(): { value: string; maxAge: number } {
  const password = localPassword();
  if (!password) throw new Error("local_admin_disabled");
  const payload: AdminSessionPayload = {
    sub: "local-admin",
    email: "local-admin",
    role: "owner",
    exp: Date.now() + SESSION_TTL_MS,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = createHmac("sha256", signingKey(password)).update(body).digest("base64url");
  return { value: `${body}.${signature}`, maxAge: Math.floor(SESSION_TTL_MS / 1000) };
}

export function readLocalSession(cookieValue: string | undefined): AdminSessionPayload | null {
  const password = localPassword();
  if (!password || !cookieValue) return null;
  const dot = cookieValue.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = cookieValue.slice(0, dot);
  const signature = cookieValue.slice(dot + 1);
  const expected = createHmac("sha256", signingKey(password)).update(body).digest("base64url");
  const a = Buffer.from(signature, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as AdminSessionPayload;
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

/** Reads a named cookie out of a Request. */
export function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}
