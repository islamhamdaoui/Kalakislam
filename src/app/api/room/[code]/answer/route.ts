/**
 * POST /api/room/[code]/answer — submit an answer for the current round.
 *
 * The server decides whether the submission is equivalent to the real answer
 * (src/lib/answerMatch.ts) and passes that verdict to the engine, which is what
 * makes "فرنسا" and "France" merge into one option instead of producing a fake
 * duplicate that would split the vote.
 *
 * Idempotent: resubmitting the same answer returns the same option.
 */
import { NextResponse } from "next/server";
import { readJson, jsonOk, handleRouteError, jsonError } from "@/lib/server/http";
import { callFunction, one } from "@/lib/server/db";
import { hashSessionToken, readSessionToken } from "@/lib/server/session";
import { notifyRoom } from "@/lib/server/realtime";
import { answerSchema, roomCodeSchema } from "@/lib/validation";
import { matchAnswer } from "@/lib/answerMatch";
import { normalizeAnswer } from "@/lib/normalize";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface QuestionContextRow {
  id: string;
  correct_answer: string;
  aliases: string[] | null;
}

export async function POST(request: Request, context: { params: Promise<{ code: string }> }): Promise<NextResponse> {
  try {
    const { code } = await context.params;
    const parsedCode = roomCodeSchema.safeParse(code ?? "");
    if (!parsedCode.success) return jsonError("room_not_found", 404);

    const token = readSessionToken(request.headers);
    if (!token) return jsonError("unauthorized", 401);
    const tokenHash = hashSessionToken(token);

    const body = await readJson(request);
    const answer = answerSchema.safeParse(body.answer ?? "");
    if (!answer.success) return jsonError("invalid_answer", 400);

    // Look up the current round's question to run the equivalence check. The answer is
    // never returned to the client at this stage; it is only used for this comparison.
    const question = await one<QuestionContextRow>(
      `select q.id, q.correct_answer,
              coalesce(array_agg(aa.accepted_answer) filter (where aa.accepted_answer is not null), '{}') as aliases
         from public.rooms r
         join public.rounds rd on rd.id = r.current_round_id
         join public.questions q on q.id = rd.question_id
         left join public.accepted_answers aa on aa.question_id = q.id
        where r.room_code = $1
          and rd.phase = 'answering'
        group by q.id, q.correct_answer`,
      [parsedCode.data],
    );

    let isEquivalent = false;
    if (question) {
      isEquivalent = matchAnswer({
        canonicalAnswer: question.correct_answer,
        aliases: question.aliases ?? [],
        submitted: answer.data,
      }).matched;
    }

    const result = await callFunction<{
      answer_id: string | null;
      idempotent: boolean;
      correct: boolean;
      option_count: number;
      revision?: number;
      seq?: number;
    }>("game.round_answer", [tokenHash, answer.data, normalizeAnswer(answer.data), isEquivalent]);

    // A correct guess changes nothing the room can see (it is not stored as an option),
    // so it is not broadcast. A bluff is, because it is a new option to vote on.
    if (!result.idempotent && !result.correct) {
      await notifyRoom({
        roomCode: parsedCode.data,
        event: "answer_submitted",
        revision: Number(result.revision ?? 0),
        seq: result.seq ?? 0,
      });
    }

    // `correct` is returned ONLY to the submitter: it is the green "you got it, now
    // write a bluff" signal. Nothing about it reaches other players, and the response
    // never contains the real answer's text or option id.
    return jsonOk({
      submitted: true,
      answerId: result.answer_id,
      idempotent: result.idempotent,
      correct: Boolean(result.correct),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
