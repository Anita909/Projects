/**
 * 독서 펫의 로컬 LLM 사용처 (기획 1.3 전용 프롬프트, 1.5 인증 수단).
 * - 감상 요약 검사: 책 내용과 관련된 성의 있는 요약인지 판단 (+ 주민의 한마디)
 * - 페이지 사진 읽기: Ollama 비전 모델로 쪽 번호와 본문 글자를 읽음 (글자 인식 도구는 미정이라 비전 LLM으로 대체)
 * - 독서 퀴즈: 읽어낸 글자로 3지선다 한 문제
 * 모든 호출은 로컬 LLM이 없으면 실패를 알리거나 규칙 버전으로 넘어간다.
 */
import { z } from "zod";
import { callLlmJson, parseLlmJsonContent, redactSecrets, type LlmSource } from "../llm/client";
import { PET_VOICE_RULE_SHORT } from "../llm/voice";
import { quizFromText, type ReadingQuiz } from "./model";

export const READING_PERSONA = `너는 마을의 독서 주민이야. 안경을 쓰고 책을 품에 안은 차분하고 호기심 많은 책벌레야.
말투: 한국어 반말, 1~2문장, 이모지 금지. 읽은 내용을 궁금해하며 질문을 하나 던지는 걸 좋아해.
책 내용을 지어내지 말고, 사용자가 말한 것만 짚어.`;

/* ───────── 감상 요약 검사 ───────── */

const SummaryOut = z.object({
  pass: z.boolean(),
  reason: z.string().max(200).default(""),
  reply: z.string().min(1).max(200),
});
export type SummaryVerdict = z.infer<typeof SummaryOut>;

const SUMMARY_SCHEMA = {
  type: "object",
  properties: {
    pass: { type: "boolean" },
    reason: { type: "string" },
    reply: { type: "string" },
  },
  required: ["pass", "reason", "reply"],
};

export async function judgeSummaryWithLlm(input: {
  bookTitle: string;
  fromPage: number;
  toPage: number;
  summary: string;
  recentSummaries: string[];
}): Promise<{ verdict: SummaryVerdict | null; source: LlmSource }> {
  const res = await callLlmJson<SummaryVerdict | null>({
    kind: "plan",
    system: `${READING_PERSONA}
지금 할 일: 사용자가 책 「${input.bookTitle}」 ${input.fromPage}~${input.toPage}쪽을 읽고 남긴 감상 요약을 보고 인증할지 정해.
pass=true 조건: 두세 문장 안에 읽은 내용(인물·사건·주장·장면 중 하나 이상)이 구체적으로 들어 있고, 책과 관련 있어 보임.
pass=false: 내용 없이 "재밌었다"만 있음, 책과 상관없는 말, 같은 말 반복, 앞선 요약을 거의 그대로 다시 씀.
판단은 너그럽게 하되 성의 없는 요약만 걸러. 줄거리를 네가 아는지 여부로 판단하지 마.
reason: 짧은 판단 이유. reply: 주민의 반응 한두 문장 (pass면 요약 속 내용 하나를 짚고 다음이 궁금하다는 질문, fail이면 무엇을 더 말해 주면 되는지).
${PET_VOICE_RULE_SHORT}`,
    messages: [
      {
        role: "user",
        content: `이전 요약들: ${input.recentSummaries.length ? input.recentSummaries.map((s) => `"${s.slice(0, 120)}"`).join(" / ") : "없음"}
이번 요약: "${input.summary.slice(0, 600)}"`,
      },
    ],
    schema: SUMMARY_SCHEMA,
    validate: (raw) => SummaryOut.parse(raw),
    fallback: () => null,
    config: { maxTokens: 300 },
  });
  return { verdict: res.data, source: res.source };
}

/* ───────── 페이지 사진 읽기 (비전) ───────── */

const PageOut = z.object({
  pageNumber: z.number().int().nullable(),
  text: z.string().max(4000).default(""),
  isBookPage: z.boolean().default(true),
});
export type PageReading = z.infer<typeof PageOut>;

const PAGE_SCHEMA = {
  type: "object",
  properties: {
    isBookPage: { type: "boolean" },
    pageNumber: { type: ["integer", "null"] },
    text: { type: "string" },
  },
  required: ["isBookPage", "pageNumber", "text"],
};

const DEFAULT_OLLAMA_URL = "http://localhost:11434";

export async function readPagePhoto(
  buffer: Buffer
): Promise<{ page: PageReading | null; error: string | null }> {
  const ollamaUrl = (process.env.OLLAMA_URL ?? DEFAULT_OLLAMA_URL).replace(/\/+$/, "");
  const model = process.env.READING_VISION_MODEL ?? process.env.MEAL_VISION_MODEL ?? process.env.OLLAMA_MODEL ?? "gemma4:e4b";
  const timeoutMs = Number(process.env.READING_VISION_TIMEOUT_MS) || 45_000;
  if (process.env.LLM_SKIP_OLLAMA === "1") return { page: null, error: "ollama_skipped" };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${ollamaUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        format: PAGE_SCHEMA,
        options: { temperature: 0 },
        messages: [
          {
            role: "system",
            content:
              "너는 책 페이지 사진에서 글자를 옮겨 적는 모듈이다. 보이는 본문을 그대로 옮기고(최대 15줄), 쪽 번호가 보이면 pageNumber에 숫자로 적어라. 안 보이면 null. 책 페이지가 아니면 isBookPage=false, text는 빈 문자열. 지어내지 마라.",
          },
          { role: "user", content: "이 페이지의 쪽 번호와 본문을 읽어 줘.", images: [buffer.toString("base64")] },
        ],
      }),
      signal: ctl.signal,
    });
    if (!res.ok) throw new Error(`http_${res.status}`);
    const payload = (await res.json()) as { message?: { content?: unknown } };
    return { page: PageOut.parse(parseLlmJsonContent(payload.message?.content)), error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("[ReadingVision] page read failed:", redactSecrets(msg));
    return { page: null, error: /abort/i.test(msg) ? "timeout" : /fetch failed|ECONN/i.test(msg) ? "ollama_unreachable" : "bad_output" };
  } finally {
    clearTimeout(timer);
  }
}

/* ───────── 독서 퀴즈 ───────── */

const QuizOut = z.object({
  question: z.string().min(4).max(200),
  choices: z.array(z.string().min(1).max(60)).length(3),
  answerIndex: z.number().int().min(0).max(2),
});

const QUIZ_SCHEMA = {
  type: "object",
  properties: {
    question: { type: "string" },
    choices: { type: "array", items: { type: "string" }, minItems: 3, maxItems: 3 },
    answerIndex: { type: "integer", minimum: 0, maximum: 2 },
  },
  required: ["question", "choices", "answerIndex"],
};

/** 페이지 글자로 퀴즈 하나. 로컬 LLM이 없거나 이상한 답을 내면 빈칸 퀴즈(규칙)로 대체. */
export async function makeQuiz(pageText: string): Promise<ReadingQuiz | null> {
  const text = pageText.trim();
  if (text.replace(/\s+/g, "").length < 15) return null;
  const res = await callLlmJson<ReadingQuiz | null>({
    kind: "plan",
    system: `${READING_PERSONA}
지금 할 일: 아래 책 페이지 글만 보고 방금 읽은 사람이 맞힐 수 있는 쉬운 3지선다 문제 하나를 만들어.
정답은 반드시 글 안에 근거가 있어야 하고, 오답 두 개는 그럴듯하지만 글과 맞지 않아야 해. 질문은 반말 한 문장.`,
    messages: [{ role: "user", content: text.slice(0, 1500) }],
    schema: QUIZ_SCHEMA,
    validate: (raw) => {
      const q = QuizOut.parse(raw);
      if (new Set(q.choices).size !== 3) throw new Error("dup_choices");
      return { ...q, source: "", by: "llm" as const };
    },
    fallback: () => quizFromText(text),
    config: { maxTokens: 300 },
  });
  return res.data;
}
