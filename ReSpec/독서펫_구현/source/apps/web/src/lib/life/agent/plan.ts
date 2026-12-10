/**
 * LLM planning for the pet agent: (1) pick ONE action from the tool menu for this moment,
 * (2) write today's agenda. Both return null on any LLM failure so the caller can use rules.
 * Prompts are short with few-shot per pet type — tuned for Raon-1 nano at temperature 0.1.
 */
import { callLlmJson, type LlmCallConfig } from "../../llm/client";
import { checkRisk } from "../../safety";
import { ownerActivityAction, ruleActionFor, RULE_PRIORITY, type RuleId } from "../rules";
import { cleanPetText } from "./policy";
import { PET_VOICE_RULE, stillFormal } from "../../llm/voice";
import { checkAction } from "./policy";
import { SPECIES_CATALOG } from "../../catalog";
import type { AgendaItem, Observation } from "./observe";
import { AGENT_ACTION_SCHEMA, DO_NOTHING, normalizeAction, TOOL_MENU_KO, type AgentAction } from "./tools";

const SLOT_KO: Record<string, string> = {
  sleep: "잠자는 시간",
  wake: "일어나는 시간",
  morning: "오전",
  meal: "식사 시간",
  rest: "쉬는 시간",
  evening: "저녁",
};

function isSaju(category: string): boolean {
  return category === "saju" || category === "compat" || category === "love";
}

function fewShot(category: string): string {
  if (category === "weather") {
    return `예시
트리거: rule:weather_morning_brief (추천: send_weather_card)
→ {"tool":"send_weather_card","trigger":"rule:weather_morning_brief","reason":"아침에 오늘 날씨를 알려 주고 싶어서","text":"좋은 아침이야. 오늘 날씨 카드 가져왔어."}
트리거: rule:umbrella_alert (추천: send_message)
→ {"tool":"send_message","trigger":"rule:umbrella_alert","reason":"나갈 때 비 맞을까 봐","text":"나가기 전에 우산 꼭 챙겨."}
트리거: rule:rain_soon (추천: send_message)
→ {"tool":"send_message","trigger":"rule:rain_soon","reason":"곧 비가 올 것 같아서","text":"곧 비가 올 것 같아. 빨래 있으면 걷어 두자."}
트리거: 없음
→ {"tool":"do_nothing","trigger":null,"reason":"지금은 조용히 지켜보기"}`;
  }
  if (isSaju(category)) {
    return `예시
트리거: rule:saju_morning_reading (추천: send_saju_card)
→ {"tool":"send_saju_card","trigger":"rule:saju_morning_reading","reason":"아침에 오늘 기운을 전해 주고 싶어서","text":"좋은 아침이야. 오늘은 차분히 정리하기 좋은 흐름이래. 미뤄 둔 일 하나만 끝내 보자."}
트리거: rule:saju_evening_review (추천: send_message)
→ {"tool":"send_message","trigger":"rule:saju_evening_review","reason":"오늘 하루가 어땠는지 듣고 싶어서","text":"오늘 하루 어땠어? 제일 기억에 남는 순간 하나만 들려줘."}
트리거: activity:7 사용자가 방금 한 말: "오늘 저녁 8시에 발표 연습할 거야"
→ {"tool":"schedule_followup","trigger":"activity:7","reason":"발표 연습 끝나면 물어보기","at":"21:00","content":"발표 연습"}
트리거: 없음
→ {"tool":"do_nothing","trigger":null,"reason":"지금은 조용히 지켜보기"}`;
  }
  return `예시
트리거: rule:meal_lunch_nudge (추천: request_photo)
→ {"tool":"request_photo","trigger":"rule:meal_lunch_nudge","reason":"점심은 잘 챙겼는지 궁금해서","mealSlot":"lunch","text":"점심 뭐 먹었어? 사진 한 장 찍어 주면 같이 기록해 둘게."}
트리거: rule:water_nudge (추천: send_message)
→ {"tool":"send_message","trigger":"rule:water_nudge","reason":"오후에 물 한 잔 챙겨 주고 싶어서","text":"물 한 잔 같이 마시자. 지금 한 잔이면 오후가 가벼워질 거야."}
트리거: activity:9 사용자가 방금 한 말: "나 땅콩 알레르기 있어"
→ {"tool":"save_memory","trigger":"activity:9","reason":"알레르기는 꼭 기억하기","key":"food_note","content":"땅콩 알레르기"}
트리거: activity:10 사용자가 방금 한 말: "이번 주에 매일 30분씩 걷기 해볼래"
→ {"tool":"create_task","trigger":"activity:10","reason":"걷기 다짐을 할 일로","title":"30분 걷기","minutes":30}
트리거: 없음
→ {"tool":"do_nothing","trigger":null,"reason":"지금은 조용히 지켜보기"}`;
}

export function buildAgentSystemPrompt(obs: Observation): string {
  return `너는 사용자의 마을에 사는 펫 "${obs.petName}"(${isSaju(obs.category) ? "사주 펫" : obs.category === "meal" ? "식단 펫" : obs.category === "book" ? "독서 펫" : "목표 펫"})이야. 너는 스스로 하루를 살고, 필요할 때만 먼저 연락해.
지금 할 행동을 아래 도구 중 딱 하나 골라 JSON으로 답해.
${TOOL_MENU_KO}
규칙:
- 먼저 말 거는 도구(send_message, request_photo, send_saju_card)는 트리거 목록에 있는 rule/agenda/followup 트리거 id를 trigger에 넣을 때만 써.
- 트리거가 없거나, 오늘 연락 한도에 도달했거나, 잠자는 시간이면 do_nothing.
- 사용자가 방금 한 말(activity)에는 먼저 말 걸지 말고, 기억할 사실이면 save_memory, 하겠다는 일이면 create_task, 나중에 물어볼 일이면 schedule_followup, 아니면 do_nothing.
- reason은 왜 이렇게 하는지 40자 이내 한국어.
- text는 반말 한 문장(길어도 두 문장). ${PET_VOICE_RULE} 숫자·이모지·점수·칼로리 금지. 죄책감 주는 말 금지. 먼저 말 거는 거니까 "응"/"그래"로 시작하지 말고 같은 말을 두 번 쓰지 마.
- reason은 따뜻한 1인칭 이유(예: "점심은 잘 챙겼는지 궁금해서"). "기록이 없어서", "목표 미달", 시각·퍼센트 같은 내부 표현 금지.
- 쓰지 않는 칸은 null.
${fewShot(obs.category)}`;
}

export function buildAgentUserPrompt(obs: Observation): string {
  const lines: string[] = [];
  lines.push(`지금: ${obs.date} ${obs.hhmm} (${SLOT_KO[obs.slot] ?? obs.slot})${obs.quiet ? ", 밤 조용한 시간(푸시 없음)" : ""}`);
  const capHit = obs.contactsToday >= obs.caps.pet || obs.userContactsToday >= obs.caps.user;
  lines.push(
    `기분 ${obs.mood}/100, 에너지 ${obs.energy}/100. 오늘 연락 ${obs.contactsToday}/${obs.caps.pet}${capHit ? " (한도 도달 → do_nothing)" : ""}`
  );
  if (obs.meal) {
    const yn = (b: boolean) => (b ? "기록함" : "기록 없음");
    lines.push(
      `식단: 아침 ${yn(obs.meal.breakfast)}, 점심 ${yn(obs.meal.lunch)}, 저녁 ${yn(obs.meal.dinner)}, 물 ${obs.meal.waterPct}%${obs.meal.riskAlert ? ", 오늘 안전 신호 있음" : ""}`
    );
  }
  if (obs.saju) {
    lines.push(
      `사주: 오늘 기운 ${obs.saju.readingToday ? "이미 봄" : "아직 안 봄"}${obs.saju.fortune ? ` (오늘 흐름: ${obs.saju.fortune.theme} / ${obs.saju.fortune.advice})` : ""}`
    );
  }
  if (obs.memories.length > 0) lines.push(`기억: ${obs.memories.map((m) => m.content).join(" / ").slice(0, 240)}`);
  if (obs.recentMessages.length > 0) {
    lines.push(
      `최근 대화: ${obs.recentMessages
        .slice(-4)
        .map((m) => `${m.role === "user" ? "사용자" : "나"}: ${m.content.slice(0, 60)}`)
        .join(" | ")}`
    );
  }
  if (obs.agenda && obs.agenda.length > 0) {
    lines.push(`오늘 내 계획: ${obs.agenda.map((a) => `${a.at} ${a.intent}${a.done ? "(완료)" : ""}`).join(", ")}`);
  }
  lines.push("트리거:");
  if (obs.triggers.length === 0) lines.push("- 없음");
  for (const t of obs.triggers) lines.push(`- ${t.id} — ${t.label} (추천: ${t.suggested})`);
  lines.push("지금 할 행동 하나를 JSON으로.");
  return lines.join("\n");
}

/** Asks the LLM for one action. Returns null if the LLM failed (template fallback was used). */
export async function planAction(
  obs: Observation,
  config?: LlmCallConfig
): Promise<{ action: AgentAction; latencyMs: number; llmSource: string } | null> {
  const FAILED = Symbol("failed");
  const candidates = buildActionCandidates(obs);
  const res = await callLlmJson<AgentAction | typeof FAILED>({
    kind: "chat",
    system: buildCandidateSystemPrompt(obs),
    messages: [{ role: "user", content: buildCandidateUserPrompt(obs, candidates) }],
    schema: candidateSchema(candidates),
    validate: raw => chooseCandidate(raw, candidates),
    fallback: () => FAILED,
    config: { temperature: 0.1, maxTokens: 40, ...config },
  });
  if (res.data === FAILED || res.source === "template") return null;
  return { action: res.data as AgentAction, latencyMs: res.latencyMs, llmSource: res.source };
}

export interface ActionCandidate { id: string; action: AgentAction }
export function buildActionCandidates(obs: Observation): ActionCandidate[] {
  const ranked = [...obs.triggers].sort((a, b) => {
    const rank = (rule: RuleId | null) => rule ? RULE_PRIORITY.indexOf(rule) : 100;
    return rank(a.rule) - rank(b.rule);
  });
  const pool = [ownerActivityAction(obs), ...ranked.map(t => ruleActionFor(t, obs))].filter((a): a is AgentAction => !!a);
  const unique = new Set<string>();
  const valid: AgentAction[] = [];
  for (const action of pool) {
    const v = checkAction(action, obs);
    const key = `${action.tool}:${action.trigger}`;
    if (v.ok && !unique.has(key)) { unique.add(key); valid.push(v.action); }
  }
  // Deferral belongs to deterministic policy/initiative, not a model discarding a verified due action.
  return valid.length ? valid.slice(0, 3).map((action, i) => ({ id: `c${i + 1}`, action })) : [{ id: "wait", action: { ...DO_NOTHING } }];
}
export function candidateSchema(candidates: ActionCandidate[]): Record<string, unknown> {
  return { type: "object", additionalProperties: false, properties: { candidateId: { type: "string", enum: candidates.map(c => c.id) } }, required: ["candidateId"] };
}
export function chooseCandidate(raw: unknown, candidates: ActionCandidate[]): AgentAction {
  const id = raw && typeof raw === "object" ? (raw as { candidateId?: unknown }).candidateId : null;
  const chosen = candidates.find(c => c.id === id);
  if (!chosen) throw new Error("unknown_candidate");
  return chosen.action;
}
export function buildCandidateSystemPrompt(obs: Observation): string {
  return `너는 ${obs.petName}이야. 이미 검증된 행동 후보 중 지금 가장 필요한 하나를 골라. 주인이 방금 알려 준 기억·다짐 처리가 가장 먼저야. 할 수 있는 연락이 있으면 필요한 때에만 골라. 아직 할 일이 없으면 wait. 후보에 없는 행동이나 문장은 만들지 마. candidateId 하나만 JSON으로 답해.`;
}
export function buildCandidateUserPrompt(obs: Observation, candidates: ActionCandidate[]): string {
  return `지금 ${obs.date} ${obs.hhmm}. ${obs.quiet ? "조용한 시간" : "활동 시간"}.\n기억: ${obs.memories.map(m => m.content).join(" / ").slice(0, 180)}\n어제 돌아보기: ${obs.reflections.join(" / ").slice(0, 100)}\n${candidates.map(c => `${c.id}: ${c.action.tool} — ${c.action.reason}${c.action.text ? ` / ${c.action.text}` : ""}`).join("\n")}`;
}

/* ───────── Agenda ───────── */

const AGENDA_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  properties: {
    items: {
      type: "array",
      maxItems: 4,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          at: { type: "string" },
          intent: { type: "string" },
          why: { type: "string" },
        },
        required: ["at", "intent", "why"],
      },
    },
  },
  required: ["items"],
};

const RULE_KEYWORDS: [RegExp, RuleId][] = [
  [/(기운|운세|사주\s*카드)/, "saju_morning_reading"],
  [/(돌아보|회고|하루\s*어땠)/, "saju_evening_review"],
  [/점심/, "meal_lunch_nudge"],
  [/물/, "water_nudge"],
  [/(응원|시험|면접|발표)/, "memory_event_today"],
];

/** Validates LLM agenda items; attaches a rule id by keyword so rule and agenda share dedupe keys. */
export function normalizeAgenda(raw: unknown, obs: Observation): AgendaItem[] {
  const items = (raw as { items?: unknown })?.items;
  if (!Array.isArray(items)) throw new Error("agenda_not_array");
  const out: AgendaItem[] = [];
  for (const it of items.slice(0, 4)) {
    if (!it || typeof it !== "object") continue;
    const r = it as Record<string, unknown>;
    const m = typeof r.at === "string" ? r.at.trim().match(/^(\d{1,2}):(\d{2})$/) : null;
    if (!m || Number(m[2]) > 59) continue;
    const minutes = Number(m[1]) * 60 + Number(m[2]);
    if (minutes < 7 * 60 || minutes > 22 * 60 + 30) continue; // awake hours only
    const intent = cleanPetText(typeof r.intent === "string" ? r.intent : "").replace(/[.!~]+$/, "");
    const why = cleanPetText(typeof r.why === "string" ? r.why : "").replace(/[.!~]+$/, "");
    if (!agendaTextOk(intent, why, obs.species)) continue;
    if (minutes < obs.minutes - 30) continue; // already past: never planned after the fact
    const rule = RULE_KEYWORDS.find(([re, id]) => re.test(intent) && ruleFitsCategory(id, obs))?.[1] ?? null;
    out.push({ at: `${m[1].padStart(2, "0")}:${m[2]}`, intent, why, rule, done: false });
  }
  if (out.length === 0) throw new Error("agenda_empty");
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** Body parts / actions a species doesn't have (QA P1-6: no "꼬리 흔들기" for a panda). */
const NO_TAIL = new Set(["panda", "koala", "penguin", "axolotl", "owl", "deer", "spirit"]);
const NO_WINGS = new Set(["panda", "koala", "axolotl", "deer", "fox", "cat", "redpanda", "tiger", "puppy", "shiba"]);

/** Short, first-person 반말 copy: no 해요체, no "사용자(님)", species-appropriate, no numbers. */
export function agendaTextOk(intent: string, why: string, species: string): boolean {
  const both = `${intent} ${why}`;
  if (intent.length < 2 || intent.length > 16 || why.length > 30) return false;
  if (stillFormal(both) || /(사용자|님|드리|드릴|\d)/.test(both)) return false;
  if (NO_TAIL.has(species) && /꼬리/.test(both)) return false;
  if (NO_WINGS.has(species) && /(날개|날아)/.test(both)) return false;
  return !checkRisk(both).risk;
}

/** Drops items whose time has already passed (keeps 30 min of grace). */
export function dropPastItems(items: AgendaItem[], nowMinutes: number): AgendaItem[] {
  return items.filter((i) => {
    const [h, m] = i.at.split(":").map(Number);
    return h * 60 + m >= nowMinutes - 30;
  });
}

function speciesLabel(species: string): string {
  return SPECIES_CATALOG.find((s) => s.id === species)?.label ?? species;
}

function ruleFitsCategory(rule: RuleId, obs: Observation): boolean {
  if (rule === "saju_morning_reading" || rule === "saju_evening_review") return isSaju(obs.category);
  if (rule === "meal_lunch_nudge" || rule === "water_nudge") return obs.category === "meal";
  if (rule === "memory_event_today") return obs.todayMemories.length > 0;
  return true;
}

/**
 * The pet's own items first, but the rule-backed essentials (morning reading, lunch, water,
 * evening review, today's event) are always on the plan; max 4, sorted by time.
 */
export function mergeAgenda(llmItems: AgendaItem[], essentials: AgendaItem[]): AgendaItem[] {
  const out = [...llmItems];
  for (const e of essentials) {
    if (!e.rule || out.some((i) => i.rule === e.rule)) continue;
    out.push(e);
  }
  // Over 4: drop the pet's own (rule-less) items from the end, never essentials.
  while (out.length > 4) {
    const idx = out.map((i) => i.rule === null).lastIndexOf(true);
    if (idx < 0) break;
    out.splice(idx, 1);
  }
  return out.sort((a, b) => a.at.localeCompare(b.at)).slice(0, 4);
}

export async function planAgenda(obs: Observation, config?: LlmCallConfig): Promise<AgendaItem[] | null> {
  const FAILED = Symbol("failed");
  const res = await callLlmJson<AgendaItem[] | typeof FAILED>({
    kind: "chat",
    system: `너는 ${speciesLabel(obs.species)} "${obs.petName}"이야. ${obs.nickname}의 친구로서 오늘 남은 하루 동안 할 일을 최대 4개 계획해.
지금은 ${obs.hhmm}. at은 지금 이후 시각만("HH:MM", 22:30까지).
intent: 14자 이내, 1인칭 반말 짧은 말. 예) "점심 챙겨 주기", "별 보러 가기", "같이 산책하기"
why: 25자 이내 반말. 예) "점심을 자주 잊으니까", "오늘 하늘이 맑대"
금지: '사용자', '님', 존댓말(~요, ~니다), 숫자, ${speciesLabel(obs.species)}에게 없는 몸짓(예: 꼬리 없는 동물의 꼬리 흔들기).
${isSaju(obs.category) ? "사주 펫: 아침에 오늘의 기운 전하기, 밤에 하루 돌아보기를 꼭 넣어." : obs.category === "meal" ? "식단 펫: 점심 기록 챙기기(13:30), 물 권하기(15:00)를 꼭 넣어." : obs.category === "book" ? "독서 펫: 저녁 독서 알림(21:00)에 오늘 읽을 분량 알려 주기를 꼭 넣어." : ""}
기억에 오늘 날짜 일정이 있으면 응원을 넣어. 하나는 네가 오늘 하고 싶은 취미("오늘은 ~하고 싶어": 산책, 책, 텃밭, 낚시, 별 보기, 요리, 방 꾸미기, 친구 집 놀러 가기 중)로 넣어. 이모지·숫자 점수·칼로리 금지.`,
    messages: [
      {
        role: "user",
        content: `오늘 ${obs.date}. 기분 ${obs.mood}. 기억: ${obs.memories.map((m) => m.content).join(" / ") || "없음"}. 어제 돌아보기: ${obs.reflections.join(" / ") || "없음"}. 최근 대화: ${obs.recentMessages
          .slice(-3)
          .map((m) => m.content.slice(0, 40))
          .join(" | ") || "없음"}`,
      },
    ],
    schema: AGENDA_SCHEMA,
    validate: (raw) => normalizeAgenda(raw, obs),
    fallback: () => FAILED,
    config: { temperature: 0.2, maxTokens: 400, ...config },
  });
  if (res.data === FAILED || res.source === "template") return null;
  return res.data as AgendaItem[];
}
