import { addQuizText, answerQuiz } from "@/lib/reading/service";
import { handleRouteError, jsonOk, parsePositiveInt, readJsonBody, requireUserByNickname } from "@/lib/users";

/** 퀴즈 답하기 {logId, answerIndex} 또는 사진 글자를 못 읽었을 때 문장으로 퀴즈 만들기 {logId, text}. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const petId = parsePositiveInt(id, "invalid_pet_id");
    const body = await readJsonBody(request);
    const user = await requireUserByNickname(body.nickname);
    const logId = parsePositiveInt(String(body.logId ?? ""), "invalid_log_id");
    if (typeof body.text === "string") return jsonOk({ log: await addQuizText(user.id, petId, logId, body.text) });
    return jsonOk({ answer: await answerQuiz(user.id, petId, logId, body.answerIndex) });
  } catch (err) {
    return handleRouteError(err);
  }
}
