import { logReading } from "@/lib/reading/service";
import { parseAndValidateProofFile, type ValidatedProofImage } from "@/lib/uploads";
import { ApiError, handleRouteError, jsonOk, parsePositiveInt, readJsonBody, requireUserByNickname } from "@/lib/users";

/**
 * 독서 인증 기록. JSON(감상 요약·완료 버튼) 또는 multipart(payload=JSON 문자열, photo=페이지 사진).
 * 요약이 부족하면 verdict="retry"로 돌려주고 저장하지 않는다.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const petId = parsePositiveInt(id, "invalid_pet_id");
    const contentType = request.headers.get("content-type") ?? "";
    let body: Record<string, unknown>;
    let photo: ValidatedProofImage | undefined;
    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      try {
        body = JSON.parse(String(form.get("payload") ?? "{}"));
      } catch {
        throw new ApiError(400, "invalid_json");
      }
      const file = form.get("photo");
      if (file && typeof file !== "string" && file.size > 0) photo = await parseAndValidateProofFile(file);
    } else {
      body = await readJsonBody(request);
    }
    const user = await requireUserByNickname(body.nickname);
    const result = await logReading(user.id, petId, body.log, photo);
    return jsonOk({ result }, result.log ? 201 : 200);
  } catch (err) {
    return handleRouteError(err);
  }
}
