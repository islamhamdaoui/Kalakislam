"use client";

/**
 * Tiny localStorage helpers for the bits of state that must survive a refresh:
 * which player this device is in which room, and the player's preferred name.
 *
 * The session token itself lives in api.ts under its own key, because it is the
 * device identity rather than room state.
 */
const PLAYER_KEY = "tahaddi:player";
const NAME_KEY = "tahaddi:name";
const LAST_ROOM_KEY = "tahaddi:lastRoom";

export interface StoredPlayer {
  roomCode: string;
  playerId: string;
  name: string;
}

export function savePlayer(player: StoredPlayer): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PLAYER_KEY, JSON.stringify(player));
    window.localStorage.setItem(LAST_ROOM_KEY, player.roomCode);
  } catch {
    // Private mode / quota: the game still works, the player just re-enters the code.
  }
}

export function loadPlayer(): StoredPlayer | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PLAYER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredPlayer>;
    if (!parsed.roomCode || !parsed.playerId) return null;
    return {
      roomCode: parsed.roomCode,
      playerId: parsed.playerId,
      name: parsed.name ?? "",
    };
  } catch {
    return null;
  }
}

export function clearPlayer(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(PLAYER_KEY);
    window.localStorage.removeItem(LAST_ROOM_KEY);
  } catch {
    // ignore
  }
}

export function saveName(name: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(NAME_KEY, name.slice(0, 24));
  } catch {
    // ignore
  }
}

export function loadName(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

export function loadLastRoom(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(LAST_ROOM_KEY);
  } catch {
    return null;
  }
}
