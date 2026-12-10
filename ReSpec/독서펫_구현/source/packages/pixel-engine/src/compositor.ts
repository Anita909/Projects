import {
  ANIMATION_FRAME_COUNTS,
  GRID_SIZE,
  type AnimState,
  type Facing8,
  type FacingDirection,
  type FacingView,
  type PetGenome,
  type PetWearables,
} from "./types";
import { resolvePetPalette } from "./palettes";
import { PixelGrid } from "./primitives";
import {
  drawAuraWingTrait,
  drawBackWearable,
  drawFaceExpression,
  drawFaceWearable,
  drawForegroundEffects,
  drawHeadGearTrait,
  drawHeadWearable,
  drawTailBackTrait,
  resolveFrameMotion,
} from "./parts";
import { drawSpeciesLayers, isHoveringSpecies, supportsDiagonalFacings } from "./speciesSprites";

export interface ComposeOptions {
  /** close the eyes for this frame (idle blink) */
  blink?: boolean;
}

export function getAnimationFrameCount(state: AnimState): number {
  return ANIMATION_FRAME_COUNTS[state] ?? 2;
}

/**
 * Composes a 64x64 RGBA Uint8ClampedArray frame for the given pet genome,
 * wearables, animation state, frame index, and facing direction.
 * Strictly binary alpha (0 or 255).
 */
export function composePetFrame(
  genome: PetGenome,
  wearables: PetWearables,
  state: AnimState,
  frameIndex: number,
  facing: Facing8 = "front",
  opts: ComposeOptions = {}
): Uint8ClampedArray {
  const palette = resolvePetPalette(genome);
  const hovering = isHoveringSpecies(genome.species);
  const baseMotion = resolveFrameMotion(state, frameIndex, hovering);
  const motion = opts.blink && baseMotion.eyeMode === "open" ? { ...baseMotion, eyeMode: "blink" as const } : baseMotion;
  // Diagonals: 3/4 views for species that have them (drawn turned right, mirrored for left);
  // other species fall back to the nearest side view.
  const diagonal = facing === "front_left" || facing === "front_right" || facing === "back_left" || facing === "back_right";
  const hasQ = diagonal && supportsDiagonalFacings(genome.species);
  const mirrored = facing === "left" || facing === "front_left" || facing === "back_left";
  const view: FacingView = hasQ
    ? facing.startsWith("back")
      ? "back"
      : "front"
    : facing === "left" || facing === "right" || diagonal
      ? "side"
      : (facing as FacingView);

  const layers = drawSpeciesLayers(
    genome.species,
    genome.formStage,
    view,
    palette,
    motion,
    hasQ ? 1 : 0
  );
  const { anchors } = layers;

  // Add traits & wearables into proper directional depth layers
  const backTarget = view === "back" ? layers.frontOver : layers.behindBody;
  const capeUnderTailLayer = view === "back" && wearables.back === "cape_star" ? new PixelGrid() : null;
  const shoulderGear = wearables.back && (view === "side" || (view === "front" &&
    (wearables.back === "back_backpack" || wearables.back === "back_charm"))) ? new PixelGrid() : null;

  const raster = anchors.raster === true;
  if (!raster) drawAuraWingTrait(backTarget, genome.traits.auraWing, anchors, palette, 0, 0, view);
  drawBackWearable(
    shoulderGear ?? capeUnderTailLayer ?? backTarget,
    wearables.back,
    anchors,
    0,
    0,
    view,
    palette.outline
  );
  if (!raster) drawTailBackTrait(
    backTarget,
    genome.traits.tailBack,
    anchors,
    palette,
    motion.tailDx,
    motion.tailDy,
    view
  );

  // Outline each anatomical depth layer cleanly
  layers.behindBody.applyOutline(palette.outline);
  if (!raster) layers.torso.applyOutline(palette.outline);
  shoulderGear?.applyOutline(palette.outline);
  layers.head.applyOutline(palette.outline);
  layers.frontOver.applyOutline(palette.outline);

  // Side-mounted gear rides between the near shoulder and the head.
  const finalGrid = new PixelGrid(GRID_SIZE);
  finalGrid.blitFrom(layers.behindBody);
  finalGrid.blitFrom(layers.torso);
  if (shoulderGear) finalGrid.blitFrom(shoulderGear);
  finalGrid.blitFrom(layers.head);
  if (capeUnderTailLayer) {
    finalGrid.blitFrom(capeUnderTailLayer);
  }

  drawFaceExpression(
    finalGrid,
    anchors,
    palette,
    genome.traits.eyes,
    motion,
    view,
    genome.species === "owl"
  );
  drawFaceWearable(finalGrid, wearables.face, anchors, view);

  finalGrid.blitFrom(layers.frontOver);

  // Headgear & head wearables sit cleanly on crown across all views
  drawHeadGearTrait(finalGrid, genome.traits.headGear, anchors, palette, view);
  drawHeadWearable(finalGrid, wearables.head, anchors, palette, view);

  // Ambient foreground particles (ember, spark, starlight, happy sparkles, Zzz)
  drawForegroundEffects(
    finalGrid,
    genome.traits.effect,
    palette,
    motion,
    frameIndex
  );

  const oriented = mirrored ? finalGrid.mirrorHorizontal() : finalGrid;
  return oriented.data;
}

/** Nearest-neighbor integer scaling for RGBA buffers (preserves crisp pixel edges). */
export function scaleRgbaNearest(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  scale: number
): Uint8ClampedArray {
  const s = Math.max(1, Math.floor(scale));
  if (s === 1) return rgba;
  const dstW = width * s;
  const dstH = height * s;
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const srcIdx = (y * width + x) * 4;
      const r = rgba[srcIdx];
      const g = rgba[srcIdx + 1];
      const b = rgba[srcIdx + 2];
      const a = rgba[srcIdx + 3];
      for (let dy = 0; dy < s; dy++) {
        const oy = y * s + dy;
        for (let dx = 0; dx < s; dx++) {
          const ox = x * s + dx;
          const dstIdx = (oy * dstW + ox) * 4;
          out[dstIdx] = r;
          out[dstIdx + 1] = g;
          out[dstIdx + 2] = b;
          out[dstIdx + 3] = a;
        }
      }
    }
  }
  return out;
}

/**
 * Renders the composed 64x64 pet sprite onto a 2D canvas context with nearest-neighbor scaling.
 */
export function renderPetToCanvas(
  ctx: CanvasRenderingContext2D,
  genome: PetGenome,
  wearables: PetWearables,
  state: AnimState,
  frameIndex: number,
  scale = 1,
  facing: FacingDirection = "front"
): void {
  const intScale = Math.max(1, Math.floor(scale));
  const rgba = composePetFrame(genome, wearables, state, frameIndex, facing);

  if (typeof document !== "undefined") {
    const scratch = document.createElement("canvas");
    scratch.width = GRID_SIZE;
    scratch.height = GRID_SIZE;
    const sctx = scratch.getContext("2d");
    if (sctx) {
      const imgData = new ImageData(
        new Uint8ClampedArray(rgba),
        GRID_SIZE,
        GRID_SIZE
      );
      sctx.putImageData(imgData, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        scratch,
        0,
        0,
        GRID_SIZE * intScale,
        GRID_SIZE * intScale
      );
      return;
    }
  }

  if (typeof ImageData !== "undefined" && typeof ctx.putImageData === "function") {
    const scaled = scaleRgbaNearest(rgba, GRID_SIZE, GRID_SIZE, intScale);
    const dstSize = GRID_SIZE * intScale;
    ctx.putImageData(
      new ImageData(new Uint8ClampedArray(scaled), dstSize, dstSize),
      0,
      0
    );
  }
}

// ---------------------------------------------------------------------------
// PURE-TS PNG ENCODER FALLBACK (zero node:zlib / DOM dependencies for SSR/Node)
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32Bytes(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32Bytes(buf: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < buf.length; i++) {
    a = (a + buf[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function writeU32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeU32BE(chunk, 0, data.length);
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);
  const crc = crc32Bytes(chunk.subarray(4, 8 + data.length));
  writeU32BE(chunk, 8 + data.length, crc);
  return chunk;
}

/**
 * Encodes an RGBA pixel buffer as a valid PNG byte array using uncompressed
 * DEFLATE stored blocks (RFC 1950/1951) with zero external dependencies.
 */
export function encodeRgbaToPngBytes(
  width: number,
  height: number,
  rgba: Uint8ClampedArray
): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }

  // Zlib stream: CMF/FLG (0x78, 0x01) + stored DEFLATE blocks (max 65535 bytes each) + Adler32
  const MAX_BLOCK = 65535;
  const numBlocks = Math.max(1, Math.ceil(raw.length / MAX_BLOCK));
  const zlibBuf = new Uint8Array(2 + numBlocks * 5 + raw.length + 4);
  zlibBuf[0] = 0x78;
  zlibBuf[1] = 0x01;
  let pos = 2;
  for (let offset = 0; offset < raw.length || offset === 0; offset += MAX_BLOCK) {
    const end = Math.min(offset + MAX_BLOCK, raw.length);
    const len = end - offset;
    const isFinal = end === raw.length;
    zlibBuf[pos++] = isFinal ? 0x01 : 0x00;
    zlibBuf[pos++] = len & 0xff;
    zlibBuf[pos++] = (len >>> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    zlibBuf[pos++] = nlen & 0xff;
    zlibBuf[pos++] = (nlen >>> 8) & 0xff;
    zlibBuf.set(raw.subarray(offset, end), pos);
    pos += len;
    if (raw.length === 0) break;
  }
  writeU32BE(zlibBuf, pos, adler32Bytes(raw));

  const ihdrChunk = makePngChunk("IHDR", ihdr);
  const idatChunk = makePngChunk("IDAT", zlibBuf);
  const iendChunk = makePngChunk("IEND", new Uint8Array(0));

  const out = new Uint8Array(
    sig.length + ihdrChunk.length + idatChunk.length + iendChunk.length
  );
  let p = 0;
  out.set(sig, p);
  p += sig.length;
  out.set(ihdrChunk, p);
  p += ihdrChunk.length;
  out.set(idatChunk, p);
  p += idatChunk.length;
  out.set(iendChunk, p);
  return out;
}

const BASE64_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function uint8ToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_CHARS[(triple >>> 18) & 0x3f];
    out += BASE64_CHARS[(triple >>> 12) & 0x3f];
    out += i + 1 < bytes.length ? BASE64_CHARS[(triple >>> 6) & 0x3f] : "=";
    out += i + 2 < bytes.length ? BASE64_CHARS[triple & 0x3f] : "=";
  }
  return out;
}

/**
 * Generates a deterministic PNG data URL (`data:image/png;base64,...`) of the composed pet sprite.
 * Uses the pure-TS PNG encoder across SSR, browser, and Electron so output never varies by platform encoder.
 */
export function createPetSpriteDataUrl(
  genome: PetGenome,
  wearables: PetWearables,
  state: AnimState,
  frameIndex: number,
  scale = 1,
  facing: FacingDirection = "front"
): string {
  const safeScale = Number.isFinite(scale) ? scale : 1;
  const intScale = Math.max(1, Math.floor(safeScale));
  const rgba = composePetFrame(genome, wearables, state, frameIndex, facing);
  const scaled = scaleRgbaNearest(rgba, GRID_SIZE, GRID_SIZE, intScale);
  const pngBytes = encodeRgbaToPngBytes(
    GRID_SIZE * intScale,
    GRID_SIZE * intScale,
    scaled
  );
  return `data:image/png;base64,${uint8ToBase64(pngBytes)}`;
}
