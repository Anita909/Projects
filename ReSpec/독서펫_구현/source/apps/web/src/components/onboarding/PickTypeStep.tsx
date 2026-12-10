"use client";

import React from "react";
import { PetAvatar } from "@/components/shell/PetAvatar";
import { Icon } from "@/components/shell/Icon";
import { josa } from "@/components/shell/josa";
import { StepFrame } from "./StepFrame";
import type { AdoptType } from "./onboardingMachine";

const OPTIONS: { type: AdoptType; title: string; body: string; species: string }[] = [
  { type: "saju", title: "오늘의 기운", body: "아침마다 사주로 하루 흐름을 알려 줘요", species: "spirit" },
  { type: "meal", title: "밥 챙기기", body: "사진 한 장으로 끼니와 물을 챙겨요", species: "panda" },
  { type: "weather", title: "날씨 챙기기", body: "비 오기 전에, 옷 입기 전에 알려 줘요", species: "penguin" },
  { type: "book", title: "책 읽기", body: "하루 분량을 정해 주고, 다 읽으면 책장을 채워요", species: "rabbit" },
];

/** UX §7.1 step 3: two big cards, tapping one moves on immediately (no confirm button). */
export function PickTypeStep({
  onPick,
  onBack,
  progressIndex,
  progress,
  existing,
}: {
  onPick: (t: AdoptType) => void;
  onBack?: () => void;
  progressIndex?: number;
  progress?: { index: number; total: number };
  /** Names of pets the user already has per type ("별이가 이미 있어요"). */
  existing?: Partial<Record<AdoptType, string>>;
}) {
  return (
    <StepFrame
      title="어떤 도움이 필요해요?"
      onBack={onBack}
      backIsClose
      progress={progress ?? (progressIndex !== undefined ? { index: progressIndex, total: 4 } : undefined)}
    >
      <div className="rs-type-list">
        {OPTIONS.map((o) => (
          <button key={o.type} type="button" className={`rs-type-card rs-type-card--${o.type}`} onClick={() => onPick(o.type)}>
            <PetAvatar species={o.species} category={o.type} size={84} animate tile />
            <span className="rs-type-card__text">
              <strong>{o.title}</strong>
              <span>{o.body}</span>
              {existing?.[o.type] ? <em className="rs-type-card__have">{josa(existing[o.type] as string, "이/가")} 이미 있어요</em> : null}
            </span>
            <Icon name="chevron" size={20} className="rs-type-card__go" />
          </button>
        ))}
      </div>
    </StepFrame>
  );
}
