export type {
  SpeciesId,
  FormStage,
  Rarity,
  AnimState,
  PetTraits,
  PetGenome,
  PetWearables,
} from "@respec/pixel-engine";

export type PetTrack = "goal" | "life";
export type GoalCategory = "study" | "cert" | "diet" | "meal" | "book" | "travel" | "bucket" | "custom";
export type LifeCategory = "saju" | "compat" | "love" | "weather" | "custom_life";
export type PetCategory = GoalCategory | LifeCategory;
export type TimePeriod = "morning" | "day" | "sunset" | "night";

export type UserEventType =
  | "task_completed"
  | "pet_evolved"
  | "pet_updated"
  | "room_updated"
  | "desktop_toggled"
  | "proactive_message"
  | "meal_logged"
  | "reading_logged"
  | "water_logged"
  | "life_state_changed"
  | "inbox_updated"
  | "weather_updated"
  // v4 game loop (docs/v4/plan.md)
  | "pet_progressed"
  | "ritual_updated"
  | "collection_unlocked"
  | "gift_found"
  | "commitment_updated";

export interface UserEvent {
  type: UserEventType;
  nickname: string;
  petId?: number;
  payload?: Record<string, unknown>;
  ts: string;
}

export type CatalogItemType = "room_theme" | "furniture" | "wearable";
export type WearableSlot = "head" | "face" | "back";

export interface CatalogItem {
  id: string;
  name: string;
  type: CatalogItemType;
  price: number;
  category: PetCategory | "all";
  description: string;
  slot?: WearableSlot;
  emitsLight?: boolean;
  paletteHex?: string;
  /** v4: which wallet pays (clovers = rare decor/collection only, never purchasable with money). */
  currency?: "points" | "clovers";
  /** v4: where it goes. */
  zone?: "room" | "yard" | "wearable";
}

export interface StarterFurniturePlacement {
  itemId: string;
  x: number;
  y: number;
  rotation: 0 | 90 | 180 | 270;
}

export interface StarterRoomConfig {
  themeId: string;
  furniture: StarterFurniturePlacement[];
}
