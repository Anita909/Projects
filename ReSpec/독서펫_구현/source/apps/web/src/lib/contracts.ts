/**
 * Shared contracts between the v3 workstreams (app shell, 3D village, life engine, desktop).
 * Spec: docs/superpowers/specs/2026-12-05-respec-living-pets-design.md §9, §10.1, §10.2.
 * Change only by agreement: every workstream codes against these names.
 */
import type { PetCategory, TimePeriod } from "./types";

export type RoutineSlot = "sleep" | "wake" | "morning" | "meal" | "rest" | "evening";

export type VillageLocation = "home" | "plaza" | "garden" | "observatory" | "kitchen";

/** GET /api/pets/[id]/life-state?nickname= → { ok: true, state: PetLifeStateDto } */
export interface PetLifeStateDto {
  petId: number;
  mood: number; // 0..100
  energy: number; // 0..100
  routineSlot: RoutineSlot;
  location: VillageLocation;
  nextEvent: { slot: RoutineSlot; at: string } | null; // ISO
  lastContactAt: string | null;
  contactsToday: number;
  /** Pet's own plan for today (agent). Optional until W4 lands. */
  agenda?: {
    at: string;
    intent: string;
    why?: string;
    /** Kept for compatibility: true only when status === "done". */
    done: boolean;
    /** v4: honest completion. Time passing never makes an item "done". */
    status?: AgendaStatus;
    commitmentId?: number | null;
  }[];
  /** Last autonomous action and why (agent transparency). */
  lastAction?: { tool: string; reason: string; at: string; source: "agent" | "rules" };
  /** Current life-sim activity and needs (optional until the activity system lands). */
  activity?: PetActivityDto | null;
  needs?: PetNeedsDto;
  /** Real weather at the owner's location (cached; null until first fetch). */
  weather?: WeatherNowDto | null;
}

/** GET /api/inbox?nickname= → { ok: true, threads: InboxThreadDto[], unreadTotal: number } */
export interface InboxThreadDto {
  petId: number;
  petName: string;
  species: string;
  formStage: number;
  category: PetCategory;
  lastMessage: {
    id: number;
    content: string;
    isProactive: boolean;
    createdAt: string;
    reason?: string | null;
  } | null;
  unread: number;
}

/** POST /api/inbox/read { nickname, petId } → { ok: true } (marks the pet's thread read) */

/** POST /api/push/subscribe { nickname, subscription: PushSubscriptionJSON } → { ok: true }
 *  GET  /api/push/public-key → { ok: true, publicKey: string | null } */

/** Dev clock (only when DEV_CLOCK=1). GET /api/dev/clock → { ok, at: ISO, overridden: boolean, enabled: boolean }
 *  POST /api/dev/clock { at: ISO | null } → same shape; also runs one life-engine evaluation immediately. */
export interface DevClockDto {
  at: string;
  overridden: boolean;
  enabled: boolean;
}

/** Input the app shell passes to the 3D engine for the village. */
export interface VillagePetInput {
  id: number;
  name: string;
  species: string;
  formStage: number;
  category: PetCategory;
  location: VillageLocation;
  routineSlot: RoutineSlot;
  hasUnread: boolean; // shows "!" above the pet
  /** v4: appearance parity with the 2D avatar (rare palettes, traits, worn items). */
  genome?: { paletteId: string; rarity: string; traits: string[] } | null;
  wearables?: { head: string | null; face: string | null; back: string | null } | null;
  /** v4: bond level 1..10 (engine may show small flourishes at higher bond). */
  bondLevel?: number;
  /** Current life-sim activity (from PetLifeStateDto.activity) for the engine to animate. */
  activity?: {
    kind: PetActivityKind;
    spot: ActivitySpot;
    emote?: string | null;
    thought?: string | null;
    withPetId?: number | null;
    /** v4: short spoken line for pet-to-pet ping-pong (반말, ≤20 chars, no emoji). */
    dialogueLine?: string | null;
    /** v4: shared plan between pets (BE-1 society). */
    sharedPlanId?: number | null;
    role?: string | null;
  } | null;
}

/** Public API of the 3D engine used by the app shell (implemented in src/scene/village/VillageApi.ts). */
export interface VillageEngineApi {
  setVillagePets(pets: VillagePetInput[]): void;
  focusHouse(petId: number): Promise<void>;
  enterRoom(petId: number): Promise<void>;
  exitRoom(): Promise<void>;
  onPetTap(cb: (petId: number) => void): () => void;
  onHouseTap(cb: (petId: number) => void): () => void;
  onEmptyLotTap(cb: () => void): () => void;
  setTimeOverride(period: TimePeriod | null): void;
  playReaction(petId: number, kind: "happy" | "eat" | "drink" | "levelup"): void;
  dispose(): void;
  // UX spec §12.5 — P0
  /** Screen position of the pet. x,y = visual centre of the pet's body (CSS px); radius = half the
   *  on-screen sprite height (CSS px) so the action ring can sit around the body without covering it. */
  getPetScreenAnchor(petId: number): { x: number; y: number; visible: boolean; radius?: number } | null;
  /** Highlight one pet (null = none): engine hides its own name tag for it while the app shows the ring. */
  setPetFocus?(petId: number | null): void;
  /** Full-bleed canvas under floating panels: CSS-px insets of the area the world is framed into.
   *  Home framing, focusHouse and panToPet (screenYRatio is measured inside this area) respect it. */
  setViewportInsets?(insets: { top: number; right: number; bottom: number; left: number }): void;
  panToPet(petId: number, screenYRatio?: number): Promise<void>;
  playHouseBuild(petId: number): Promise<void>;
  // Room decorating (P0: grid + highlight, P1: ghost mesh)
  setDecorMode(on: boolean): void;
  setDecorGhost(
    g: { itemId: string; x: number; y: number; rotation: 0 | 90 | 180 | 270; valid: boolean } | null
  ): void;
  setDecorPreview(draft: {
    themeId: string | null;
    items: { key: string; itemId: string; x: number; y: number; rotation: 0 | 90 | 180 | 270 }[];
  }): void;
  selectDecorItem(key: string | null): void;
  onDecorTileTap(cb: (x: number, y: number) => void): () => void;
  onDecorItemTap(cb: (key: string) => void): () => void;
  // P1
  /** Real-world weather at the user's location (weather sync). Engine animates transitions (~3 s). */
  setWeather?(w: { condition: WeatherCondition; intensity: number; windKmh?: number } | null): void;
  /** Real sunrise/sunset (ISO) so lighting follows the actual sun continuously instead of 4 fixed periods. */
  setSunTimes?(sunrise: string, sunset: string): void;
  /** Dev clock (W3 addition): the scene's "now" as ISO, running forward from there; null = real time. */
  setClockTime?(iso: string | null): void;
  setHouseDecor?(
    petId: number,
    decor: { skinId: string; yard?: { itemId: string; x: number; z: number; rotation: number }[] }
  ): void;
  // v4 (docs/v4/plan.md)
  /** Real calendar season / 24 solar terms / festival (from GET /api/season/now). */
  setSeason?(s: { season: Season; solarTermKey: string; festivalId: string | null }): void;
  /** Gifts pets brought home (shown in front of the pet's house until claimed). */
  setGifts?(gifts: { id: number; petId: number; itemKey: string }[]): void;
  onGiftTap?(cb: (giftId: number) => void): () => void;
  /** Today's world collectibles spawned on the island (tap to collect). */
  setCollectibles?(items: { id: number; itemKey: string; tileX: number; tileZ: number }[]): void;
  onCollectibleTap?(cb: (id: number) => void): () => void;
  /** Plaza notice board (opens today's 한판 / news). */
  onBoardTap?(cb: () => void): () => void;
  /** 64px pixel thumbnail (data URL) of a catalog item for drawers and the collection book. */
  renderItemThumbnail?(itemId: string, size?: number): Promise<string | null>;
  setAudioEnabled?(on: boolean): void;
  /** Pixel-framed PNG (data URL) of the current view. */
  capturePostcard?(): Promise<string | null>;
  /** Room context (fe2a rooms + fe2c VillageApi): today's foods/water and the day's dominant saju element. */
  setMealContext?(petId: number, ctx: { foods?: string[]; water?: { ml: number; goalMl: number; cupMl: number } | null }): void;
  setSajuElement?(petId: number, element: string | null): void;
  // Yard decorating on the house front (fe2c)
  setYardEditMode?(petId: number | null): void;
  setYardGhost?(g: { itemId: string; x: number; z: number; rotation: 0 | 90 | 180 | 270; valid: boolean } | null): void;
  onYardTileTap?(cb: (x: number, z: number) => void): () => void;
  // 별숲 한판 plaza moment
  setPlazaClashState?(result: { ownerTotal: number; outcome: "ahead" | "tied" | "behind" } | null): void;
  playPlazaCelebration?(result: { ownerTotal: number; outcome: "ahead" | "tied" | "behind" }): Promise<void>;
  setReducedMotion?(on: boolean): void;
  // ── 꾸미기 스튜디오 v4.1 (docs/v4/decor-plan.md): pointer drag & drop for room and yard.
  // The app owns the draft (single source of truth); the engine renders it and reports gestures.
  /** Enter/leave the studio for one pet's room or yard: frames the camera, shows the grid, moves the pet aside. */
  setDecorScope?(s: { scope: DecorScope; petId: number } | null): void;
  /** Render the pending (unsaved) layout. themeId only for room, skinId only for yard. */
  setDecorDraft?(draft: DecorDraftDto): void;
  /** Start dragging a drawer item under the pointer (call from the drawer item's pointerdown).
   *  The engine follows that pointer until release and then emits onDecorDrop. */
  beginDecorDrag?(itemId: string, pointer: { clientX: number; clientY: number; pointerId: number }, rotation?: DecorRotation): void;
  /** Rotate the item being dragged (or the selected one) by 90°. */
  rotateDecorDrag?(): void;
  cancelDecorDrag?(): void;
  /** Live ghost state while dragging; null when the pointer is outside the placeable area. */
  onDecorDragMove?(cb: (e: DecorDragEvent | null) => void): () => void;
  /** Released over the grid. valid=false means the app should snap the item back. */
  onDecorDrop?(cb: (e: DecorDragEvent) => void): () => void;
  /** User pressed on an already placed item (tap = select, drag = the engine starts moving it and later emits onDecorDrop with sourceKey). */
  onDecorPickUp?(cb: (e: { scope: DecorScope; key: string; itemId: string; dragging: boolean }) => void): () => void;
  /** Highlight a placed item (selection ring + action anchor for the floating toolbar). */
  setDecorSelection?(key: string | null): void;
  /** Screen anchor of a placed item so the app can float a small toolbar (rotate / store / move) above it. */
  getDecorItemScreenAnchor?(key: string): { x: number; y: number; visible: boolean } | null;
}

/** Chat message items (GET /api/pets/[id]/chat) gain optional agent transparency fields (UX §12.1). */
export interface AgentReasonFields {
  agentReason?: string | null;
  agentSource?: "agent" | "rules" | null;
}

/** Category → recommended designer species (others remain selectable). */
export const RECOMMENDED_SPECIES: Partial<Record<PetCategory, string[]>> = {
  saju: ["spirit", "owl", "deer", "axolotl"],
  weather: ["penguin", "redpanda", "cat", "tiger"],
  meal: ["panda", "koala", "penguin", "puppy"],
  book: ["rabbit", "owl", "cat", "deer"],
};

/** Max pets shown on the desktop at once (spec §10.2). */
export const MAX_DESKTOP_PETS = 2;

/** Pet life-sim activities (spec addendum 2026-12-05: pets live their own life in village and room). */
export type PetActivityKind =
  | "sleep" | "nap" | "cook" | "eat" | "tidy_home" | "decorate"
  | "garden" | "water_plants" | "fish" | "read" | "stargaze" | "stroll"
  | "chat_friend" | "visit_friend" | "exercise" | "daydream";

/** Named interaction spots the 3D engine places props at. "room:*" spots are inside the pet's room. */
export type ActivitySpot =
  | "home_door" | "kitchen_stove" | "garden_bed" | "well" | "pier" | "bench" | "plaza_fountain"
  | "observatory_scope" | "beach" | "flower_field" | "friend_door"
  | "room:bed" | "room:table" | "room:stove" | "room:desk" | "room:center";

export interface PetActivityDto {
  kind: PetActivityKind;
  /** Short Korean present-tense label for UI, e.g. "텃밭에 물 주는 중" */
  label: string;
  /** Where it happens: village spot or inside the pet's room. */
  spot: ActivitySpot;
  startedAt: string; // ISO
  endsAt: string; // ISO
  withPetId?: number | null;
  /** Pixel emote id shown above the pet: food|book|zzz|star|heart|music|leaf|fish|sparkle|sweat */
  emote?: string | null;
  /** Optional one-line inner thought (반말, ≤24 chars) */
  thought?: string | null;
  source: "agent" | "rules";
  /** v4: short spoken line for pet-to-pet ping-pong (반말, ≤20 chars, no emoji). */
  dialogueLine?: string | null;
  /** v4: shared plan between pets (BE-1 society). */
  sharedPlanId?: number | null;
  role?: string | null;
}

export interface PetNeedsDto {
  hunger: number; // 0..100 (100 = full)
  energy: number;
  fun: number;
  social: number;
}

/** GET /api/pets/[id]/diary?nickname=&limit= → { ok, entries: PetDiaryEntryDto[] } */
export interface PetDiaryEntryDto {
  id: number;
  at: string;
  kind: PetActivityKind | "user_event";
  text: string; // Korean, third person: "콩이가 텃밭에 물을 줬어"
}

/** Weather pet + village weather sync (2026-12-05 addendum). Source: Open-Meteo (dev/demo; swap to 기상청 for commercial). */
export type WeatherCondition =
  | "clear" | "partly_cloudy" | "cloudy" | "fog" | "drizzle" | "rain" | "heavy_rain" | "snow" | "thunder";

export type AirGrade = "좋음" | "보통" | "나쁨" | "매우나쁨";

export interface WeatherNowDto {
  locationName: string; // e.g. "서울"
  condition: WeatherCondition;
  intensity: number; // 0..1 (precipitation/cloud strength for rendering)
  temperatureC: number;
  feelsLikeC?: number | null;
  precipitationMm: number;
  cloudCover: number; // 0..100
  windKmh?: number | null;
  isDay: boolean;
  sunrise: string; // ISO, today
  sunset: string; // ISO, today
  pm10?: number | null;
  pm25?: number | null;
  airGrade?: AirGrade | null;
  updatedAt: string; // ISO
}

export interface WeatherForecastDto {
  hourly: { at: string; temperatureC: number; precipitationProbability: number; condition: WeatherCondition }[]; // next 24 h
  daily: {
    date: string; // YYYY-MM-DD (KST)
    minC: number;
    maxC: number;
    precipitationProbabilityMax: number;
    condition: WeatherCondition;
    sunrise: string;
    sunset: string;
  }[]; // 3 days
}

/** GET /api/weather?nickname= → { ok, now: WeatherNowDto | null, forecast: WeatherForecastDto | null, location: UserLocationDto } */
export interface UserLocationDto {
  name: string;
  lat: number; // rounded to 0.1°
  lon: number;
  source: "city" | "device";
  outingTime: string | null; // "HH:MM" KST, for umbrella alerts
}

// ───────────────────────── v4 contracts (docs/v4/plan.md) ─────────────────────────
// Owners: BE-1 = agent/commitments/decisions/preferences/memories; BE-2 = progression/rituals/season/collections/gifts/wallet.

export type AgendaStatus = "planned" | "waiting" | "done" | "missed" | "skipped";

/** A small promise the pet made with the owner that carries across days. */
export type CommitmentStatus =
  | "proposed" | "accepted" | "running" | "waiting" | "succeeded" | "skipped" | "expired" | "failed" | "cancelled";

/** GET /api/pets/[id]/commitments?nickname= → { ok, commitments: CommitmentDto[] }
 *  POST /api/pets/[id]/commitments { nickname, commitmentId, action: "accept" | "snooze" | "cancel" } → { ok, commitment } */
export interface CommitmentDto {
  id: number;
  petId: number;
  title: string; // "점심 사진 남기기"
  goal: string | null; // "이번 주 점심 기록 3번"
  windowStart: string; // ISO
  windowEnd: string; // ISO
  status: CommitmentStatus;
  progress: { done: number; target: number } | null;
  nextCheckAt: string | null;
  /** What proved it (e.g. "12:41 점심 기록"), only when succeeded. */
  evidence: string | null;
  createdAt: string;
  acceptedAt: string | null;
}

/** Why a pet acted (or stayed quiet). GET /api/pets/[id]/decisions/[messageId]?nickname= → { ok, decision } */
export interface DecisionReceiptDto {
  id: number;
  petId: number;
  at: string;
  intent: string; // "lunch_checkin"
  reason: string; // one-line Korean (해요체)
  source: "agent" | "rules";
  evidence: { kind: string; label: string; observedAt?: string | null }[]; // label: "오늘 점심 기록 0건"
  policyChecks: string[]; // "하루 연락 1/4", "조용한 시간 아님"
  result: "sent" | "inbox_only" | "deferred" | "coalesced" | "dropped" | "waited";
  nextCheckAt: string | null;
  commitmentId: number | null;
  canReduce: boolean;
}

export type AutonomyLevel = "quiet" | "balanced" | "proactive";

/** GET/PATCH /api/pets/[id]/preferences { nickname, ...partial } → { ok, preferences } */
export interface PetPreferencesDto {
  autonomyLevel: AutonomyLevel;
  quietStartHour: number; // 0..23 KST, default 23
  quietEndHour: number; // default 7
  mutedIntents: { intent: string; label: string; until: string }[];
}

/** GET/POST/PATCH/DELETE /api/pets/[id]/memories → { ok, memories: PetMemoryDto[] } (always the full list; DELETE takes JSON body { nickname, memoryId }) */
export interface PetMemoryDto {
  id: number;
  content: string; // "사진으로 남기는 게 편하대"
  kind: "fact" | "preference" | "reflection" | "hypothesis";
  source: "owner" | "pet";
  createdAt: string;
  editable: boolean;
}

/** GET /api/pets/[id]/progression?nickname= → { ok, progression } */
export interface PetProgressionDto {
  petId: number;
  level: number;
  xp: number;
  xpToNext: number;
  bondLevel: number; // 1..10
  bondXp: number;
  bondToNext: number;
  formStage: number;
  nextFormHint: string | null; // "밤에 기록을 3번 더 하면 별빛 형질"
  /** Recent sources of growth for the UI: "식사 기록 +12" */
  recent: { label: string; xp: number; bondXp: number; at: string }[];
}

export type RitualLampId = "energy" | "meal" | "talk";

/** Daily 3-lamp ritual with forgiving streak. GET /api/rituals/today?nickname= ; POST /api/rituals/weekly-claim { nickname } */
export interface RitualTodayDto {
  date: string; // YYYY-MM-DD KST
  lamps: { id: RitualLampId; label: string; done: boolean; petId: number | null; hint: string }[];
  /** Days in a row with at least one lamp lit (shields cover missed days). */
  warmth: number;
  shields: number; // 0..2, refills weekly
  week: { date: string; lit: number; shielded: boolean }[]; // Mon..Sun
  weeklyClaimable: boolean;
  welcomeBack: boolean; // returning after a gap: warm copy, small bonus
}

export type Season = "spring" | "summer" | "autumn" | "winter";

/** GET /api/season/now → { ok, season: SeasonDto } */
export interface SeasonDto {
  date: string;
  season: Season;
  solarTerm: { key: string; name: string; startsAt: string };
  nextSolarTerm: { key: string; name: string; startsAt: string; daysLeft: number };
  holiday: { key: string; name: string } | null;
  festivalId: string | null; // e.g. "chuseok_lanterns", "dongji_patjuk", "first_snow"
}

export type CollectionKind = "creature" | "constellation" | "seasonal" | "food" | "keepsake" | "saju_card";

export interface CollectionEntryDto {
  kind: CollectionKind;
  itemKey: string;
  name: string;
  rarity: 1 | 2 | 3;
  count: number;
  discoveredAt: string;
  note: string | null; // pet's memo: "비 오는 날 강가에서 콩이가 찾았어"
  petId: number | null;
}

/** GET /api/collections?nickname= → { ok, entries, catalog } (catalog lists undiscovered slots with hints) */
export interface CollectionDto {
  entries: CollectionEntryDto[];
  catalog: { kind: CollectionKind; itemKey: string; name: string; rarity: 1 | 2 | 3; hint: string; seasonal: Season | null }[];
}

/** Gifts pets bring home after activities. GET /api/gifts?nickname= ; POST /api/gifts/[id]/claim { nickname } → { ok, entry, reward } */
export interface PetGiftDto {
  id: number;
  petId: number;
  itemKey: string;
  name: string;
  note: string;
  foundAt: string;
  claimed: boolean;
}

export interface RewardDto {
  points: number;
  clovers: number;
  xp?: number;
  bondXp?: number;
}

/** Wallet: points (별조각) and clovers (네잎, rare decor/collection only). Never purchasable. */
export interface WalletDto {
  points: number;
  clovers: number;
}

/** Daily items spawned on the island. GET /api/village/collectibles?nickname= → { ok, date, collectibles: WorldCollectibleDto[] }
 *  POST /api/village/collectibles/collect { nickname, collectibleId } → { ok, collectibleId, entry: CollectionEntryDto, reward: RewardDto } */
export interface WorldCollectibleDto {
  id: number;
  itemKey: string;
  kind: CollectionKind;
  name: string;
  rarity: 1 | 2 | 3;
  tileX: number;
  tileZ: number;
}

/** 별숲 한판 (daily star-gathering card round). GET /api/clash/today?nickname= → { ok, ...ClashTodayDto, today: ClashTodayDto }
 *  POST /api/clash/play { nickname, draftCardId, benchKeys } → { ok, ...(see lib/cards/service.ts playClash) }
 *  House/yard decor: GET/PATCH /api/pets/[id]/house-decor → HouseDecorDto. Source of truth: lib/cards/types.ts (BE-2). */
export type {
  ClashElement,
  ClashCardSource,
  ClashCardDto,
  ClashEventDto,
  ClashRoundDto,
  ClashResultDto,
  ClashTodayDto,
} from "./cards/types";

export interface HouseDecorDto {
  skinId: string;
  yard: { id?: number; itemId: string; x: number; z: number; rotation: 0 | 90 | 180 | 270 }[];
}

/** Weekly recap. GET /api/recap/weekly?nickname=&week=YYYY-MM-DD (KST Monday) → { ok, recap: WeeklyRecapDto }. Source: lib/recap.ts (BE-2). */
export type { WeeklyRecapDto } from "./recap";

// ───────────────────────── 대화 UI v4.2: A2UI-lite (docs/v4/chat-a2ui-plan.md) ─────────────────────────
// Inspired by Google's A2UI: the pet (agent) sends a declarative surface; each client (web chat, Mac chat)
// renders it with its own native components. No code is sent, only data from a fixed catalog.

export interface ChatActionDto {
  /** send_message {text} · open_sheet {sheet, petId?} · commitment {id, action} · log_water {} ·
   *  set_outing_time {time?} · submit {formId} (uses the surface data model) · show_day {offset} */
  name: string;
  context?: Record<string, unknown>;
}

export type ChatComponentDto = { id: string } & (
  | { type: "Card"; children: string[]; tone?: "saju" | "weather" | "meal" | "neutral" }
  | { type: "Column" | "Row"; children: string[]; gap?: "s" | "m" }
  | { type: "Text"; text: string; style?: "title" | "body" | "caption" | "emphasis" }
  | { type: "Stat"; label: string; value: string; hint?: string }
  | { type: "Meter"; label: string; value: number; tone?: "good" | "calm" | "warn" } // value 0..1
  | { type: "Timeline"; items: { time: string; label: string; icon?: string; emphasis?: boolean }[] }
  | { type: "Chips"; options: { label: string; action: ChatActionDto; icon?: string }[]; layout?: "row" | "tiles" } // tiles = 2×2 big picks that send at once
  | { type: "Button"; label: string; action: ChatActionDto; variant?: "primary" | "secondary" }
  | { type: "ChoicePicker"; bind: string; options: { value: string; label: string }[]; multiple?: boolean; label?: string }
  | { type: "Stepper"; bind: string; min: number; max: number; step: number; label: string; unit?: string }
  | { type: "TextField"; bind: string; placeholder?: string; label?: string }
  | { type: "Divider" }
  // v4.3 additions for pet-specific chat rooms
  | { type: "DateField"; bind: string; label?: string; min?: string; max?: string } // YYYY-MM-DD
  | { type: "TimeField"; bind: string; label?: string; stepMinutes?: number } // HH:MM
  | { type: "SearchSelect"; bind: string; label?: string; placeholder?: string; source: "foods"; multiple?: boolean }
  | { type: "Cups"; label: string; filled: number; total: number; action?: ChatActionDto } // water glasses; tap = action
  | { type: "Slots"; items: { label: string; state: "done" | "empty" | "now"; caption?: string; icon?: string; action?: ChatActionDto }[]; layout?: "strip" | "wrap" } // strip = 7 equal columns, never wraps // meal slots, day strip
);

/** One renderable surface attached to a pet message. Components are a flat list (adjacency by id). */
export interface ChatSurfaceDto {
  version: "a2ui-lite/1";
  surfaceId: string;
  root: string;
  components: ChatComponentDto[];
  /** Data model the inputs bind to (bind = key). Sent back with "submit" actions. */
  data?: Record<string, string | number | boolean | string[] | null>;
  /** Once acted on, clients show the surface read-only with this caption (e.g. "수락했어요"). */
  resolved?: { label: string; at: string } | null;
}

/** POST /api/pets/[id]/chat/action { nickname, messageId, surfaceId, action, data? }
 *  → same response shape as POST /api/pets/[id]/chat (reply, replyParts, surface?, …). Chat history items
 *  (GET /api/pets/[id]/chat) carry `surface?: ChatSurfaceDto | null`; replies may also carry `suggestions?: ChatActionDto-labelled chips`. */
export interface ChatSuggestionDto {
  label: string;
  action: ChatActionDto;
}
// ───────────────────────── 꾸미기 스튜디오 v4.1 ─────────────────────────
export type DecorScope = "room" | "yard";
export type DecorRotation = 0 | 90 | 180 | 270;

export interface DecorDraftItem {
  /** Stable key: placed row id as string, or "new:<n>" for items placed in this session. */
  key: string;
  itemId: string;
  x: number;
  y: number; // room: tile row, yard: tile z
  rotation: DecorRotation;
}

export interface DecorDraftDto {
  scope: DecorScope;
  petId: number;
  items: DecorDraftItem[];
  themeId?: string | null; // room only
  skinId?: string | null; // yard only (house skin)
}

export interface DecorDragEvent {
  scope: DecorScope;
  itemId: string;
  /** null when dragged from the drawer; the draft key when moving a placed item. */
  sourceKey: string | null;
  x: number;
  y: number;
  rotation: DecorRotation;
  valid: boolean;
  /** Pointer position in CSS px (lets the app show "drop on the drawer to put away"). */
  clientX: number;
  clientY: number;
}

/** 꾸미기 스튜디오 v4.1 APIs (BE-2, source of truth lib/decor/types.ts):
 *  GET/PUT /api/pets/[id]/decor { nickname, scope, themeId?, skinId?, items } → DecorSaveResultDto (400 with per-item errors)
 *  GET /api/decor/inventory?nickname=&scope= → DecorInventoryResponseDto
 *  PUT /api/pets/[id]/wearables { nickname, head, face, back, allowSwap? } → WearablesPutResultDto
 *  GET /api/shop → ShopCatalogResponseDto ; POST /api/shop/buy → ShopBuyStudioResultDto */
export type {
  DecorItemErrorDto,
  DecorSaveResultDto,
  DecorInventoryItemDto,
  DecorInventoryResponseDto,
  WearablesPutInputDto,
  WearablesPutResultDto,
  ShopItemDetailDto,
  ShopCategoryGroupDto,
  ShopCatalogResponseDto,
  ShopBuyStudioResultDto,
} from "./decor/types";

/** v4.3 pet-specific chat room (A2UI-lite). GET /api/pets/[id]/chat/home?nickname= → { ok, home: ChatRoomHomeDto }
 *  Refetch on SSE meal_logged / water_logged / weather_updated / life_state_changed / ritual_updated.
 *  GET /api/foods/search?nickname=&q= → { ok, items: { code, name, servingLabel }[] } (SearchSelect source "foods"). */
export interface ChatRoomHomeDto {
  /** Pinned "오늘" board at the top of the chat (collapsible). */
  board: ChatSurfaceDto;
  /** Pet-specific tool tray above the composer; tapping opens the tool's surface inline (as a pending user-side card). */
  tools: { id: string; label: string; icon: string; surface: ChatSurfaceDto | null; action?: ChatActionDto }[];
}
