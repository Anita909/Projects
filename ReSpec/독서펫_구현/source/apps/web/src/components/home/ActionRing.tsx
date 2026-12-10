"use client";

import React, { useEffect, useRef, useState } from "react";
import type { PetSummary } from "@/lib/pets";
import { Icon } from "@/components/shell/Icon";
import { haptic } from "@/components/shell/haptics";
import { useLifeState } from "@/hooks/useLifeState";
import { useSession } from "@/components/shell/AppSession";
import { formatKstTime, isBookCategory, isMealCategory, isSajuCategory, SLOT_LABEL, upcomingAgenda, type AgentLifeState } from "./homeModel";
import { categoryColor } from "./petColors";
import { layoutRing, RING_BUTTON, type RingBounds } from "./ringGeometry";
import { measureWorldInsets } from "./worldInsets";
import { useVillage } from "./VillageProvider";

export interface RingAction {
  key: "chat" | "record" | "more" | "room" | "decor";
  label: string;
  icon: string;
  primary?: boolean;
}

/** Clockwise from the top: 대화 → 주 기록 → 더보기 → 방 (꾸미기 inside a room). UX spec §6.5. */
export function ringActions(pet: Pick<PetSummary, "category">, inRoom: boolean): RingAction[] {
  const record: RingAction = pet.category === "weather"
    ? { key: "record", label: "오늘 날씨", icon: "umbrella", primary: true }
    : isMealCategory(pet.category)
    ? { key: "record", label: "사진 기록", icon: "camera", primary: true }
    : isBookCategory(pet.category)
    ? { key: "record", label: "독서 인증", icon: "book", primary: true }
    : isSajuCategory(pet.category)
      ? { key: "record", label: "오늘 기운", icon: "sparkle", primary: true }
      : { key: "record", label: "할 일", icon: "list", primary: true };
  return [
    { key: "chat", label: "대화", icon: "chat" },
    record,
    { key: "more", label: "더보기", icon: "more" },
    inRoom ? { key: "decor", label: "꾸미기", icon: "pencil" } : { key: "room", label: "방", icon: "door" },
  ];
}

/** "텃밭에 물 주는 중" or fallback routine doing-line for the name tag. */
export function doingLine(state: AgentLifeState | null, now: Date = new Date()): string {
  if (!state) return "";
  if (state.activity?.label && new Date(state.activity.endsAt).getTime() > now.getTime()) {
    return state.activity.label;
  }
  const map: Record<string, string> = {
    sleep: "쿨쿨 자는 중",
    wake: "기지개 켜는 중",
    morning: "산책하는 중",
    meal: "밥 먹는 중",
    rest: "느긋하게 쉬는 중",
    evening: "하늘 보는 중",
  };
  return map[state.routineSlot] ?? "";
}

const HALF = RING_BUTTON / 2;

/** Visible world between the HUD pieces (header above, today card / room dock below), in stage coordinates. */
/** Uncovered world area in stage px (stage is full-bleed, so stage px = viewport px). */
function worldBounds(stage: HTMLElement): RingBounds {
  const s = stage.getBoundingClientRect();
  const ins = measureWorldInsets();
  return {
    left: ins.left + 8 - s.left,
    right: s.width - ins.right - 8,
    top: ins.top + 4 - s.top,
    bottom: s.height - ins.bottom - 4,
  };
}

/**
 * DOM action ring around the tapped pet. The engine reports the body centre + sprite radius every frame
 * (getPetScreenAnchor); the ring re-tracks it while the camera eases (panToPet is started on tap).
 * One name label only: ours. The engine hides its own tag through setPetFocus.
 */
export function ActionRing({
  pet,
  inRoom,
  onAction,
  onClose,
}: {
  pet: PetSummary;
  inRoom: boolean;
  onAction: (key: RingAction["key"]) => void;
  onClose: () => void;
}) {
  const { api } = useVillage();
  const { now } = useSession();
  const life = useLifeState(pet.id);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<(HTMLDivElement | null)[]>([]);
  const tagRef = useRef<HTMLDivElement | null>(null);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    api?.setPetFocus?.(pet.id);
    return () => api?.setPetFocus?.(null);
  }, [api, pet.id]);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const root = rootRef.current;
      const stage = root?.parentElement;
      const a = api?.getPetScreenAnchor(pet.id);
      if (root && stage && a) {
        const l = layoutRing(a, worldBounds(stage));
        l.buttons.forEach((b, i) => {
          const el = btnRefs.current[i];
          if (!el) return;
          el.style.transform = `translate3d(${b.x - HALF}px, ${b.y - HALF}px, 0)`;
          // labels go above buttons in the upper part of the ring so they never cover the pet
          el.dataset.above = b.y < l.cy - l.r * 0.5 ? "1" : "0";
        });
        if (tagRef.current) tagRef.current.style.transform = `translate3d(${l.tag.x}px, ${l.tag.y}px, 0) translateX(-50%)`;
        root.style.opacity = a.visible ? "1" : "0";
        root.style.setProperty("--origin-x", `${a.x}px`);
        root.style.setProperty("--origin-y", `${a.y}px`);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [api, pet.id]);

  const close = () => {
    setClosing(true);
    window.setTimeout(onClose, 120);
  };

  const actions = ringActions(pet, inRoom);
  const color = categoryColor(pet.category);
  const next = upcomingAgenda(life?.agenda, now);
  const nextLine = next
    ? `다음: ${formatKstTime(next.at)} ${next.intent}`
    : life?.nextEvent
      ? `다음: ${formatKstTime(life.nextEvent.at)} ${SLOT_LABEL[life.nextEvent.slot]}`
      : null;

  return (
    <>
      <button type="button" className="rs-ring-scrim" aria-label="닫기" onClick={close} />
      <div
        ref={rootRef}
        className={`rs-aring ${closing ? "is-closing" : ""}`}
        style={{ "--pet-color": color } as React.CSSProperties}
        role="menu"
        aria-label={`${pet.name} 행동`}
      >
        {actions.map((a, i) => (
          <div
            key={a.key}
            ref={(el) => {
              btnRefs.current[i] = el;
            }}
            className="rs-aring__slot"
          >
            <button
              type="button"
              role="menuitem"
              className={`rs-aring__btn ${a.primary ? "is-primary" : ""}`}
              style={{ animationDelay: `${i * 30}ms` }}
              onClick={() => {
                haptic("tap");
                onAction(a.key);
              }}
            >
              <Icon name={a.icon} size={22} stroke={2} />
              <span>{a.label}</span>
            </button>
          </div>
        ))}
        <div ref={tagRef} className="rs-aring__tag">
          <strong className="rs-pixel">{pet.name}</strong>
          <span>{doingLine(life, now)}</span>
          {nextLine ? <em>{nextLine}</em> : null}
        </div>
      </div>
    </>
  );
}
