import type { PetGenome, Rarity, SpeciesId } from "./types";

export type Rgba = readonly [number, number, number, number];

export interface PetPalette {
  outline: Rgba;
  bodyLight: Rgba;
  bodyMain: Rgba;
  bodyShadow: Rgba;
  bodyDeep: Rgba;
  accentLight: Rgba;
  accentMain: Rgba;
  accentShadow: Rgba;
  trimLight: Rgba;
  trimMain: Rgba;
  trimShadow: Rgba;
  eyeWhite: Rgba;
  eyeMain: Rgba;
  eyeGlow: Rgba;
  nose: Rgba;
  blush: Rgba;
  auraLight: Rgba;
  auraMain: Rgba;
  auraShadow: Rgba;
}

function hex(value: string): Rgba {
  const clean = value.startsWith("#") ? value.slice(1) : value;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return [r, g, b, 255];
}

function mix(a: Rgba, b: Rgba, t: number): Rgba {
  const clamped = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * clamped),
    Math.round(a[1] + (b[1] - a[1]) * clamped),
    Math.round(a[2] + (b[2] - a[2]) * clamped),
    255,
  ];
}

// Shared ink outline from repo pixel-art language (#222034)
export const INK_OUTLINE: Rgba = hex("#222034");

interface CoatRamp {
  bodyLight: Rgba;
  bodyMain: Rgba;
  bodyShadow: Rgba;
  bodyDeep: Rgba;
  accentLight: Rgba;
  accentMain: Rgba;
  accentShadow: Rgba;
  trimLight: Rgba;
  trimMain: Rgba;
  trimShadow: Rgba;
  eyeMain: Rgba;
  nose: Rgba;
}

// Chibi sticker style (v2): soft pastel coats, cream accents, warm shading
const SPECIES_DEFAULT_RAMPS: Record<SpeciesId, CoatRamp> = {
  panda: {
    bodyLight: hex("#ffffff"),
    bodyMain: hex("#fbfaf7"),
    bodyShadow: hex("#e6e2dc"),
    bodyDeep: hex("#cfc9c1"),
    accentLight: hex("#7b7380"),
    accentMain: hex("#5d5562"),
    accentShadow: hex("#48414d"),
    trimLight: hex("#c9ecaa"),
    trimMain: hex("#9fd27f"),
    trimShadow: hex("#76ad5c"),
    eyeMain: hex("#241e28"),
    nose: hex("#3e3743"),
  },
  deer: {
    bodyLight: hex("#f8d2ab"),
    bodyMain: hex("#eeb98b"),
    bodyShadow: hex("#d99c6c"),
    bodyDeep: hex("#b98057"),
    accentLight: hex("#fffaf2"),
    accentMain: hex("#fcf0df"),
    accentShadow: hex("#ead8c0"),
    trimLight: hex("#fff1d8"),
    trimMain: hex("#f2d8b2"),
    trimShadow: hex("#d2b387"),
    eyeMain: hex("#3b2a28"),
    nose: hex("#6a4538"),
  },
  penguin: {
    bodyLight: hex("#c9d5e6"),
    bodyMain: hex("#a9b8cf"),
    bodyShadow: hex("#8d9db8"),
    bodyDeep: hex("#7686a3"),
    accentLight: hex("#ffffff"),
    accentMain: hex("#fbfcfe"),
    accentShadow: hex("#e3e9f2"),
    trimLight: hex("#ffe08f"),
    trimMain: hex("#f9b766"),
    trimShadow: hex("#dc9247"),
    eyeMain: hex("#2d2a36"),
    nose: hex("#f9b766"),
  },
  koala: {
    bodyLight: hex("#e4e6eb"),
    bodyMain: hex("#cbced6"),
    bodyShadow: hex("#adb1bc"),
    bodyDeep: hex("#959aa6"),
    accentLight: hex("#ffffff"),
    accentMain: hex("#f8f8fa"),
    accentShadow: hex("#e2e2e8"),
    trimLight: hex("#d3efc9"),
    trimMain: hex("#a8d8a0"),
    trimShadow: hex("#7fb57a"),
    eyeMain: hex("#2f2b36"),
    nose: hex("#5c5664"),
  },
  axolotl: {
    bodyLight: hex("#ffe3ea"),
    bodyMain: hex("#ffc9d6"),
    bodyShadow: hex("#f2a9bc"),
    bodyDeep: hex("#de8ea4"),
    accentLight: hex("#fffafb"),
    accentMain: hex("#ffedf1"),
    accentShadow: hex("#f6d2dc"),
    trimLight: hex("#ffaebf"),
    trimMain: hex("#f78aa3"),
    trimShadow: hex("#db6d88"),
    eyeMain: hex("#3a2a33"),
    nose: hex("#e58aa2"),
  },
  redpanda: {
    bodyLight: hex("#ffcaa4"),
    bodyMain: hex("#f4a47a"),
    bodyShadow: hex("#df875d"),
    bodyDeep: hex("#bd6c47"),
    accentLight: hex("#fffaf3"),
    accentMain: hex("#fff3e6"),
    accentShadow: hex("#ecdac6"),
    trimLight: hex("#b27c66"),
    trimMain: hex("#946150"),
    trimShadow: hex("#784b3e"),
    eyeMain: hex("#3a2827"),
    nose: hex("#4e3530"),
  },
  tiger: {
    bodyLight: hex("#ffe4b3"),
    bodyMain: hex("#ffcf8c"),
    bodyShadow: hex("#f0b06a"),
    bodyDeep: hex("#d99554"),
    accentLight: hex("#fffaf0"),
    accentMain: hex("#fff3de"),
    accentShadow: hex("#efdcbc"),
    trimLight: hex("#c98a64"),
    trimMain: hex("#b5785a"),
    trimShadow: hex("#93604a"),
    eyeMain: hex("#352826"),
    nose: hex("#c9706c"),
  },
  puppy: {
    bodyLight: hex("#fffdf8"),
    bodyMain: hex("#fdf6ea"),
    bodyShadow: hex("#eadcc8"),
    bodyDeep: hex("#d6c4ac"),
    accentLight: hex("#f5cfa6"),
    accentMain: hex("#e8b585"),
    accentShadow: hex("#cf9765"),
    trimLight: hex("#c4e4f7"),
    trimMain: hex("#97cbec"),
    trimShadow: hex("#6fa9d1"),
    eyeMain: hex("#2f2524"),
    nose: hex("#3d2f2c"),
  },
  fox: {
    bodyLight: hex("#ffcca4"),
    bodyMain: hex("#f7a878"),
    bodyShadow: hex("#e08a5e"),
    bodyDeep: hex("#c4704b"),
    accentLight: hex("#fffaf1"),
    accentMain: hex("#fcefdc"),
    accentShadow: hex("#ead6bb"),
    trimLight: hex("#ffe7a3"),
    trimMain: hex("#f4c463"),
    trimShadow: hex("#cf9447"),
    eyeMain: hex("#3d2c2c"),
    nose: hex("#5a3b34"),
  },
  cat: {
    bodyLight: hex("#fffdf8"),
    bodyMain: hex("#f9f1e5"),
    bodyShadow: hex("#e8d9c6"),
    bodyDeep: hex("#d2bfa9"),
    accentLight: hex("#fcdcbb"),
    accentMain: hex("#f4c296"),
    accentShadow: hex("#dea474"),
    trimLight: hex("#ffe39c"),
    trimMain: hex("#f2a0ae"),
    trimShadow: hex("#cf7688"),
    eyeMain: hex("#3d2c2c"),
    nose: hex("#f4a2ae"),
  },
  owl: {
    bodyLight: hex("#ece0da"),
    bodyMain: hex("#d4c1b8"),
    bodyShadow: hex("#b59f95"),
    bodyDeep: hex("#98817a"),
    accentLight: hex("#fffbf6"),
    accentMain: hex("#f7eee5"),
    accentShadow: hex("#e2d1c3"),
    trimLight: hex("#ffe2a0"),
    trimMain: hex("#f6bd6a"),
    trimShadow: hex("#d0924a"),
    eyeMain: hex("#3d2c2c"),
    nose: hex("#f6bd6a"),
  },
  // Reading pet rabbit: drawn from a raster sprite (rabbitRaster.ts); this ramp only tints shared parts.
  rabbit: {
    bodyLight: hex("#ffffff"),
    bodyMain: hex("#f4f0f8"),
    bodyShadow: hex("#dcd3e6"),
    bodyDeep: hex("#c2b6d2"),
    accentLight: hex("#7fc4ad"),
    accentMain: hex("#4f9f88"),
    accentShadow: hex("#2f6f5e"),
    trimLight: hex("#ffd6e0"),
    trimMain: hex("#f6b6c8"),
    trimShadow: hex("#e290a8"),
    eyeMain: hex("#3d2c3c"),
    nose: hex("#f6a6b8"),
  },
  dragon: {
    bodyLight: hex("#d8f5e5"),
    bodyMain: hex("#b2e5cb"),
    bodyShadow: hex("#89c9ac"),
    bodyDeep: hex("#6aaf92"),
    accentLight: hex("#fffce8"),
    accentMain: hex("#fbf0c8"),
    accentShadow: hex("#e6d6a2"),
    trimLight: hex("#ffd9cf"),
    trimMain: hex("#f8b2a7"),
    trimShadow: hex("#dc8e84"),
    eyeMain: hex("#3d2c2c"),
    nose: hex("#6aa98d"),
  },
  shiba: {
    bodyLight: hex("#ffe2bd"),
    bodyMain: hex("#f5c995"),
    bodyShadow: hex("#e0a874"),
    bodyDeep: hex("#c68b5a"),
    accentLight: hex("#fffbf4"),
    accentMain: hex("#fcf0e1"),
    accentShadow: hex("#e8d5bd"),
    trimLight: hex("#ffc2b8"),
    trimMain: hex("#f2918a"),
    trimShadow: hex("#cc6c67"),
    eyeMain: hex("#3d2c2c"),
    nose: hex("#5a3b34"),
  },
  spirit: {
    bodyLight: hex("#e8f6ff"),
    bodyMain: hex("#c5e5f8"),
    bodyShadow: hex("#9cc8e6"),
    bodyDeep: hex("#80aed2"),
    accentLight: hex("#ffffff"),
    accentMain: hex("#f0f9ff"),
    accentShadow: hex("#d2e7f4"),
    trimLight: hex("#fff2ad"),
    trimMain: hex("#f7d56e"),
    trimShadow: hex("#d2a94d"),
    eyeMain: hex("#3a3550"),
    nose: hex("#9cc8e6"),
  },
};

// Warm, species-tinted soft outlines (sticker look) instead of near-black ink
const SPECIES_OUTLINE: Record<SpeciesId, Rgba> = {
  panda: hex("#4f4652"),
  deer: hex("#7a5240"),
  penguin: hex("#4f5873"),
  koala: hex("#5b5866"),
  axolotl: hex("#a0566c"),
  redpanda: hex("#7a4632"),
  tiger: hex("#86583d"),
  puppy: hex("#6e5244"),
  fox: hex("#7d4a39"),
  cat: hex("#7a5e50"),
  owl: hex("#66504b"),
  dragon: hex("#4a7466"),
  shiba: hex("#7a4c35"),
  spirit: hex("#55709a"),
  rabbit: hex("#5e4a6b"),
};

/** Pulls a saturated override colour toward a warm cream so named coats match the pastel set. */
function pastel(c: Rgba | undefined, t: number): Rgba | undefined {
  return c ? mix(c, hex("#fff8ef"), t) : undefined;
}

// Evolution & Saju elemental palette overrides
const NAMED_COAT_RAMPS: Record<string, Partial<CoatRamp>> = {
  emerald: {
    bodyLight: hex("#72cf8d"),
    bodyMain: hex("#46a66e"),
    bodyShadow: hex("#2a7059"),
    bodyDeep: hex("#1d4745"),
    trimLight: hex("#ffe885"),
    trimMain: hex("#d9a941"),
  },
  jade: {
    bodyLight: hex("#8ae0c3"),
    bodyMain: hex("#52b59d"),
    bodyShadow: hex("#317d7b"),
    bodyDeep: hex("#214f59"),
    trimLight: hex("#f5e398"),
    trimMain: hex("#cca352"),
  },
  forest: {
    bodyLight: hex("#78ad68"),
    bodyMain: hex("#4e824d"),
    bodyShadow: hex("#315740"),
    bodyDeep: hex("#213834"),
    accentLight: hex("#efe8cc"),
    accentMain: hex("#d4c79e"),
  },
  ember: {
    bodyLight: hex("#ff9e5e"),
    bodyMain: hex("#e35e3b"),
    bodyShadow: hex("#a1333b"),
    bodyDeep: hex("#632233"),
    trimLight: hex("#fff08a"),
    trimMain: hex("#f2ae3d"),
  },
  crimson: {
    bodyLight: hex("#f06e7a"),
    bodyMain: hex("#c43d52"),
    bodyShadow: hex("#822544"),
    bodyDeep: hex("#521b36"),
    trimLight: hex("#ffe082"),
    trimMain: hex("#d99a3b"),
  },
  amber: {
    bodyLight: hex("#ffd06b"),
    bodyMain: hex("#e69c3a"),
    bodyShadow: hex("#ad622e"),
    bodyDeep: hex("#703926"),
  },
  ochre: {
    bodyLight: hex("#e8be6b"),
    bodyMain: hex("#bf8b45"),
    bodyShadow: hex("#855635"),
    bodyDeep: hex("#543429"),
  },
  cream: {
    bodyLight: hex("#fff8e8"),
    bodyMain: hex("#ebdcb9"),
    bodyShadow: hex("#bfa584"),
    bodyDeep: hex("#8a6e5c"),
  },
  sand: {
    bodyLight: hex("#f0d8a8"),
    bodyMain: hex("#cfa872"),
    bodyShadow: hex("#996f4d"),
    bodyDeep: hex("#664438"),
  },
  silver: {
    bodyLight: hex("#edf2fa"),
    bodyMain: hex("#b5c2d9"),
    bodyShadow: hex("#7683a3"),
    bodyDeep: hex("#4c5473"),
    trimLight: hex("#9ef0ff"),
    trimMain: hex("#58b6d9"),
  },
  starlight: {
    bodyLight: hex("#b8c8f5"),
    bodyMain: hex("#7e92d4"),
    bodyShadow: hex("#4d5b9e"),
    bodyDeep: hex("#323a6e"),
    trimLight: hex("#fff08a"),
    trimMain: hex("#e6b947"),
  },
  platinum: {
    bodyLight: hex("#f4f7fc"),
    bodyMain: hex("#cbd6eb"),
    bodyShadow: hex("#8997bd"),
    bodyDeep: hex("#576287"),
    trimLight: hex("#ffe68a"),
    trimMain: hex("#d9a944"),
  },
  midnight: {
    bodyLight: hex("#6e84bd"),
    bodyMain: hex("#43548c"),
    bodyShadow: hex("#2b3463"),
    bodyDeep: hex("#1d2142"),
    accentLight: hex("#d4e2ff"),
    accentMain: hex("#9bb2e0"),
    accentShadow: hex("#687cb0"),
    trimLight: hex("#ffea75"),
    trimMain: hex("#e0ac3f"),
  },
  cobalt: {
    bodyLight: hex("#6ea6eb"),
    bodyMain: hex("#4272bd"),
    bodyShadow: hex("#2b4987"),
    bodyDeep: hex("#1d2e5c"),
  },
  aurora: {
    bodyLight: hex("#8ef0d1"),
    bodyMain: hex("#53b5b5"),
    bodyShadow: hex("#466ea3"),
    bodyDeep: hex("#334473"),
    trimLight: hex("#f7a8e0"),
    trimMain: hex("#c46cb8"),
    trimShadow: hex("#7d3f85"),
  },
  teal: {
    bodyLight: hex("#7ce0d0"),
    bodyMain: hex("#45a8a3"),
    bodyShadow: hex("#2b6e7a"),
    bodyDeep: hex("#1e4657"),
  },
};

const RARITY_AURA: Record<Rarity, { light: Rgba; main: Rgba; shadow: Rgba }> = {
  common: {
    light: hex("#d4e4f7"),
    main: hex("#89a6cc"),
    shadow: hex("#536c94"),
  },
  rare: {
    light: hex("#9ef5ff"),
    main: hex("#52b6e8"),
    shadow: hex("#316ea6"),
  },
  epic: {
    light: hex("#f2b3ff"),
    main: hex("#b56ce6"),
    shadow: hex("#6f3ba3"),
  },
  shiny: {
    light: hex("#fff7a8"),
    main: hex("#ffbd4a"),
    shadow: hex("#d96b6b"),
  },
};

const EYE_TRAIT_COLORS: Record<string, { main: Rgba; glow: Rgba }> = {
  default: { main: hex("#2c2a42"), glow: hex("#ffffff") },
  bright: { main: hex("#3e7cd6"), glow: hex("#b8f0ff") },
  mystic: { main: hex("#8f52d9"), glow: hex("#f5b8ff") },
  radiant: { main: hex("#e0982b"), glow: hex("#fff6a3") },
  sharp: { main: hex("#c93e52"), glow: hex("#ffd1b3") },
};

/**
 * Resolves a harmonized 18-role pixel palette from genome species, paletteId, rarity, and eye traits.
 * All shadows shift cooler toward deep indigo; outlines use dark tinted ink instead of pure #000000.
 */
export function resolvePetPalette(genome: PetGenome): PetPalette {
  const base = SPECIES_DEFAULT_RAMPS[genome.species];
  const override =
    genome.paletteId && genome.paletteId !== "default"
      ? NAMED_COAT_RAMPS[genome.paletteId]
      : undefined;

  const softened: Partial<CoatRamp> | undefined = override
    ? Object.fromEntries(
        Object.entries(override).map(([k, v]) => [
          k,
          pastel(v as Rgba, k.endsWith("Deep") ? 0.25 : k.endsWith("Shadow") ? 0.3 : 0.38),
        ])
      )
    : undefined;

  let ramp: CoatRamp = {
    ...base,
    ...softened,
  };

  // Shiny rarity adds a warm celestial pearl-gold shift so shiny is always visually distinct
  if (genome.rarity === "shiny") {
    const pearl = hex("#fff4c4");
    const roseGold = hex("#f7a8b8");
    ramp = {
      ...ramp,
      bodyLight: mix(ramp.bodyLight, pearl, 0.42),
      bodyMain: mix(ramp.bodyMain, roseGold, 0.25),
      bodyShadow: mix(ramp.bodyShadow, hex("#7d4f8f"), 0.25),
      trimLight: hex("#fff8ad"),
      trimMain: hex("#ffc447"),
      trimShadow: hex("#c77038"),
    };
  } else if (genome.rarity === "epic") {
    ramp = {
      ...ramp,
      trimLight: hex("#f4bfff"),
      trimMain: hex("#b86ce6"),
      trimShadow: hex("#6e389c"),
    };
  } else if (genome.rarity === "rare") {
    ramp = {
      ...ramp,
      trimLight: hex("#b3f6ff"),
      trimMain: hex("#57bce6"),
      trimShadow: hex("#2e73a3"),
    };
  }

  const aura = RARITY_AURA[genome.rarity] ?? RARITY_AURA.common;
  const eyeChoice =
    genome.traits.eyes !== "default"
      ? EYE_TRAIT_COLORS[genome.traits.eyes]
      : undefined;

  const outline =
    genome.rarity === "shiny"
      ? hex("#382347")
      : genome.rarity === "epic"
        ? hex("#291e3d")
        : SPECIES_OUTLINE[genome.species] ?? INK_OUTLINE;

  return {
    outline,
    bodyLight: ramp.bodyLight,
    bodyMain: ramp.bodyMain,
    bodyShadow: ramp.bodyShadow,
    bodyDeep: ramp.bodyDeep,
    accentLight: ramp.accentLight,
    accentMain: ramp.accentMain,
    accentShadow: ramp.accentShadow,
    trimLight: ramp.trimLight,
    trimMain: ramp.trimMain,
    trimShadow: ramp.trimShadow,
    eyeWhite: hex("#faf6eb"),
    eyeMain: eyeChoice ? eyeChoice.main : ramp.eyeMain,
    eyeGlow: eyeChoice ? eyeChoice.glow : hex("#ffffff"),
    nose: ramp.nose,
    blush: hex("#f7a6b2"),
    auraLight: aura.light,
    auraMain: aura.main,
    auraShadow: aura.shadow,
  };
}

// Fixed harmonized wearable & effect swatches (non-black outlines, top-left lighting)
export const FIXED_SWATCHES = {
  beretLight: hex("#4d6ca3"),
  beretMain: hex("#314975"),
  beretShadow: hex("#213052"),
  goldLight: hex("#fff08a"),
  goldMain: hex("#e6b83d"),
  goldShadow: hex("#a87124"),
  headsetLight: hex("#6e82a3"),
  headsetMain: hex("#46556e"),
  headsetShadow: hex("#2c364a"),
  cyanGlow: hex("#72ebe0"),
  capLight: hex("#f08065"),
  capMain: hex("#d4644e"),
  capShadow: hex("#943c35"),
  creamLight: hex("#faf6eb"),
  creamShadow: hex("#d1c5b0"),
  ribbonLight: hex("#f59bb2"),
  ribbonMain: hex("#d66b88"),
  ribbonShadow: hex("#943d5e"),
  silverLight: hex("#94a7c4"),
  silverMain: hex("#4e5e7a"),
  silverShadow: hex("#2e394f"),
  glassesGlint: hex("#eef7ff"),
  sunglassDark: hex("#2a2f3a"),
  sunglassGlint: hex("#9cc2e6"),
  blushLight: hex("#faa7b0"),
  blushMain: hex("#e88894"),
  capeLight: hex("#586eb8"),
  capeMain: hex("#3b4e8f"),
  capeShadow: hex("#243063"),
  packLight: hex("#c98f5b"),
  packMain: hex("#9e6b43"),
  packShadow: hex("#6b432c"),
  bookLight: hex("#8c9fd9"),
  bookMain: hex("#6678b5"),
  bookShadow: hex("#3f4c82"),
  charmLight: hex("#eb7c67"),
  charmMain: hex("#c95b49"),
  charmJade: hex("#5da978"),
  emberLight: hex("#fff08a"),
  emberMain: hex("#ff8847"),
  emberShadow: hex("#d94444"),
  sparkLight: hex("#ffffff"),
  sparkMain: hex("#8ce8ff"),
  auroraLight: hex("#a3ffde"),
  auroraMain: hex("#70b5ff"),
  auroraPink: hex("#eb8cff"),
  sleepZ: hex("#b3d4ff"),
  sleepZShadow: hex("#6e8cc2"),
} as const;
