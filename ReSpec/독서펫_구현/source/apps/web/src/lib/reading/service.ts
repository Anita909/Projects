/**
 * 독서 펫 서버 로직: 책 등록, 오늘 분량 할 일, 인증 기록(감상 요약·페이지 사진·완료 버튼), 퀴즈, 책장.
 *
 * 식단 펫과 같은 방식으로 보상은 새 원장을 만들지 않고 기존 할 일 시스템(completeTaskWithProof)을 쓴다.
 * 매일 "독서:" 할 일 하나를 남은 쪽수·기간에 맞춰 만들고, 인증하면 완료되어 포인트·XP·스트릭이 똑같이 처리된다.
 * 감상 요약이나 사진으로 인증하면 기존 +50% 인증 보너스, 완료 버튼(대체 인증)은 보너스 없음 (기획 1.5).
 */
import crypto from "crypto";
import { z } from "zod";
import { prisma, runSqliteTx } from "../db";
import { now as clockNow } from "../life/clock";
import { publishUserEvent } from "../events";
import { emitPetProgressed, grantPetProgress } from "../progression";
import { completeTaskWithProof } from "../tasks";
import { writeValidatedProofImage, type ValidatedProofImage } from "../uploads";
import { ApiError } from "../users";
import { judgeSummaryWithLlm, makeQuiz, readPagePhoto } from "./ai";
import {
  DIFFICULTY_LABEL,
  QUIZ_BONUS_POINTS,
  RULE_FEEDBACK,
  dailyPlan,
  difficultyLevel,
  guessPageNumber,
  progressPercent,
  ruleCheckSummary,
  summaryKey,
  type DailyPlan,
  type ReadingQuiz,
} from "./model";

export const READING_TASK_PREFIX = "독서: ";

/* ───────── 날짜 (서울 기준) ───────── */

export function kstDateKey(d = clockNow()): string {
  return new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}

function dayRange(key: string): { start: Date; end: Date } {
  const start = new Date(`${key}T00:00:00+09:00`);
  return { start, end: new Date(start.getTime() + 24 * 3600_000) };
}

function shiftDateKey(key: string, days: number): string {
  const d = new Date(`${key}T12:00:00+09:00`);
  d.setUTCDate(d.getUTCDate() + days);
  return kstDateKey(d);
}

async function loadBookPet(userId: number, petId: number) {
  const pet = await prisma.pet.findFirst({
    where: { id: petId, userId },
    include: { user: { select: { id: true, nickname: true } } },
  });
  if (!pet) throw new ApiError(404, "pet_not_found");
  if (pet.category !== "book") throw new ApiError(400, "not_book_pet");
  return pet;
}

async function activeBook(petId: number) {
  return prisma.readingBook.findFirst({ where: { petId, finishedAt: null }, orderBy: { id: "desc" } });
}

/* ───────── 책 등록 ───────── */

const BookSchema = z.object({
  title: z.string().trim().min(1).max(60),
  totalPages: z.number().int().min(1).max(5000),
  currentPage: z.number().int().min(0).max(5000).optional(),
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reminderTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
});

export async function saveReadingBook(userId: number, petId: number, raw: unknown) {
  await loadBookPet(userId, petId);
  const parsed = BookSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(400, "invalid_book");
  const b = parsed.data;
  const today = kstDateKey();
  if (b.targetDate < today) throw new ApiError(400, "invalid_book_target");
  if ((b.currentPage ?? 0) >= b.totalPages) throw new ApiError(400, "invalid_book");
  const current = await activeBook(petId);
  if (current) {
    // 같은 책의 설정 수정: 제목·쪽수·목표일·알림만 바꾸고 읽은 쪽은 유지
    await prisma.readingBook.update({
      where: { id: current.id },
      data: {
        title: b.title,
        totalPages: Math.max(b.totalPages, current.currentPage + 1),
        targetDate: b.targetDate,
        reminderTime: b.reminderTime ?? current.reminderTime,
      },
    });
    await dropTodayTaskIfUntouched(petId, today);
  } else {
    await prisma.readingBook.create({
      data: {
        petId,
        title: b.title,
        totalPages: b.totalPages,
        currentPage: b.currentPage ?? 0,
        startDate: today,
        targetDate: b.targetDate,
        reminderTime: b.reminderTime ?? "21:00",
      },
    });
  }
  return getReadingToday(userId, petId);
}

/** 설정이 바뀌면 아직 안 한 오늘 할 일을 지워 새 분량으로 다시 만든다. */
async function dropTodayTaskIfUntouched(petId: number, date: string) {
  const { start, end } = dayRange(date);
  await prisma.task.deleteMany({
    where: { petId, status: "todo", title: { startsWith: READING_TASK_PREFIX }, dueDate: { gte: start, lt: end } },
  });
}

/* ───────── 오늘의 할 일 (보상 연결) ───────── */

function taskTitle(book: { title: string }, plan: DailyPlan): string {
  const range = plan.fromPage === plan.toPage ? `${plan.toPage}쪽` : `${plan.fromPage}~${plan.toPage}쪽`;
  return `${READING_TASK_PREFIX}「${book.title}」 ${range} 읽기`;
}

export async function ensureDailyReadingTask(
  petId: number,
  book: { title: string; totalPages: number; currentPage: number; targetDate: string },
  date: string
) {
  const { start, end } = dayRange(date);
  await prisma.task.updateMany({
    where: { petId, status: "todo", title: { startsWith: READING_TASK_PREFIX }, dueDate: { lt: start } },
    data: { status: "skipped" },
  });
  const existing = await prisma.task.findFirst({
    where: { petId, title: { startsWith: READING_TASK_PREFIX }, dueDate: { gte: start, lt: end } },
    orderBy: { id: "desc" },
  });
  if (existing) return existing;
  const plan = dailyPlan(book, date);
  if (plan.remainingPages === 0) return null;
  return prisma.task.create({
    data: {
      petId,
      title: taskTitle(book, plan),
      phase: 1,
      difficulty: difficultyLevel(plan.difficulty),
      points: plan.points,
      status: "todo",
      dueDate: new Date(`${date}T12:00:00+09:00`),
    },
  });
}

/* ───────── 오늘 요약 ───────── */

export interface ReadingLogDto {
  id: number;
  date: string;
  method: "summary" | "photo" | "manual";
  fromPage: number;
  toPage: number;
  summary: string;
  quote: string;
  photoPath: string | null;
  pageText: string;
  verdict: string;
  feedback: string;
  quiz: { question: string; choices: string[]; solved: boolean; tried: boolean } | null;
}

function serializeLog(row: {
  id: number;
  date: string;
  method: string;
  fromPage: number;
  toPage: number;
  summary: string;
  quote: string;
  photoPath: string | null;
  pageText: string;
  verdict: string;
  feedback: string;
  quizJson: string | null;
  quizSolved: boolean;
  quizTried: boolean;
}): ReadingLogDto {
  let quiz: ReadingLogDto["quiz"] = null;
  if (row.quizJson) {
    try {
      const q = JSON.parse(row.quizJson) as ReadingQuiz;
      quiz = { question: q.question, choices: q.choices, solved: row.quizSolved, tried: row.quizTried };
    } catch {
      quiz = null;
    }
  }
  return {
    id: row.id,
    date: row.date,
    method: row.method as ReadingLogDto["method"],
    fromPage: row.fromPage,
    toPage: row.toPage,
    summary: row.summary,
    quote: row.quote,
    photoPath: row.photoPath,
    pageText: row.pageText,
    verdict: row.verdict,
    feedback: row.feedback,
    quiz,
  };
}

export async function getReadingToday(userId: number, petId: number, date = kstDateKey()) {
  const pet = await loadBookPet(userId, petId);
  const book = await activeBook(petId);
  const task = book ? await ensureDailyReadingTask(petId, book, date) : null;
  const shelf = await prisma.readingBook.findMany({
    where: { petId, shelvedAt: { not: null } },
    orderBy: { shelvedAt: "asc" },
    select: { id: true, title: true, totalPages: true, finishedAt: true },
  });
  const pending = await prisma.readingBook.findMany({
    where: { petId, finishedAt: { not: null }, shelvedAt: null },
    orderBy: { finishedAt: "asc" },
    select: { id: true, title: true, totalPages: true },
  });
  const logs = await prisma.readingLog.findMany({ where: { petId }, orderBy: { id: "desc" }, take: 30 });
  const days = new Set(logs.map((l) => l.date));
  let streak = 0;
  for (let d = days.has(date) ? date : shiftDateKey(date, -1); days.has(d); d = shiftDateKey(d, -1)) streak++;
  return {
    petName: pet.name,
    date,
    book: book
      ? {
          id: book.id,
          title: book.title,
          totalPages: book.totalPages,
          currentPage: book.currentPage,
          startDate: book.startDate,
          targetDate: book.targetDate,
          reminderTime: book.reminderTime,
          percent: progressPercent(book),
          plan: dailyPlan(book, date),
          difficultyLabel: DIFFICULTY_LABEL[dailyPlan(book, date).difficulty],
        }
      : null,
    task: task ? { id: task.id, title: task.title, status: task.status, points: task.points } : null,
    todayLogs: logs.filter((l) => l.date === date).map(serializeLog),
    recent: logs.slice(0, 10).map(serializeLog),
    quotes: logs.filter((l) => l.quote).slice(0, 5).map((l) => ({ id: l.id, quote: l.quote, date: l.date })),
    shelf: shelf.map((b) => ({ id: b.id, title: b.title, totalPages: b.totalPages, finishedAt: b.finishedAt?.toISOString() ?? null })),
    /** 다 읽었지만 아직 책장에 안 꽂은 책 (기획 1.2 책장 채우기: 사용자가 직접 꽂는다) */
    pending,
    streak,
  };
}
export type ReadingTodayDto = Awaited<ReturnType<typeof getReadingToday>>;

/* ───────── 인증 기록 ───────── */

const LogSchema = z.object({
  method: z.enum(["summary", "photo", "manual"]),
  toPage: z.number().int().min(1).max(5000).nullable().optional(),
  summary: z.string().max(800).optional(),
  quote: z.string().max(200).optional(),
  /** 사진 글자를 못 읽었을 때 사용자가 직접 적은 한 문장 (퀴즈 재료) */
  pageText: z.string().max(1000).optional(),
});

export interface ReadingLogResult {
  verdict: "pass" | "retry" | "unchecked";
  feedback: string;
  log: ReadingLogDto | null;
  reward: { points: number; xp: number; bonusApplied: boolean } | null;
  finished: { title: string; bonusPoints: number } | null;
  llm: "used" | "unavailable";
  vision: "read" | "unavailable" | null;
  today: ReadingTodayDto;
}

export async function logReading(
  userId: number,
  petId: number,
  raw: unknown,
  photo?: ValidatedProofImage
): Promise<ReadingLogResult> {
  const pet = await loadBookPet(userId, petId);
  const parsed = LogSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(400, "invalid_reading_log");
  const input = parsed.data;
  const book = await activeBook(petId);
  if (!book) throw new ApiError(409, "book_required");
  const date = kstDateKey();
  const fromPage = Math.min(book.totalPages, book.currentPage + 1);

  // 사진: 중복 확인 → 저장 → 비전으로 쪽 번호·글자 읽기
  let photoPath: string | null = null;
  let photoHash: string | null = null;
  let pageText = (input.pageText ?? "").trim();
  let vision: ReadingLogResult["vision"] = null;
  let detectedPage: number | null = null;
  if (input.method === "photo") {
    if (!photo) throw new ApiError(400, "photo_required");
    photoHash = crypto.createHash("sha256").update(photo.buffer).digest("hex");
    const dup = await prisma.readingLog.findFirst({ where: { petId, photoHash }, select: { id: true } });
    if (dup) throw new ApiError(409, "duplicate_photo");
    const read = await readPagePhoto(photo.buffer);
    vision = read.page ? "read" : "unavailable";
    if (read.page && !read.page.isBookPage) throw new ApiError(400, "not_book_page");
    if (read.page) {
      if (!pageText) pageText = read.page.text.trim();
      detectedPage = read.page.pageNumber ?? guessPageNumber(read.page.text, book.totalPages);
    }
    photoPath = await writeValidatedProofImage(photo);
  }

  const toPage = input.toPage ?? detectedPage;
  if (!toPage) throw new ApiError(400, "page_required");
  if (toPage > book.totalPages) throw new ApiError(400, "page_over_total");
  if (toPage <= book.currentPage) throw new ApiError(400, "page_not_advanced");

  // 감상 요약: 규칙 → 중복 → 로컬 LLM 판단
  const summary = (input.summary ?? "").trim();
  let verdict: ReadingLogResult["verdict"] = "pass";
  let feedback = "";
  let llm: ReadingLogResult["llm"] = "unavailable";
  let key: string | null = null;
  if (input.method === "summary") {
    const rule = ruleCheckSummary(summary, book.title);
    if (!rule.ok && rule.reason) {
      return { verdict: "retry", feedback: RULE_FEEDBACK[rule.reason], log: null, reward: null, finished: null, llm, vision, today: await getReadingToday(userId, petId, date) };
    }
    key = summaryKey(summary);
    const dup = await prisma.readingLog.findFirst({ where: { petId, summaryKey: key }, select: { id: true } });
    if (dup) throw new ApiError(409, "duplicate_summary");
    const recent = await prisma.readingLog.findMany({
      where: { petId, method: "summary", bookId: book.id },
      orderBy: { id: "desc" },
      take: 3,
      select: { summary: true },
    });
    const judged = await judgeSummaryWithLlm({
      bookTitle: book.title,
      fromPage,
      toPage,
      summary,
      recentSummaries: recent.map((r) => r.summary),
    });
    if (judged.verdict) {
      llm = "used";
      feedback = judged.verdict.reply;
      if (!judged.verdict.pass) {
        return { verdict: "retry", feedback, log: null, reward: null, finished: null, llm, vision, today: await getReadingToday(userId, petId, date) };
      }
    } else {
      // 대체 인증: LLM이 응답하지 않으면 완료로만 기록, 추가 포인트 없음 (기획 1.5)
      verdict = "unchecked";
      feedback = "지금은 내가 요약을 꼼꼼히 못 읽어서 완료로만 적어 둘게. 다음엔 꼭 같이 이야기하자.";
    }
  } else if (input.method === "manual") {
    verdict = "unchecked";
    feedback = `${toPage}쪽까지 읽었구나. 완료로 적어 둘게. 어떤 장면이 제일 기억에 남았어?`;
  } else {
    feedback = detectedPage && !input.toPage
      ? `사진에서 ${detectedPage}쪽을 찾았어. 오늘 여기까지 읽었구나.`
      : `${toPage}쪽까지 읽은 사진 잘 받았어.`;
  }

  // 퀴즈 재료가 있으면 한 문제 (사진 인증에만)
  const quiz = input.method === "photo" && pageText ? await makeQuiz(pageText) : null;
  if (input.method === "photo") {
    feedback += quiz ? " 사진 속 내용으로 문제 하나 내 볼게." : vision === "unavailable" ? " 사진 속 글자는 지금 못 읽었어. 기억나는 한 문장을 적어 주면 퀴즈를 낼게." : "";
  }

  const quote = (input.quote ?? "").trim();
  const log = await prisma.readingLog.create({
    data: {
      petId,
      bookId: book.id,
      date,
      method: input.method,
      fromPage,
      toPage,
      summary,
      summaryKey: key,
      quote,
      photoPath,
      photoHash,
      pageText: pageText.slice(0, 2000),
      verdict,
      feedback,
      source: llm === "used" ? "llm" : "template",
      quizJson: quiz ? JSON.stringify(quiz) : null,
    },
  });

  // 진행률 갱신, 완독이면 책장에 꽂기
  const finishedNow = toPage >= book.totalPages;
  await prisma.readingBook.update({
    where: { id: book.id },
    data: { currentPage: toPage, finishedAt: finishedNow ? clockNow() : null },
  });

  // 오늘 할 일 완료 → 기존 보상 흐름 (요약·사진 인증은 +50% 보너스, 완료 버튼은 없음)
  let reward: ReadingLogResult["reward"] = null;
  const task = await ensureDailyReadingTask(petId, book, date);
  if (task && task.status === "todo") {
    const proof =
      verdict === "pass" && input.method === "summary"
        ? { reflectionText: summary }
        : verdict === "pass" && photoPath
          ? { proofImagePath: photoPath }
          : undefined;
    const outcome = await completeTaskWithProof(userId, task.id, proof);
    if (!outcome.alreadyCompleted) {
      reward = { points: outcome.rewardPoints, xp: outcome.rewardXp, bonusApplied: outcome.bonusApplied };
      await prisma.readingLog.update({ where: { id: log.id }, data: { taskId: task.id } });
    }
  }

  // 인상 깊은 문장은 펫 기억에도 남겨 대화 중에 다시 꺼낼 수 있게 (기획 1.2 문장 기억)
  if (quote) {
    await prisma.petMemory.upsert({
      where: { petId_key: { petId, key: `reading_quote_${log.id}` } },
      create: { petId, key: `reading_quote_${log.id}`, content: `주인이 「${book.title}」에서 좋아한 문장: "${quote}"`, importance: 2 },
      update: {},
    });
  }

  let finished: ReadingLogResult["finished"] = null;
  if (finishedNow) {
    const bonus = 20;
    const out = await runSqliteTx((tx) =>
      grantPetProgress(tx, {
        petId,
        source: "reading",
        xp: 30,
        bondXp: 10,
        points: bonus,
        label: `「${book.title}」 완독`,
        idempotencyKey: `reading_finish:${book.id}`,
      })
    );
    if (out.applied) emitPetProgressed(out, "reading");
    finished = { title: book.title, bonusPoints: out.applied ? bonus : 0 };
    feedback += ` 「${book.title}」 완독이야! 이제 책장에 꽂아 줘.`;
    await prisma.readingLog.update({ where: { id: log.id }, data: { feedback } });
  }

  publishUserEvent({
    type: "reading_logged",
    nickname: pet.user.nickname,
    petId,
    payload: { logId: log.id, method: input.method, toPage, finished: finishedNow },
    ts: clockNow().toISOString(),
  });

  const fresh = await prisma.readingLog.findUniqueOrThrow({ where: { id: log.id } });
  return { verdict, feedback, log: serializeLog(fresh), reward, finished, llm, vision, today: await getReadingToday(userId, petId, date) };
}

/* ───────── 책장에 꽂기 ───────── */

/** 완독한 책을 책장에 꽂는다. 꽂은 순서대로 책장에 쌓인다. */
export async function shelveBook(userId: number, petId: number, rawBookId: unknown) {
  const pet = await loadBookPet(userId, petId);
  const bookId = Number(rawBookId);
  const book = Number.isInteger(bookId) ? await prisma.readingBook.findFirst({ where: { id: bookId, petId } }) : null;
  if (!book) throw new ApiError(404, "book_not_found");
  if (!book.finishedAt) throw new ApiError(409, "book_not_finished");
  if (!book.shelvedAt) {
    await prisma.readingBook.update({ where: { id: book.id }, data: { shelvedAt: clockNow() } });
    publishUserEvent({
      type: "reading_logged",
      nickname: pet.user.nickname,
      petId,
      payload: { shelved: book.id },
      ts: clockNow().toISOString(),
    });
  }
  const today = await getReadingToday(userId, petId);
  return { today, reply: `「${book.title}」 책장에 꽂았어! 벌써 ${today.shelf.length}권이야.` };
}

/* ───────── 퀴즈 ───────── */

/** 사진 글자를 못 읽었을 때: 사용자가 적은 문장으로 퀴즈를 만든다. */
export async function addQuizText(userId: number, petId: number, logId: number, rawText: unknown) {
  await loadBookPet(userId, petId);
  const text = typeof rawText === "string" ? rawText.trim().slice(0, 1000) : "";
  if (text.replace(/\s+/g, "").length < 15) throw new ApiError(400, "quiz_text_short");
  const log = await prisma.readingLog.findFirst({ where: { id: logId, petId } });
  if (!log || log.method !== "photo") throw new ApiError(404, "reading_log_not_found");
  if (log.quizJson) throw new ApiError(409, "quiz_exists");
  const quiz = await makeQuiz(text);
  if (!quiz) throw new ApiError(400, "quiz_text_short");
  const row = await prisma.readingLog.update({ where: { id: log.id }, data: { pageText: text, quizJson: JSON.stringify(quiz) } });
  return serializeLog(row);
}

export async function answerQuiz(userId: number, petId: number, logId: number, rawIndex: unknown) {
  await loadBookPet(userId, petId);
  const index = Number(rawIndex);
  if (!Number.isInteger(index) || index < 0 || index > 2) throw new ApiError(400, "invalid_quiz_answer");
  const log = await prisma.readingLog.findFirst({ where: { id: logId, petId } });
  if (!log || !log.quizJson) throw new ApiError(404, "quiz_not_found");
  if (log.quizTried) throw new ApiError(409, "quiz_already_answered");
  const quiz = JSON.parse(log.quizJson) as ReadingQuiz;
  const correct = quiz.answerIndex === index;
  await prisma.readingLog.update({ where: { id: log.id }, data: { quizTried: true, quizSolved: correct } });
  let bonus = 0;
  if (correct) {
    // 하루 한 번만 추가 포인트 (사진을 여러 장 올려 포인트를 모으지 못하게)
    const out = await runSqliteTx((tx) =>
      grantPetProgress(tx, {
        petId,
        source: "reading",
        xp: 10,
        bondXp: 5,
        points: QUIZ_BONUS_POINTS,
        label: "독서 퀴즈 정답",
        idempotencyKey: `reading_quiz:${petId}:${log.date}`,
      })
    );
    if (out.applied) {
      bonus = QUIZ_BONUS_POINTS;
      emitPetProgressed(out, "reading");
    }
  }
  return {
    correct,
    answer: quiz.choices[quiz.answerIndex],
    source: quiz.source,
    bonus,
    reply: correct
      ? bonus
        ? `맞았어! 제대로 읽었네. 추가로 ${bonus}P 줄게.`
        : "맞았어! 오늘 퀴즈 포인트는 이미 받아서 칭찬만 해 줄게."
      : `아쉽다, 정답은 “${quiz.choices[quiz.answerIndex]}”였어. 그 부분 다시 한번 볼래?`,
  };
}
