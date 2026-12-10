import type { PetCategory } from "@/lib/types";
import { isBookCategory, isMealCategory, isSajuCategory } from "./homeModel";

export function categoryColor(category: PetCategory | string): string {
  if (category === "weather") return "#2d8ccb";
  if (isBookCategory(category)) return "#a8743f";
  if (isSajuCategory(category)) return "#5b5fc7";
  if (isMealCategory(category)) return "#e2674f";
  return "#4f8a6b";
}

export function categoryLabel(category: PetCategory | string): string {
  if (category === "weather") return "날씨 펫";
  if (isBookCategory(category)) return "독서 펫";
  if (isSajuCategory(category)) return "사주 펫";
  if (isMealCategory(category)) return "식단 펫";
  const map: Record<string, string> = {
    study: "공부 펫",
    cert: "자격증 펫",
    diet: "건강 펫",
    travel: "여행 펫",
    bucket: "버킷리스트 펫",
    custom: "목표 펫",
  };
  return map[category] ?? "펫";
}

/** Room name shown in the room header ("별이의 관측실"). */
export function roomName(name: string, category: PetCategory | string): string {
  if (category === "weather") return `${name}의 기상대`;
  if (isBookCategory(category)) return `${name}의 서재`;
  if (isSajuCategory(category)) return `${name}의 관측실`;
  if (isMealCategory(category)) return `${name}의 부엌집`;
  return `${name}의 방`;
}
