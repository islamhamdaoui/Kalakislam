/**
 * Live smoke test against a running server (node scripts/smoke/live-flow.mjs).
 *
 * Plays one complete 3-player round through the real HTTP routes with three separate
 * player sessions: create -> join x2 -> start -> answer x3 -> advance -> vote x3 ->
 * advance -> reveal. Exits non-zero on any mismatch.
 */
import pg from "pg";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const DATABASE_URL = process.env.DATABASE_URL ?? "postgresql://postgres@127.0.0.1:54322/tahaddi";

// The smoke test needs a question whose answer it knows. Rather than guessing what the
// random draw returns, it seeds one private category + question + alias straight into
// the database, exactly like the automated tests do. (Needs DATABASE_URL; skip with
// SMOKE_USE_SEEDED=1 on an instance you cannot reach directly.)
const db = new pg.Client({ connectionString: DATABASE_URL });
await db.connect();
const suffix = Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
const seeded = await db.query(
  `insert into public.categories (slug, name_ar, name_en, icon, sort_order)
   values ($1, $2, $3, '🧪', 999) returning id`,
  [`smoke-${suffix}`, `اختبار ${suffix}`, `Smoke ${suffix}`],
);
const smokeCategoryId = seeded.rows[0].id;
const seededQuestion = await db.query(
  `insert into public.questions (category_id, question_text_ar, correct_answer, difficulty, is_active)
   values ($1, $2, $3, 'easy', true) returning id`,
  [smokeCategoryId, `ما هي عاصمة الدولة الواقعة في غرب أوروبا والمعروفة ببرج إيفل؟ (${suffix})`, "فرنسا"],
);
const smokeQuestionId = seededQuestion.rows[0].id;
await db.query(
  `insert into public.accepted_answers (question_id, accepted_answer, normalized, language, answer_type)
   values ($1, 'France', 'france', 'en', 'alias') on conflict do nothing`,
  [smokeQuestionId],
);

function token() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString("base64url");
}

async function api(path, { method = "GET", body, session } = {}) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(session ? { "x-player-session": session } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, ...json };
}

function assert(condition, label) {
  if (!condition) {
    console.error(`✗ FAIL: ${label}`);
    process.exitCode = 1;
  } else {
    console.log(`✓ ${label}`);
  }
}

const categories = await api("/api/categories");
const playable = (categories.data?.categories ?? []).filter((c) => (c.question_count ?? 0) > 0);
assert(playable.length > 0, `category list has playable categories (${playable.length})`);
const firstCategory = { id: smokeCategoryId };

const hostSession = token();
const host = await api("/api/room", {
  method: "POST",
  session: hostSession,
  body: {
    playerName: "المضيف",
    settings: {
      rounds: 1,
      answer_seconds: 60,
      vote_seconds: 30,
      max_players: 8,
      difficulty: "mixed",
      category_ids: [firstCategory.id],
    },
  },
});
assert(host.ok === true, `create room (${host.status})`);
const code = host.data?.roomCode;
console.log("  room:", code);

const p2Session = token();
const p2 = await api("/api/room/join", {
  method: "POST",
  session: p2Session,
  body: { roomCode: code, playerName: "أمين" },
});
assert(p2.ok === true, `join player 2 (${p2.status})`);

const p3Session = token();
const p3 = await api("/api/room/join", {
  method: "POST",
  session: p3Session,
  body: { roomCode: code, playerName: "سارة" },
});
assert(p3.ok === true, `join player 3 (${p3.status})`);

// duplicate name is rejected
const dup = await api("/api/room/join", {
  method: "POST",
  session: token(),
  body: { roomCode: code, playerName: "أمين" },
});
assert(dup.ok === false && dup.error === "name_taken", `duplicate name rejected (${dup.error})`);

const nonHostStart = await api(`/api/room/${code}/start`, {
  method: "POST",
  session: p2Session,
  body: { categoryId: firstCategory.id },
});
assert(nonHostStart.ok === false && nonHostStart.error === "not_challenger", `non-challenger cannot start (${nonHostStart.error})`);

const started = await api(`/api/room/${code}/start`, {
  method: "POST",
  session: hostSession,
  body: { categoryId: firstCategory.id, questionId: smokeQuestionId },
});
assert(started.ok === true, `host starts round 1 (${started.status})`);

for (const [label, session, text] of [
  ["host", hostSession, "فرنسا"],
  ["p2", p2Session, "باريس"],
  ["p3", p3Session, "ايطاليا"],
]) {
  const answer = await api(`/api/room/${code}/answer`, { method: "POST", session, body: { answer: text } });
  assert(answer.ok === true, `${label} submitted "${text}" (${answer.status})`);
}

// duplicate submission is idempotent, not an error
const repeat = await api(`/api/room/${code}/answer`, { method: "POST", session: p2Session, body: { answer: "باريس" } });
assert(repeat.ok === true && repeat.data?.idempotent === true, `repeat answer is idempotent (${JSON.stringify(repeat.data)})`);

const toVoting = await api(`/api/room/${code}/advance`, { method: "POST", session: hostSession, body: { force: true } });
assert(toVoting.data?.phase === "voting", `advance to voting (${toVoting.data?.phase})`);

const votingState = await api(`/api/room/${code}/state`, { session: p2Session });
const options = votingState.data?.snapshot?.round?.options ?? [];
assert(options.length === 3, `three options listed (${options.length})`);
assert(
  options.every((option) => option.is_correct === null && option.authors === null && option.vote_count === null),
  "no correctness, authors or vote counts leaked during voting",
);
assert(votingState.data?.snapshot?.round?.correct_answer === null, "correct answer hidden during voting");

const myOption = options.find((option) => option.text === "باريس");
const otherOption = options.find((option) => option.text === "فرنسا");
const ownVote = await api(`/api/room/${code}/vote`, { method: "POST", session: p2Session, body: { answerId: myOption.id } });
assert(ownVote.ok === false && ownVote.error === "own_answer", `self-vote rejected (${ownVote.error})`);

const v1 = await api(`/api/room/${code}/vote`, { method: "POST", session: p2Session, body: { answerId: otherOption.id } });
assert(v1.ok === true, `p2 votes for the correct answer (${v1.status})`);

const v1again = await api(`/api/room/${code}/vote`, { method: "POST", session: p2Session, body: { answerId: otherOption.id } });
assert(v1again.ok === true && v1again.data?.idempotent === true, "repeat vote is idempotent");

const v2 = await api(`/api/room/${code}/vote`, { method: "POST", session: p3Session, body: { answerId: myOption.id } });
assert(v2.ok === true, "p3 votes for the bluff");

const toReveal = await api(`/api/room/${code}/advance`, { method: "POST", session: hostSession, body: { force: true } });
assert(toReveal.data?.phase === "reveal", `advance to reveal (${toReveal.data?.phase})`);

const revealState = await api(`/api/room/${code}/state`, { session: p2Session });
const round = revealState.data?.snapshot?.round;
const players = revealState.data?.snapshot?.players ?? [];
const byName = Object.fromEntries(players.map((player) => [player.name, player.score]));
// Host wrote the true answer "فرنسا" (cannot vote for it) and the true answer never earns
// bluff points -> 0. p2 voted for the true answer (+2) AND wrote "باريس" which p3 voted
// for (+1) -> 3. p3 voted for a bluff -> 0.
assert(round?.correct_answer === "فرنسا", `correct answer revealed (${round?.correct_answer})`);
assert(byName["المضيف"] === 0, `true-answer author scored 0 without a vote (${byName["المضيف"]})`);
assert(byName["أمين"] === 3, `correct voter + bluff author scored 3 (${byName["أمين"]})`);
assert(byName["سارة"] === 0, `wrong voter scored 0 (${byName["سارة"]})`);
const p2Row = (round?.results ?? []).find((row) => row.player_name === "أمين");
assert(p2Row?.points_correct === 2 && p2Row?.points_bluff === 1, `points breakdown +2 correct / +1 bluff (${p2Row?.points_correct}/${p2Row?.points_bluff})`);
assert(
  (round?.results ?? []).some((row) => row.player_name === "أمين" && row.was_correct_vote === true),
  "correct voter flagged in results",
);

const ended = await api(`/api/room/${code}/end`, { method: "POST", session: hostSession });
assert(ended.ok === true, `host ends the game (${ended.status})`);

const finalState = await api(`/api/room/${code}/state`, { session: p2Session });
assert(finalState.data?.snapshot?.status === "ended", `room is ended (${finalState.data?.snapshot?.status})`);

// clean up the private smoke fixtures
await db.query(`delete from public.rooms where room_code = $1`, [code]).catch(() => undefined);
await db.query(`delete from public.questions where id = $1`, [smokeQuestionId]);
await db.query(`delete from public.categories where id = $1`, [smokeCategoryId]);
await db.end();

console.log(process.exitCode ? "\nSMOKE FAILED" : "\nSMOKE PASSED");
