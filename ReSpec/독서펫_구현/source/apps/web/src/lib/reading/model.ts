/**
 * 독서 펫 순수 로직 (서버·화면·웹 체험판 공용, DB/LLM 없음).
 * 기획: plan/독서_펫_기획.md — 하루 분량 제안, 난이도별 포인트, 중복 방지 키, 사진 글자로 만드는 퀴즈.
 */

export type ReadingDifficulty = "easy" | "normal" | "hard";

export const DIFFICULTY_LABEL: Record<ReadingDifficulty, string> = {
  easy: "쉬움",
  normal: "보통",
  hard: "어려움",
};

/** 난이도별 기본 포인트 (기획 1.4: 10P~20P, 기준은 추정). */
export const DIFFICULTY_POINTS: Record<ReadingDifficulty, number> = {
  easy: 10,
  normal: 15,
  hard: 20,
};

/** 퀴즈를 맞히면 주는 추가 포인트. */
export const QUIZ_BONUS_POINTS = 5;

export function difficultyFor(pagesPerDay: number): ReadingDifficulty {
  if (pagesPerDay <= 15) return "easy";
  if (pagesPerDay <= 35) return "normal";
  return "hard";
}

export function difficultyLevel(d: ReadingDifficulty): 1 | 2 | 3 {
  return d === "easy" ? 1 : d === "normal" ? 2 : 3;
}

/** 서울 날짜 키끼리의 날짜 차 (b - a). */
export function daysBetween(a: string, b: string): number {
  const ta = Date.parse(`${a}T12:00:00+09:00`);
  const tb = Date.parse(`${b}T12:00:00+09:00`);
  return Math.round((tb - ta) / 86_400_000);
}

export interface DailyPlan {
  remainingPages: number;
  /** 오늘을 포함한 남은 날 (최소 1) */
  daysLeft: number;
  pagesPerDay: number;
  fromPage: number;
  toPage: number;
  difficulty: ReadingDifficulty;
  points: number;
  overdue: boolean;
}

/** 남은 쪽수와 기간으로 오늘 읽을 분량을 정한다 (기획 1.4 오늘의 할 일). */
export function dailyPlan(book: { totalPages: number; currentPage: number; targetDate: string }, today: string): DailyPlan {
  const remainingPages = Math.max(0, book.totalPages - book.currentPage);
  const diff = daysBetween(today, book.targetDate);
  const overdue = diff < 0;
  const daysLeft = Math.max(1, diff + 1);
  const pagesPerDay = remainingPages === 0 ? 0 : Math.max(1, Math.ceil(remainingPages / daysLeft));
  const difficulty = difficultyFor(pagesPerDay);
  return {
    remainingPages,
    daysLeft,
    pagesPerDay,
    fromPage: Math.min(book.totalPages, book.currentPage + 1),
    toPage: Math.min(book.totalPages, book.currentPage + pagesPerDay),
    difficulty,
    points: DIFFICULTY_POINTS[difficulty],
    overdue,
  };
}

export function progressPercent(book: { totalPages: number; currentPage: number }): number {
  if (book.totalPages <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((book.currentPage / book.totalPages) * 100)));
}

/** 같은 요약을 다시 쓰지 못하게 비교할 때 쓰는 키 (공백·문장부호 제거). */
export function summaryKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s.,!?~"'“”‘’()\[\]{}·…\-_/]+/g, "")
    .slice(0, 400);
}

export function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?。])\s+|(?<=다\.)|(?<=요\.)|\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export interface SummaryRuleCheck {
  ok: boolean;
  reason: "too_short" | "repeated" | "title_only" | null;
}

/** LLM 없이도 걸러지는 기본 규칙 (너무 짧음, 같은 말 반복, 책 제목만). */
export function ruleCheckSummary(summary: string, bookTitle: string): SummaryRuleCheck {
  const s = summary.trim();
  const compact = s.replace(/\s+/g, "");
  if (compact.length < 20) return { ok: false, reason: "too_short" };
  if (summaryKey(s) === summaryKey(bookTitle)) return { ok: false, reason: "title_only" };
  const chars = new Set(compact);
  if (chars.size < 8) return { ok: false, reason: "repeated" };
  const words = s.split(/\s+/);
  if (words.length >= 4 && new Set(words).size / words.length < 0.4) return { ok: false, reason: "repeated" };
  return { ok: true, reason: null };
}

export const RULE_FEEDBACK: Record<NonNullable<SummaryRuleCheck["reason"]>, string> = {
  too_short: "조금만 더 들려줘. 두세 문장이면 충분해.",
  repeated: "같은 말이 반복된 것 같아. 기억나는 장면 하나만 말해 줄래?",
  title_only: "제목 말고, 읽은 부분에서 무슨 일이 있었는지 궁금해.",
};

export interface ReadingQuiz {
  question: string;
  choices: string[];
  answerIndex: number;
  /** 퀴즈를 만든 문장 (정답 확인 후 보여 줌) */
  source: string;
  by: "llm" | "rule";
}

const STOP_WORDS = new Set([
  "그리고", "그러나", "하지만", "그래서", "그런데", "있었다", "있다", "했다", "하는", "것이",
  "것은", "그는", "그녀는", "나는", "우리는", "이것", "저것", "그것", "때문에", "있는", "없는", "같은",
  "the", "and", "that", "with", "this", "from", "have", "was", "were",
]);

/** 조사 떼기: "고양이가" → "고양이" (2글자 이상 남을 때만). */
function stripJosa(word: string): string {
  const m = word.match(/^(.{2,}?)(은|는|이|가|을|를|에게|에서|에|의|와|과|도|로|으로|만|까지|부터|처럼|보다|이다|였다|이었다)$/);
  return m ? m[1] : word;
}

function seededRandom(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * 사진에서 읽어낸 글자로 빈칸 퀴즈 하나를 만든다 (LLM이 없을 때 쓰는 규칙 버전).
 * 가장 긴 문장에서 핵심 낱말 하나를 가리고, 같은 글의 다른 낱말 두 개를 오답으로 쓴다.
 */
export function quizFromText(text: string): ReadingQuiz | null {
  const sentences = splitSentences(text).filter((s) => s.replace(/\s+/g, "").length >= 10);
  if (sentences.length === 0) return null;
  const tokensOf = (s: string) =>
    s
      .split(/\s+/)
      .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ""))
      .map(stripJosa)
      .filter((w) => w.length >= 2 && !STOP_WORDS.has(w.toLowerCase()) && !/^\d+$/.test(w));
  const all = Array.from(new Set(sentences.flatMap(tokensOf)));
  const rand = seededRandom(hashString(text));
  const ranked = [...sentences].sort((a, b) => tokensOf(b).length - tokensOf(a).length);
  for (const sentence of ranked) {
    const candidates = tokensOf(sentence).sort((a, b) => b.length - a.length);
    for (const answer of candidates) {
      const distractors = all.filter((w) => w !== answer && !sentence.includes(w));
      const pool = distractors.length >= 2 ? distractors : all.filter((w) => w !== answer);
      if (pool.length < 2) continue;
      const picks: string[] = [];
      const copy = [...pool];
      while (picks.length < 2 && copy.length) picks.push(copy.splice(Math.floor(rand() * copy.length), 1)[0]);
      const choices = [answer, ...picks];
      for (let i = choices.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [choices[i], choices[j]] = [choices[j], choices[i]];
      }
      const idx = sentence.indexOf(answer);
      const blanked = idx >= 0 ? `${sentence.slice(0, idx)}＿＿${sentence.slice(idx + answer.length)}` : sentence;
      return {
        question: `책에 나온 문장이야. 빈칸에 들어갈 말은? “${blanked}”`,
        choices,
        answerIndex: choices.indexOf(answer),
        source: sentence,
        by: "rule",
      };
    }
  }
  return null;
}

/** 사진 속 글자나 메모에서 쪽 번호를 찾는다 ("p.132", "132쪽", 줄 끝 숫자). */
export function guessPageNumber(text: string, max: number): number | null {
  const pats = [/(?:p\.?|page)\s*(\d{1,4})/i, /(\d{1,4})\s*(?:쪽|페이지|p\b)/i, /^\s*(\d{1,4})\s*$/m, /(\d{1,4})\s*$/];
  for (const re of pats) {
    const m = text.match(re);
    if (m) {
      const n = Number(m[1]);
      if (n >= 1 && n <= max) return n;
    }
  }
  return null;
}
