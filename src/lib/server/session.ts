/**
 * Player session tokens.
 *
 * A player's identity is an opaque 32-byte random token generated on the device and
 * kept in localStorage. The server stores only its SHA-256 hash, so a database dump
 * contains nothing that can be replayed. Losing the token means losing the seat,
 * which is why the client keeps it under a stable per-room key.
 */
import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const SESSION_HEADER = "x-player-session";

export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Compares two hex digests without leaking length/timing information. */
export function safeEqual(a: string, b: string): boolean {
  const bufferA = Buffer.from(a, "utf8");
  const bufferB = Buffer.from(b, "utf8");
  if (bufferA.length !== bufferB.length) return false;
  return timingSafeEqual(bufferA, bufferB);
}

export function readSessionToken(headers: Headers): string | null {
  const raw = headers.get(SESSION_HEADER);
  if (!raw) return null;
  const token = raw.trim();
  // 32 random bytes in base64url is 43 characters; allow a little slack.
  if (token.length < 32 || token.length > 128) return null;
  return token;
}

/** A stable, non-identifying key for rate limiting (never stores the raw IP). */
export function clientKeyFromHeaders(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for") ?? "";
  const ip = forwarded.split(",")[0]?.trim() || headers.get("x-real-ip") || "unknown";
  const agent = headers.get("user-agent") ?? "";
  return createHash("sha256").update(`${ip}|${agent.slice(0, 80)}`).digest("hex").slice(0, 32);
}
