export type SpeciesId =
  | "panda"
  | "deer"
  | "penguin"
  | "koala"
  | "axolotl"
  | "fox"
  | "cat"
  | "redpanda"
  | "tiger"
  | "puppy"
  | "spirit"
  | "owl"
  | "dragon"
  | "shiba"
  | "rabbit";
export type FormStage = 1 | 2 | 3;
export type Rarity = "common" | "rare" | "epic" | "shiny";
export type AnimState = "idle" | "walk" | "talk" | "happy" | "rest";
export type FacingDirection = "front" | "back" | "left" | "right";
/** 8-way facing (prototype): diagonals are 3/4 views, only for species in DIAGONAL_SPECIES. */
export type DiagonalFacing = "front_left" | "front_right" | "back_left" | "back_right";
export type Facing8 = FacingDirection | DiagonalFacing;
export type FacingView = "front" | "back" | "side";

export const GRID_SIZE = 64;

export const ANIMATION_FRAME_COUNTS: Record<AnimState, number> = {
  idle: 2,
  walk: 4,
  talk: 2,
  happy: 4,
  rest: 2,
};

export interface PetTraits {
  headGear: string;
  tailBack: string;
  auraWing: string;
  eyes: string;
  effect: string;
}

export interface PetGenome {
  species: SpeciesId;
  formStage: FormStage;
  paletteId: string;
  rarity: Rarity;
  traits: PetTraits;
  archetype: string;
}

export interface PetWearables {
  head: string | null;
  face: string | null;
  back: string | null;
}
