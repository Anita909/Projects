"use client";

import { createContext, useContext } from "react";
import type { MealDraftDto } from "@/lib/apiClient";
import type { SajuTab } from "./sheetUrl";

export type LegacyPanelKind = "meal" | "book" | "life" | "goal" | "evolution" | "shop";
export type ChatAutoAction = "camera" | "saju" | null;

export interface ConfirmOptions {
  title: string;
  body?: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Optional third choice (e.g. "저장 안 함"). Resolves "alt". */
  altLabel?: string;
  tone?: "primary" | "danger";
}

export interface SheetsApi {
  openChat: (petId: number, opts?: { action?: ChatAutoAction }) => void;
  /** H2 빠른 보기 */
  openPet: (petId: number) => void;
  /** H4 오늘 시트 */
  openToday: () => void;
  openPanel: (kind: LegacyPanelKind, petId: number | null, opts?: { draft?: MealDraftDto | null }) => void;
  openInstall: () => void;
  /** 사주 시트 (오늘·원국·대운·기간·궁합). Tab changes replace the URL entry. */
  openSaju: (petId: number, tab?: SajuTab) => void;
  /** 날씨 시트 (?weather=1): now, next 24 h, 3 days, sun, location & outing time. */
  openWeather: () => void;
  /** 별숲 도감 시트 (?collection=1) */
  openCollection?: () => void;
  /** 펫 선물 시트 (?gift=1 or gift id) */
  openGift?: (giftId?: number) => void;
  confirm: (opts: ConfirmOptions) => Promise<"confirm" | "alt" | "cancel">;
  closeAll: () => void;
}

export const SheetsContext = createContext<SheetsApi>({
  openChat: () => {},
  openPet: () => {},
  openToday: () => {},
  openPanel: () => {},
  openInstall: () => {},
  openSaju: () => {},
  openWeather: () => {},
  confirm: async () => "cancel",
  closeAll: () => {},
});

export function useSheets() {
  return useContext(SheetsContext);
}
