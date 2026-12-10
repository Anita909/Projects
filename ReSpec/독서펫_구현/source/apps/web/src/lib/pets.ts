import { MAX_DESKTOP_PETS } from "./contracts";
import { prisma } from "./db";
import { SPECIES_IDS, STARTER_ROOM_BY_CATEGORY } from "./catalog";
import { publishUserEvent } from "./events";
import { checkRisk, fixedSafetyMessage, validateDietSafety } from "./safety";
import { ApiError } from "./users";
import type {
  FormStage,
  GoalCategory,
  LifeCategory,
  PetCategory,
  PetGenome,
  PetTrack,
  PetWearables,
  Rarity,
  SpeciesId,
} from "./types";

export const MAX_ACTIVE_PETS = 8;

const GOAL_CATEGORIES: readonly GoalCategory[] = [
  "study",
  "cert",
  "diet",
  "meal",
  "book",
  "travel",
  "bucket",
  "custom",
];
const LIFE_CATEGORIES: readonly LifeCategory[] = [
  "saju",
  "compat",
  "love",
  "weather",
  "custom_life",
];

export function computeLevelFromXp(xp: number): number {
  return Math.floor(Math.max(0, xp) / 50) + 1;
}

export interface PlacedFurnitureItem {
  id: number;
  itemId: string;
  x: number;
  y: number;
  rotation: number;
}

export interface PlacedYardItemSummary {
  id: number;
  itemId: string;
  x: number;
  z: number;
  rotation: number;
}

export interface PetRoomSummary {
  id: number;
  themeId: string;
  houseSkinId?: string;
  furniture: PlacedFurnitureItem[];
  yard?: PlacedYardItemSummary[];
}

export interface PetSummary {
  id: number;
  userId: number;
  track: PetTrack;
  category: PetCategory;
  name: string;
  species: SpeciesId;
  formStage: FormStage;
  rarity: Rarity;
  archetype: string;
  genome: PetGenome;
  wearables: PetWearables;
  xp: number;
  level: number;
  bondXp?: number;
  bondLevel?: number;
  streak: number;
  mood: string;
  isOnDesktop: boolean;
  lastProactiveAt: string | null;
  room: PetRoomSummary | null;
  createdAt: string;
  updatedAt: string;
}

function parseGenomeJson(
  raw: string,
  fallbackSpecies: SpeciesId,
  fallbackStage: FormStage,
  fallbackRarity: Rarity,
  fallbackArchetype: string
): PetGenome {
  try {
    return JSON.parse(raw) as PetGenome;
  } catch {
    return {
      species: fallbackSpecies,
      formStage: fallbackStage,
      paletteId: "default",
      rarity: fallbackRarity,
      traits: {
        headGear: "none",
        tailBack: "tail_1",
        auraWing: "none",
        eyes: "default",
        effect: "none",
      },
      archetype: fallbackArchetype,
    };
  }
}

export const PET_WITH_ROOM_INCLUDE = {
  room: {
    include: {
      furniture: { orderBy: { id: "asc" as const } },
      yardItems: { orderBy: { id: "asc" as const } },
    },
  },
} as const;

export function parseWearablesJson(raw: string): PetWearables {
  try {
    const parsed = JSON.parse(raw) as Partial<PetWearables>;
    return {
      head: parsed.head ?? null,
      face: parsed.face ?? null,
      back: parsed.back ?? null,
    };
  } catch {
    return { head: null, face: null, back: null };
  }
}

export function serializePet(pet: {
  id: number;
  userId: number;
  track: string;
  category: string;
  name: string;
  species: string;
  formStage: number;
  rarity: string;
  archetype: string;
  genomeJson: string;
  wearablesJson: string;
  xp: number;
  level: number;
  bondXp?: number;
  bondLevel?: number;
  streak: number;
  mood: string;
  isOnDesktop: boolean;
  lastProactiveAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  room?: {
    id: number;
    themeId: string;
    houseSkinId?: string;
    furniture: {
      id: number;
      itemId: string;
      x: number;
      y: number;
      rotation: number;
    }[];
    yardItems?: {
      id: number;
      itemId: string;
      x: number;
      z: number;
      rotation: number;
    }[];
  } | null;
}): PetSummary {
  const species = pet.species as SpeciesId;
  const formStage = (pet.formStage === 2 || pet.formStage === 3 ? pet.formStage : 1) as FormStage;
  const rarity = pet.rarity as Rarity;

  return {
    id: pet.id,
    userId: pet.userId,
    track: pet.track as PetTrack,
    category: pet.category as PetCategory,
    name: pet.name,
    species,
    formStage,
    rarity,
    archetype: pet.archetype,
    genome: parseGenomeJson(
      pet.genomeJson,
      species,
      formStage,
      rarity,
      pet.archetype
    ),
    wearables: parseWearablesJson(pet.wearablesJson),
    xp: pet.xp,
    level: pet.level,
    bondXp: pet.bondXp ?? 0,
    bondLevel: pet.bondLevel ?? 1,
    streak: pet.streak,
    mood: pet.mood,
    isOnDesktop: pet.isOnDesktop,
    lastProactiveAt: pet.lastProactiveAt ? pet.lastProactiveAt.toISOString() : null,
    room: pet.room
      ? {
          id: pet.room.id,
          themeId: pet.room.themeId,
          houseSkinId: pet.room.houseSkinId ?? "skin_default",
          furniture: pet.room.furniture.map((f) => ({
            id: f.id,
            itemId: f.itemId,
            x: f.x,
            y: f.y,
            rotation: f.rotation,
          })),
          yard: (pet.room.yardItems ?? []).map((y) => ({
            id: y.id,
            itemId: y.itemId,
            x: y.x,
            z: y.z,
            rotation: y.rotation,
          })),
        }
      : null,
    createdAt: pet.createdAt.toISOString(),
    updatedAt: pet.updatedAt.toISOString(),
  };
}

export async function listUserPets(userId: number): Promise<PetSummary[]> {
  const pets = await prisma.pet.findMany({
    where: { userId },
    include: {
      room: {
        include: {
          furniture: { orderBy: { id: "asc" } },
        },
      },
    },
    orderBy: { id: "asc" },
  });
  return pets.map(serializePet);
}

export async function getUserPet(
  userId: number,
  petId: number
): Promise<PetSummary> {
  const pet = await prisma.pet.findFirst({
    where: { id: petId, userId },
    include: {
      room: {
        include: {
          furniture: { orderBy: { id: "asc" } },
        },
      },
    },
  });
  if (!pet) {
    throw new ApiError(404, "pet_not_found");
  }
  return serializePet(pet);
}

function validatePetInput(input: {
  track: unknown;
  category: unknown;
  name: unknown;
  species: unknown;
  goalTitle?: unknown;
}): {
  track: PetTrack;
  category: PetCategory;
  name: string;
  species: SpeciesId;
  goalTitle?: string;
  rawGoalTitle?: string;
} {
  if (input.track !== "goal" && input.track !== "life") {
    throw new ApiError(400, "invalid_track");
  }
  const track = input.track as PetTrack;

  if (typeof input.category !== "string") {
    throw new ApiError(400, "invalid_category");
  }
  const validCategories: readonly string[] =
    track === "goal" ? GOAL_CATEGORIES : LIFE_CATEGORIES;
  if (!validCategories.includes(input.category)) {
    throw new ApiError(400, "invalid_category");
  }
  const category = input.category as PetCategory;

  if (typeof input.name !== "string") {
    throw new ApiError(400, "invalid_pet_name");
  }
  const name = input.name.trim();
  if (name.length < 1 || name.length > 30) {
    throw new ApiError(400, "invalid_pet_name");
  }

  if (
    typeof input.species !== "string" ||
    !(SPECIES_IDS as readonly string[]).includes(input.species)
  ) {
    throw new ApiError(400, "invalid_species");
  }
  const species = input.species as SpeciesId;

  const rawGoalTitle =
    typeof input.goalTitle === "string" && input.goalTitle.trim().length > 0
      ? input.goalTitle.trim()
      : undefined;
  const goalTitle = rawGoalTitle ? rawGoalTitle.slice(0, 120) : undefined;

  return { track, category, name, species, goalTitle, rawGoalTitle };
}

function validateAdoptionGoalSafety(
  birthYear: number,
  goalText: string
): void {
  const risk = checkRisk(goalText);
  if (risk.risk) {
    const msg = fixedSafetyMessage(risk.kind);
    throw new ApiError(
      400,
      risk.kind === "eating_disorder"
        ? "safety_eating_disorder_blocked"
        : "safety_crisis_blocked",
      {
        safetyBlocked: true,
        safetyKind: risk.kind,
        message: msg,
      }
    );
  }

  const dietCheck = validateDietSafety(birthYear, goalText);
  if (!dietCheck.allowed) {
    const code =
      dietCheck.safetyKind === "minor_diet"
        ? "diet_minor_blocked"
        : "diet_extreme_blocked";
    throw new ApiError(400, code, {
      safetyBlocked: true,
      safetyKind: dietCheck.safetyKind ?? "extreme_diet",
      message: dietCheck.reason ?? "",
      reason: dietCheck.reason ?? "",
      redirectedGoal: dietCheck.redirectedGoal,
    });
  }
}

export async function createPet(
  userId: number,
  rawInput: {
    track: PetTrack;
    category: PetCategory;
    name: string;
    species: SpeciesId;
    goalTitle?: string;
  }
): Promise<PetSummary> {
  const input = validatePetInput(rawInput);
  const starter = STARTER_ROOM_BY_CATEGORY[input.category];
  const archetype = input.track === "life" ? "운명의 길잡이" : "균형 잡힌 동반자";
  const defaultGenome: PetGenome = {
    species: input.species,
    formStage: 1,
    paletteId: "default",
    rarity: "common",
    traits: {
      headGear: "none",
      tailBack: "tail_1",
      auraWing: "none",
      eyes: "default",
      effect: "none",
    },
    archetype,
  };
  const defaultWearables: PetWearables = {
    head: null,
    face: null,
    back: null,
  };

  const { pet, nickname } = await prisma.$transaction(async (tx) => {
    const activeCount = await tx.pet.count({ where: { userId } });
    if (activeCount >= MAX_ACTIVE_PETS) {
      throw new ApiError(400, "pet_limit_reached");
    }

    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new ApiError(404, "user_not_found");
    }

    if (input.track === "goal" && input.rawGoalTitle) {
      validateAdoptionGoalSafety(user.birthYear, input.rawGoalTitle);
    }

    const created = await tx.pet.create({
      data: {
        userId,
        track: input.track,
        category: input.category,
        name: input.name,
        species: input.species,
        formStage: 1,
        rarity: "common",
        archetype,
        genomeJson: JSON.stringify(defaultGenome),
        wearablesJson: JSON.stringify(defaultWearables),
        xp: 0,
        level: computeLevelFromXp(0),
        streak: 0,
        mood: "calm",
        room: {
          create: {
            themeId: starter.themeId,
            furniture: {
              create: starter.furniture.map((item) => ({
                itemId: item.itemId,
                x: item.x,
                y: item.y,
                rotation: item.rotation,
              })),
            },
          },
        },
      },
      include: {
        room: {
          include: {
            furniture: { orderBy: { id: "asc" } },
          },
        },
      },
    });

    if (input.track === "goal" && input.goalTitle) {
      await tx.goalPlan.create({
        data: {
          petId: created.id,
          goalTitle: input.goalTitle,
          status: "active",
        },
      });
    }

    // Keep Task 3's hybrid (owned - used) inventory accounting consistent with starter props
    await tx.inventoryItem.upsert({
      where: {
        userId_itemId: { userId, itemId: starter.themeId },
      },
      create: {
        userId,
        itemId: starter.themeId,
        type: "room_theme",
        quantity: 1,
        starterQty: 1,
        purchasedQty: 0,
      },
      update: {
        starterQty: { increment: 1 },
      },
    });

    for (const item of starter.furniture) {
      await tx.inventoryItem.upsert({
        where: {
          userId_itemId: { userId, itemId: item.itemId },
        },
        create: {
          userId,
          itemId: item.itemId,
          type: "furniture",
          quantity: 1,
          starterQty: 1,
          purchasedQty: 0,
        },
        update: {
          quantity: { increment: 1 },
          starterQty: { increment: 1 },
        },
      });
    }

    if (user.activePetId === null) {
      await tx.user.update({
        where: { id: userId },
        data: { activePetId: created.id },
      });
    }

    return { pet: serializePet(created), nickname: user.nickname };
  });

  publishUserEvent({
    type: "pet_updated",
    nickname,
    petId: pet.id,
    payload: { action: "created" },
    ts: new Date().toISOString(),
  });

  return pet;
}

export async function deleteUserPet(
  userId: number,
  petId: number
): Promise<void> {
  const { nickname } = await prisma.$transaction(async (tx) => {
    const existing = await tx.pet.findFirst({
      where: { id: petId, userId },
      select: { id: true, category: true },
    });
    if (!existing) {
      throw new ApiError(404, "pet_not_found");
    }

    await tx.pet.delete({ where: { id: petId } });

    // Claw back starter inventory provisioned by createPet so delete/re-adopt cannot farm free items.
    const starter = STARTER_ROOM_BY_CATEGORY[existing.category as PetCategory];
    if (starter) {
      const themeInv = await tx.inventoryItem.findUnique({
        where: { userId_itemId: { userId, itemId: starter.themeId } },
      });
      if (themeInv && themeInv.starterQty > 0) {
        const nextStarter = themeInv.starterQty - 1;
        if (nextStarter <= 0 && themeInv.purchasedQty <= 0) {
          await tx.inventoryItem.delete({ where: { id: themeInv.id } });
          const remainingPets = await tx.pet.findMany({
            where: { userId },
            include: { room: { select: { id: true, themeId: true } } },
          });
          for (const rem of remainingPets) {
            if (rem.room?.themeId === starter.themeId) {
              const fallbackTheme = STARTER_ROOM_BY_CATEGORY[rem.category as PetCategory]?.themeId ?? "theme_cozy_loft";
              await tx.petRoom.update({
                where: { id: rem.room.id },
                data: { themeId: fallbackTheme },
              });
            }
          }
        } else {
          await tx.inventoryItem.update({
            where: { id: themeInv.id },
            data: { starterQty: nextStarter },
          });
        }
      }

      for (const f of starter.furniture) {
        const inv = await tx.inventoryItem.findUnique({
          where: { userId_itemId: { userId, itemId: f.itemId } },
        });
        if (!inv || inv.starterQty <= 0) continue;
        const nextStarter = inv.starterQty - 1;
        const nextQty = Math.max(inv.purchasedQty, inv.quantity - 1);
        const placedRows = await tx.placedFurniture.findMany({
          where: { itemId: f.itemId, room: { pet: { userId } } },
          orderBy: { id: "desc" },
          select: { id: true },
        });
        if (placedRows.length > nextQty) {
          const trimIds = placedRows.slice(0, placedRows.length - nextQty).map((r) => r.id);
          await tx.placedFurniture.deleteMany({ where: { id: { in: trimIds } } });
        }
        if (nextQty <= 0) {
          await tx.inventoryItem.delete({ where: { id: inv.id } });
        } else {
          await tx.inventoryItem.update({
            where: { id: inv.id },
            data: { quantity: nextQty, starterQty: nextStarter },
          });
        }
      }
    }

    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { nickname: true, activePetId: true },
    });
    if (!user) {
      throw new ApiError(404, "user_not_found");
    }

    if (user.activePetId === petId) {
      const nextPet = await tx.pet.findFirst({
        where: { userId },
        orderBy: { id: "asc" },
        select: { id: true },
      });
      await tx.user.update({
        where: { id: userId },
        data: { activePetId: nextPet?.id ?? null },
      });
    }

    return { nickname: user.nickname };
  });

  publishUserEvent({
    type: "pet_updated",
    nickname,
    petId,
    payload: { action: "deleted" },
    ts: new Date().toISOString(),
  });
}

export async function togglePetDesktop(
  userId: number,
  petId: number,
  isOnDesktop: boolean
): Promise<PetSummary> {
  if (typeof isOnDesktop !== "boolean") {
    throw new ApiError(400, "invalid_is_on_desktop");
  }

  const { pet, nickname } = await prisma.$transaction(async (tx) => {
    const existing = await tx.pet.findFirst({
      where: { id: petId, userId },
      select: { id: true },
    });
    if (!existing) {
      throw new ApiError(404, "pet_not_found");
    }

    if (isOnDesktop) {
      // Spec §10.2: at most MAX_DESKTOP_PETS pets on the desktop; evict the least recently updated.
      const others = await tx.pet.findMany({
        where: { userId, id: { not: petId }, isOnDesktop: true },
        orderBy: { updatedAt: "desc" },
        select: { id: true },
      });
      const evict = others.slice(MAX_DESKTOP_PETS - 1).map((p) => p.id);
      if (evict.length > 0) {
        await tx.pet.updateMany({
          where: { id: { in: evict } },
          data: { isOnDesktop: false },
        });
      }
    }

    const updated = await tx.pet.update({
      where: { id: petId },
      data: { isOnDesktop },
      include: {
        room: {
          include: {
            furniture: { orderBy: { id: "asc" } },
          },
        },
      },
    });

    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { nickname: true },
    });

    return {
      pet: serializePet(updated),
      nickname: user?.nickname ?? "",
    };
  });

  if (nickname) {
    publishUserEvent({
      type: "desktop_toggled",
      nickname,
      petId: pet.id,
      payload: { isOnDesktop },
      ts: new Date().toISOString(),
    });
  }

  return pet;
}
