import { z } from "zod";
import { prisma, runSqliteTx } from "../db";
import { now as clockNow, kstDateKey, shiftKstDate } from "../life/clock";
import { computeDailyFortune } from "../saju";
import { persistDialogue } from "../chat/messages";
import { buildReplySurface } from "../chat/surfaces/reply";
import { readSurface, surfaceFields } from "../chat/surfaces/store";
import { recallMemories } from "../life/memory";
import { publishUserEvent } from "../events";
import { createLifeReading, type LifeReadingOutcome } from "../life";
import { getUserPet, serializePet, type PetSummary } from "../pets";
import {
  ELEMENT_ACTION_TIPS,
  ELEMENT_EASY_LABELS,
  ELEMENT_TRAIT_HINTS,
  STRENGTH_EASY_LABELS,
  type DailyFortuneSummary,
  type SajuProfile,
} from "../sajuMeta";
import { checkRisk, fixedSafetyMessage, sanitizeReply, validateDietSafety } from "../safety";
import {
  completeTaskWithProof,
  createPetTask,
  serializeTask,
  type TaskSummary,
} from "../tasks";
import type { TimePeriod } from "../types";
import { ApiError } from "../users";
import type { AgentReasonFields, ChatSurfaceDto, ChatSuggestionDto } from "../contracts";
import { callLlmJson, type ChatTurn, type LlmCallConfig, type LlmSource } from "./client";
import { extractMemoryFact, judgeCompletion, type CompletionJudgment, type MemoryFact } from "./judge";
import { PET_VOICE_RULE, PET_VOICE_RULE_SHORT, tamePetText, toBanmal } from "./voice";
import { cellOf, readCachedWeather } from "../weather/service";
import { isWeatherQuestion, weatherAnswer, weatherCard } from "../weather/petCopy";
import { futureWeatherReply } from "../chat/surfaces/room";
import { compatWords, parseCard, sajuAnswer, sajuCard, type ChatCard } from "../life/sajuVoice";
import type { MealDraft } from "../meal/ai";
import { runMealDialogueTurn } from "../meal/dialogue";
import { recordMealSignal } from "../meal/service";
import {
  adjustTemplateGoalPlan,
  buildTemplateDialogueReply,
  buildTemplateGoalPlan,
  buildTemplateProactiveGreeting,
  resolveDialogueReadingKind,
  resolveTimePeriod,
  splitReplyParts,
  type DialogueIntent,
  type GoalPlanDraft,
  type LlmDialogueOutput,
} from "./templates";

const DIFFICULTY_POINTS: Record<1 | 2 | 3, number> = {
  1: 10,
  2: 20,
  3: 30,
};

function stripBubbleEmojis(raw: string): string {
  return raw
    .replace(/[\p{Extended_Pictographic}\u200B-\u200D\uFE0E\uFE0F\uFEFF]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizePetBubbleReply(raw: string): string {
  return tamePetText(sanitizeReply(toBanmal(stripBubbleEmojis(raw))));
}


/**
 * Pet-voice answer from a verified, server-computed reading (QA P1-4): answers the question
 * directly in short 반말 — no jargon, no score numbers, no pointer to another screen.
 */
export function formatDialogueLifeReadingReply(
  reading: LifeReadingOutcome,
  question = ""
): string {
  const { saju, dailyFortune, compatibility } = reading;
  if (reading.reading.kind === "saju") {
    // "내일/모레 운세" answers for that day, computed by the same engine (not today's reading).
    const ahead = /모레/.test(question) ? 2 : /(내일|낼)/.test(question) ? 1 : 0;
    if (ahead > 0) {
      const day = shiftKstDate(kstDateKey(clockNow()), ahead);
      const f = computeDailyFortune(saju as Parameters<typeof computeDailyFortune>[0], day);
      return sajuAnswer(saju, f, question, clockNow(), ahead === 2 ? "모레" : "내일");
    }
    return sajuAnswer(saju, dailyFortune, question, clockNow());
  }
  const who = reading.reading.targetName ? `${reading.reading.targetName}랑은 ` : "";
  const synergyEasy =
    compatibility && compatibility.synergyElements.length > 0
      ? compatibility.synergyElements.map((e) => ELEMENT_EASY_LABELS[e]).join("·")
      : ELEMENT_EASY_LABELS[saju.dominant];
  const tip = ELEMENT_ACTION_TIPS[saju.yongshin].split(",")[0]?.trim();
  return `${who}${compatWords(compatibility?.score ?? 72)}이야. ${synergyEasy} 기운이 잘 통하니까 ${tip} 같은 걸 같이 해 봐.`;
}

function formatLatestReadingForPrompt(
  latestReading: { sajuJson: string; summaryText: string } | undefined
): string | null {
  if (!latestReading) return null;
  const parsed = safeParseJson<
    { saju?: SajuProfile; dailyFortune?: DailyFortuneSummary | null } & Partial<SajuProfile>
  >(latestReading.sajuJson);
  const saju = parsed?.saju ?? (parsed?.dayPillar ? (parsed as SajuProfile) : null);
  if (!saju || !saju.elements) {
    return latestReading.summaryText;
  }

  const pillarsDesc = `${saju.yearPillar} ${saju.monthPillar} ${saju.dayPillar} ${saju.hourPillar ?? "시주미상"}`;
  const domEasy = `${ELEMENT_TRAIT_HINTS[saju.dominant]}(${ELEMENT_EASY_LABELS[saju.dominant]})`;
  const missingEasy =
    saju.missingElements && saju.missingElements.length > 0
      ? `부족하거나 비어있는 기운:${saju.missingElements.map((e) => `${ELEMENT_TRAIT_HINTS[e]}(${ELEMENT_EASY_LABELS[e]})`).join("·")}`
      : `챙길 기운:${ELEMENT_TRAIT_HINTS[saju.lacking]}(${ELEMENT_EASY_LABELS[saju.lacking]})`;
  const strengthEasy = saju.strength
    ? `에너지스타일:${STRENGTH_EASY_LABELS[saju.strength.band]}`
    : "";
  const boostTip = saju.yongshin
    ? `도움되는 기운:${ELEMENT_TRAIT_HINTS[saju.yongshin]}(${ELEMENT_EASY_LABELS[saju.yongshin]}) / 추천습관:${ELEMENT_ACTION_TIPS[saju.yongshin]}`
    : "";
  const dailyTip = parsed?.dailyFortune
    ? `오늘흐름:${parsed.dailyFortune.theme} (${parsed.dailyFortune.advice})`
    : "";
  const interactionEasy =
    saju.interactions && saju.interactions.length > 0
      ? `성향시너지:${saju.interactions.map((i) => i.meaning).join(" ")}`
      : "";

  const metaLine = [
    saju.dayMasterProfile ? `기질:${saju.dayMasterProfile.title}` : "",
    strengthEasy,
    `강한힘:${domEasy}`,
    missingEasy,
    boostTip,
    interactionEasy,
    dailyTip,
    `참고4기둥[${pillarsDesc}]`,
  ]
    .filter(Boolean)
    .join(" | ");

  return `${latestReading.summaryText} / 쉬운해석참고: ${metaLine}`;
}

const VALID_TIME_PERIODS: readonly TimePeriod[] = [
  "morning",
  "day",
  "sunset",
  "night",
];

const DialogueSchema = z.object({
  intent: z.enum([
    "chat",
    "complete_task",
    "add_task",
    "adjust_plan",
    "generate_reading",
    "save_reflection",
  ]),
  taskIndex: z.number().int().nullable().optional(),
  title: z.string().nullable().optional(),
  reflectionText: z.string().nullable().optional(),
  adjustmentInstruction: z.string().nullable().optional(),
  readingKind: z.enum(["saju", "compat", "love"]).nullable().optional(),
  readingTopic: z.string().nullable().optional(),
  memoryNote: z
    .object({
      key: z.string(),
      content: z.string(),
      importance: z.number().int().optional(),
    })
    .nullable()
    .optional(),
  reply: z.string(),
});

const GoalPlanDraftSchema = z.object({
  goalTitle: z.string().min(1),
  advice: z.string().optional(),
  phases: z
    .array(
      z.object({
        phase: z.number().int().optional(),
        title: z.string().min(1),
        description: z.string().optional(),
        tasks: z
          .array(
            z.object({
              title: z.string().min(1),
              difficulty: z.number().int().optional(),
              phase: z.number().int().optional(),
            })
          )
          .min(1),
      })
    )
    .min(1),
});

const ProactiveSchema = z.object({
  reply: z.string().min(1),
});

export const DIALOGUE_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  properties: {
    intent: {
      type: "string",
      enum: [
        "chat",
        "complete_task",
        "add_task",
        "adjust_plan",
        "generate_reading",
        "save_reflection",
      ],
    },
    taskIndex: { type: ["integer", "null"] },
    title: { type: ["string", "null"] },
    reflectionText: { type: ["string", "null"] },
    adjustmentInstruction: { type: ["string", "null"] },
    readingKind: {
      type: ["string", "null"],
      enum: ["saju", "compat", "love", null],
    },
    readingTopic: { type: ["string", "null"] },
    memoryNote: {
      type: ["object", "null"],
      additionalProperties: false,
      properties: {
        key: { type: "string" },
        content: { type: "string" },
        importance: { type: "integer" },
      },
      required: ["key", "content", "importance"],
    },
    reply: { type: "string" },
  },
  required: ["intent", "taskIndex", "reply"],
};

const GOAL_PLAN_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  properties: {
    goalTitle: { type: "string" },
    advice: { type: "string" },
    phases: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          phase: { type: "integer" },
          title: { type: "string" },
          description: { type: "string" },
          tasks: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                title: { type: "string" },
                difficulty: { type: "integer" },
                phase: { type: "integer" },
              },
              required: ["title", "difficulty", "phase"],
            },
          },
        },
        required: ["phase", "title", "description", "tasks"],
      },
    },
  },
  required: ["goalTitle", "advice", "phases"],
};

const PROACTIVE_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  properties: {
    reply: { type: "string" },
  },
  required: ["reply"],
};

export interface PetMemorySummary {
  id: number;
  petId: number;
  key: string;
  content: string;
  importance: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessageSummary extends AgentReasonFields {
  id: number;
  petId: number;
  role: string;
  content: string;
  factBadge: string | null;
  isProactive: boolean;
  createdAt: string;
  /** Key for "이런 연락 줄이기" (POST /api/pets/[id]/quiet { intent }). */
  agentIntent?: string | null;
  /** Persisted card (saju today / meal saved) rendered under the bubble. */
  card?: ChatCard | null;
  surface?: ChatSurfaceDto | null;
  resolved?: ChatSurfaceDto["resolved"];
  suggestions?: ChatSuggestionDto[];
}

export interface GoalPlanSummary {
  id: number;
  petId: number;
  goalTitle: string;
  status: string;
  answers: Record<string, unknown> | null;
  plan: GoalPlanDraft | null;
  createdAt: string;
  updatedAt: string;
}

export interface PetDialogueResult {
  ok: true;
  safetyBlocked?: boolean;
  safetyKind?: "crisis" | "eating_disorder";
  reply: string;
  replyParts: string[];
  factBadge: string | null;
  intent: string;
  source: "safety" | LlmSource;
  pet: PetSummary;
  /** 식단 펫: 저장 전 음식 인식 초안 (사용자가 패널에서 확인 후 저장) */
  mealDraft?: MealDraft | null;
  messageId?: number;
  userMessageId?: number;
  surface?: ChatSurfaceDto | null;
  resolved?: ChatSurfaceDto["resolved"];
  suggestions?: ChatSuggestionDto[];
}

export function serializePetMemory(row: {
  id: number;
  petId: number;
  key: string;
  content: string;
  importance: number;
  createdAt: Date;
  updatedAt: Date;
}): PetMemorySummary {
  return {
    id: row.id,
    petId: row.petId,
    key: row.key,
    content: row.content,
    importance: row.importance,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function serializeChatMessage(row: {
  id: number;
  petId: number;
  role: string;
  content: string;
  factBadge: string | null;
  isProactive: boolean;
  createdAt: Date;
  agentReason?: string | null;
  agentSource?: string | null;
  agentIntent?: string | null;
  cardJson?: string | null;
  surfaceJson?: string | null;
}): ChatMessageSummary {
  return {
    id: row.id,
    petId: row.petId,
    role: row.role,
    content: row.content,
    factBadge: row.factBadge,
    isProactive: row.isProactive,
    createdAt: row.createdAt.toISOString(),
    agentReason: row.agentReason ?? null,
    agentSource: row.agentSource === "agent" || row.agentSource === "rules" ? row.agentSource : null,
    agentIntent: row.agentIntent ?? null,
    card: parseCard(row.cardJson),
    ...surfaceFields(readSurface(row.surfaceJson)),
  };
}

function safeParseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function serializeGoalPlan(row: {
  id: number;
  petId: number;
  goalTitle: string;
  status: string;
  answersJson: string | null;
  planJson: string | null;
  createdAt: Date;
  updatedAt: Date;
}): GoalPlanSummary {
  return {
    id: row.id,
    petId: row.petId,
    goalTitle: row.goalTitle,
    status: row.status,
    answers: safeParseJson<Record<string, unknown>>(row.answersJson),
    plan: safeParseJson<GoalPlanDraft>(row.planJson),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function normalizeDialogueOutput(raw: unknown): LlmDialogueOutput {
  const parsed = DialogueSchema.parse(raw);
  return {
    intent: parsed.intent,
    taskIndex: parsed.taskIndex ?? null,
    title: parsed.title ?? null,
    reflectionText: parsed.reflectionText ?? null,
    adjustmentInstruction: parsed.adjustmentInstruction ?? null,
    readingKind: parsed.readingKind ?? null,
    readingTopic: parsed.readingTopic ?? null,
    memoryNote: parsed.memoryNote
      ? {
          key: parsed.memoryNote.key.trim().slice(0, 50),
          content: parsed.memoryNote.content.trim().slice(0, 300),
          importance: Math.max(
            1,
            Math.min(3, parsed.memoryNote.importance ?? 2)
          ),
        }
      : null,
    reply: parsed.reply.trim(),
  };
}

function cleanPlanLabel(text: string, maxLen: number): string {
  return text
    .replace(/\[id=[^\]]*\]|\b(?:taskId|petId|planId)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function normalizeGoalPlanDraft(
  raw: unknown,
  fallbackTitle: string
): GoalPlanDraft {
  const parsed = GoalPlanDraftSchema.parse(raw);
  const phases = parsed.phases.slice(0, 3).map((p, idx) => {
    const phaseNumber = idx + 1;
    const tasks = p.tasks.slice(0, 4).map((t) => {
      const diff =
        t.difficulty === 2 || t.difficulty === 3 ? t.difficulty : 1;
      return {
        title: cleanPlanLabel(t.title, 120),
        difficulty: diff as 1 | 2 | 3,
        phase: phaseNumber,
      };
    });
    return {
      phase: phaseNumber,
      title: cleanPlanLabel(p.title, 80),
      description: cleanPlanLabel(p.description ?? "", 200),
      tasks,
    };
  });

  const safeAdvice =
    sanitizeReply(parsed.advice ?? "").slice(0, 200) ||
    "단계별로 차근차근 실천해 보자!";

  return {
    goalTitle: cleanPlanLabel(parsed.goalTitle, 120) || fallbackTitle,
    advice: safeAdvice,
    phases,
  };
}

export function buildDialogueSystemPrompt(params: {
  pet: {
    name: string;
    species: string;
    track: string;
    category: string;
    formStage: number;
    archetype: string;
    mood: string;
    level: number;
    streak: number;
  };
  memories: { key: string; content: string }[];
  todoTasks: { title: string; difficulty: number; phase: number }[];
  activePlanTitle: string | null;
  latestReadingSummary: string | null;
  user?: {
    nickname: string;
    birthYear: number;
    birthDate: string | null;
    birthHour: number | null;
    birthMinute?: number | null;
    birthCalendar?: string | null;
  };
}): string {
  const memoryBlock =
    params.memories.length > 0
      ? params.memories
          .slice(0, 12)
          .map((m) => `- [${m.key}] ${m.content}`)
          .join("\n")
      : "- 아직 저장된 장기 기억 없음";

  // Expose ONLY 1-based display indices to the model, never internal DB IDs
  const taskBlock =
    params.todoTasks.length > 0
      ? params.todoTasks
          .map(
            (t, idx) =>
              `${idx + 1}. [단계${t.phase} · 난이도${t.difficulty}] ${t.title}`
          )
          .join("\n")
      : "- 현재 남은 할 일 없음";

  const readingBlock = params.latestReadingSummary
    ? `- 최근 사주/라이프 풀이: ${params.latestReadingSummary}`
    : "- 최근 사주/라이프 풀이 없음";

  const roleLine =
    params.pet.category === "weather"
      ? "날씨 펫. 날씨는 지어내지 말고 사주 얘기 금지."
      : params.pet.category === "meal"
        ? "식단 펫. 영양 숫자 지어내기와 사주 얘기 금지."
        : params.pet.category === "book"
          ? "독서 펫. 차분하고 호기심 많은 책벌레. 읽은 내용을 궁금해하며 질문을 하나 던지고, 기억 속 좋아한 문장이 있으면 가끔 꺼내. 책 내용은 지어내지 마. 사주 얘기 금지."
        : "사주 펫. 운세 내용은 지어내지 마.";
  return `너는 펫 "${params.pet.name}"이야. ${params.pet.archetype}, 기분 ${params.pet.mood}. ${roleLine}
앞 대화에 이어 바로 답하고, 모르면 모른다고 해.
사용자 정보(이미 알고 있으니 다시 묻지 마): ${describeUser(params.user)}
${params.activePlanTitle ? `목표: ${params.activePlanTitle}` : ""}
기억:
${memoryBlock}
할 일(1부터 시작하는 순번만):
${taskBlock}
${params.latestReadingSummary ? readingBlock : ""}
JSON: intent, taskIndex, reply는 필수. 완료가 아니면 taskIndex=null. 다른 해당 없는 필드는 생략해.
- complete_task: 명확한 완료 보고만, taskIndex=할 일 순번. 제목의 수량·띄어쓰기가 달라도 같은 일을 가리키면 골라. 끝냈다/마쳤다/다 외웠다/다 썼다는 완료야. 절마다 따로 판단해.
- 하기 싫다/진행 중/내일 할게/아직/못/반쯤은 완료가 아니야. 여러 할 일 중 어느 것인지 불명확하면 chat으로 물어봐.
- add_task: 추가 요청만 title. adjust_plan: 조정 요청만 adjustmentInstruction.
- generate_reading: 사주/운세/연애 요청, readingKind=saju/compat/love. save_reflection: 회고 기록 요청, reflectionText.
- 그 외 chat. 오래 기억할 사실만 memoryNote {key,content,importance:1~3}. 없으면 생략.
- reply: 한국어 반말 한 문장, 25자 안팎. 이모지, 점수, 도구명, 내부 번호, 기다리라는 말 금지. ${PET_VOICE_RULE_SHORT}
예(할 일: 1. 빨래, 2. 설거지):
"설거지 다 했어. 빨래는 내일" → {"intent":"complete_task","taskIndex":2,"reply":"설거지 끝냈네. 고생했어."}
"빨래는 반만 했어" → {"intent":"chat","taskIndex":null,"reply":"남은 건 천천히 해도 돼."}
${params.pet.track === "life" ? "사주는 일상적인 쉬운 말과 행동 팁으로. 전문 용어는 직접 물을 때만 정확히 답해." : ""}`;
}

function describeUser(user?: {
  nickname: string;
  birthYear: number;
  birthDate: string | null;
  birthHour: number | null;
  birthMinute?: number | null;
  birthCalendar?: string | null;
}): string {
  if (!user) return "- 정보 없음";
  const lines = [`- 이름(닉네임): ${user.nickname}`];
  if (user.birthDate) {
    const [y, m, d] = user.birthDate.split("-").map(Number);
    lines.push(`- 생일: ${y}년 ${m}월 ${d}일 (${user.birthCalendar === "lunar" ? "음력" : "양력"})`);
  } else {
    lines.push(`- 태어난 해: ${user.birthYear}년 (생일 날짜는 아직 모름)`);
  }
  if (user.birthHour !== null && user.birthHour !== undefined) {
    lines.push(`- 태어난 시각: ${user.birthHour}시${user.birthMinute ? ` ${user.birthMinute}분` : ""}`);
  }
  return lines.join("\n");
}

/** 3–5 tone examples per pet type (spec §5.1 step 2). Small local models copy these closely. */
export function dialogueFewShot(category: string): string {
  const shots: Record<string, string[]> = {
    saju: [
      "사용자: 오늘 기운 어때? → 펫: 오늘은 차분히 정리하기 좋은 흐름이야. 미뤄 둔 일 하나만 끝내 보자.",
      "사용자: 요즘 너무 불안해 → 펫: 그런 날도 있지. 따뜻한 물 한 잔 마시고 숨 한 번 크게 쉬어 볼래?",
      "사용자: 고마워 → 펫: 나도 고마워. 오늘 밤에 하루 어땠는지 들려줘.",
    ],
    meal: [
      "사용자: 점심 김치찌개 먹었어 → 펫: 따끈한 거 먹었구나. 사진 있으면 같이 기록해 두자.",
      "사용자: 배고파 → 펫: 배고플 땐 참지 말자. 지금 먹을 수 있는 거 있어?",
      "사용자: 물 마셨어 → 펫: 잘했어. 한 잔만 더 마시면 오후가 훨씬 가벼울 거야.",
    ],
  };
  const fallback = [
    "사용자: 수학 다 풀었어 → 펫: 해냈구나! 바로 체크해 둘게, 다음 것도 천천히 가 보자.",
    "사용자: 하기 싫다 → 펫: 그럴 수 있어. 딱 5분만 같이 시작해 볼까?",
    "사용자: 다음주 금요일이 시험이야 → 펫: 기억해 둘게. 그날까지 하루에 조금씩 같이 하자.",
  ];
  return (shots[category] ?? fallback).map((line) => `- ${line}`).join("\n");
}

/**
 * Applies deterministic judgment over the LLM output: rule completion wins, a rule "none" vetoes
 * any LLM completion claim, the LLM decides only when ambiguous. Rule memory wins over LLM memory.
 */
export function applyRuleJudgment(
  ai: LlmDialogueOutput,
  todos: { id: number; title: string }[],
  judgment: CompletionJudgment,
  fact: MemoryFact | null
): LlmDialogueOutput {
  const out: LlmDialogueOutput = { ...ai };
  if (judgment.confidence === "rule" && judgment.taskId !== null) {
    const idx = todos.findIndex((t) => t.id === judgment.taskId);
    if (idx >= 0 && (out.intent === "chat" || out.intent === "complete_task" || out.intent === "save_reflection")) {
      out.intent = out.intent === "save_reflection" ? "save_reflection" : "complete_task";
      out.taskIndex = idx + 1;
      out.title = null;
    }
  } else if (judgment.confidence === "none" || judgment.confidence === "ambiguous") {
    if (out.intent === "complete_task") {
      out.intent = "chat";
      if (/(완료|끝냈|해냈|체크|다\s*했|마쳤)/.test(out.reply)) {
        out.reply = "응, 천천히 해도 괜찮아. 끝나면 바로 알려줘.";
      }
    }
    out.taskIndex = null;
    out.title = out.intent === "add_task" ? out.title : null;
    if (judgment.confidence === "ambiguous") out.reply = "어떤 일을 마쳤는지 하나만 알려 줄래?";
  }
  if (fact) {
    out.memoryNote = { key: fact.key, content: fact.content, importance: fact.importance };
  }
  return out;
}

function resolveMatchingTodoTask<T extends { id: number; title: string }>(
  todoTasks: T[],
  taskIndex: number | null,
  hintTitle: string | null,
  opts?: { allowSingleFallback?: boolean; isClearCompletion?: boolean }
): T | null {
  if (todoTasks.length === 0) return null;

  if (taskIndex !== null) {
    if (
      Number.isInteger(taskIndex) &&
      taskIndex >= 1 &&
      taskIndex <= todoTasks.length
    ) {
      return todoTasks[taskIndex - 1];
    }
    return null;
  }

  if (hintTitle && hintTitle.trim().length > 0) {
    const cleanHint = hintTitle.trim().toLowerCase();
    const match = todoTasks.find(
      (t) =>
        t.title.toLowerCase().includes(cleanHint) ||
        cleanHint.includes(t.title.toLowerCase())
    );
    return match ?? null;
  }

  if (
    opts?.allowSingleFallback &&
    opts?.isClearCompletion &&
    todoTasks.length === 1
  ) {
    return todoTasks[0];
  }

  return null;
}

async function executeDialogueIntent(params: {
  userId: number;
  petId: number;
  message: string;
  pet: {
    track: string;
    category: string;
    user: { birthYear: number };
    tasks: { id: number; title: string }[];
  };
  activePlanId: number | null;
  ai: LlmDialogueOutput;
  llmConfig?: LlmCallConfig;
}): Promise<{
  effectiveIntent: DialogueIntent;
  factBadge: string | null;
  replyOverride: string | null;
  skipSanitize?: boolean;
  card?: ChatCard | null;
}> {
  const { userId, petId, message, pet, activePlanId, ai, llmConfig } = params;

  switch (ai.intent) {
    case "complete_task": {
      const isClearCompletion = /(끝냈|완료|다\s*했|다했|마쳤|체크|클리어)/i.test(
        message
      );
      const target = resolveMatchingTodoTask(pet.tasks, ai.taskIndex, ai.title, {
        allowSingleFallback: true,
        isClearCompletion,
      });
      if (!target) {
        return {
          effectiveIntent: "chat",
          factBadge: null,
          replyOverride: /완료|적립|체크|끝냈|달성/.test(ai.reply)
            ? "아직 완료할 할 일을 정확히 찾지 못했어. 목록에서 번호를 확인해 줄래?"
            : null,
        };
      }
      const outcome = await completeTaskWithProof(
        userId,
        target.id,
        ai.reflectionText ? { reflectionText: ai.reflectionText } : undefined
      );
      if (outcome.alreadyCompleted) {
        return { effectiveIntent: "chat", factBadge: null, replyOverride: null };
      }
      return {
        effectiveIntent: "complete_task",
        factBadge: `+${outcome.rewardPoints}P`,
        replyOverride: null,
      };
    }

    case "add_task": {
      const title = cleanPlanLabel(ai.title ?? "", 120);
      const safetyBlock =
        title.length > 0
          ? checkPlanTextSafety(pet.user.birthYear, pet.category, title)
          : null;
      if (pet.track !== "goal" || title.length === 0 || safetyBlock) {
        return {
          effectiveIntent: "chat",
          factBadge: null,
          replyOverride: safetyBlock
            ? safetyBlock.reason ||
              "무리한 감량이나 극단적 제한 대신 건강한 습관 목표로 정해보자!"
            : /등록|추가/.test(ai.reply)
              ? "추가할 할 일 제목을 한 줄로 조금 더 또렷하게 알려줄래?"
              : null,
        };
      }
      const created = await createPetTask(userId, petId, {
        title,
        difficulty: 1,
      });
      return {
        effectiveIntent: "add_task",
        factBadge: `할 일 등록: ${created.title}`,
        replyOverride: null,
      };
    }

    case "adjust_plan": {
      const instruction = (ai.adjustmentInstruction ?? message).trim();
      if (pet.track !== "goal" || !activePlanId || instruction.length === 0) {
        return { effectiveIntent: "chat", factBadge: null, replyOverride: null };
      }
      const adj = await adjustGoalPlanDraft(userId, petId, instruction, {
        planId: activePlanId,
        llmConfig,
      });
      if (adj.safetyBlocked) {
        return {
          effectiveIntent: "chat",
          factBadge: null,
          replyOverride: adj.reason ?? adj.message ?? null,
        };
      }
      return {
        effectiveIntent: "adjust_plan",
        factBadge: "목표 계획 조정됨",
        replyOverride: null,
      };
    }

    case "generate_reading": {
      if (pet.track !== "life" || pet.category === "weather") {
        return { effectiveIntent: "chat", factBadge: null, replyOverride: null };
      }
      const safeKind = resolveDialogueReadingKind(ai.readingKind, pet.category);
      const clippedTopic = ai.readingTopic?.trim().slice(0, 80);
      const topic =
        clippedTopic && clippedTopic.length > 0 ? clippedTopic : undefined;

      const reading = await createLifeReading(userId, petId, {
        kind: safeKind,
        topic,
      });
      return {
        effectiveIntent: "generate_reading",
        factBadge: (() => {
          const label = reading.reading.kind === "saju" ? "오늘의 기운" : "궁합 풀이";
          return reading.rewarded ? `${label} +${reading.rewardPoints}P` : label;
        })(),
        replyOverride: formatDialogueLifeReadingReply(reading, message),
        skipSanitize: true,
        card:
          reading.reading.kind === "saju"
            ? sajuCard({ report: reading.report, summaryText: reading.reading.summaryText, fortune: reading.dailyFortune })
            : null,
      };
    }

    case "save_reflection": {
      const reflection = (ai.reflectionText ?? message).trim().slice(0, 300);
      // Never auto-complete an unrelated sole todo task from reflection; require explicit index or title match
      const target = resolveMatchingTodoTask(pet.tasks, ai.taskIndex, ai.title, {
        allowSingleFallback: false,
      });
      if (target && reflection.length > 0) {
        const outcome = await completeTaskWithProof(userId, target.id, {
          reflectionText: reflection,
        });
        return {
          effectiveIntent: outcome.alreadyCompleted ? "chat" : "save_reflection",
          factBadge: outcome.alreadyCompleted
            ? null
            : `+${outcome.rewardPoints}P`,
          replyOverride: null,
        };
      }
      if (reflection.length > 0) {
        const reflKey = `reflection_${Date.now()}`;
        await prisma.petMemory.upsert({
          where: { petId_key: { petId, key: reflKey } },
          create: {
            petId,
            key: reflKey,
            content: reflection,
            importance: 2,
          },
          update: { content: reflection },
        });
        return {
          effectiveIntent: "save_reflection",
          factBadge: "회고 기억 저장됨",
          replyOverride: null,
        };
      }
      return { effectiveIntent: "chat", factBadge: null, replyOverride: null };
    }

    default:
      return { effectiveIntent: "chat", factBadge: null, replyOverride: null };
  }
}

/**
 * Executes a safety-first conversational turn with a pet:
 * 1) Verifies ownership (404 cross-user)
 * 2) Runs 2-tier crisis/ED pre-filter BEFORE any LLM call or DB chat persistence
 * 3) Calls Spark/Ollama/template with memories, 1-based tasks, and recent 10 turns
 * 4) Executes verified server DB mutations only, attaches real factBadge, sanitizes reply,
 *    upserts PetMemory, and persists ChatMessage turns.
 */
export async function runPetDialogue(
  userId: number,
  petId: number,
  rawMessage: string,
  opts?: { llmConfig?: LlmCallConfig }
): Promise<PetDialogueResult> {
  if (typeof rawMessage !== "string") {
    throw new ApiError(400, "invalid_message");
  }
  const message = rawMessage.trim();
  if (message.length < 1) {
    throw new ApiError(400, "invalid_message");
  }
  if (message.length > 1000) {
    throw new ApiError(400, "message_too_long");
  }

  const pet = await prisma.pet.findFirst({
    where: { id: petId, userId },
    include: {
      user: {
        select: {
          id: true,
          nickname: true,
          birthYear: true,
          birthDate: true,
          birthHour: true,
          birthMinute: true,
          birthCalendar: true,
          locationName: true,
          locationLat: true,
          locationLon: true,
          outingTime: true,
        },
      },
      room: { include: { furniture: { orderBy: { id: "asc" } } } },
      memories: {
        orderBy: [{ importance: "desc" }, { updatedAt: "desc" }],
        take: 15,
      },
      goalPlans: {
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: 3,
      },
      tasks: {
        where: { status: "todo" },
        orderBy: [{ phase: "asc" }, { id: "asc" }],
      },
      lifeReadings: {
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 1,
      },
      chatMessages: {
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 10,
      },
    },
  });

  if (!pet) {
    throw new ApiError(404, "pet_not_found");
  }

  const risk = checkRisk(message);
  if (risk.risk) {
    if (pet.category === "meal") {
      await recordMealSignal(petId, "alert");
    }
    const safetyText = fixedSafetyMessage(risk.kind);
    return {
      ok: true,
      surface: null,
      suggestions: [],
      safetyBlocked: true,
      safetyKind: risk.kind,
      reply: safetyText,
      replyParts: splitReplyParts(safetyText),
      factBadge: null,
      intent: "safety_block",
      source: "safety",
      pet: serializePet(pet),
    };
  }

  // Weather pet: weather questions are answered from cached data only — no invented numbers.
  if (pet.category === "weather" && isWeatherQuestion(message)) {
    const cached = await readCachedWeather(cellOf(pet.user.locationLat, pet.user.locationLon));
    const facts = cached
      ? { locationName: pet.user.locationName, outingTime: pet.user.outingTime, bundle: cached.bundle, stale: cached.stale }
      : null;
    const at = clockNow();
    const answer = /주말/.test(message) ? futureWeatherReply(facts, at, true) : weatherAnswer(message, facts, at);
    const future = /내일|주말/.test(message);
    const card = facts && !future ? weatherCard(facts, at) : null;
    const badge = facts ? /주말/.test(message) ? "주말 날씨" : future ? "내일 날씨" : "오늘 날씨" : null;
    const sent = await persistDialogue(userId, petId, message, answer, badge, card, { intent: "weather_answer" });
    return {
      ok: true,
      reply: answer,
      replyParts: splitReplyParts(answer),
      factBadge: badge,
      ...sent,
      intent: "weather_answer",
      source: "template",
      pet: await getUserPet(userId, petId),
    };
  }

  const ownerPlan = /(할게|할래|해볼|싶어|거야)/.test(message) && /(기록|남기|걷기|산책|매일|이번\s*주)/.test(message);
  if (pet.category === "meal" && !ownerPlan) {
    const mealTurn = await runMealDialogueTurn({
      userId,
      petId,
      message,
      config: opts?.llmConfig,
    });
    if (mealTurn) {
      const mealReply = sanitizePetBubbleReply(mealTurn.reply) || mealTurn.reply;
      const sent = await persistDialogue(userId, petId, message, mealReply, mealTurn.factBadge, null, { intent: mealTurn.intent, draft: mealTurn.draft });
      return {
        ok: true,
        reply: mealReply,
        replyParts: splitReplyParts(mealReply),
        factBadge: mealTurn.factBadge,
        ...sent,
        intent: mealTurn.intent,
        source: mealTurn.source,
        pet: await getUserPet(userId, petId),
        mealDraft: mealTurn.draft ?? null,
      };
    }
  }

  const activePlan =
    pet.goalPlans.find((p) => p.status === "active") ?? pet.goalPlans[0] ?? null;

  const recalled = await recallMemories(petId, message, clockNow(), 15);
  const systemPrompt = buildDialogueSystemPrompt({
    pet,
    memories: recalled,
    todoTasks: pet.tasks,
    activePlanTitle: activePlan?.goalTitle ?? null,
    latestReadingSummary: formatLatestReadingForPrompt(pet.lifeReadings[0]),
    user: pet.user,
  });

  const historyTurns: ChatTurn[] = [...pet.chatMessages]
    .reverse()
    .map((m) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: m.content,
    }));

  const llmResult = await callLlmJson<LlmDialogueOutput>({
    kind: "chat",
    system: systemPrompt,
    messages: [...historyTurns, { role: "user", content: message }],
    schema: DIALOGUE_JSON_SCHEMA,
    validate: normalizeDialogueOutput,
    fallback: () =>
      buildTemplateDialogueReply({
        petName: pet.name,
        track: pet.track,
        category: pet.category,
        message,
        todoTasks: pet.tasks,
        memoryHints: recalled.map((m) => m.content),
      }),
    config: opts?.llmConfig,
  });

  const ai = applyRuleJudgment(
    llmResult.data,
    pet.tasks,
    judgeCompletion(message, pet.tasks),
    extractMemoryFact(message, clockNow())
  );
  // A saju pet asked about today's fortune always answers from the computed reading, never a free guess.
  if (
    pet.track === "life" &&
    pet.category !== "weather" &&
    pet.category !== "meal" &&
    ai.intent === "chat" &&
    /(운세|사주|기운|풀이|조심|주의|오늘\s*(어때|어떨|어떤\s*날)|궁합|연애운)/.test(message)
  ) {
    ai.intent = "generate_reading";
    ai.readingKind = /궁합/.test(message) ? "compat" : /연애/.test(message) ? "love" : "saju";
    ai.readingTopic = message.slice(0, 80);
  }
  const { effectiveIntent, factBadge, replyOverride, skipSanitize, card } =
    await executeDialogueIntent({
      userId,
      petId,
      message,
      pet,
      activePlanId: activePlan?.id ?? null,
      ai,
      llmConfig: opts?.llmConfig,
    });

  if (
    ai.memoryNote &&
    ai.memoryNote.key.length > 0 &&
    ai.memoryNote.content.length > 0 &&
    !checkRisk(ai.memoryNote.content).risk
  ) {
    const memory = await prisma.petMemory.upsert({
      where: { petId_key: { petId, key: ai.memoryNote.key } },
      create: {
        petId,
        key: ai.memoryNote.key,
        content: ai.memoryNote.content,
        importance: ai.memoryNote.importance,
      },
      update: {
        content: ai.memoryNote.content,
        importance: ai.memoryNote.importance,
      },
    });
    const fact = extractMemoryFact(message, clockNow());
    const verified = fact?.key === ai.memoryNote.key && fact?.content === ai.memoryNote.content;
    const meta = { petId, kind: verified ? "fact" : "hypothesis", source: verified ? "owner" : "pet" };
    await prisma.petMemoryDetail.upsert({ where: { memoryId: memory.id }, create: { memoryId: memory.id, ...meta }, update: meta });
  }

  let cleanReply = skipSanitize
    ? stripBubbleEmojis(replyOverride ?? ai.reply)
    : sanitizePetBubbleReply(replyOverride ?? ai.reply);
  if (cleanReply.length === 0) {
    cleanReply = "응! 오늘도 함께 한 걸음씩 나아가자.";
  }
  const replyParts = splitReplyParts(cleanReply);

  const sent = await persistDialogue(userId, petId, message, cleanReply, factBadge, card, { intent: effectiveIntent });

  const updatedPet = await getUserPet(userId, petId);

  return {
    ok: true,
    reply: cleanReply,
    replyParts,
    factBadge,
    ...sent,
    intent: effectiveIntent,
    source: llmResult.source,
    pet: updatedPet,
  };
}

function extractGoalTitle(
  petName: string,
  answers: Record<string, unknown>,
  explicitTitle?: unknown
): string {
  if (typeof explicitTitle === "string" && explicitTitle.trim().length > 0) {
    return explicitTitle.trim().slice(0, 120);
  }
  for (const key of ["goalTitle", "goal", "title", "target"]) {
    const val = answers[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim().slice(0, 120);
    }
  }
  return `${petName} 목표 플랜`;
}

function checkPlanTextSafety(
  birthYear: number,
  _category: string,
  combinedText: string
) {
  const risk = checkRisk(combinedText);
  if (risk.risk) {
    const msg = fixedSafetyMessage(risk.kind);
    return {
      safetyBlocked: true as const,
      safetyKind: risk.kind,
      reason: msg,
      message: msg,
      redirectedGoal: undefined,
    };
  }

  const dietCheck = validateDietSafety(birthYear, combinedText);
  if (!dietCheck.allowed) {
    return {
      safetyBlocked: true as const,
      safetyKind: dietCheck.safetyKind ?? ("minor_diet" as const),
      reason: dietCheck.reason ?? "",
      message: dietCheck.reason ?? "",
      redirectedGoal: dietCheck.redirectedGoal,
    };
  }

  return null;
}

function checkPlanTextsSafety(
  birthYear: number,
  category: string,
  texts: (string | undefined)[]
) {
  const nonEmpty = texts
    .map((t) => (typeof t === "string" ? t.trim() : ""))
    .filter((t) => t.length > 0);
  if (nonEmpty.length === 0) return null;

  for (const field of nonEmpty) {
    const fieldBlock = checkPlanTextSafety(birthYear, category, field);
    if (fieldBlock) return fieldBlock;
  }

  return checkPlanTextSafety(birthYear, category, nonEmpty.join(" "));
}

function checkPlanDraftSafety(
  birthYear: number,
  category: string,
  draft: GoalPlanDraft
) {
  return checkPlanTextsSafety(birthYear, category, [
    draft.goalTitle,
    draft.advice,
    ...draft.phases.flatMap((p) => [
      p.title,
      p.description,
      ...p.tasks.map((t) => t.title),
    ]),
  ]);
}

async function materializeDraftTasks(
  tx: Parameters<Parameters<typeof runSqliteTx>[0]>[0],
  petId: number,
  planId: number,
  draft: GoalPlanDraft,
  skipDoneTitles?: Set<string>
): Promise<TaskSummary[]> {
  const now = clockNow();
  const createdTasks: TaskSummary[] = [];
  for (const phase of draft.phases) {
    for (const task of phase.tasks) {
      if (skipDoneTitles?.has(task.title)) {
        continue;
      }
      const dueDate = new Date(
        now.getTime() + Math.max(0, phase.phase - 1) * 86_400_000
      );
      const created = await tx.task.create({
        data: {
          petId,
          planId,
          title: task.title,
          phase: phase.phase,
          dueDate,
          difficulty: task.difficulty,
          points: DIFFICULTY_POINTS[task.difficulty],
          status: "todo",
        },
      });
      createdTasks.push(serializeTask(created));
    }
  }
  return createdTasks;
}

async function archiveOtherActivePlansAndSkipTodos(
  tx: Parameters<Parameters<typeof runSqliteTx>[0]>[0],
  petId: number,
  excludePlanId?: number
): Promise<void> {
  const activeToArchive = await tx.goalPlan.findMany({
    where: {
      petId,
      status: "active",
      ...(excludePlanId !== undefined ? { id: { not: excludePlanId } } : {}),
    },
    select: { id: true },
  });
  if (activeToArchive.length === 0) return;

  const archivedIds = activeToArchive.map((p) => p.id);
  await tx.goalPlan.updateMany({
    where: { id: { in: archivedIds } },
    data: { status: "archived" },
  });
  await tx.task.updateMany({
    where: { petId, planId: { in: archivedIds }, status: "todo" },
    data: { status: "skipped" },
  });
}

/**
 * Generates and saves a 2-3 phase GoalPlan draft after running safety & minor-diet checks.
 */
export async function createGoalPlanDraft(
  userId: number,
  petId: number,
  input: {
    answers?: unknown;
    goalTitle?: unknown;
  },
  opts?: { llmConfig?: LlmCallConfig }
) {
  const pet = await prisma.pet.findFirst({
    where: { id: petId, userId },
    include: {
      user: { select: { birthYear: true } },
      memories: {
        orderBy: [{ importance: "desc" }, { updatedAt: "desc" }],
        take: 10,
      },
    },
  });
  if (!pet) {
    throw new ApiError(404, "pet_not_found");
  }
  if (pet.track !== "goal") {
    throw new ApiError(400, "invalid_pet_track");
  }

  const answers: Record<string, unknown> =
    input.answers &&
    typeof input.answers === "object" &&
    !Array.isArray(input.answers)
      ? (input.answers as Record<string, unknown>)
      : typeof input.answers === "string" && input.answers.trim().length > 0
        ? { summary: input.answers.trim() }
        : {};

  const goalTitle = extractGoalTitle(pet.name, answers, input.goalTitle);
  const answerTexts = [
    goalTitle,
    ...Object.values(answers).map((v) =>
      typeof v === "string" ? v : JSON.stringify(v)
    ),
  ];

  const safetyBlock = checkPlanTextsSafety(
    pet.user.birthYear,
    pet.category,
    answerTexts
  );
  if (safetyBlock) {
    return {
      ...safetyBlock,
      plan: null,
      draft: null,
      source: "safety" as const,
      latencyMs: 0,
    };
  }

  const memoryLines = pet.memories
    .map((m) => `- ${m.content}`)
    .join("\n");

  const systemPrompt = `너는 한국어 목표 코치 펫 "${pet.name}"이야.
카테고리 "${pet.category}" 목표에 맞는 2~3단계(phases) 계획(GoalPlan)과 각 단계별 세부 할 일(난이도 1~3)을 JSON으로 설계해.
${pet.category === "diet" ? "다이어트 카테고리는 절대 극단적 절식/단식/과도한 저열량(1200kcal 미만)을 포함하지 말고, 건강한 식습관과 규칙적 운동 루틴만 제안해." : ""}
${memoryLines ? `참고 기억:\n${memoryLines}` : ""}`;

  const llmResult = await callLlmJson<GoalPlanDraft>({
    kind: "plan",
    system: systemPrompt,
    messages: [
      {
        role: "user",
        content: `목표 제목: ${goalTitle}\n사용자 답변: ${JSON.stringify(answers)}\n2~3단계 phases 계획과 tasks를 만들어 줘.`,
      },
    ],
    schema: GOAL_PLAN_JSON_SCHEMA,
    validate: (raw) => normalizeGoalPlanDraft(raw, goalTitle),
    fallback: () =>
      buildTemplateGoalPlan({
        category: pet.category,
        petName: pet.name,
        goalTitle,
        answers,
      }),
    config: opts?.llmConfig,
  });

  let draft = llmResult.data;
  let source = llmResult.source;

  if (checkPlanDraftSafety(pet.user.birthYear, pet.category, draft)) {
    draft = buildTemplateGoalPlan({
      category: pet.category,
      petName: pet.name,
      goalTitle,
      answers,
    });
    source = "template";

    const fallbackSafety = checkPlanDraftSafety(
      pet.user.birthYear,
      pet.category,
      draft
    );
    if (fallbackSafety) {
      return {
        ...fallbackSafety,
        plan: null,
        draft: null,
        source: "safety" as const,
        latencyMs: llmResult.latencyMs,
      };
    }
  }

  const existingDraft = await prisma.goalPlan.findFirst({
    where: { petId, status: "draft" },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
  });

  const saved = existingDraft
    ? await prisma.goalPlan.update({
        where: { id: existingDraft.id },
        data: {
          goalTitle: draft.goalTitle,
          answersJson: JSON.stringify(answers),
          planJson: JSON.stringify(draft),
        },
      })
    : await prisma.goalPlan.create({
        data: {
          petId,
          goalTitle: draft.goalTitle,
          status: "draft",
          answersJson: JSON.stringify(answers),
          planJson: JSON.stringify(draft),
        },
      });

  return {
    safetyBlocked: false as const,
    plan: serializeGoalPlan(saved),
    draft,
    source,
    latencyMs: llmResult.latencyMs,
  };
}

/**
 * Adjusts the pet's current draft or active GoalPlan based on a user instruction.
 */
export async function adjustGoalPlanDraft(
  userId: number,
  petId: number,
  rawInstruction: unknown,
  opts?: { planId?: number; llmConfig?: LlmCallConfig }
) {
  if (typeof rawInstruction !== "string" || rawInstruction.trim().length < 1) {
    throw new ApiError(400, "invalid_instruction");
  }
  const instruction = rawInstruction.trim().slice(0, 400);

  const pet = await prisma.pet.findFirst({
    where: { id: petId, userId },
    include: {
      user: { select: { birthYear: true, nickname: true } },
    },
  });
  if (!pet) {
    throw new ApiError(404, "pet_not_found");
  }
  if (pet.track !== "goal") {
    throw new ApiError(400, "invalid_pet_track");
  }

  const safetyBlock = checkPlanTextSafety(
    pet.user.birthYear,
    pet.category,
    instruction
  );
  if (safetyBlock) {
    return {
      ...safetyBlock,
      plan: null,
      draft: null,
      source: "safety" as const,
      latencyMs: 0,
    };
  }

  const targetPlan = opts?.planId
    ? await prisma.goalPlan.findFirst({
        where: { id: opts.planId, petId },
      })
    : ((await prisma.goalPlan.findFirst({
        where: { petId, status: "draft" },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      })) ??
      (await prisma.goalPlan.findFirst({
        where: { petId },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      })));

  if (!targetPlan) {
    throw new ApiError(404, "plan_not_found");
  }

  const currentDraft =
    safeParseJson<GoalPlanDraft>(targetPlan.planJson) ??
    buildTemplateGoalPlan({
      category: pet.category,
      petName: pet.name,
      goalTitle: targetPlan.goalTitle,
    });

  const llmResult = await callLlmJson<GoalPlanDraft>({
    kind: "plan",
    system: `너는 목표 코치 펫 "${pet.name}"이야. 기존 GoalPlan 초안을 사용자의 조정 요청에 맞춰 자연스럽게 수정하고 JSON 스키마로 반환해.`,
    messages: [
      {
        role: "user",
        content: `현재 계획 JSON: ${JSON.stringify(currentDraft)}\n조정 요청(adjust): ${instruction}`,
      },
    ],
    schema: GOAL_PLAN_JSON_SCHEMA,
    validate: (raw) => normalizeGoalPlanDraft(raw, currentDraft.goalTitle),
    fallback: () => adjustTemplateGoalPlan(currentDraft, instruction),
    config: opts?.llmConfig,
  });

  let adjustedDraft = llmResult.data;
  let source = llmResult.source;

  if (checkPlanDraftSafety(pet.user.birthYear, pet.category, adjustedDraft)) {
    adjustedDraft = adjustTemplateGoalPlan(currentDraft, instruction);
    source = "template";

    const fallbackSafety = checkPlanDraftSafety(
      pet.user.birthYear,
      pet.category,
      adjustedDraft
    );
    if (fallbackSafety) {
      return {
        ...fallbackSafety,
        plan: null,
        draft: null,
        source: "safety" as const,
        latencyMs: llmResult.latencyMs,
      };
    }
  }

  const updated = await runSqliteTx(async (tx) => {
    const savedPlan = await tx.goalPlan.update({
      where: { id: targetPlan.id },
      data: {
        goalTitle: adjustedDraft.goalTitle,
        planJson: JSON.stringify(adjustedDraft),
      },
    });

    if (targetPlan.status === "active") {
      await tx.task.updateMany({
        where: { petId, planId: targetPlan.id, status: "todo" },
        data: { status: "skipped" },
      });
      const doneRows = await tx.task.findMany({
        where: { petId, planId: targetPlan.id, status: "done" },
        select: { title: true },
      });
      const skipDoneTitles = new Set(doneRows.map((r) => r.title));
      await materializeDraftTasks(
        tx,
        petId,
        targetPlan.id,
        adjustedDraft,
        skipDoneTitles
      );
    }

    return savedPlan;
  });

  if (targetPlan.status === "active") {
    publishUserEvent({
      type: "pet_updated",
      nickname: pet.user.nickname,
      petId,
      payload: { action: "plan_adjusted", planId: updated.id },
      ts: new Date().toISOString(),
    });
  }

  return {
    safetyBlocked: false as const,
    plan: serializeGoalPlan(updated),
    draft: adjustedDraft,
    source,
    latencyMs: llmResult.latencyMs,
  };
}

/**
 * Confirms a GoalPlan in a single transaction, marking it active and materializing Task rows.
 */
export async function confirmGoalPlan(
  userId: number,
  petId: number,
  input?: {
    plan?: unknown;
    planId?: unknown;
  }
) {
  const petRow = await prisma.pet.findFirst({
    where: { id: petId, userId },
    include: {
      user: { select: { birthYear: true, nickname: true } },
    },
  });
  if (!petRow) {
    throw new ApiError(404, "pet_not_found");
  }
  if (petRow.track !== "goal") {
    throw new ApiError(400, "invalid_pet_track");
  }

  let explicitDraft: GoalPlanDraft | null = null;
  if (input?.plan !== undefined && input.plan !== null) {
    try {
      explicitDraft = normalizeGoalPlanDraft(
        input.plan,
        `${petRow.name} 목표 플랜`
      );
    } catch {
      throw new ApiError(400, "invalid_plan");
    }
    const safetyBlock = checkPlanDraftSafety(
      petRow.user.birthYear,
      petRow.category,
      explicitDraft
    );
    if (safetyBlock) {
      return {
        ...safetyBlock,
        plan: null,
        tasks: [] as TaskSummary[],
        pet: await getUserPet(userId, petId),
      };
    }
  }

  const parsedPlanId =
    typeof input?.planId === "number" &&
    Number.isSafeInteger(input.planId) &&
    input.planId > 0
      ? input.planId
      : undefined;

  const outcome = await runSqliteTx(async (tx) => {
    const pet = await tx.pet.findFirst({
      where: { id: petId, userId },
      include: {
        room: { include: { furniture: { orderBy: { id: "asc" } } } },
      },
    });
    if (!pet) {
      throw new ApiError(404, "pet_not_found");
    }

    let targetPlan = parsedPlanId
      ? await tx.goalPlan.findFirst({
          where: { id: parsedPlanId, petId },
        })
      : ((await tx.goalPlan.findFirst({
          where: { petId, status: "draft" },
          orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        })) ??
        (await tx.goalPlan.findFirst({
          where: { petId },
          orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        })));

    if (!targetPlan && !explicitDraft) {
      throw new ApiError(404, "plan_not_found");
    }

    if (targetPlan && targetPlan.status === "active" && !explicitDraft) {
      const existingTasks = await tx.task.findMany({
        where: { planId: targetPlan.id, petId },
        orderBy: [{ phase: "asc" }, { id: "asc" }],
      });
      if (existingTasks.length > 0) {
        return {
          plan: serializeGoalPlan(targetPlan),
          tasks: existingTasks.map(serializeTask),
          pet: serializePet(pet),
        };
      }
    }

    const draft =
      explicitDraft ??
      safeParseJson<GoalPlanDraft>(targetPlan?.planJson ?? null) ??
      buildTemplateGoalPlan({
        category: pet.category,
        petName: pet.name,
        goalTitle: targetPlan?.goalTitle ?? `${pet.name} 목표 플랜`,
      });

    const draftSafety = checkPlanDraftSafety(
      petRow.user.birthYear,
      pet.category,
      draft
    );
    if (draftSafety) {
      return {
        safetyBlock: draftSafety,
        pet: serializePet(pet),
      };
    }

    if (targetPlan && !(targetPlan.status === "active" && explicitDraft)) {
      await archiveOtherActivePlansAndSkipTodos(tx, petId, targetPlan.id);
      targetPlan = await tx.goalPlan.update({
        where: { id: targetPlan.id },
        data: {
          goalTitle: draft.goalTitle,
          status: "active",
          planJson: JSON.stringify(draft),
        },
      });
    } else {
      await archiveOtherActivePlansAndSkipTodos(tx, petId);
      targetPlan = await tx.goalPlan.create({
        data: {
          petId,
          goalTitle: draft.goalTitle,
          status: "active",
          planJson: JSON.stringify(draft),
        },
      });
    }

    const createdTasks = await materializeDraftTasks(
      tx,
      petId,
      targetPlan.id,
      draft
    );

    return {
      safetyBlock: null,
      plan: serializeGoalPlan(targetPlan),
      tasks: createdTasks,
      pet: serializePet(pet),
    };
  });

  if (outcome.safetyBlock) {
    return {
      ...outcome.safetyBlock,
      plan: null,
      tasks: [] as TaskSummary[],
      pet: outcome.pet,
    };
  }

  publishUserEvent({
    type: "pet_updated",
    nickname: petRow.user.nickname,
    petId,
    payload: {
      action: "plan_confirmed",
      planId: outcome.plan.id,
      taskCount: outcome.tasks.length,
    },
    ts: new Date().toISOString(),
  });

  return {
    safetyBlocked: false as const,
    plan: outcome.plan,
    tasks: outcome.tasks,
    pet: outcome.pet,
  };
}

export async function getPetLatestGoalPlan(userId: number, petId: number) {
  const pet = await prisma.pet.findFirst({
    where: { id: petId, userId },
    select: { id: true, track: true },
  });
  if (!pet) {
    throw new ApiError(404, "pet_not_found");
  }

  const plan =
    (await prisma.goalPlan.findFirst({
      where: { petId, status: "draft" },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    })) ??
    (await prisma.goalPlan.findFirst({
      where: { petId, status: "active" },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    })) ??
    (await prisma.goalPlan.findFirst({
      where: { petId },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    }));

  const tasks = await prisma.task.findMany({
    where: { petId },
    orderBy: [{ phase: "asc" }, { id: "asc" }],
  });

  return {
    plan: plan ? serializeGoalPlan(plan) : null,
    tasks: tasks.map(serializeTask),
  };
}

/**
 * Generates a time-aware, memory-aware proactive companion greeting,
 * updates Pet.lastProactiveAt, saves a proactive ChatMessage, and emits SSE.
 */
export async function generateProactiveGreeting(
  userId: number,
  petId: number,
  opts?: {
    period?: unknown;
    force?: boolean;
    llmConfig?: LlmCallConfig;
  }
) {
  let period: TimePeriod;
  if (opts?.period !== undefined && opts.period !== null) {
    if (
      typeof opts.period !== "string" ||
      !(VALID_TIME_PERIODS as readonly string[]).includes(opts.period)
    ) {
      throw new ApiError(400, "invalid_period");
    }
    period = opts.period as TimePeriod;
  } else {
    period = resolveTimePeriod(clockNow());
  }

  const pet = await prisma.pet.findFirst({
    where: { id: petId, userId },
    include: {
      user: { select: { nickname: true } },
      room: { include: { furniture: { orderBy: { id: "asc" } } } },
      memories: {
        orderBy: [{ importance: "desc" }, { updatedAt: "desc" }],
        take: 5,
      },
      tasks: {
        where: { status: "todo" },
        orderBy: [{ phase: "asc" }, { id: "asc" }],
        take: 3,
      },
      lifeReadings: {
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 1,
      },
    },
  });

  if (!pet) {
    throw new ApiError(404, "pet_not_found");
  }

  const COOLDOWN_MS = 30 * 60 * 1000;
  if (
    !opts?.force &&
    pet.lastProactiveAt &&
    clockNow().getTime() - pet.lastProactiveAt.getTime() < COOLDOWN_MS
  ) {
    return {
      ok: true as const,
      skipped: true,
      period,
      reply: null,
      replyParts: [] as string[],
      message: null,
      source: "cooldown" as const,
      pet: serializePet(pet),
    };
  }

  const topMemory = pet.memories[0]?.content ?? null;
  const topTodo = pet.tasks[0]?.title ?? null;
  const latestSummary = pet.lifeReadings[0]?.summaryText ?? null;

  const periodKorean: Record<TimePeriod, string> = {
    morning: "아침(06:00~11:00)",
    day: "낮(11:00~17:00)",
    sunset: "노을(17:00~20:00)",
    night: "밤(20:00~06:00)",
  };

  const llmResult = await callLlmJson<{ reply: string }>({
    kind: "chat",
    system: `너는 사용자에게 먼저 다정하게 말을 거는 AI 펫 "${pet.name}"(${pet.archetype}, ${pet.track})이야.
너의 역할: ${pet.category === "weather" ? "날씨 펫. 하늘·우산·옷차림·외출 이야기만 해. 사주나 운세 이야기는 하지 마." : pet.category === "meal" ? "식단 펫. 끼니·물·편한 식사 이야기만 해. 사주나 운세 이야기는 하지 마." : pet.category === "book" ? "독서 펫. 오늘 읽을 분량을 알려 주고 읽은 내용을 궁금해해. 사주나 운세 이야기는 하지 마." : pet.category === "saju" ? "사주 펫. 오늘의 기운과 하루 흐름 이야기를 해." : "주인의 하루를 챙기는 펫."}
현재 시간대: ${periodKorean[period]}
기억: ${topMemory ?? "없음"}
오늘 할 일: ${topTodo ?? "없음"}
최근 풀이: ${latestSummary ?? "없음"}
규칙: 한국어 반말 1~2문장으로 끝맺음이 완결된 선톡(proactive) 인사를 건네고, 이모지 사용 금지이며 점수나 내부 ID는 절대 말하지 마라.
${PET_VOICE_RULE}`,
    messages: [
      {
        role: "user",
        content: `proactive 선톡 인사를 ${period} 시간대에 맞게 이모지 없이 완결된 한국어 1~2문장으로 건네 줘.`,
      },
    ],
    schema: PROACTIVE_JSON_SCHEMA,
    validate: (raw) => ProactiveSchema.parse(raw),
    fallback: () => ({
      reply: buildTemplateProactiveGreeting({
        petName: pet.name,
        track: pet.track,
        category: pet.category,
        period,
        memoryContent: topMemory,
        topTodoTitle: topTodo,
        latestSummary,
      }),
    }),
    config: { maxTokens: 360, ...opts?.llmConfig },
  });

  let cleanReply = sanitizePetBubbleReply(llmResult.data.reply);
  if (!cleanReply) {
    cleanReply = buildTemplateProactiveGreeting({
      petName: pet.name,
      track: pet.track,
      category: pet.category,
      period,
      memoryContent: topMemory,
      topTodoTitle: topTodo,
      latestSummary,
    });
  }
  const replyParts = splitReplyParts(cleanReply);
  const now = clockNow();

  const stored = await buildReplySurface(userId, petId, { intent: "greeting", at: now });

  const { updatedPet, chatMessage } = await runSqliteTx(async (tx) => {
    const updated = await tx.pet.update({
      where: { id: petId },
      data: { lastProactiveAt: now },
      include: {
        room: { include: { furniture: { orderBy: { id: "asc" } } } },
      },
    });
    const createdMsg = await tx.chatMessage.create({
      data: {
        petId,
        role: "assistant",
        content: cleanReply,
        factBadge: null,
        isProactive: true,
        surfaceJson: JSON.stringify(stored),
      },
    });
    return {
      updatedPet: serializePet(updated),
      chatMessage: serializeChatMessage(createdMsg),
    };
  });

  publishUserEvent({
    type: "proactive_message",
    nickname: pet.user.nickname,
    petId,
    payload: {
      messageId: chatMessage.id,
      ...surfaceFields(stored),
      period,
      content: cleanReply,
      replyParts,
      source: llmResult.source,
    },
    ts: now.toISOString(),
  });

  return {
    ok: true as const,
    skipped: false,
    messageId: chatMessage.id,
    ...surfaceFields(stored),
    period,
    reply: cleanReply,
    replyParts,
    message: chatMessage,
    source: llmResult.source,
    pet: updatedPet,
  };
}

/** Lists ordered PetMemory entries for a user's pet (404 on cross-user access). */
export async function listPetMemories(
  userId: number,
  petId: number
): Promise<PetMemorySummary[]> {
  const pet = await prisma.pet.findFirst({
    where: { id: petId, userId },
    select: { id: true },
  });
  if (!pet) {
    throw new ApiError(404, "pet_not_found");
  }

  const memories = await prisma.petMemory.findMany({
    where: { petId },
    orderBy: [{ importance: "desc" }, { updatedAt: "desc" }, { id: "desc" }],
  });
  return memories.map(serializePetMemory);
}

/** Lists recent ChatMessage turns for a user's pet (404 on cross-user access). */
export async function listPetChatMessages(
  userId: number,
  petId: number,
  limit = 30
): Promise<ChatMessageSummary[]> {
  const pet = await prisma.pet.findFirst({
    where: { id: petId, userId },
    select: { id: true },
  });
  if (!pet) {
    throw new ApiError(404, "pet_not_found");
  }

  const rows = await prisma.chatMessage.findMany({
    where: { petId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: Math.max(1, Math.min(100, limit)),
  });
  return rows.reverse().map(serializeChatMessage);
}
