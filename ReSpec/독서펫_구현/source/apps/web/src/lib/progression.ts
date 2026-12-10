import type { Prisma } from "@prisma/client";
import type { PetProgressionDto, RewardDto, RitualTodayDto } from "./contracts";
import { prisma, runSqliteTx } from "./db";
import { checkEvolutionEligible, computeBehaviorWeights } from "./evolution";
import { publishUserEvent } from "./events";
import { kstDateKey, kstInstant, kstTime, now as clockNow, shiftKstDate } from "./life/clock";
import { computeLevelFromXp, PET_WITH_ROOM_INCLUDE, serializePet, type PetSummary } from "./pets";
import { emitRitualUpdated, recordRitualLampTx } from "./rituals";
import { computeFourPillars } from "./saju";
import { ApiError } from "./users";

export const MAX_BOND_LEVEL = 10;
export const BOND_XP_PER_LEVEL = 30;
export const WEATHER_CHECKIN_POINTS = 10;
export const WEATHER_CHECKIN_XP = 20;
export const WEATHER_CHECKIN_BOND_XP = 10;
const CHAT_DAILY_REWARD_CAP = 3;
const MEAL_EXTRA_DAILY_CAP = 4;

export type ProgressSource =
  | "saju"
  | "meal"
  | "reading"
  | "water"
  | "weather"
  | "chat"
  | "task"
  | "activity"
  | "ritual"
  | "gift"
  | "collectible";

export function computeBondLevelFromXp(bondXp: number): number {
  return Math.min(MAX_BOND_LEVEL, Math.floor(Math.max(0, bondXp) / BOND_XP_PER_LEVEL) + 1);
}

export function xpToNextLevel(xp: number): number {
  const level = computeLevelFromXp(xp);
  return level * 50 - Math.max(0, xp);
}

export function bondToNextLevel(bondXp: number): number {
  const bondLevel = computeBondLevelFromXp(bondXp);
  if (bondLevel >= MAX_BOND_LEVEL) return 0;
  return bondLevel * BOND_XP_PER_LEVEL - Math.max(0, bondXp);
}

export interface GrantPetProgressInput {
  petId: number;
  source: ProgressSource;
  xp: number;
  bondXp: number;
  points?: number;
  clovers?: number;
  label?: string;
  taskId?: number;
  idempotencyKey?: string;
  at?: Date;
}

export interface GrantPetProgressResult {
  applied: boolean;
  pet: PetSummary;
  userNickname: string;
  points: number;
  clovers: number;
  xpDelta: number;
  bondDelta: number;
  pointsDelta: number;
  cloversDelta: number;
}

const SOURCE_LABELS: Record<ProgressSource, string> = {
  saju: "오늘의 기운",
  meal: "식사 기록",
  reading: "독서 인증",
  water: "물 마시기",
  weather: "날씨 확인",
  chat: "대화 교감",
  task: "목표 달성",
  activity: "마을 활동",
  ritual: "일과 보너스",
  gift: "선물 발견",
  collectible: "섬 수집",
};

/**
 * Grants XP, Bond XP, points, and clovers to a pet & its owner atomically inside a transaction.
 * Idempotent when `idempotencyKey` is provided.
 */
export async function grantPetProgress(
  tx: Prisma.TransactionClient,
  input: GrantPetProgressInput
): Promise<GrantPetProgressResult> {
  const at = input.at ?? clockNow();
  const pet = await tx.pet.findUnique({
    where: { id: input.petId },
    include: {
      user: { select: { id: true, nickname: true, points: true, clovers: true } },
      ...PET_WITH_ROOM_INCLUDE,
    },
  });
  if (!pet) throw new ApiError(404, "pet_not_found");

  if (input.idempotencyKey) {
    const existing = await tx.pointLog.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      select: { id: true },
    });
    if (existing) {
      return {
        applied: false,
        pet: serializePet(pet),
        userNickname: pet.user.nickname,
        points: pet.user.points,
        clovers: pet.user.clovers,
        xpDelta: 0,
        bondDelta: 0,
        pointsDelta: 0,
        cloversDelta: 0,
      };
    }
  }

  const xpDelta = Math.max(0, Math.round(input.xp));
  const bondDelta = Math.max(0, Math.round(input.bondXp));
  const pointsDelta = Math.max(0, Math.round(input.points ?? 0));
  const cloversDelta = Math.max(0, Math.round(input.clovers ?? 0));

  const nextXp = pet.xp + xpDelta;
  const nextLevel = computeLevelFromXp(nextXp);
  const nextBondXp = pet.bondXp + bondDelta;
  const nextBondLevel = computeBondLevelFromXp(nextBondXp);

  let nextPoints = pet.user.points;
  let nextClovers = pet.user.clovers;

  if (pointsDelta > 0 || cloversDelta > 0) {
    const updatedUser = await tx.user.update({
      where: { id: pet.userId },
      data: {
        ...(pointsDelta > 0 ? { points: { increment: pointsDelta } } : {}),
        ...(cloversDelta > 0 ? { clovers: { increment: cloversDelta } } : {}),
      },
      select: { points: true, clovers: true },
    });
    nextPoints = updatedUser.points;
    nextClovers = updatedUser.clovers;
  }

  const reason = input.label ?? SOURCE_LABELS[input.source];

  if (pointsDelta > 0 || xpDelta > 0 || bondDelta > 0 || input.idempotencyKey) {
    await tx.pointLog.create({
      data: {
        userId: pet.userId,
        petId: pet.id,
        currency: "points",
        source: input.source,
        delta: pointsDelta,
        xpDelta,
        bondDelta,
        reason,
        ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        createdAt: at,
      },
    });
  }

  if (cloversDelta > 0) {
    await tx.pointLog.create({
      data: {
        userId: pet.userId,
        petId: pet.id,
        currency: "clovers",
        source: input.source,
        delta: cloversDelta,
        xpDelta: 0,
        bondDelta: 0,
        reason,
        ...(input.idempotencyKey ? { idempotencyKey: `${input.idempotencyKey}:clover` } : {}),
        createdAt: at,
      },
    });
  }

  const updatedPet = await tx.pet.update({
    where: { id: pet.id },
    data: {
      xp: nextXp,
      level: nextLevel,
      bondXp: nextBondXp,
      bondLevel: nextBondLevel,
    },
    include: PET_WITH_ROOM_INCLUDE,
  });

  return {
    applied: true,
    pet: serializePet(updatedPet),
    userNickname: pet.user.nickname,
    points: nextPoints,
    clovers: nextClovers,
    xpDelta,
    bondDelta,
    pointsDelta,
    cloversDelta,
  };
}

export function emitPetProgressed(
  result: Pick<GrantPetProgressResult, "applied" | "userNickname" | "pet" | "xpDelta" | "bondDelta" | "pointsDelta" | "cloversDelta">,
  source: ProgressSource,
  at: Date = clockNow()
): void {
  if (!result.applied) return;
  publishUserEvent({
    type: "pet_progressed",
    nickname: result.userNickname,
    petId: result.pet.id,
    payload: {
      source,
      level: result.pet.level,
      xp: result.pet.xp,
      bondLevel: result.pet.bondLevel,
      bondXp: result.pet.bondXp,
      xpDelta: result.xpDelta,
      bondDelta: result.bondDelta,
      pointsDelta: result.pointsDelta,
      cloversDelta: result.cloversDelta,
    },
    ts: at.toISOString(),
  });
}

function buildNextFormHint(pet: {
  formStage: number;
  level: number;
  xp: number;
  streak: number;
}, stats: { nightCompletions: number; proofCount: number }): string | null {
  if (pet.formStage >= 3) return null;
  const effectiveLevel = Math.max(pet.level, computeLevelFromXp(pet.xp));
  const eligible = checkEvolutionEligible(pet);
  if (eligible.eligible) {
    return pet.formStage === 1
      ? "지금 Form II로 자랄 수 있어요!"
      : "지금 Form III로 자랄 수 있어요!";
  }
  if (pet.formStage === 1) {
    const needXp = Math.max(0, 200 - pet.xp);
    const nightHint = stats.nightCompletions < 2 ? " (밤에 기록하면 별빛 형질 확률이 올라가요)" : "";
    return `Lv.5까지 ${needXp} XP 남았어요${nightHint}`;
  }
  const needXp = Math.max(0, 450 - pet.xp);
  const proofHint = stats.proofCount < 2 && effectiveLevel < 10 ? " · 사진이나 소감을 남기면 희귀 형질이 잘 나와요" : "";
  return `Lv.10까지 ${needXp} XP 남았어요${proofHint}`;
}

export async function getPetProgression(userId: number, petId: number): Promise<PetProgressionDto> {
  const pet = await prisma.pet.findFirst({
    where: { id: petId, userId },
    include: {
      user: {
        select: {
          birthDate: true,
          birthHour: true,
          birthMinute: true,
          birthCalendar: true,
          birthIsLeapMonth: true,
        },
      },
    },
  });
  if (!pet) throw new ApiError(404, "pet_not_found");

  const [logs, doneTasks, mealLogs, readingLogs, diaryLogs] = await Promise.all([
    prisma.pointLog.findMany({
      where: {
        petId,
        OR: [{ xpDelta: { gt: 0 } }, { bondDelta: { gt: 0 } }],
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 8,
    }),
    prisma.task.findMany({
      where: { petId, status: "done" },
      select: { completedAt: true, reflectionText: true, proofImagePath: true },
    }),
    prisma.mealLog.findMany({
      where: { petId },
      select: { createdAt: true, photoPath: true },
    }),
    prisma.lifeReading.findMany({
      where: { petId },
      select: { createdAt: true },
    }),
    prisma.petDiaryEntry.count({ where: { petId } }),
  ]);

  let nightCompletions = 0;
  let proofCount = 0;
  for (const t of doneTasks) {
    if (t.completedAt) {
      const h = kstTime(t.completedAt).hour;
      if (h >= 21 || h < 5) nightCompletions += 1;
    }
    if (t.reflectionText || t.proofImagePath) proofCount += 1;
  }
  for (const m of mealLogs) {
    const h = kstTime(m.createdAt).hour;
    if (h >= 21 || h < 5) nightCompletions += 1;
    if (m.photoPath) proofCount += 1;
  }
  for (const r of readingLogs) {
    const h = kstTime(r.createdAt).hour;
    if (h >= 21 || h < 5) nightCompletions += 1;
  }

  let dominantElement: string | undefined;
  if (pet.user.birthDate) {
    try {
      dominantElement = computeFourPillars(pet.user.birthDate, pet.user.birthHour, {
        birthMinute: pet.user.birthMinute,
        calendarType: pet.user.birthCalendar === "lunar" ? "lunar" : "solar",
        isLeapMonth: pet.user.birthIsLeapMonth,
      }).dominant;
    } catch {
      dominantElement = undefined;
    }
  }
  // Keep weights computation aligned with evolution.ts
  computeBehaviorWeights({
    nightCompletions,
    streakDays: pet.streak,
    proofCount,
    dominantElement,
    mealCount: mealLogs.length,
    sajuCount: readingLogs.length,
    diaryCount: diaryLogs,
  });

  const level = computeLevelFromXp(pet.xp);
  const bondLevel = computeBondLevelFromXp(pet.bondXp);

  return {
    petId: pet.id,
    level,
    xp: pet.xp,
    xpToNext: xpToNextLevel(pet.xp),
    bondLevel,
    bondXp: pet.bondXp,
    bondToNext: bondToNextLevel(pet.bondXp),
    formStage: pet.formStage,
    nextFormHint: buildNextFormHint({ formStage: pet.formStage, level, xp: pet.xp, streak: pet.streak }, { nightCompletions, proofCount }),
    recent: logs.map((l) => ({
      label: formatRecentLabel(l.source, l.reason),
      xp: l.xpDelta,
      bondXp: l.bondDelta,
      at: l.createdAt.toISOString(),
    })),
  };
}

function formatRecentLabel(source: string, reason: string): string {
  if (source === "task" && reason.startsWith("task:")) return "목표 달성";
  if (source === "saju" && reason.startsWith("life:")) return "오늘의 기운";
  return reason;
}

/** Daily weather pet check-in (1/day KST reward + energy ritual lamp + mood boost). */
export async function performWeatherCheckin(
  userId: number,
  petId: number,
  at: Date = clockNow()
): Promise<{
  rewarded: boolean;
  reward: RewardDto;
  progression: PetProgressionDto;
  ritual: RitualTodayDto;
}> {
  const todayKey = kstDateKey(at);
  const idempotencyKey = `weather_checkin:${petId}:${todayKey}`;

  const txResult = await runSqliteTx(async (tx) => {
    const pet = await tx.pet.findFirst({
      where: { id: petId, userId },
      select: { id: true, category: true },
    });
    if (!pet) throw new ApiError(404, "pet_not_found");
    if (pet.category !== "weather") throw new ApiError(400, "not_weather_pet");

    const granted = await grantPetProgress(tx, {
      petId,
      source: "weather",
      xp: WEATHER_CHECKIN_XP,
      bondXp: WEATHER_CHECKIN_BOND_XP,
      points: WEATHER_CHECKIN_POINTS,
      label: "오늘 날씨 확인",
      idempotencyKey,
      at,
    });

    if (granted.applied) {
      const life = await tx.petLifeState.findUnique({ where: { petId }, select: { mood: true } });
      if (life) {
        await tx.petLifeState.update({
          where: { petId },
          data: { mood: Math.min(100, life.mood + 6) },
        });
      }
    }

    const ritualRes = await recordRitualLampTx(tx, userId, "energy", petId, at);
    return { granted, ritualRes };
  });

  if (txResult.granted.applied) {
    emitPetProgressed(txResult.granted, "weather", at);
  }
  if (txResult.ritualRes.litTransition || txResult.ritualRes.welcomeBackGranted) {
    emitRitualUpdated(txResult.ritualRes.nickname, txResult.ritualRes.dto, at);
  }

  const progression = await getPetProgression(userId, petId);
  return {
    rewarded: txResult.granted.applied,
    reward: txResult.granted.applied
      ? {
          points: WEATHER_CHECKIN_POINTS,
          clovers: 0,
          xp: WEATHER_CHECKIN_XP,
          bondXp: WEATHER_CHECKIN_BOND_XP,
        }
      : { points: 0, clovers: 0, xp: 0, bondXp: 0 },
    progression,
    ritual: txResult.ritualRes.dto,
  };
}

/**
 * Records chat engagement (lights "talk" lamp + grants up to 3/day XP/Bond per pet).
 * Designed to be called from chat/dialogue handlers.
 */
export async function recordChatProgressTx(
  tx: Prisma.TransactionClient,
  userId: number,
  petId: number,
  at: Date = clockNow()
): Promise<{
  progress: GrantPetProgressResult | null;
  ritual: Awaited<ReturnType<typeof recordRitualLampTx>>;
}> {
  const todayKey = kstDateKey(at);
  const start = kstInstant(todayKey, "00:00");
  const end = kstInstant(shiftKstDate(todayKey, 1), "00:00");

  const todayCount = await tx.pointLog.count({
    where: {
      petId,
      source: "chat",
      createdAt: { gte: start, lt: end },
    },
  });

  let progress: GrantPetProgressResult | null = null;
  if (todayCount < CHAT_DAILY_REWARD_CAP) {
    progress = await grantPetProgress(tx, {
      petId,
      source: "chat",
      xp: 8,
      bondXp: 8,
      points: 0,
      label: "펫과 대화",
      at,
    });
  }

  const ritual = await recordRitualLampTx(tx, userId, "talk", petId, at);
  return { progress, ritual };
}

/**
 * Records extra meal/water log progress (lights "meal" lamp + grants small XP/Bond up to daily cap).
 */
export async function recordMealLoggedProgressTx(
  tx: Prisma.TransactionClient,
  userId: number,
  petId: number,
  kind: "meal" | "water",
  logId: number,
  at: Date = clockNow()
): Promise<{
  progress: GrantPetProgressResult | null;
  ritual: Awaited<ReturnType<typeof recordRitualLampTx>>;
}> {
  const todayKey = kstDateKey(at);
  const start = kstInstant(todayKey, "00:00");
  const end = kstInstant(shiftKstDate(todayKey, 1), "00:00");

  const todayCount = await tx.pointLog.count({
    where: {
      petId,
      source: { in: ["meal", "water"] },
      createdAt: { gte: start, lt: end },
    },
  });

  let progress: GrantPetProgressResult | null = null;
  if (todayCount < MEAL_EXTRA_DAILY_CAP) {
    progress = await grantPetProgress(tx, {
      petId,
      source: kind,
      xp: 6,
      bondXp: 6,
      points: 0,
      label: kind === "water" ? "물 한 잔" : "식사 기록",
      idempotencyKey: `meal_extra:${kind}:${logId}`,
      at,
    });
  }

  const ritual = await recordRitualLampTx(tx, userId, "meal", petId, at);
  return { progress, ritual };
}
