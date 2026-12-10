import { getReadingToday, saveReadingBook } from "@/lib/reading/service";
import { handleRouteError, jsonOk, parsePositiveInt, readJsonBody, requireUserByNickname } from "@/lib/users";

/** 독서 펫 오늘 요약 (읽는 책·오늘 분량·할 일·기록·책장). 책이 없으면 book=null. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const petId = parsePositiveInt(id, "invalid_pet_id");
    const url = new URL(request.url);
    const user = await requireUserByNickname(url.searchParams.get("nickname") ?? "");
    return jsonOk({ today: await getReadingToday(user.id, petId) });
  } catch (err) {
    return handleRouteError(err);
  }
}

/** 읽을 책 등록·수정 (제목·전체 쪽수·목표일·알림 시각). */
export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const petId = parsePositiveInt(id, "invalid_pet_id");
    const body = await readJsonBody(request);
    const user = await requireUserByNickname(body.nickname);
    return jsonOk({ today: await saveReadingBook(user.id, petId, body.book) });
  } catch (err) {
    return handleRouteError(err);
  }
}
