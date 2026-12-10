import type {
  InboxThreadDto,
  PetLifeStateDto,
  RoutineSlot,
  VillageLocation,
  VillagePetInput,
} from "@/lib/contracts";
import type { PetSummary } from "@/lib/pets";
import type { PetCategory } from "@/lib/types";
import { josa } from "@/components/shell/josa";
import { activityForEngine } from "./lifeModel";

/** Optional agent fields W4 adds to PetLifeStateDto (spec §10.3). Absent on older servers. */
export interface AgendaItem {
  at: string;
  intent: string;
  done: boolean;
}
export interface LastAction {
  tool: string;
  reason: string;
  at: string;
  source: "agent" | "rules";
}
export type AgentLifeState = PetLifeStateDto & {
  agenda?: AgendaItem[];
  lastAction?: LastAction;
  /** true when built on the client because the server has no life engine yet. */
  fallback?: boolean;
};

export const SLOT_LABEL: Record<RoutineSlot, string> = {
  sleep: "잠자리",
  wake: "기상",
  morning: "아침 산책",
  meal: "밥 시간",
  rest: "쉬는 시간",
  evening: "저녁 시간",
};

export const LOCATION_LABEL: Record<VillageLocation, string> = {
  home: "집",
  plaza: "광장",
  garden: "텃밭",
  observatory: "별 관측대",
  kitchen: "부엌",
};

export function isSajuCategory(c: PetCategory | string) {
  return c === "saju" || c === "compat" || c === "love" || c === "custom_life";
}
export function isWeatherCategory(c: PetCategory | string) {
  return c === "weather";
}
export function isMealCategory(c: PetCategory | string) {
  return c === "meal";
}

/** 독서 펫 (기획: plan/독서_펫_기획.md) */
export function isBookCategory(c: PetCategory | string) {
  return c === "book";
}

export function kstHour(now: Date): number {
  return (now.getUTCHours() + 9) % 24;
}

export function resolveTimeThemeForDate(now: Date): "day" | "night" {
  const h = kstHour(now);
  return h >= 19 || h < 6 ? "night" : "day";
}
function kstMinutes(now: Date): number {
  return kstHour(now) * 60 + now.getUTCMinutes();
}

export function fallbackRoutineSlot(now: Date): RoutineSlot {
  const h = kstHour(now);
  if (h < 7 || h >= 23) return "sleep";
  if (h < 8) return "wake";
  if (h < 12) return "morning";
  if (h < 14) return "meal";
  if (h < 18) return "rest";
  if (h < 20) return "meal";
  return "evening";
}

export function fallbackLocation(category: PetCategory | string, slot: RoutineSlot): VillageLocation {
  const meal = isMealCategory(category);
  const saju = isSajuCategory(category);
  switch (slot) {
    case "sleep":
    case "wake":
    case "rest":
      return "home";
    case "meal":
      return meal ? "kitchen" : "plaza";
    case "morning":
      return meal ? "garden" : "plaza";
    case "evening":
      return saju ? "observatory" : "plaza";
  }
}

const SLOT_START_MIN: [RoutineSlot, number][] = [
  ["wake", 7 * 60],
  ["morning", 8 * 60],
  ["meal", 12 * 60],
  ["rest", 14 * 60],
  ["meal", 18 * 60],
  ["evening", 20 * 60],
  ["sleep", 23 * 60],
];

function moodScore(mood: string): number {
  if (/happy|excited|joy|기쁨|신남/.test(mood)) return 82;
  if (/sad|tired|lonely|슬픔|피곤/.test(mood)) return 38;
  return 64;
}

export function fallbackLifeState(pet: Pick<PetSummary, "id" | "category" | "mood">, now: Date): AgentLifeState {
  const slot = fallbackRoutineSlot(now);
  const mins = kstMinutes(now);
  const next = SLOT_START_MIN.find(([, m]) => m > mins) ?? SLOT_START_MIN[0];
  const dayOffset = next[1] > mins ? 0 : 24 * 60;
  const at = new Date(now.getTime() + (next[1] + dayOffset - mins) * 60_000);
  at.setUTCSeconds(0, 0);
  return {
    petId: pet.id,
    mood: moodScore(pet.mood ?? ""),
    energy: slot === "sleep" ? 30 : slot === "rest" ? 55 : 72,
    routineSlot: slot,
    location: fallbackLocation(pet.category, slot),
    nextEvent: { slot: next[0], at: at.toISOString() },
    lastContactAt: null,
    contactsToday: 0,
    fallback: true,
  };
}

const HHMM = /^(\d{1,2}):(\d{2})$/;

/** Accepts an ISO instant or a KST wall time "HH:MM" (the life engine stores agenda times that way). */
export function formatKstTime(at: string): string {
  const m = HHMM.exec(at);
  if (m) return `${m[1].padStart(2, "0")}:${m[2]}`;
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  const h = kstHour(d);
  return `${String(h).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/** Epoch ms of an agenda time: ISO as is, "HH:MM" as that KST time on `now`'s KST date. */
export function agendaTime(at: string, now: Date): number {
  const m = HHMM.exec(at);
  if (!m) return new Date(at).getTime();
  const k = new Date(now.getTime() + 9 * 3600_000);
  return Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate(), Number(m[1]) - 9, Number(m[2]));
}

export function upcomingAgenda(items: AgendaItem[] | undefined, now: Date): AgendaItem | undefined {
  return (items ?? [])
    .filter((a) => !a.done && agendaTime(a.at, now) >= now.getTime() - 60_000)
    .sort((a, b) => agendaTime(a.at, now) - agendaTime(b.at, now))[0];
}

/** "13:30 점심 물어볼 예정" — agenda first, then routine. */
export function nextPlanLine(state: AgentLifeState | null | undefined, now: Date): string | null {
  if (!state) return null;
  const upcoming = upcomingAgenda(state.agenda, now);
  if (upcoming) return `${formatKstTime(upcoming.at)} ${upcoming.intent}`;
  if (state.nextEvent) return `${formatKstTime(state.nextEvent.at)} ${SLOT_LABEL[state.nextEvent.slot]}`;
  return null;
}

export function statusLine(name: string, state: AgentLifeState | null | undefined, now: Date = new Date()): string {
  if (!state) return `${josa(name, "이/가")} 마을에 있어요`;
  // a live life-sim activity is more specific than the routine slot
  if (state.activity?.label && new Date(state.activity.endsAt).getTime() > now.getTime()) return state.activity.label;
  const place = LOCATION_LABEL[state.location] ?? "마을";
  const doing: Record<RoutineSlot, string> = {
    sleep: "에서 자는 중",
    wake: "에서 기지개 켜는 중",
    morning: "에서 산책하는 중",
    meal: "에서 밥 먹는 중",
    rest: "에서 쉬는 중",
    evening: "에서 저녁 보내는 중",
  };
  return `${place}${doing[state.routineSlot]}`;
}

export interface TodayCardModel {
  petId: number;
  name: string;
  category: PetCategory;
  headline: string;
  isProactive: boolean;
  status: string;
  nextPlan: string | null;
  unread: number;
  mood: number;
  energy: number;
}

export interface HomeModel {
  isEmpty: boolean;
  showAdoptCta: boolean;
  villagePets: VillagePetInput[];
  cards: TodayCardModel[];
  unreadTotal: number;
}

export function serializeGenomeForVillage(
  pet: Pick<PetSummary, "genome" | "rarity">
): VillagePetInput["genome"] {
  const g = pet.genome as unknown as {
    paletteId?: string;
    rarity?: string;
    traits?: string[] | Record<string, string | undefined> | null;
  } | null;
  if (!g || typeof g !== "object") {
    return { paletteId: "default", rarity: pet.rarity || "common", traits: [] };
  }
  const traits: string[] = [];
  if (Array.isArray(g.traits)) {
    for (const item of g.traits) {
      if (typeof item === "string" && item) traits.push(item);
    }
  } else if (g.traits && typeof g.traits === "object") {
    for (const [slot, val] of Object.entries(g.traits)) {
      if (typeof val === "string" && val) {
        traits.push(`${slot}:${val}`);
      }
    }
  }
  return {
    paletteId: typeof g.paletteId === "string" && g.paletteId ? g.paletteId : "default",
    rarity: typeof g.rarity === "string" && g.rarity ? g.rarity : pet.rarity || "common",
    traits,
  };
}

export function buildHomeModel(input: {
  pets: PetSummary[];
  lifeStates: Record<number, AgentLifeState | null | undefined>;
  threads: InboxThreadDto[];
  now: Date;
}): HomeModel {
  const { pets, lifeStates, threads, now } = input;
  const byPet = new Map(threads.map((t) => [t.petId, t]));
  const villagePets: VillagePetInput[] = [];
  const cards: TodayCardModel[] = [];

  for (const pet of pets) {
    const state = lifeStates[pet.id] ?? fallbackLifeState(pet, now);
    const thread = byPet.get(pet.id);
    const unread = thread?.unread ?? 0;
    villagePets.push({
      id: pet.id,
      name: pet.name,
      species: pet.species,
      formStage: pet.formStage,
      category: pet.category,
      location: state.location,
      routineSlot: state.routineSlot,
      hasUnread: unread > 0,
      genome: serializeGenomeForVillage(pet),
      wearables: pet.wearables
        ? {
            head: pet.wearables.head ?? null,
            face: pet.wearables.face ?? null,
            back: pet.wearables.back ?? null,
          }
        : null,
      bondLevel: pet.bondLevel,
      activity: activityForEngine(state.activity, now),
    });
    const last = thread?.lastMessage ?? null;
    cards.push({
      petId: pet.id,
      name: pet.name,
      category: pet.category,
      headline: last?.content?.trim() || `${pet.name}에게 먼저 말을 걸어 보세요`,
      isProactive: Boolean(last?.isProactive),
      status: statusLine(pet.name, state, now),
      nextPlan: nextPlanLine(state, now),
      unread,
      mood: state.mood,
      energy: state.energy,
    });
  }

  // Unread first, then most recently active thread.
  cards.sort((a, b) => {
    if ((b.unread > 0 ? 1 : 0) !== (a.unread > 0 ? 1 : 0)) return (b.unread > 0 ? 1 : 0) - (a.unread > 0 ? 1 : 0);
    const ta = byPet.get(a.petId)?.lastMessage?.createdAt ?? "";
    const tb = byPet.get(b.petId)?.lastMessage?.createdAt ?? "";
    return tb.localeCompare(ta);
  });

  return {
    isEmpty: pets.length === 0,
    showAdoptCta: pets.length === 0,
    villagePets,
    cards,
    unreadTotal: threads.reduce((s, t) => s + Math.max(0, t.unread), 0),
  };
}

export type TodayCardKind = "adopt" | "unread" | "install" | "reunion" | "next" | "rest" | "diary";

export interface TodayCardState {
  kind: TodayCardKind;
  petId: number | null;
  text: string;
}

/** One card above the tab bar; first matching rule wins (UX spec §7.3). */
export function buildTodayCard(input: {
  pets: Pick<PetSummary, "id" | "name" | "category" | "mood">[];
  lifeStates: Record<number, AgentLifeState | null | undefined>;
  threads: InboxThreadDto[];
  now: Date;
  showInstall: boolean;
  reunion: boolean;
}): TodayCardState {
  const { pets, lifeStates, threads, now } = input;
  if (pets.length === 0) return { kind: "adopt", petId: null, text: "첫 펫을 데려와 볼까요?" };

  const unread = [...threads]
    .filter((t) => t.unread > 0 && t.lastMessage?.isProactive && pets.some((p) => p.id === t.petId))
    .sort((a, b) => (b.lastMessage?.createdAt ?? "").localeCompare(a.lastMessage?.createdAt ?? ""))[0];
  if (unread?.lastMessage) {
    const first = unread.lastMessage.content.split("\n")[0].trim();
    return { kind: "unread", petId: unread.petId, text: `${unread.petName}: ${first}` };
  }

  if (input.showInstall) {
    return {
      kind: "install",
      petId: pets[0].id,
      text: `${josa(pets[0].name, "이/가")} 먼저 연락하려면 홈 화면에 추가해 주세요`,
    };
  }

  if (input.reunion) {
    const total = threads.reduce((s, t) => s + Math.max(0, t.unread), 0);
    if (total > 0) {
      const names = pets.slice(0, 2).map((p) => p.name);
      const who = names.length > 1 ? `${josa(names[0], "와/과")} ${names[1]}` : names[0];
      return { kind: "reunion", petId: null, text: `그동안 ${josa(who, "이/가")} 소식 ${total}개를 남겼어요` };
    }
  }

  let best: { at: number; petId: number; line: string } | null = null;
  for (const pet of pets) {
    const state = lifeStates[pet.id] ?? fallbackLifeState(pet, now);
    const agendaNext = upcomingAgenda(state.agenda, now);
    const at = agendaNext?.at ?? state.nextEvent?.at ?? null;
    if (!at) continue;
    const label = agendaNext ? agendaNext.intent : state.nextEvent ? SLOT_LABEL[state.nextEvent.slot] : "";
    const t = agendaTime(at, now);
    if (!best || t < best.at) best = { at: t, petId: pet.id, line: `${formatKstTime(at)} ${pet.name}, ${label}` };
  }
  if (best) return { kind: "next", petId: best.petId, text: best.line };
  return { kind: "rest", petId: null, text: "오늘은 펫들이 느긋하게 쉬는 날이에요" };
}
