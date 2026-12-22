/**
 * Browser-side API client.
 *
 * Every call attaches the player's session token. Nothing here decides game rules:
 * the server does. A response with ok:false carries a typed error code which the UI
 * maps to an Arabic message.
 */
import type { ApiErrorCode, ApiResult, RoomSnapshot } from "@/lib/validation";

const SESSION_HEADER = "x-player-session";

export class ApiFailure extends Error {
  code: ApiErrorCode;
  status: number;
  constructor(code: ApiErrorCode, status: number, message?: string) {
    super(message ?? code);
    this.code = code;
    this.status = status;
  }
}

async function request<T>(
  path: string,
  options: { method?: string; body?: unknown; token?: string | null; timeoutMs?: number } = {},
): Promise<T> {
  const { method = "GET", body, token, timeoutMs = 15000 } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(token ? { [SESSION_HEADER]: token } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
      cache: "no-store",
    });

    let payload: (ApiResult<T> & { message?: string }) | null = null;
    try {
      payload = (await response.json()) as ApiResult<T> & { message?: string };
    } catch {
      payload = null;
    }

    if (!response.ok || !payload || payload.ok === false) {
      const code = (payload && payload.ok === false && payload.error) || "service_unavailable";
      throw new ApiFailure(code as ApiErrorCode, response.status, payload?.message);
    }
    return payload.data;
  } catch (error) {
    if (error instanceof ApiFailure) throw error;
    throw new ApiFailure("service_unavailable", 0, "network");
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------
const SESSION_KEY = "tahaddi:session";

/** Returns the device's session token, creating it on first use. */
export function getSessionToken(): string {
  if (typeof window === "undefined") return "";
  let token = window.localStorage.getItem(SESSION_KEY);
  if (!token || token.length < 32) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    token = base64Url(bytes);
    window.localStorage.setItem(SESSION_KEY, token);
  }
  return token;
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ---------------------------------------------------------------------------
// Rooms
// ---------------------------------------------------------------------------
export interface CreateRoomResult {
  roomCode: string;
  playerId: string;
}

export function createRoom(
  playerName: string,
  settings: Record<string, unknown>,
): Promise<CreateRoomResult> {
  return request<CreateRoomResult>("/api/room", {
    method: "POST",
    body: { playerName, settings },
    token: getSessionToken(),
  });
}

export interface JoinRoomResult {
  roomCode: string;
  playerId: string;
  reconnected: boolean;
}

export function joinRoom(roomCode: string, playerName: string): Promise<JoinRoomResult> {
  return request<JoinRoomResult>("/api/room/join", {
    method: "POST",
    body: { roomCode, playerName },
    token: getSessionToken(),
  });
}

export interface CurrentRoomSeat {
  roomCode: string;
  status: "lobby" | "playing";
  playerId: string;
  playerName: string;
  isHost: boolean;
}

/** Where is this device seated right now? `{ room: null }` when it is not in a live game. */
export function currentRoom(): Promise<{ room: CurrentRoomSeat | null }> {
  return request<{ room: CurrentRoomSeat | null }>("/api/room/current", {
    method: "GET",
    token: getSessionToken(),
  });
}

export function fetchState(roomCode: string): Promise<{ snapshot: RoomSnapshot }> {
  return request<{ snapshot: RoomSnapshot }>(`/api/room/${roomCode}/state`, {
    token: getSessionToken(),
  });
}

export function heartbeat(roomCode: string): Promise<{ alive: boolean }> {
  return request<{ alive: boolean }>(`/api/room/${roomCode}/heartbeat`, {
    method: "POST",
    token: getSessionToken(),
  });
}

export function leaveRoom(roomCode: string): Promise<{ left: boolean }> {
  return request<{ left: boolean }>(`/api/room/${roomCode}/leave`, {
    method: "POST",
    token: getSessionToken(),
  });
}

/**
 * Give up this device's seat for good so it can join another room.
 * Unlike leaveRoom (disconnect, seat stays yours), this frees the device token.
 */
export function abandonRoom(roomCode: string): Promise<{ left: boolean; abandoned: boolean }> {
  return request<{ left: boolean; abandoned: boolean }>(`/api/room/${roomCode}/leave`, {
    method: "POST",
    body: { abandon: true },
    token: getSessionToken(),
  });
}

;
// Settings that are safe to change while a game is in progress (the host only).
// Rounds, seconds and difficulty apply from the next round; categories from the next
// question that has to be drawn.
export type LiveSettingsPatch = Partial<{
  answer_seconds: number;
  vote_seconds: number;
  difficulty: "easy" | "medium" | "hard" | "mixed";
  category_ids: string[];
  rounds: number;
  allow_late_join: boolean;
}>;

export function saveSettings(roomCode: string, settings: Record<string, unknown>) {
  return request<{ updated: boolean }>(`/api/room/${roomCode}/settings`, {
    method: "POST",
    body: { settings },
    token: getSessionToken(),
  });
}

/** Host-only partial settings change that also works while the room is playing. */
export function patchSettings(roomCode: string, patch: LiveSettingsPatch) {
  return request<{ updated: boolean }>(`/api/room/${roomCode}/settings`, {
    method: "POST",
    body: { patch },
    token: getSessionToken(),
  });
}

export function setLateJoin(roomCode: string, allow: boolean) {
  return request<{ updated: boolean }>(`/api/room/${roomCode}/settings`, {
    method: "POST",
    body: { allowLateJoin: allow },
    token: getSessionToken(),
  });
}

export function kickPlayer(roomCode: string, playerId: string) {
  return request<{ kicked: boolean }>(`/api/room/${roomCode}/kick`, {
    method: "POST",
    body: { playerId },
    token: getSessionToken(),
  });
}

export function startRound(roomCode: string, categoryId: string, questionId?: string) {
  return request<{ roundId: string; roundNumber: number; phase: string; phaseEndsAt: string }>(
    `/api/room/${roomCode}/start`,
    { method: "POST", body: { categoryId, questionId }, token: getSessionToken() },
  );
}

export interface SubmitAnswerResult {
  submitted: boolean;
  idempotent: boolean;
  /**
   * true when the submission matched the real answer. The engine then does NOT store
   * it as your answer: you still have to write a bluff, and you may vote for the real
   * option (it stays author-less). Only the submitter ever sees this flag.
   */
  correct: boolean;
}

export function submitAnswer(roomCode: string, answer: string) {
  return request<SubmitAnswerResult>(`/api/room/${roomCode}/answer`, {
    method: "POST",
    body: { answer },
    token: getSessionToken(),
  });
}

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------
export interface ChatMessage {
  id: number;
  room_id: string;
  player_id: string | null;
  sender_name: string;
  body: string;
  created_at: string;
}

export function sendChatMessage(roomCode: string, message: string) {
  return request<{ message: ChatMessage }>(`/api/room/${roomCode}/chat`, {
    method: "POST",
    body: { message },
    token: getSessionToken(),
  });
}

/** Newest 15 (no `after`) or everything newer than `after`; oldest first. */
export function fetchChatMessages(roomCode: string, after?: number | null) {
  const query = after ? `?after=${after}` : "";
  return request<{ messages: ChatMessage[] }>(`/api/room/${roomCode}/chat${query}`, {
    token: getSessionToken(),
  });
}

export function castVote(roomCode: string, answerId: string) {
  return request<{ voted: boolean; idempotent: boolean }>(`/api/room/${roomCode}/vote`, {
    method: "POST",
    body: { answerId },
    token: getSessionToken(),
  });
}

export function advanceRound(roomCode: string, force = false) {
  return request<{ phase: string | null; changed: boolean; phaseEndsAt: string | null }>(
    `/api/room/${roomCode}/advance`,
    { method: "POST", body: { force }, token: getSessionToken() },
  );
}

export function endGame(roomCode: string) {
  return request<{ ended: boolean }>(`/api/room/${roomCode}/end`, {
    method: "POST",
    token: getSessionToken(),
  });
}

export function playAgain(roomCode: string) {
  return request<{ reset: boolean }>(`/api/room/${roomCode}/play-again`, {
    method: "POST",
    token: getSessionToken(),
  });
}

// ---------------------------------------------------------------------------
// Public data
// ---------------------------------------------------------------------------
export interface CategoryNode {
  id: string;
  slug: string;
  name_ar: string;
  name_en: string;
  description: string | null;
  icon: string | null;
  parent_category_id: string | null;
  sort_order: number;
  question_count?: number;
  children: Array<{
    id: string;
    slug: string;
    name_ar: string;
    name_en: string;
    icon: string | null;
    question_count?: number;
  }>;
}

export async function fetchCategories(): Promise<CategoryNode[]> {
  const data = await request<{ categories: CategoryNode[] }>("/api/categories");
  return data.categories;
}

export interface ServiceStatus {
  ok: boolean;
  status: "ok" | "sleeping" | "error";
  database?: boolean;
  latencyMs?: number;
  realtimeConfigured?: boolean;
  message?: string;
}

export async function fetchServiceStatus(): Promise<ServiceStatus> {
  try {
    const response = await fetch("/api/status", { cache: "no-store" });
    return (await response.json()) as ServiceStatus;
  } catch {
    return { ok: false, status: "sleeping", message: "تعذّر الوصول إلى الخادم." };
  }
}
