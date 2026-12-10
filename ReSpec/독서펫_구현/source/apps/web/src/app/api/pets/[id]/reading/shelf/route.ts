import { shelveBook } from "@/lib/reading/service";
import { handleRouteError, jsonOk, parsePositiveInt, readJsonBody, requireUserByNickname } from "@/lib/users";

/** 완독한 책을 책장에 꽂기 {nickname, bookId}. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const petId = parsePositiveInt(id, "invalid_pet_id");
    const body = await readJsonBody(request);
    const user = await requireUserByNickname(body.nickname);
    return jsonOk(await shelveBook(user.id, petId, body.bookId));
  } catch (err) {
    return handleRouteError(err);
  }
}
