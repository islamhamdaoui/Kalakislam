/**
 * Request validation and shared API types.
 * Imported by both the browser and the server, so it must stay free of side effects
 * and of any server-only import.
 */
import { z } from "zod";

// ---------------------------------------------------------------------------
// Player names and answers
// ---------------------------------------------------------------------------
const CONTROL_CHARS = /[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E]/g;

/**
 * Player names are shown to everybody in the room, so they are cleaned server-side:
 * control characters, bidi overrides and HTML-significant characters are removed,
 * whitespace is collapsed, and the length is bounded.
 */
export function sanitizePlayerName(input: string): string {
  return (input ?? "")
    .replace(CONTROL_CHARS, "")
    .replace(/[<>]/g, "")
    // \p{M} keeps Arabic diacritics: "لاعب ثانٍ" must not become "لاعب ثان".
    .replace(/[^\p{L}\p{M}\p{N} _.\-']/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 24);
}

/** Answers are text: only control characters and markup characters are stripped. */
export function sanitizeAnswer(input: string): string {
  return (input ?? "")
    .replace(CONTROL_CHARS, " ")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

export const playerNameSchema = z
  .string()
  .transform(sanitizePlayerName)
  .refine((value) => value.length >= 1, "name_empty")
  .refine((value) => value.length <= 24, "name_too_long");

export const roomCodeSchema = z
  .string()
  .transform((value) => value.trim().toUpperCase())
  .refine((value) => /^[A-Z0-9]{6}$/.test(value), "invalid_room_code");

export const answerSchema = z
  .string()
  .transform(sanitizeAnswer)
  .refine((value) => value.length >= 1, "answer_empty")
  .refine((value) => value.length <= 120, "answer_too_long");

// ---------------------------------------------------------------------------
// Game settings
// ---------------------------------------------------------------------------
export const DIFFICULTIES = ["easy", "medium", "hard", "mixed"] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export const HARD_LIMITS = {
  minPlayers: 2,
  maxPlayers: 15,
  rounds: { min: 1, max: 20, default: 3 },
  answerSeconds: { min: 15, max: 150, default: 60 },
  voteSeconds: { min: 10, max: 90, default: 30 },
  maxCategories: 20,
} as const;

export const settingsSchema = z.object({
  rounds: z.number().int().min(HARD_LIMITS.rounds.min).max(HARD_LIMITS.rounds.max),
  answer_seconds: z
    .number()
    .int()
    .min(HARD_LIMITS.answerSeconds.min)
    .max(HARD_LIMITS.answerSeconds.max),
  vote_seconds: z.number().int().min(HARD_LIMITS.voteSeconds.min).max(HARD_LIMITS.voteSeconds.max),
  max_players: z.number().int().min(HARD_LIMITS.minPlayers).max(HARD_LIMITS.maxPlayers),
  difficulty: z.enum(DIFFICULTIES),
  category_ids: z
    .array(z.string().uuid())
    .min(1)
    .max(HARD_LIMITS.maxCategories)
    .transform((ids) => Array.from(new Set(ids))),
  allow_late_join: z.boolean().optional().default(false),
  auto_advance: z.boolean().optional().default(true),
});

export type GameSettings = z.infer<typeof settingsSchema>;

export function defaultSettings(categoryIds: string[] = []): GameSettings {
  return {
    rounds: HARD_LIMITS.rounds.default,
    answer_seconds: HARD_LIMITS.answerSeconds.default,
    vote_seconds: HARD_LIMITS.voteSeconds.default,
    max_players: HARD_LIMITS.maxPlayers,
    difficulty: "mixed",
    category_ids: categoryIds,
    allow_late_join: false,
    auto_advance: true,
  };
}

// ---------------------------------------------------------------------------
// API payload shapes
// ---------------------------------------------------------------------------
export type RoomStatus = "lobby" | "playing" | "ended" | "expired";
export type RoundPhase = "choosing" | "answering" | "voting" | "reveal" | "ended";

export interface SnapshotPlayer {
  id: string;
  name: string;
  score: number;
  is_host: boolean;
  is_connected: boolean;
  joined_at: string;
  last_seen_at: string;
}

export interface SnapshotOption {
  id: string;
  text: string;
  normalized: string;
  /** null until the reveal phase */
  is_correct: boolean | null;
  display_order: number;
  /** null until the reveal phase */
  vote_count: number | null;
  /** null until the reveal phase */
  authors: Array<{ player_id: string; player_name: string }> | null;
}

export interface SnapshotRoundResult {
  player_id: string;
  player_name: string;
  points_correct: number;
  points_bluff: number;
  total_points: number;
  was_correct_vote: boolean;
  voted_for_answer: boolean;
  authored_answer_id: string | null;
}

export interface SnapshotRound {
  id: string;
  round_number: number;
  pack_epoch: number;
  status: string;
  phase: RoundPhase;
  phase_ends_at: string | null;
  answer_seconds: number;
  vote_seconds: number;
  selected_category_id: string | null;
  challenger_player_id: string | null;
  /** true when the round skipped voting because everyone answered correctly */
  auto_correct: boolean;
  /** ids of players who have written a (bluff) submission this round */
  answered_player_ids: string[];
  /** ids of players who have voted — only from the voting phase; never for what */
  voted_player_ids: string[] | null;
  /** ids of players who are allowed to vote this round (null outside voting) */
  eligible_player_ids: string[] | null;
  question_text_ar: string | null;
  category: { id: string; name_ar: string; name_en: string; icon: string | null; slug: string } | null;
  explanation: string | null;
  correct_answer: string | null;
  correct_option_id: string | null;
  scored: boolean;
  options: SnapshotOption[] | null;
  voters:
    | Array<{ player_id: string; player_name: string; answer_id: string; is_correct_vote: boolean }>
    | null;
  results: SnapshotRoundResult[] | null;
}

export interface SnapshotState {
  last_category_id: string | null;
  auto_advance: boolean;
  scores_applied_rounds: string[];
  pack_remaining: number;
}

export interface RoomSnapshot {
  id: string;
  code: string;
  status: RoomStatus;
  revision: string | null;
  server_time: string;
  settings: GameSettings;
  host_player_id: string | null;
  challenger_player_id: string | null;
  round_number: number;
  pack_epoch: number;
  pack_size: number;
  expires_at: string;
  created_at: string;
  state: SnapshotState;
  players: SnapshotPlayer[];
  round: SnapshotRound | null;
}

export interface CategoryDto {
  id: string;
  slug: string;
  name_ar: string;
  name_en: string;
  description: string | null;
  icon: string | null;
  parent_category_id: string | null;
  sort_order: number;
  question_count?: number;
}

export type ApiErrorCode =
  | "unauthorized"
  | "not_host"
  | "not_challenger"
  | "room_not_found"
  | "room_expired"
  | "room_full"
  | "name_taken"
  | "invalid_name"
  | "invalid_settings"
  | "game_in_progress"
  | "in_other_room"
  | "round_in_progress"
  | "no_active_round"
  | "phase_ended"
  | "not_ready_yet"
  | "already_answered"
  | "already_voted"
  | "own_answer"
  | "invalid_option"
  | "invalid_answer"
  | "invalid_category"
  | "no_questions_available"
  | "no_rounds_left"
  | "not_enough_players"
  | "settings_locked"
  | "kicked"
  | "rate_limited"
  | "empty_message"
  | "message_too_long"
  | "service_unavailable"
  // admin / management area
  | "invalid_input"
  | "not_found"
  | "duplicate_slug"
  | "duplicate_name"
  | "invalid_parent"
  | "category_in_use"
  | "forbidden"
  | "unknown";

export interface ApiError {
  error: ApiErrorCode;
  message: string;
  details?: unknown;
}

export interface ApiOk<T> {
  ok: true;
  data: T;
}

export type ApiResult<T> = ApiOk<T> | { ok: false } & ApiError;

/** Human-readable Arabic messages for every error the API can return. */
export const ERROR_MESSAGES: Record<ApiErrorCode, string> = {
  unauthorized: "انتهت صلاحية جلستك في هذه الغرفة. أعد الدخول بالرمز.",
  not_host: "هذا الإجراء متاح للمضيف فقط.",
  not_challenger: "دور لاعب آخر في اختيار تصنيف هذه الجولة.",
  room_not_found: "لا توجد غرفة بهذا الرمز. تأكد من الرمز وحاول مرة أخرى.",
  room_expired: "انتهت صلاحية هذه الغرفة. أنشئ غرفة جديدة للعب.",
  room_full: "الغرفة ممتلئة، لا يمكن الانضمام الآن.",
  name_taken: "هذا الاسم مستخدم في الغرفة. اختر اسماً آخر.",
  invalid_name: "الاسم غير صالح. اكتب اسماً من حرف واحد إلى 24 حرفاً.",
  invalid_settings: "إعدادات غير صالحة. راجع القيم المختارة.",
  game_in_progress: "اللعبة بدأت بالفعل، ولا يمكن الانضمام الآن.",
  in_other_room: "أنت داخل لعبة أخرى. اخرج منها أولاً ثم انضم إلى هذه الغرفة.",
  round_in_progress: "الجولة الحالية لم تنتهِ بعد.",
  no_active_round: "لا توجد جولة نشطة الآن.",
  phase_ended: "انتهى وقت هذه المرحلة.",
  not_ready_yet: "انتظر بقية اللاعبين — لم ينتهِ الجميع بعد.",
  already_answered: "لقد أرسلت إجابتك في هذه الجولة.",
  already_voted: "لقد صوّت في هذه الجولة.",
  own_answer: "لا يمكنك التصويت على إجابتك.",
  invalid_option: "هذا الخيار غير متاح للتصويت.",
  invalid_answer: "الإجابة غير صالحة.",
  invalid_category: "التصنيف المختار غير متاح في هذه الغرفة.",
  no_questions_available: "لا توجد أسئلة كافية في التصنيفات المختارة.",
  no_rounds_left: "انتهت كل الجولات المحددة لهذه اللعبة.",
  not_enough_players: "تحتاج إلى لاعبين اثنين على الأقل لبدء اللعبة.",
  settings_locked: "لا يمكن تعديل الإعدادات بعد بدء اللعبة.",
  kicked: "تم استبعادك من هذه الغرفة.",
  rate_limited: "محاولات كثيرة جداً. انتظر قليلاً ثم أعد المحاولة.",
  empty_message: "لا يمكن إرسال رسالة فارغة.",
  message_too_long: "الرسالة طويلة جداً. الحد الأقصى 300 حرف.",
  service_unavailable: "الخدمة غير متاحة مؤقتاً. تحقق من اتصالك وحاول مرة أخرى.",
  invalid_input: "البيانات المُرسلة غير صالحة. راجع الحقول.",
  not_found: "العنصر المطلوب غير موجود.",
  duplicate_slug: "هذا المعرّف مستخدم بالفعل.",
  duplicate_name: "هذا الاسم مستخدم بالفعل.",
  invalid_parent: "التصنيف الأب غير صالح.",
  category_in_use: "لا يمكن حذف تصنيف يحتوي أسئلة أو تصنيفات فرعية.",
  forbidden: "حسابك غير مصرح له بهذا الإجراء.",
  unknown: "حدث خطأ غير متوقع. حاول مرة أخرى.",
};

/** Maps a raw Postgres error message from the engine to an API error code. */
export function mapDatabaseError(message: string): ApiErrorCode {
  const text = (message ?? "").trim();
  if (text.startsWith("invalid_settings")) return "invalid_settings";
  const known: ApiErrorCode[] = [
    "unauthorized",
    "not_host",
    "not_challenger",
    "room_not_found",
    "room_expired",
    "room_full",
    "name_taken",
    "invalid_name",
    "game_in_progress",
    "in_other_room",
    "round_in_progress",
    "no_active_round",
    "phase_ended",
    "not_ready_yet",
    "already_answered",
    "already_voted",
    "own_answer",
    "invalid_option",
    "invalid_answer",
    "invalid_category",
    "no_questions_available",
    "no_rounds_left",
    "not_enough_players",
    "settings_locked",
    "kicked",
    "rate_limited",
    "empty_message",
    "message_too_long",
  ];
  for (const code of known) {
    if (text === code || text.includes(code)) return code;
  }
  return "unknown";
}
