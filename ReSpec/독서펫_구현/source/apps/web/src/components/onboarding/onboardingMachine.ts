/**
 * First-run + adoption step machine (UX spec §3, §7.1–7.2). Pure, so the flow rules are testable:
 *   name → (existing nickname → returning) → birth → type → species → petName → [birthday] → done
 * /adopt starts at "type" for a signed-in user. The meal profile is asked later, inside the chat,
 * right before the first meal record (UX spec §3 입력 규칙).
 */
import type { MealProfileDto } from "@/lib/apiClient";
import type { SpeciesId } from "@/lib/types";

export const MIN_AGE = 14;
export const MEAL_ADULT_AGE = 19;
export const NICKNAME_MIN = 2;
export const NICKNAME_MAX = 12;
export const PET_NAME_MAX = 12;

export type OnboardingStep =
  | "name"
  | "returning"
  | "birth"
  | "age_blocked"
  | "type"
  | "species"
  | "location"
  | "petName"
  | "birthday"
  | "done";

export type AdoptType = "saju" | "meal" | "weather" | "book";
export type MealMode = MealProfileDto["mode"];

export function buildOnboardingSteps(opts: {
  mode: "first" | "adopt";
  adoptType: AdoptType | null;
  needsBirthday: boolean;
}): OnboardingStep[] {
  const base: OnboardingStep[] = opts.mode === "first" ? ["name", "birth", "type", "species"] : ["type", "species"];
  if (opts.adoptType === "weather") {
    return [...base, "location", "petName"];
  }
  if (opts.adoptType === "saju" && opts.needsBirthday) {
    return [...base, "petName", "birthday"];
  }
  return [...base, "petName"];
}

export function progressForStep(
  steps: readonly OnboardingStep[],
  step: OnboardingStep
): { index: number; total: number } | undefined {
  const index = steps.indexOf(step);
  if (index < 0) return undefined;
  return { index, total: steps.length };
}

export interface OnboardingState {
  step: OnboardingStep;
  nickname: string;
  birthYear: string;
  type: AdoptType | null;
  species: SpeciesId | null;
  petName: string;
  error: string | null;
  /** Known after the server accepted the user (or for /adopt). */
  userBirthYear: number | null;
  userBirthDate: string | null;
  createdPetId: number | null;
}

export type OnboardingAction =
  | { type: "set"; field: "nickname" | "birthYear" | "petName"; value: string }
  | { type: "submitName" }
  | { type: "nameChecked"; exists: boolean }
  | { type: "submitBirth"; now: Date }
  | { type: "entered"; birthYear: number; birthDate: string | null }
  | { type: "serverError"; code: string; message: string }
  | { type: "pickType"; adopt: AdoptType }
  | { type: "pickSpecies"; species: SpeciesId; defaultName: string }
  | { type: "submitPetName" }
  /** weather pets: location (and optional outing time) saved → name the pet */
  | { type: "locationSaved" }
  | { type: "birthdaySaved"; birthDate: string }
  | { type: "petCreated"; petId: number }
  | { type: "back" }
  /** 14세 미만 화면의 `처음으로`: back to the welcome step with every typed value cleared. */
  | { type: "restart" };

export function initialOnboarding(
  start: "name" | "type" = "name",
  user?: { birthYear: number; birthDate: string | null }
): OnboardingState {
  return {
    step: start,
    nickname: "",
    birthYear: "",
    type: null,
    species: null,
    petName: "",
    error: null,
    userBirthYear: user?.birthYear ?? null,
    userBirthDate: user?.birthDate ?? null,
    createdPetId: null,
  };
}

function kstYear(now: Date): number {
  return new Date(now.getTime() + 9 * 3600_000).getUTCFullYear();
}

/** Under-14 check uses the server's rule (birth year only) so we never block someone the server accepts. */
export function isUnderMinAge(birthYear: number, now: Date): boolean {
  return kstYear(now) - birthYear < MIN_AGE;
}

/** Same rule as the server (`ageFromBirthYear` in lib/meal/targets.ts: year difference); unknown → minor. */
export function isMealMinorOnboarding(state: Pick<OnboardingState, "userBirthYear">, now: Date): boolean {
  if (state.userBirthYear === null) return true;
  return kstYear(now) - state.userBirthYear < MEAL_ADULT_AGE;
}

/** 감량·증량 are never offered to under-19s (existing meal minor rule). */
export function allowedMealModes(minor: boolean): MealMode[] {
  return minor ? ["balance"] : ["balance", "maintain", "lose", "gain"];
}

/** Lookup accepts any server-valid nickname; a brand new one must be 2–12 characters. */
export function validateNickname(raw: string, isNew: boolean): string | null {
  const v = raw.trim();
  if (!v) return "이름을 적어 주세요";
  if (isNew && v.length < NICKNAME_MIN) return "2자 이상 적어 주세요";
  if (v.length > (isNew ? NICKNAME_MAX : 20)) return `${NICKNAME_MAX}자 안으로 적어 주세요`;
  return null;
}

export function validateBirthYear(raw: string, now: Date): string | null {
  const y = Number(raw);
  if (!/^\d{4}$/.test(raw.trim()) || y < 1900 || y > kstYear(now)) return `1900~${kstYear(now)} 사이로 적어 주세요`;
  return null;
}

/** Saju pets need a birth date; ask for it right after naming the pet when it is missing. */
export function needsBirthday(state: Pick<OnboardingState, "type" | "userBirthDate">): boolean {
  return state.type === "saju" && !state.userBirthDate;
}

const PREV: Partial<Record<OnboardingStep, OnboardingStep>> = {
  birth: "name",
  returning: "name",
  species: "type",
  location: "species",
  petName: "species",
  birthday: "petName",
};

export function onboardingReducer(state: OnboardingState, action: OnboardingAction): OnboardingState {
  switch (action.type) {
    case "set":
      return { ...state, [action.field]: action.value, error: null };

    case "submitName": {
      const err = validateNickname(state.nickname, false);
      if (err) return { ...state, error: err };
      return { ...state, nickname: state.nickname.trim(), error: null };
    }

    case "nameChecked": {
      if (action.exists) return { ...state, step: "returning", error: null };
      const err = validateNickname(state.nickname, true);
      if (err) return { ...state, error: err };
      return { ...state, step: "birth", error: null };
    }

    case "submitBirth": {
      const err = validateBirthYear(state.birthYear, action.now);
      if (err) return { ...state, error: err };
      if (isUnderMinAge(Number(state.birthYear), action.now)) return { ...state, step: "age_blocked", error: null };
      return { ...state, error: null };
    }

    case "entered":
      return { ...state, userBirthYear: action.birthYear, userBirthDate: action.birthDate, step: "type", error: null };

    case "serverError":
      if (action.code === "under_age") return { ...state, step: "age_blocked", error: null };
      return { ...state, error: action.message };

    case "pickType":
      return { ...state, type: action.adopt, species: null, step: "species", error: null };

    case "pickSpecies":
      return {
        ...state,
        species: action.species,
        petName: state.species === action.species && state.petName ? state.petName : action.defaultName,
        step: state.type === "weather" ? "location" : "petName",
        error: null,
      };

    case "locationSaved":
      return { ...state, step: "petName", error: null };

    case "submitPetName": {
      const v = state.petName.trim();
      if (!v) return { ...state, error: "이름을 지어 주세요" };
      if (v.length > PET_NAME_MAX) return { ...state, error: `${PET_NAME_MAX}자 안으로 지어 주세요` };
      return { ...state, petName: v, step: needsBirthday(state) ? "birthday" : state.step, error: null };
    }

    case "birthdaySaved":
      return { ...state, userBirthDate: action.birthDate, error: null };

    case "petCreated":
      return { ...state, createdPetId: action.petId, step: "done", error: null };

    case "restart":
      return initialOnboarding("name");

    case "back": {
      if (state.step === "petName" && state.type === "weather") return { ...state, step: "location", error: null };
      const prev = PREV[state.step];
      return prev ? { ...state, step: prev, error: null } : state;
    }
  }
}
