"use client";

import React, { useReducer, useState } from "react";
import { ApiClientError, createPet, enterUser, formatApiError, getUserMe, saveUserLocation } from "@/lib/apiClient";
import { LocationPicker } from "@/components/weather/LocationPicker";
import { StepFrame } from "./StepFrame";
import { AgeBlocked, BirthdayStep, BirthStep } from "./BirthStep";
import { NameStep, ReturningStep } from "./NameStep";
import { NameYourPet } from "./NameYourPet";
import { PickTypeStep } from "./PickTypeStep";
import { SpeciesCarousel } from "./SpeciesCarousel";
import {
  buildOnboardingSteps,
  initialOnboarding,
  isUnderMinAge,
  needsBirthday,
  onboardingReducer,
  progressForStep,
  validateBirthYear,
  validateNickname,
  type AdoptType,
  type OnboardingState,
} from "./onboardingMachine";

const NICKNAME_KEY = "respec.nickname";

function remember(nickname: string) {
  try {
    window.localStorage.setItem(NICKNAME_KEY, nickname);
  } catch {
    // ignore
  }
}

/**
 * Welcome → (returning | birth year) → help type → species carousel → pet name → [birthday] → /home.
 * The house-build moment plays on /home through the engine (`?welcome=petId`).
 */
export function OnboardingFlow({
  mode,
  nickname: knownNickname,
  user,
  existing,
  resume = false,
  demoLink,
  onExit,
  onFinish,
}: {
  mode: "first" | "adopt";
  nickname?: string;
  user?: { birthYear: number; birthDate: string | null };
  existing?: Partial<Record<AdoptType, string>>;
  resume?: boolean;
  demoLink?: React.ReactNode;
  onExit?: () => void;
  onFinish: (nickname: string, petId: number | null) => void;
}) {
  const [state, dispatch] = useReducer(onboardingReducer, undefined, () =>
    initialOnboarding(mode === "adopt" ? "type" : "name", user)
  );
  const [busy, setBusy] = useState(false);
  const nickname = knownNickname ?? state.nickname.trim();
  const steps = buildOnboardingSteps({
    mode,
    adoptType: state.type,
    needsBirthday: state.type === "saju" && !state.userBirthDate,
  });

  const fail = (err: unknown) =>
    dispatch({ type: "serverError", code: err instanceof ApiClientError ? err.code : "network_error", message: formatApiError(err) });

  const submitName = async () => {
    if (validateNickname(state.nickname, false)) {
      dispatch({ type: "submitName" });
      return;
    }
    dispatch({ type: "submitName" });
    setBusy(true);
    try {
      await getUserMe(state.nickname.trim());
      dispatch({ type: "nameChecked", exists: true });
    } catch (err) {
      if (err instanceof ApiClientError && (err.code === "user_not_found" || err.status === 404)) {
        dispatch({ type: "nameChecked", exists: false });
      } else {
        fail(err);
      }
    } finally {
      setBusy(false);
    }
  };

  const submitBirth = async () => {
    const now = new Date();
    dispatch({ type: "submitBirth", now });
    if (validateBirthYear(state.birthYear, now) || isUnderMinAge(Number(state.birthYear), now)) return;
    setBusy(true);
    try {
      const res = await enterUser({ nickname: state.nickname.trim(), birthYear: Number(state.birthYear) });
      remember(res.user.nickname);
      dispatch({ type: "entered", birthYear: res.user.birthYear, birthDate: res.user.birthDate });
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const adopt = async (s: OnboardingState) => {
    if (!s.type || !s.species) return;
    setBusy(true);
    try {
      const res = await createPet(nickname, {
        track: s.type === "meal" || s.type === "book" ? "goal" : "life",
        category: s.type,
        name: s.petName.trim(),
        species: s.species,
      });
      remember(nickname);
      dispatch({ type: "petCreated", petId: res.pet.id });
      onFinish(nickname, res.pet.id);
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "pet_limit_reached") fail(err);
      else dispatch({ type: "serverError", code: "", message: "입양하지 못했어요. 다시 해 볼까요?" });
    } finally {
      setBusy(false);
    }
  };

  const saveLocation = async (c: { city?: string; lat?: number; lon?: number }, outing: string | null) => {
    setBusy(true);
    try {
      // false = weather routes not deployed yet; the pet still moves in and the location can be set later in 나
      await saveUserLocation(nickname, { city: c.city, lat: c.lat, lon: c.lon, outingTime: outing });
      dispatch({ type: "locationSaved" });
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const submitPetName = () => {
    dispatch({ type: "submitPetName" });
    const v = state.petName.trim();
    if (!v || v.length > 12) return;
    if (needsBirthday(state)) return; // reducer moved to the birthday step
    void adopt({ ...state, petName: v });
  };

  const saveBirthday = async (
    date: string,
    hour: number | null,
    minute: number | null,
    calendar: "solar" | "lunar",
    gender: "female" | "male" | null,
    isLeapMonth?: boolean
  ) => {
    setBusy(true);
    try {
      await enterUser({
        nickname,
        birthDate: date,
        birthHour: hour,
        birthMinute: minute,
        birthCalendar: calendar,
        birthIsLeapMonth: calendar === "lunar" ? Boolean(isLeapMonth) : false,
        ...(gender ? { gender } : {}),
      });
      dispatch({ type: "birthdaySaved", birthDate: date });
    } catch (err) {
      fail(err);
      setBusy(false);
      return;
    }
    setBusy(false);
    void adopt(state);
  };

  let content: React.ReactNode = null;
  switch (state.step) {
    case "name":
      content = (
        <NameStep
          value={state.nickname}
          error={state.error}
          busy={busy}
          resume={resume}
          demoLink={demoLink}
          progress={progressForStep(steps, "name")}
          onChange={(v) => dispatch({ type: "set", field: "nickname", value: v })}
          onSubmit={() => void submitName()}
        />
      );
      break;
    case "returning":
      content = (
        <ReturningStep
          nickname={state.nickname.trim()}
          onBack={() => dispatch({ type: "back" })}
          onContinue={() => {
            remember(state.nickname.trim());
            onFinish(state.nickname.trim(), null);
          }}
        />
      );
      break;
    case "birth":
      content = (
        <BirthStep
          birthYear={state.birthYear}
          error={state.error}
          busy={busy}
          progress={progressForStep(steps, "birth")}
          onChange={(value) => dispatch({ type: "set", field: "birthYear", value })}
          onSubmit={() => void submitBirth()}
          onBack={() => dispatch({ type: "back" })}
        />
      );
      break;
    case "age_blocked":
      content = <AgeBlocked onBack={() => dispatch({ type: "restart" })} />;
      break;
    case "type":
      content = (
        <PickTypeStep
          onPick={(t) => dispatch({ type: "pickType", adopt: t })}
          onBack={mode === "first" ? undefined : onExit}
          progress={progressForStep(steps, "type")}
          existing={existing}
        />
      );
      break;
    case "species":
      content = state.type ? (
        <SpeciesCarousel
          type={state.type}
          onPick={(s, defaultName) => dispatch({ type: "pickSpecies", species: s, defaultName })}
          onBack={() => dispatch({ type: "back" })}
          progress={progressForStep(steps, "species")}
        />
      ) : null;
      break;
    case "location":
      content = (
        <StepFrame
          title="어디 날씨를 챙겨 줄까요?"
          subtitle="비 소식과 옷차림을 이 위치 기준으로 알려 줘요"
          onBack={() => dispatch({ type: "back" })}
          progress={progressForStep(steps, "location")}
        >
          <LocationPicker
            busy={busy}
            submitLabel="다음"
            onSubmit={(c, outing) => void saveLocation(c, outing)}
            onSkipOuting={(c) => void saveLocation(c, null)}
          />
        </StepFrame>
      );
      break;
    case "petName":
      content =
        state.type && state.species ? (
          <NameYourPet
            type={state.type}
            species={state.species}
            value={state.petName}
            error={state.error}
            busy={busy}
            ctaLabel={needsBirthday(state) ? "다음" : "입양하기"}
            onChange={(v) => dispatch({ type: "set", field: "petName", value: v })}
            onSubmit={submitPetName}
            onBack={() => dispatch({ type: "back" })}
            progress={progressForStep(steps, "petName")}
          />
        ) : null;
      break;
    case "birthday":
      content = (
        <BirthdayStep
          birthYear={state.userBirthYear ?? new Date().getFullYear() - 20}
          busy={busy}
          error={state.error}
          progress={progressForStep(steps, "birthday")}
          onSave={(d, h, m, c, g, leap) => void saveBirthday(d, h, m, c, g, leap)}
          onSkip={() => void adopt(state)}
          onBack={() => dispatch({ type: "back" })}
        />
      );
      break;
    case "done":
      content = (
        <div className="rs-flow__done" aria-live="polite">
          <span className="rs-btn-spinner is-lg" aria-label="마을로 가는 중" />
        </div>
      );
      break;
  }

  return (
    <div className="rs-flow" key={state.step}>
      {content}
    </div>
  );
}
