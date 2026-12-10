import type { PetPalette, Rgba } from "./palettes";
import {
  accentRamp,
  bodyRamp,
  PixelGrid,
  trimRamp,
  type ShadeRamp,
} from "./primitives";
import type { FacingView, FormStage, SpeciesId } from "./types";
import { RABBIT_PALETTE, RABBIT_SPRITES, type RabbitPose } from "./rabbitRaster";

/*
 * re:spec pet sprites — v4 "2-head chibi"
 *
 * Proportions: a big, wide head (about 60% of the height) sitting on a small
 * bean body with short stubby legs. Head and body keep separate outlines so the
 * two-head silhouette reads at small sizes.
 *
 * Side view is a real profile: the head moves forward and the body back, the
 * muzzle (if any) pokes out, the far ear/leg/wing sits behind with its own
 * outline, and only the near eye is drawn.
 *
 * Every species draws its own face (eyes, mouth, cheeks) so the line-up never
 * looks like one face pasted on 14 bodies.
 */

export interface DirectionalAnchors {
  headX: number;
  headTopY: number;
  eyeY: number;
  leftEyeX: number;
  rightEyeX: number;
  sideEyeX: number;
  sideEyeY: number;
  mouthX: number;
  mouthY: number;
  cheekY: number;
  shoulderY: number;
  backX: number;
  backY: number;
  tailX: number;
  tailY: number;
  hovering?: boolean;
  /** species drew its own face; the shared face pass in parts.ts is skipped */
  customFace?: boolean;
  /** finished raster sprite (outline included): the compositor skips outlines and body traits */
  raster?: boolean;
}

export interface FrameMotion {
  bodyDx: number;
  bodyDy: number;
  headDy: number;
  legStride: -1 | 0 | 1;
  tailDx: number;
  tailDy: number;
  eyeMode: "open" | "happy" | "rest" | "blink";
  mouthMode: "closed" | "open" | "smile";
  extraSparkle: number;
  sleepZPhase: number;
}

export interface SpeciesLayers {
  behindBody: PixelGrid;
  torso: PixelGrid;
  head: PixelGrid;
  frontOver: PixelGrid;
  anchors: DirectionalAnchors;
}

interface DrawCtx {
  formStage: FormStage;
  view: FacingView;
  /** 1 = three-quarter version of the front/back view, turned toward screen-right */
  q: 0 | 1;
  palette: PetPalette;
  motion: FrameMotion;
  behindBody: PixelGrid;
  torso: PixelGrid;
  head: PixelGrid;
  frontOver: PixelGrid;
}

type Pt = readonly [number, number];
type Palette = Record<string, Rgba>;

// ---------------------------------------------------------------------------
// Frame: where the head, body and feet sit for this form / view / motion
// ---------------------------------------------------------------------------
interface Frame {
  s: 0 | 1 | 2;
  isBack: boolean;
  side: boolean;
  /** three-quarter view (front or back), turned toward screen-right */
  q: boolean;
  bx: number;
  hx: number;
  footY: number;
  bodyCy: number;
  bodyRx: number;
  bodyRy: number;
  headCy: number;
  headRx: number;
  headRy: number;
  crown: number;
}

function makeFrame(
  ctx: DrawCtx,
  o: { hw?: number; hh?: number; bw?: number; bh?: number; hover?: boolean } = {}
): Frame {
  const s = (ctx.formStage - 1) as 0 | 1 | 2;
  const m = ctx.motion;
  const side = ctx.view === "side";
  const headRx = (13.6 + s * 0.7) * (o.hw ?? 1);
  const headRy = (11.2 + s * 0.6) * (o.hh ?? 1);
  const bodyRx = (9.2 + s * 0.7) * (o.bw ?? 1);
  const bodyRy = (8.2 + s * 0.6) * (o.bh ?? 1);
  const footY = (o.hover ? 53 : 58) + m.bodyDy;
  const bodyCy = footY - 2 - bodyRy;
  const headCy = bodyCy - bodyRy - headRy + 4 + m.headDy;
  const base = 32 + m.bodyDx;
  const q = !side && ctx.q === 1;
  return {
    s,
    isBack: ctx.view === "back",
    side,
    q,
    // 3/4: the head turns toward screen-right, the body stays a little behind
    bx: side ? base - 2 : q ? base - 1 : base,
    hx: side ? base + 2 : q ? base + 1.5 : base,
    footY,
    bodyCy,
    bodyRx,
    bodyRy,
    headCy,
    headRx,
    headRy,
    crown: headCy - headRy,
  };
}

function flatRamp(c: Rgba, shadow?: Rgba): ShadeRamp {
  return { light: c, main: c, shadow: shadow ?? c };
}

function farRamp(r: ShadeRamp): ShadeRamp {
  return { light: r.main, main: r.shadow, shadow: r.deep ?? r.shadow };
}

/** Head ellipse plus an optional muzzle that pokes forward in side view. */
function drawHead(ctx: DrawCtx, fr: Frame, coat: ShadeRamp, muzzle?: ShadeRamp): void {
  ctx.head.fillSoftEllipse(fr.hx, fr.headCy, fr.headRx, fr.headRy, coat);
  if (fr.q && muzzle && !fr.isBack) {
    // the snout starts to show on the turn side
    ctx.head.fillSoftEllipse(fr.hx + fr.headRx * 0.62, fr.headCy + 3.6, 3.4, 2.6, muzzle);
  }
  if (fr.q && fr.isBack) {
    // a sliver of cheek peeks past the head on the turn side
    ctx.head.fillSoftEllipse(fr.hx + fr.headRx - 0.6, fr.headCy + 2.2, 2.2, 3.2, coat);
  }
  if (fr.side && muzzle) {
    ctx.head.fillSoftEllipse(fr.hx + fr.headRx - 1.5, fr.headCy + 3.6, 3.8, 3, muzzle);
  }
}

/** Bean body + belly patch. */
function drawBody(ctx: DrawCtx, fr: Frame, coat: ShadeRamp, belly?: ShadeRamp): void {
  ctx.torso.fillSoftEllipse(fr.bx, fr.bodyCy, fr.bodyRx, fr.bodyRy, coat);
  if (!belly || fr.isBack) return;
  if (fr.side) {
    ctx.torso.fillSoftEllipse(fr.bx + fr.bodyRx * 0.45, fr.bodyCy + 1, fr.bodyRx * 0.45, fr.bodyRy * 0.72, belly);
  } else if (fr.q) {
    ctx.torso.fillSoftEllipse(fr.bx + fr.bodyRx * 0.22, fr.bodyCy + 1.2, fr.bodyRx * 0.52, fr.bodyRy * 0.72, belly);
  } else {
    ctx.torso.fillSoftEllipse(fr.bx, fr.bodyCy + 1.2, fr.bodyRx * 0.6, fr.bodyRy * 0.72, belly);
  }
}

/** Short stubby legs; in side view the far leg sits behind and darker. */
function drawLegs(ctx: DrawCtx, fr: Frame, ramp: ShadeRamp): void {
  const st = ctx.motion.legStride;
  const y = fr.footY - 2;
  if (fr.side) {
    const near = st === 1 ? 2.5 : st === -1 ? -1.5 : 1.5;
    const far = st === -1 ? 2.5 : st === 1 ? -1.5 : -2.5;
    ctx.behindBody.fillSoftEllipse(fr.bx + far, y - (st === -1 ? 1 : 0), 2.6, 2.5, farRamp(ramp));
    ctx.frontOver.fillSoftEllipse(fr.bx + near, y - (st === 1 ? 1 : 0), 2.7, 2.5, ramp);
    return;
  }
  const off = fr.bodyRx * 0.45;
  if (fr.q) {
    // near leg (screen-left in a right turn) in front, far leg tucked behind and darker
    const nearLayer = fr.isBack ? ctx.behindBody : ctx.frontOver;
    const farLayer = fr.isBack ? ctx.frontOver : ctx.behindBody;
    nearLayer.fillSoftEllipse(fr.bx - off + 0.5, y - (st === 1 ? 1 : 0), 2.7, 2.5, ramp);
    farLayer.fillSoftEllipse(fr.bx + off + 1.5, y - (st === -1 ? 1 : 0) - 0.5, 2.5, 2.4, fr.isBack ? ramp : farRamp(ramp));
    return;
  }
  ctx.frontOver.fillSoftEllipse(fr.bx - off, y - (st === 1 ? 1 : 0), 2.7, 2.5, ramp);
  ctx.frontOver.fillSoftEllipse(fr.bx + off, y - (st === -1 ? 1 : 0), 2.7, 2.5, ramp);
}

/** Small arms at the sides of the body; raised a little when happy. */
function drawArms(ctx: DrawCtx, fr: Frame, ramp: ShadeRamp): void {
  const lift = ctx.motion.eyeMode === "happy" ? -2.5 : 0;
  const y = fr.bodyCy - 1.5 + lift;
  if (fr.side) {
    ctx.frontOver.fillSoftEllipse(fr.bx + 1.5, y + 1, 2.2, 2.8, ramp);
    return;
  }
  const layer = fr.isBack ? ctx.behindBody : ctx.frontOver;
  if (fr.q) {
    // far arm (turn side) slips behind the body
    layer.fillSoftEllipse(fr.bx - fr.bodyRx + 0.6, y, 2.2, 2.8, ramp);
    (fr.isBack ? ctx.frontOver : ctx.behindBody).fillSoftEllipse(fr.bx + fr.bodyRx - 1.2, y - 0.5, 2.0, 2.6, fr.isBack ? ramp : farRamp(ramp));
    return;
  }
  layer.fillSoftEllipse(fr.bx - fr.bodyRx + 0.2, y, 2.2, 2.8, ramp);
  layer.fillSoftEllipse(fr.bx + fr.bodyRx - 0.2, y, 2.2, 2.8, ramp);
}

/** Rounded triangular ear. */
function earShape(layer: PixelGrid, a: Pt, b: Pt, tip: Pt, ramp: ShadeRamp, inner?: Rgba, tipR = 1.4): void {
  layer.fillShadedPolygon([a, tip, b], ramp, { dither: false });
  layer.fillDisc(tip[0], tip[1] + tipR * 0.6, tipR, ramp.main);
  if (inner) {
    const cx = (a[0] + b[0] + tip[0]) / 3;
    const cy = (a[1] + b[1] + tip[1]) / 3;
    const k = 0.5;
    const sh = (p: Pt): Pt => [cx + (p[0] - cx) * k, cy + (p[1] - cy) * k + 1];
    layer.fillShadedPolygon([sh(a), sh(tip), sh(b)], flatRamp(inner), { dither: false });
  }
}

/** Pointed-but-soft ears. Side view: near ear on the head, far ear behind. */
function drawPointEars(
  ctx: DrawCtx,
  fr: Frame,
  o: { spread: number; height: number; width: number; ramp: ShadeRamp; inner?: Rgba; tipR?: number; tipColor?: Rgba }
): void {
  const c = fr.crown;
  const ear = (layer: PixelGrid, x: number, dir: -1 | 1, ramp: ShadeRamp, inner?: Rgba, widthScale = 1) => {
    const tipX = x + dir * fr.headRx * 0.08;
    const half = fr.headRx * o.width * 0.5 * widthScale;
    earShape(layer, [x - half, c + 4], [x + half, c + 4], [tipX, c - o.height], ramp, inner, o.tipR);
    if (o.tipColor) layer.fillDisc(tipX, c - o.height + 1.2, (o.tipR ?? 1.4) + 0.2, o.tipColor);
  };
  if (fr.side) {
    ear(ctx.behindBody, fr.hx + fr.headRx * 0.15, 1, farRamp(o.ramp));
    ear(ctx.head, fr.hx - fr.headRx * 0.3, -1, o.ramp, o.inner);
    return;
  }
  const inner = fr.isBack ? undefined : o.inner;
  if (fr.q) {
    ear(ctx.head, fr.hx - fr.headRx * o.spread * 0.72, -1, o.ramp, inner);
    ear(ctx.behindBody, fr.hx + fr.headRx * o.spread * 0.92, 1, fr.isBack ? o.ramp : farRamp(o.ramp), undefined, 0.84);
    return;
  }
  ear(ctx.head, fr.hx - fr.headRx * o.spread, -1, o.ramp, inner);
  ear(ctx.head, fr.hx + fr.headRx * o.spread, 1, o.ramp, inner);
}

/** Round ears (panda, koala, tiger). */
function drawRoundEars(
  ctx: DrawCtx,
  fr: Frame,
  o: { spread: number; r: number; drop?: number; ramp: ShadeRamp; inner?: Rgba; innerR?: number }
): void {
  const y = fr.crown + (o.drop ?? 2);
  if (fr.side) {
    ctx.behindBody.fillSoftEllipse(fr.hx + fr.headRx * 0.1, y - 0.5, o.r, o.r * 0.92, farRamp(o.ramp));
    ctx.head.fillSoftEllipse(fr.hx - fr.headRx * 0.3, y, o.r, o.r * 0.92, o.ramp);
    if (o.inner) ctx.head.fillDisc(fr.hx - fr.headRx * 0.3 + 0.5, y + 0.3, o.innerR ?? o.r * 0.45, o.inner);
    return;
  }
  if (fr.q) {
    // near ear rotates toward the centre; far ear slides to the turn-side rim and partly behind
    const nearX = fr.hx - fr.headRx * o.spread * 0.72;
    const farX = fr.hx + fr.headRx * o.spread * 1.04;
    ctx.behindBody.fillSoftEllipse(farX, y + 0.5, o.r * 0.9, o.r * 0.86, fr.isBack ? o.ramp : farRamp(o.ramp));
    ctx.head.fillSoftEllipse(nearX, y, o.r, o.r * 0.92, o.ramp);
    if (o.inner && !fr.isBack) ctx.head.fillDisc(nearX, y + 0.3, o.innerR ?? o.r * 0.45, o.inner);
    return;
  }
  for (const d of [-1, 1] as const) {
    const x = fr.hx + d * fr.headRx * o.spread;
    ctx.head.fillSoftEllipse(x, y, o.r, o.r * 0.92, o.ramp);
    if (o.inner && !fr.isBack) ctx.head.fillDisc(x, y + 0.3, o.innerR ?? o.r * 0.45, o.inner);
  }
}

/** Tail: right side in front view, out the back in side/3/4 view, over the body in back view. */
function drawTail(
  ctx: DrawCtx,
  fr: Frame,
  o: { r0: number; r1: number; ramp: ShadeRamp; tip?: ShadeRamp; tipFrom?: number; reach: number; lift: number; curl?: number; fan?: number }
): void {
  const m = ctx.motion;
  const fan = o.fan ?? 0;
  const curl = o.curl ?? 0;
  const tipOpts = o.tip ? { tipColor: o.tip.main, tipLight: o.tip.light, tipFrom: o.tipFrom ?? 0.62 } : undefined;
  if (fr.isBack) {
    const sx = fr.q ? fr.bx - fr.bodyRx * 0.25 + fan * 2.5 : fr.bx + fan * 3;
    const rx = fr.q ? -o.reach * 0.55 : o.reach;
    ctx.frontOver.drawThickCurve(
      [
        [sx, fr.bodyCy + 3],
        [sx + fan * o.reach * 0.7 + m.tailDx + (fr.q ? rx * 0.6 : 2), fr.bodyCy + 1 - o.lift * 0.3],
        [sx + fan * o.reach + m.tailDx + (fr.q ? rx : 3 - curl * 0.4), fr.bodyCy - o.lift * 0.55 + m.tailDy],
      ],
      o.r0,
      o.r1,
      o.ramp,
      tipOpts
    );
    return;
  }
  const dir = fr.side || fr.q ? -1 : 1;
  const sx = fr.bx + dir * fr.bodyRx * (fr.q ? 0.52 : 0.55);
  const reach = fr.q ? o.reach * 0.85 : o.reach;
  const sy = fr.bodyCy + 3;
  ctx.behindBody.drawThickCurve(
    [
      [sx, sy],
      [sx + dir * (reach + fan * 2) + m.tailDx * dir, sy - o.lift * 0.35 + fan * 3],
      [sx + dir * (reach - curl + fan * 3) + m.tailDx * dir, sy - o.lift + fan * 5 + m.tailDy],
    ],
    o.r0,
    o.r1,
    o.ramp,
    tipOpts
  );
}

function sparkle(layer: PixelGrid, x: number, y: number, c: Rgba): void {
  layer.setPixel(x, y, c);
  layer.setPixel(x - 1, y, c);
  layer.setPixel(x + 1, y, c);
  layer.setPixel(x, y - 1, c);
  layer.setPixel(x, y + 1, c);
}

// ---------------------------------------------------------------------------
// Face toolkit: stamps painted on the left and mirrored to the right
// ---------------------------------------------------------------------------
function paint(layer: PixelGrid, x0: number, y0: number, rows: readonly string[], pal: Palette, mirrorCx?: number): void {
  rows.forEach((row, dy) => {
    for (let dx = 0; dx < row.length; dx++) {
      const c = pal[row[dx]];
      if (!c) continue;
      layer.setPixel(x0 + dx, y0 + dy, c);
      if (mirrorCx !== undefined) layer.setPixel(2 * mirrorCx - (x0 + dx), y0 + dy, c);
    }
  });
}

const flipRows = (rows: readonly string[]) => rows.map((r) => r.split("").reverse().join(""));

interface FaceSpec {
  eye: readonly string[]; // the LEFT eye as it appears on screen
  spread: number; // px from the centre column to the inner edge of each eye
  eyeDy?: number;
  cheek?: readonly string[];
  cheekDx?: number; // shift from the eye's outer edge (negative = outward)
  cheekDy?: number; // rows below the eye top
  mouth: readonly string[]; // centred on the centre column
  mouthDy?: number; // rows below the eye top
  openMouth?: readonly string[];
  /** side view: is there a muzzle poking out? then nose/mouth go on its tip */
  muzzle?: boolean;
  sideMouth?: readonly string[];
  extras?: (cx: number, eyeTop: number, leftX: number) => void;
}

const HAPPY_EYE = [".K.", "K.K"] as const;

function facePalette(ctx: DrawCtx, more: Palette = {}): Palette {
  const p = ctx.palette;
  return {
    E: p.eyeMain,
    G: p.eyeWhite,
    W: [255, 255, 255, 255],
    K: p.outline,
    P: p.blush,
    N: p.nose,
    T: p.trimMain,
    S: p.trimShadow,
    A: p.accentMain,
    L: p.accentLight,
    D: p.bodyDeep,
    R: [243, 139, 156, 255],
    ...more,
  };
}

function drawFace(ctx: DrawCtx, fr: Frame, spec: FaceSpec, pal: Palette): DirectionalAnchors {
  const m = ctx.motion;
  const cx = Math.round(fr.hx);
  const eyeTop = Math.round(fr.headCy + 1) + (spec.eyeDy ?? 0);
  const w = spec.eye[0].length;
  const h = spec.eye.length;
  const leftX = cx - spec.spread - w + 1;
  const closed = m.eyeMode === "rest" || m.eyeMode === "blink";
  const happy = m.eyeMode === "happy";
  const eyeRows = closed
    ? [...Array(h - 1).fill(""), "K".repeat(Math.max(2, w))]
    : happy
      ? [...Array(Math.max(0, h - 2)).fill(""), ...HAPPY_EYE]
      : spec.eye;
  const mouthRows = m.mouthMode === "open" ? spec.openMouth ?? [".K.", "KRK", ".K."] : spec.mouth;
  const mouthY = eyeTop + (spec.mouthDy ?? h + 2);
  const sideEyeX = Math.round(fr.hx + fr.headRx * 0.42) - Math.floor(w / 2);

  let outLeftEyeX = leftX;
  let outRightEyeX = cx + spec.spread;
  let outMouthX = cx;

  if (fr.side) {
    const rows = flipRows(eyeRows);
    paint(ctx.head, sideEyeX, eyeTop, rows, pal);
    if (spec.cheek) paint(ctx.head, sideEyeX - 2, eyeTop + (spec.cheekDy ?? h + 1), spec.cheek, pal);
    const sm = spec.sideMouth ?? ["K.", ".K"];
    if (spec.muzzle) {
      const tipX = Math.round(fr.hx + fr.headRx + 1.6);
      const tipY = Math.round(fr.headCy + 2.6);
      if (pal.N) ctx.head.setPixel(tipX, tipY, pal.N);
      paint(ctx.head, tipX - sm[0].length, tipY + 2, m.mouthMode === "open" ? ["KR", ".R"] : sm, pal);
    } else {
      paint(ctx.head, Math.round(fr.hx + fr.headRx * 0.78), mouthY, m.mouthMode === "open" ? ["KR", ".R"] : sm, pal);
    }
  } else if (!fr.isBack && fr.q) {
    // 3/4: features slide ~2 px toward the turn side; far eye foreshortens 1 col (keep happy arc 3px intact)
    const qx = cx + 2;
    const qLeftX = qx - spec.spread - w + 1;
    const happyShift = happy ? Math.floor((w - 3) / 2) : 0;
    paint(ctx.head, qLeftX + happyShift, eyeTop, eyeRows, pal);
    const farRows = happy ? eyeRows : flipRows(eyeRows).map((r) => r.slice(0, Math.max(1, r.length - 1)));
    const qRightX = qx + spec.spread - 1 + happyShift;
    paint(ctx.head, qRightX, eyeTop, farRows, pal);
    if (spec.cheek) {
      const cw = spec.cheek[0].length;
      paint(ctx.head, qLeftX - cw + 1 + (spec.cheekDx ?? 0), eyeTop + (spec.cheekDy ?? h + 1), spec.cheek, pal);
    }
    paint(ctx.head, qx + 1 - Math.floor(mouthRows[0].length / 2), mouthY, mouthRows, pal);
    spec.extras?.(qx, eyeTop, qLeftX);
    outLeftEyeX = qLeftX;
    outRightEyeX = qx + spec.spread - 1;
    outMouthX = qx + 1;
  } else if (!fr.isBack) {
    paint(ctx.head, happy ? leftX + Math.floor((w - 3) / 2) : leftX, eyeTop, eyeRows, pal, cx);
    if (spec.cheek) {
      const cw = spec.cheek[0].length;
      paint(ctx.head, leftX - cw + 1 + (spec.cheekDx ?? 0), eyeTop + (spec.cheekDy ?? h + 1), spec.cheek, pal, cx);
    }
    paint(ctx.head, cx - Math.floor(mouthRows[0].length / 2), mouthY, mouthRows, pal);
    spec.extras?.(cx, eyeTop, leftX);
  }

  return {
    headX: fr.hx,
    headTopY: fr.crown,
    eyeY: eyeTop,
    leftEyeX: outLeftEyeX,
    rightEyeX: outRightEyeX,
    sideEyeX,
    sideEyeY: eyeTop,
    mouthX: outMouthX,
    mouthY,
    cheekY: eyeTop + h + 1,
    shoulderY: fr.bodyCy - fr.bodyRy + 2,
    backX: fr.bx,
    backY: fr.bodyCy,
    tailX:
      fr.bx +
      (fr.side
        ? -fr.bodyRx * 0.7
        : fr.q
          ? -fr.bodyRx * (fr.isBack ? 0.25 : 0.65)
          : fr.isBack
            ? 0
            : fr.bodyRx * 0.7),
    tailY: fr.bodyCy + 2,
    customFace: true,
  };
}

// ===========================================================================
// SPECIES
// ===========================================================================

// 1. PANDA (판다): white, charcoal ears/limbs, droopy eye patches with sparkle eyes
function drawPanda(ctx: DrawCtx): DirectionalAnchors {
  const p = ctx.palette;
  const fr = makeFrame(ctx);
  const coat = bodyRamp(p);
  const ink = accentRamp(p);
  const leaf = trimRamp(p);
  drawRoundEars(ctx, fr, { spread: 0.66, r: 4, ramp: ink });
  drawHead(ctx, fr, coat, coat);
  drawBody(ctx, fr, coat);
  if (!fr.isBack) ctx.torso.fillSoftEllipse(fr.bx + (fr.side ? 2 : fr.q ? 1 : 0), fr.bodyCy - fr.bodyRy + 2, fr.bodyRx * 0.85, 2, ink);
  drawLegs(ctx, fr, ink);
  drawArms(ctx, fr, ink);
  const ey = Math.round(fr.headCy + 1);
  if (fr.side) {
    ctx.head.fillSoftEllipse(fr.hx + fr.headRx * 0.42, ey + 1.6, 2.8, 2.6, ink);
  } else if (!fr.isBack && fr.q) {
    const qx = Math.round(fr.hx) + 2;
    ctx.head.fillSoftEllipse(qx - 6, ey + 1.6, 3.4, 3, ink);
    ctx.head.fillSoftEllipse(qx - 7.6, ey + 3.4, 2, 1.6, ink);
    ctx.head.fillSoftEllipse(qx + 5.2, ey + 1.6, 2.6, 3, ink); // far patch, foreshortened
  } else if (!fr.isBack) {
    for (const d of [-1, 1] as const) {
      ctx.head.fillSoftEllipse(fr.hx + d * 6, ey + 1.6, 3.4, 3, ink);
      ctx.head.fillSoftEllipse(fr.hx + d * 7.6, ey + 3.4, 2, 1.6, ink);
    }
  }
  if (fr.s >= 1 && !fr.isBack) {
    const x = fr.side ? fr.bx + 3 : fr.bx + fr.bodyRx + 0.5;
    ctx.frontOver.drawLine(Math.round(x), Math.round(fr.bodyCy - 8), Math.round(x), Math.round(fr.bodyCy - 1), leaf.shadow);
    ctx.frontOver.fillSoftEllipse(x + 1.5, fr.bodyCy - 8, 2, 1.2, leaf);
    if (fr.s === 2) ctx.frontOver.fillSoftEllipse(x - 1.5, fr.bodyCy - 6, 2, 1.1, leaf);
  }
  if (fr.s === 2 && !fr.side) ctx.head.fillSoftEllipse(fr.hx + fr.headRx * (fr.q ? 0.15 : 0.35), fr.crown + 1.5, 2.2, 1.3, leaf);
  return drawFace(ctx, fr, {
    eye: ["EE", "EG"],
    spread: 5,
    cheek: ["PP"],
    cheekDx: -3,
    cheekDy: 5,
    mouth: [".N.", "K.K"],
    mouthDy: 5,
    muzzle: true,
    sideMouth: ["K"],
  }, facePalette(ctx, { E: [255, 255, 255, 255], G: [36, 30, 40, 255] }));
}

// 2. DEER (사슴): caramel, cream spots, sideways leaf ears, growing antlers, doe eyes
function drawDeer(ctx: DrawCtx): DirectionalAnchors {
  const p = ctx.palette;
  const fr = makeFrame(ctx);
  const coat = bodyRamp(p);
  const cream = accentRamp(p);
  const antler = trimRamp(p);
  const ah = 3 + fr.s * 2;
  const antlers = fr.side
    ? ([[fr.hx - 2, ctx.head], [fr.hx + 2, ctx.behindBody]] as const)
    : fr.q
      ? ([[fr.hx - 4.5, ctx.head], [fr.hx + 5.5, ctx.behindBody]] as const)
      : ([[fr.hx - 5, ctx.head], [fr.hx + 5, ctx.head]] as const);
  for (const [ax, layer] of antlers) {
    const dir = ax < fr.hx || fr.side ? -1 : 1;
    const r = layer === ctx.behindBody && !fr.isBack ? farRamp(antler) : antler;
    layer.drawThickCurve([[ax, fr.crown + 3], [ax, fr.crown - ah * 0.6], [ax + dir, fr.crown - ah]], 1.4, 1.1, r);
    if (fr.s >= 1) layer.drawThickCurve([[ax, fr.crown - ah * 0.4], [ax + dir * 3, fr.crown - ah * 0.55]], 1.1, 0.9, r);
    if (fr.s === 2) layer.drawThickCurve([[ax, fr.crown - ah * 0.8], [ax - dir * 2.5, fr.crown - ah - 0.5]], 1, 0.9, r);
  }
  const ey = fr.headCy - fr.headRy * 0.4;
  if (fr.side) {
    ctx.head.fillSoftEllipse(fr.hx - 6, ey, 4.4, 2.1, coat);
    ctx.head.fillSoftEllipse(fr.hx - 7, ey, 2.4, 1, flatRamp(p.nose));
  } else if (fr.q) {
    ctx.head.fillSoftEllipse(fr.hx - fr.headRx * 0.85, ey, 3.8, 2.1, coat);
    if (!fr.isBack) ctx.head.fillSoftEllipse(fr.hx - fr.headRx * 0.88, ey, 2, 1, flatRamp(p.nose));
    ctx.behindBody.fillSoftEllipse(fr.hx + fr.headRx * 0.92, ey + 0.3, 3.2, 1.9, fr.isBack ? coat : farRamp(coat));
  } else {
    for (const d of [-1, 1] as const) {
      ctx.head.fillSoftEllipse(fr.hx + d * (fr.headRx + 0.5), ey, 4.4, 2.2, coat);
      if (!fr.isBack) ctx.head.fillSoftEllipse(fr.hx + d * (fr.headRx + 1), ey, 2.4, 1, flatRamp(p.nose));
    }
  }
  drawHead(ctx, fr, coat, cream);
  const headSpots: Array<[number, number]> = fr.isBack
    ? fr.q
      ? [[-7, -5], [1, -7], [5, -2], [-3, -1]]
      : [[-5, -6], [3, -7], [6, -2], [-2, -1]]
    : fr.side
      ? [[-6, -3], [-3, -7]]
      : fr.q
        ? [[-9, -4], [7, -6]]
        : [[-9, -5], [8, -6]];
  for (const [dx, dy] of headSpots) ctx.head.fillRect(Math.round(fr.hx + dx), Math.round(fr.headCy + dy), 2, 2, p.accentLight);
  drawBody(ctx, fr, coat, cream);
  if (!fr.side) for (const dx of fr.q ? [-7, 4] : [-6, 5]) ctx.torso.fillRect(Math.round(fr.bx + dx), Math.round(fr.bodyCy - 3), 2, 2, p.accentLight);
  if (fr.side) ctx.torso.fillRect(Math.round(fr.bx - 4), Math.round(fr.bodyCy - 3), 2, 2, p.accentLight);
  drawLegs(ctx, fr, flatRamp(p.bodyDeep, p.bodyDeep));
  drawArms(ctx, fr, coat);
  if (fr.isBack) ctx.frontOver.fillSoftEllipse(fr.bx - (fr.q ? 2.5 : 0), fr.bodyCy + 2, 2.4, 2, cream);
  return drawFace(ctx, fr, {
    eye: ["K...", ".EE.", "EGEE", "EEEE", ".EE."],
    spread: 3,
    eyeDy: -2,
    cheek: [".PP.", "PPPP"],
    cheekDy: 6,
    mouth: [".NN.", "..K.", ".K.K"],
    mouthDy: 6,
    muzzle: true,
    sideMouth: ["K"],
  }, facePalette(ctx));
}

// 3. PENGUIN (펭귄): slate head + back, white face & belly, flippers, bead eyes, beak
function drawPenguin(ctx: DrawCtx): DirectionalAnchors {
  const p = ctx.palette;
  const fr = makeFrame(ctx, { bw: 1.08, bh: 1.05 });
  const coat = bodyRamp(p);
  const white = accentRamp(p);
  const beak = trimRamp(p);
  if (fr.s >= 1) {
    ctx.head.fillSoftEllipse(fr.hx - (fr.side ? 2 : fr.q ? -1 : 0), fr.crown + 0.5, 1.4, 2 + fr.s * 0.5, coat);
    if (fr.s === 2) ctx.head.fillSoftEllipse(fr.hx + (fr.side ? -4.5 : fr.q ? 1.5 : 2.5), fr.crown + 1.5, 1.2, 1.8, coat);
  }
  drawHead(ctx, fr, coat);
  if (fr.side) {
    ctx.head.fillSoftEllipse(fr.hx + 5, fr.headCy + 2, 7, 7.5, white);
    ctx.head.fillShadedPolygon([[fr.hx + fr.headRx - 1, fr.headCy + 1], [fr.hx + fr.headRx + 3.5, fr.headCy + 2.5], [fr.hx + fr.headRx - 1, fr.headCy + 4]], beak, { dither: false });
  } else if (!fr.isBack && fr.q) {
    ctx.head.fillSoftEllipse(fr.hx - 2.2, fr.headCy + 2, 6.2, 6.8, white);
    ctx.head.fillSoftEllipse(fr.hx + 6.2, fr.headCy + 2, 5.4, 6.4, white);
    if (fr.s === 2) {
      ctx.head.drawLine(Math.round(fr.hx - 4), Math.round(fr.headCy - 3), Math.round(fr.hx - 7), Math.round(fr.headCy - 5), p.trimLight);
      ctx.head.drawLine(Math.round(fr.hx + 8), Math.round(fr.headCy - 3), Math.round(fr.hx + 10), Math.round(fr.headCy - 5), p.trimLight);
    }
  } else if (!fr.isBack) {
    ctx.head.fillSoftEllipse(fr.hx - 4.5, fr.headCy + 2, 6.4, 6.8, white);
    ctx.head.fillSoftEllipse(fr.hx + 4.5, fr.headCy + 2, 6.4, 6.8, white);
    if (fr.s === 2) {
      for (const d of [-1, 1] as const) ctx.head.drawLine(Math.round(fr.hx + d * 6), Math.round(fr.headCy - 3), Math.round(fr.hx + d * 9), Math.round(fr.headCy - 5), p.trimLight);
    }
  }
  drawBody(ctx, fr, coat, white);
  const lift = ctx.motion.eyeMode === "happy" ? -2 : 0;
  if (fr.side) {
    ctx.frontOver.fillSoftEllipse(fr.bx - 1, fr.bodyCy, 2.2, 4.8, coat);
  } else if (fr.q) {
    (fr.isBack ? ctx.behindBody : ctx.frontOver).fillSoftEllipse(fr.bx - fr.bodyRx + 0.5, fr.bodyCy - 1 + lift, 2.2, 4.6, coat);
    (fr.isBack ? ctx.frontOver : ctx.behindBody).fillSoftEllipse(fr.bx + fr.bodyRx - 0.5, fr.bodyCy - 1 + lift, 1.8, 4.4, fr.isBack ? coat : farRamp(coat));
  } else {
    const layer = fr.isBack ? ctx.behindBody : ctx.frontOver;
    layer.fillSoftEllipse(fr.bx - fr.bodyRx - 0.3, fr.bodyCy - 1 + lift, 2, 4.6, coat);
    layer.fillSoftEllipse(fr.bx + fr.bodyRx + 0.3, fr.bodyCy - 1 + lift, 2, 4.6, coat);
  }
  const st = ctx.motion.legStride;
  if (fr.side) {
    ctx.behindBody.fillSoftEllipse(fr.bx - 1 - st, fr.footY - 1.2, 3.2, 1.5, farRamp(beak));
    ctx.frontOver.fillSoftEllipse(fr.bx + 2 + st, fr.footY - 1.2, 3.2, 1.5, beak);
  } else if (fr.q) {
    (fr.isBack ? ctx.behindBody : ctx.frontOver).fillSoftEllipse(fr.bx - 3.5, fr.footY - 1.2 - (st === 1 ? 1 : 0), 3.2, 1.5, beak);
    (fr.isBack ? ctx.frontOver : ctx.behindBody).fillSoftEllipse(fr.bx + 4.5, fr.footY - 1.2 - (st === -1 ? 1 : 0) - 0.4, 2.8, 1.4, fr.isBack ? beak : farRamp(beak));
  } else {
    ctx.frontOver.fillSoftEllipse(fr.bx - 4, fr.footY - 1.2 - (st === 1 ? 1 : 0), 3.2, 1.5, beak);
    ctx.frontOver.fillSoftEllipse(fr.bx + 4, fr.footY - 1.2 - (st === -1 ? 1 : 0), 3.2, 1.5, beak);
  }
  return drawFace(ctx, fr, {
    eye: ["E", "E"],
    spread: 5,
    cheek: ["PPP", "PPP"],
    cheekDx: -1,
    cheekDy: 3,
    mouth: ["TTT", ".S."],
    mouthDy: 2,
    openMouth: ["TTT", "R.R", ".S."],
    sideMouth: [""],
  }, facePalette(ctx));
}

// 4. KOALA (코알라): grey, huge fluffy ears, big button nose, sleepy eyes
function drawKoala(ctx: DrawCtx): DirectionalAnchors {
  const p = ctx.palette;
  const fr = makeFrame(ctx);
  const coat = bodyRamp(p);
  const fluff = accentRamp(p);
  const leaf = trimRamp(p);
  const earY = fr.crown + 4;
  if (fr.side) {
    ctx.behindBody.fillSoftEllipse(fr.hx + 2, earY - 1, 5, 4.6, farRamp(coat));
    ctx.head.fillSoftEllipse(fr.hx - 5, earY, 5.4, 5, coat);
    ctx.head.fillSoftEllipse(fr.hx - 5, earY + 0.5, 3, 2.8, fluff);
  } else if (fr.q) {
    const nearX = fr.hx - fr.headRx * 0.68;
    const farX = fr.hx + fr.headRx * 0.92;
    ctx.behindBody.fillSoftEllipse(farX, earY + 0.4, 4.4, 4.5, fr.isBack ? coat : farRamp(coat));
    if (!fr.isBack) ctx.behindBody.fillSoftEllipse(farX + 0.4, earY + 0.8, 2.2, 2.4, fluff);
    ctx.head.fillSoftEllipse(nearX, earY, 5.2, 5.0, coat);
    if (!fr.isBack) ctx.head.fillSoftEllipse(nearX, earY + 0.5, 3.0, 2.9, fluff);
  } else {
    for (const d of [-1, 1] as const) {
      const x = fr.hx + d * fr.headRx * 0.85;
      ctx.head.fillSoftEllipse(x, earY, 5.4, 5, coat);
      if (!fr.isBack) ctx.head.fillSoftEllipse(x, earY + 0.5, 3.2, 3, fluff);
    }
  }
  drawHead(ctx, fr, coat);
  if (fr.side) {
    ctx.head.fillSoftEllipse(fr.hx + fr.headRx - 0.5, fr.headCy + 2.5, 2.8, 3.2, flatRamp([92, 86, 100, 255]));
  }
  drawBody(ctx, fr, coat, fluff);
  drawLegs(ctx, fr, coat);
  drawArms(ctx, fr, coat);
  if (fr.s >= 1 && !fr.isBack) {
    const x = fr.side ? fr.bx + 3.5 : fr.q ? fr.bx - fr.bodyRx + 0.5 : fr.bx - fr.bodyRx - 0.5;
    ctx.frontOver.fillSoftEllipse(x, fr.bodyCy - 5, 1.4, 2.6, leaf);
    if (fr.s === 2) ctx.frontOver.fillSoftEllipse(x + (fr.side ? 2 : -1.5), fr.bodyCy - 7.5, 1.2, 2, leaf);
  }
  return drawFace(ctx, fr, {
    eye: ["KKK", ".EE"],
    spread: 5,
    cheek: ["PP"],
    cheekDx: -1,
    cheekDy: 4,
    mouth: [".NNN.", "NNNNN", "NMNNN", ".NNN.", "..K.."],
    mouthDy: 1,
    openMouth: [".NNN.", "NNNNN", "NMNNN", ".NNN.", "..R.."],
    sideMouth: ["K"],
  }, facePalette(ctx, { N: [92, 86, 100, 255], M: [130, 124, 138, 255] }));
}

// 5. AXOLOTL (우파루파): pink, extra-wide head, coral gill fronds, tiny eyes, huge smile
function drawAxolotl(ctx: DrawCtx): DirectionalAnchors {
  const p = ctx.palette;
  const m = ctx.motion;
  const fr = makeFrame(ctx, { hw: 1.12, hh: 0.92 });
  const coat = bodyRamp(p);
  const belly = accentRamp(p);
  const gill = trimRamp(p);
  drawTail(ctx, fr, { r0: 3.2, r1: 2.2, ramp: coat, tip: gill, tipFrom: 0.8, reach: 9, lift: 3, curl: -2 });
  const fronds = fr.s === 2 ? [-6, -2, 2, 6] : [-5, 0, 5];
  const len = 4 + fr.s;
  const gillAt = (layer: PixelGrid, rootX: number, d: number, ramp: ShadeRamp) => {
    for (const dy of fronds) {
      const ry = fr.headCy - 3 + dy * 0.7;
      layer.drawThickCurve([[rootX, ry], [rootX + d * len * 0.7 + m.tailDx * d, ry + dy * 0.35 - 1], [rootX + d * len, ry + dy * 0.55]], 1.5, 1.2, ramp);
    }
  };
  if (fr.side) {
    gillAt(ctx.behindBody, fr.hx - fr.headRx + 5, -0.7, farRamp(gill));
    gillAt(ctx.behindBody, fr.hx - fr.headRx + 3, -1, gill);
  } else if (fr.q) {
    gillAt(ctx.head, fr.hx - fr.headRx + 3, -1, gill);
    gillAt(ctx.behindBody, fr.hx + fr.headRx - 3, 0.68, fr.isBack ? gill : farRamp(gill));
  } else {
    gillAt(ctx.head, fr.hx - fr.headRx + 2, -1, gill);
    gillAt(ctx.head, fr.hx + fr.headRx - 2, 1, gill);
  }
  drawHead(ctx, fr, coat);
  if (fr.s === 2) for (const [dx, dy] of [[-8, -6], [7, -7], [10, -2]] as const) ctx.head.fillRect(Math.round(fr.hx + dx * (fr.side ? -0.4 : fr.q ? 0.8 : 1)), Math.round(fr.headCy + dy), 2, 1, p.accentLight);
  drawBody(ctx, fr, coat, belly);
  drawLegs(ctx, fr, coat);
  drawArms(ctx, fr, coat);
  return drawFace(ctx, fr, {
    eye: ["GE", "EE"],
    spread: 7,
    eyeDy: -1,
    cheek: ["PP"],
    cheekDx: 1,
    cheekDy: 3,
    mouth: ["K.....K", ".KKKKK."],
    mouthDy: 3,
    openMouth: ["K.....K", ".KRRRK.", "..KKK.."],
    sideMouth: ["K..", ".KK"],
  }, facePalette(ctx));
}

// 6. FOX (여우): peach, tall soft ears with dark tips, cream mask, sly eyes, big tail
function drawFox(ctx: DrawCtx): DirectionalAnchors {
  const p = ctx.palette;
  const fr = makeFrame(ctx);
  const coat = bodyRamp(p);
  const cream = accentRamp(p);
  const tail = { r0: 3, r1: 4.8 + fr.s * 0.4, ramp: coat, tip: cream, tipFrom: 0.62, reach: 9, lift: 12 + fr.s * 2, curl: 3 };
  if (fr.s === 2) {
    drawTail(ctx, fr, { ...tail, fan: -1, r1: 3.8 });
    drawTail(ctx, fr, { ...tail, fan: 1, r1: 3.8 });
  }
  drawTail(ctx, fr, tail);
  drawPointEars(ctx, fr, { spread: 0.56, height: 6 + fr.s, width: 0.56, ramp: coat, inner: p.accentMain, tipR: 1.5, tipColor: p.bodyDeep });
  drawHead(ctx, fr, coat, cream);
  if (fr.side) {
    ctx.head.fillSoftEllipse(fr.hx + 6, fr.headCy + 6, 5, 3.4, cream);
  } else if (!fr.isBack && fr.q) {
    ctx.head.fillSoftEllipse(fr.hx - 4.5, fr.headCy + 6.5, 6.2, 3.6, cream);
    ctx.head.fillSoftEllipse(fr.hx + 7.5, fr.headCy + 6.5, 4.6, 3.4, cream);
    if (fr.s === 2) ctx.head.fillDisc(fr.hx + 2, fr.headCy - 7, 1.1, p.trimMain);
  } else if (!fr.isBack) {
    ctx.head.fillSoftEllipse(fr.hx - 6.5, fr.headCy + 6.5, 6, 3.6, cream);
    ctx.head.fillSoftEllipse(fr.hx + 6.5, fr.headCy + 6.5, 6, 3.6, cream);
    if (fr.s === 2) ctx.head.fillDisc(fr.hx, fr.headCy - 7, 1.1, p.trimMain);
  }
  drawBody(ctx, fr, coat, cream);
  drawLegs(ctx, fr, flatRamp(p.bodyDeep, p.bodyDeep));
  drawArms(ctx, fr, coat);
  return drawFace(ctx, fr, {
    eye: ["K..", ".GE", ".EE"],
    spread: 4,
    cheek: ["PP"],
    cheekDy: 4,
    mouth: ["..N..", "K.K.K", ".K.K."],
    mouthDy: 3,
    muzzle: true,
    sideMouth: ["K"],
  }, facePalette(ctx));
}

// 7. CAT (고양이): milky with one ginger patch, perky ears, whiskers, "ω" mouth
function drawCat(ctx: DrawCtx): DirectionalAnchors {
  const p = ctx.palette;
  const fr = makeFrame(ctx);
  const coat = bodyRamp(p);
  const patch = accentRamp(p);
  const trim = trimRamp(p);
  drawTail(ctx, fr, { r0: 1.9, r1: 1.8, ramp: patch, reach: 7, lift: 13 + fr.s * 2, curl: 5 });
  drawPointEars(ctx, fr, { spread: 0.6, height: 4 + fr.s, width: 0.52, ramp: coat, inner: p.nose, tipR: 1.2 });
  drawHead(ctx, fr, coat, coat);
  if (fr.side) ctx.head.fillSoftEllipse(fr.hx - 5, fr.headCy - 5, 5, 4, patch);
  else if (fr.q) ctx.head.fillSoftEllipse(fr.hx + (fr.isBack ? 2 : -5.5), fr.headCy - 6, 5.2, 4.3, patch);
  else ctx.head.fillSoftEllipse(fr.hx + (fr.isBack ? 1 : -1) * 7, fr.headCy - 6, 5.5, 4.5, patch);
  drawBody(ctx, fr, coat, flatRamp(p.bodyLight));
  if (!fr.side) ctx.torso.fillSoftEllipse(fr.bx + (fr.isBack ? (fr.q ? -5 : -4) : fr.q ? 6 : 5), fr.bodyCy + 1, 3, 2.6, patch);
  if (fr.s >= 1 && !fr.isBack) {
    const y = Math.round(fr.bodyCy - fr.bodyRy + 4.5);
    if (fr.side) ctx.frontOver.fillDisc(fr.bx + fr.bodyRx * 0.6, y + 1, 1.3, p.trimLight);
    else if (fr.q) {
      ctx.torso.fillRect(Math.round(fr.bx - 4), y, 10, 1, trim.main);
      ctx.frontOver.fillDisc(fr.bx + 2, y + 1.5, 1.3, p.trimLight);
    } else {
      ctx.torso.fillRect(Math.round(fr.bx - 5), y, 10, 1, trim.main);
      ctx.frontOver.fillDisc(fr.bx, y + 1.5, 1.3, p.trimLight);
    }
  }
  if (fr.s === 2 && !fr.isBack && !fr.side) sparkle(ctx.head, Math.round(fr.hx + (fr.q ? 10 : 9)), Math.round(fr.headCy - 4), p.trimLight);
  drawLegs(ctx, fr, coat);
  drawArms(ctx, fr, coat);
  return drawFace(ctx, fr, {
    eye: ["GE", "EE", "EE"],
    spread: 5,
    eyeDy: -1,
    cheek: ["PP"],
    cheekDx: -1,
    cheekDy: 4,
    mouth: ["..N..", "K.K.K", ".K.K."],
    mouthDy: 4,
    muzzle: true,
    sideMouth: ["K"],
    extras: (cx, eyeTop, leftX) => {
      if (fr.q) {
        paint(ctx.head, leftX - 6, eyeTop + 4, ["KKK", "", "KKK"], { K: p.outline });
        paint(ctx.head, cx + 6, eyeTop + 4, ["KK", "", "KK"], { K: p.outline });
      } else {
        paint(ctx.head, leftX - 6, eyeTop + 4, ["KKK", "", "KKK"], { K: p.outline }, cx);
      }
    },
  }, facePalette(ctx));
}

// 8. RED PANDA (레서판다): rust, white brows & muzzle, tear marks, ringed tail
function drawRedPanda(ctx: DrawCtx): DirectionalAnchors {
  const p = ctx.palette;
  const fr = makeFrame(ctx);
  const coat = bodyRamp(p);
  const white = accentRamp(p);
  const dark = trimRamp(p);
  const reach = 9 + fr.s;
  const lift = 11 + fr.s;
  drawTail(ctx, fr, { r0: 3.2, r1: 4, ramp: coat, tip: dark, tipFrom: 0.78, reach, lift, curl: 2 });
  if (!fr.isBack) {
    const dir = fr.side || fr.q ? -1 : 1;
    const sx = fr.bx + dir * fr.bodyRx * (fr.q ? 0.52 : 0.55);
    const rReach = fr.q ? reach * 0.85 : reach;
    for (const t of [0.42, 0.64]) ctx.behindBody.fillSoftEllipse(sx + dir * rReach * t + ctx.motion.tailDx * dir, fr.bodyCy + 3 - lift * t * 0.9, 3.4, 1.1, dark);
  }
  drawPointEars(ctx, fr, { spread: 0.62, height: 4 + fr.s, width: 0.62, ramp: coat, inner: p.accentMain, tipR: 1.8 });
  drawHead(ctx, fr, coat, white);
  const ey = Math.round(fr.headCy + 1);
  if (fr.side) {
    ctx.head.fillSoftEllipse(fr.hx + 6, ey - 3.5, 2, 1.2, white);
    ctx.head.fillSoftEllipse(fr.hx + 2, ey + 4, 3, 2.6, white);
  } else if (!fr.isBack && fr.q) {
    const qx = fr.hx + 2;
    ctx.head.fillSoftEllipse(qx - 6, ey - 4, 2.4, 1.4, white);
    ctx.head.fillSoftEllipse(qx + 5.0, ey - 4, 1.8, 1.3, white);
    ctx.head.fillSoftEllipse(qx + 1, ey + 6, 4.6, 3.0, white);
    ctx.head.fillSoftEllipse(fr.hx - fr.headRx + 2.6, ey + 3, 2.2, 2.4, white);
    ctx.head.fillSoftEllipse(fr.hx + fr.headRx - 3.6, ey + 3, 1.8, 2.1, white);
    ctx.head.drawLine(Math.round(qx - 7), ey + 3, Math.round(qx - 8), ey + 6, p.bodyDeep);
    ctx.head.drawLine(Math.round(qx + 5.5), ey + 3, Math.round(qx + 6), ey + 6, p.bodyDeep);
  } else if (!fr.isBack) {
    ctx.head.fillSoftEllipse(fr.hx - 6, ey - 4, 2.4, 1.4, white);
    ctx.head.fillSoftEllipse(fr.hx + 6, ey - 4, 2.4, 1.4, white);
    ctx.head.fillSoftEllipse(fr.hx, ey + 6, 5.5, 3.2, white);
    ctx.head.fillSoftEllipse(fr.hx - 12, ey + 3, 2.6, 2.6, white);
    ctx.head.fillSoftEllipse(fr.hx + 12, ey + 3, 2.6, 2.6, white);
    ctx.head.drawLine(Math.round(fr.hx - 7), ey + 3, Math.round(fr.hx - 8), ey + 6, p.bodyDeep);
    ctx.head.drawLine(Math.round(fr.hx + 7), ey + 3, Math.round(fr.hx + 8), ey + 6, p.bodyDeep);
  }
  drawBody(ctx, fr, coat);
  drawLegs(ctx, fr, dark);
  drawArms(ctx, fr, dark);
  if (fr.s === 2 && !fr.isBack) {
    const fx = fr.hx + (fr.side ? -6 : fr.q ? fr.headRx * 0.48 : fr.headRx * 0.75);
    ctx.head.fillDisc(fx, fr.crown + 4, 1.6, [255, 214, 226, 255]);
    ctx.head.setPixel(Math.round(fx), Math.round(fr.crown + 4), p.trimLight);
  }
  return drawFace(ctx, fr, {
    eye: [".EE", "EGE", "EEE", ".E."],
    spread: 4,
    eyeDy: -2,
    mouth: [".N.", "K.K", ".K."],
    mouthDy: 6,
    openMouth: [".N.", "KRK", ".R."],
    muzzle: true,
    sideMouth: ["K"],
  }, facePalette(ctx));
}

// 9. TIGER (호랑이): butter orange, soft stripes, determined brows, tiny fang
function drawTiger(ctx: DrawCtx): DirectionalAnchors {
  const p = ctx.palette;
  const fr = makeFrame(ctx);
  const coat = bodyRamp(p);
  const cream = accentRamp(p);
  const stripe = p.trimMain;
  drawTail(ctx, fr, { r0: 2.2, r1: 2, ramp: coat, tip: flatRamp(stripe), tipFrom: 0.8, reach: 8, lift: 9 + fr.s * 2, curl: 4 });
  drawRoundEars(ctx, fr, { spread: 0.62, r: 3.6, ramp: coat, inner: p.accentMain, innerR: 1.6 });
  drawHead(ctx, fr, coat, cream);
  const H = ctx.head;
  const cx = fr.hx;
  const top = fr.crown;
  if (fr.isBack) {
    for (const dy of [3, 7, 11, 15]) H.fillRect(Math.round(cx - (fr.q ? 5 : 4)), Math.round(top + dy), fr.q ? 7 : 8, 1, stripe);
  } else if (fr.side) {
    for (const dy of [3, 7]) H.fillRect(Math.round(cx - 5), Math.round(top + dy), 4, 1, stripe);
    H.fillRect(Math.round(cx - fr.headRx + 1), Math.round(fr.headCy + 1), 3, 1, stripe);
  } else if (fr.q) {
    const qx = cx + 2;
    const n = fr.s + 2;
    for (let i = 0; i < n; i++) {
      const wd = i === Math.floor(n / 2) ? 4 : 2;
      H.fillRect(Math.round(qx - wd / 2), Math.round(top + 2 + i * 2), wd, 1, stripe);
    }
    H.fillRect(Math.round(cx - fr.headRx), Math.round(fr.headCy), 3, 1, stripe);
    H.fillRect(Math.round(cx - fr.headRx + 0.5), Math.round(fr.headCy + 3), 2, 1, stripe);
    H.fillRect(Math.round(cx + fr.headRx - 2), Math.round(fr.headCy), 2, 1, stripe);
    H.fillRect(Math.round(cx + fr.headRx - 1.5), Math.round(fr.headCy + 3), 1, 1, stripe);
    H.fillSoftEllipse(qx + 1, fr.headCy + 6.5, 4.8, 3.2, cream);
  } else {
    const n = fr.s + 2;
    for (let i = 0; i < n; i++) {
      const wd = i === Math.floor(n / 2) ? 4 : 2;
      H.fillRect(Math.round(cx - wd / 2), Math.round(top + 2 + i * 2), wd, 1, stripe);
    }
    for (const d of [-1, 1] as const) {
      H.fillRect(Math.round(cx + d * fr.headRx - (d === 1 ? 3 : 0)), Math.round(fr.headCy), 3, 1, stripe);
      H.fillRect(Math.round(cx + d * (fr.headRx - 0.5) - (d === 1 ? 2 : 0)), Math.round(fr.headCy + 3), 2, 1, stripe);
    }
    H.fillSoftEllipse(cx, fr.headCy + 6.5, 5.5, 3.4, cream);
  }
  drawBody(ctx, fr, coat, cream);
  for (const d of fr.side ? [-1] : [-1, 1]) {
    const w1 = fr.q && d === 1 ? 2 : 3;
    const w2 = fr.q && d === 1 ? 1 : 2;
    ctx.torso.fillRect(Math.round(fr.bx + d * fr.bodyRx - (d === 1 ? w1 : 0)), Math.round(fr.bodyCy - 1), w1, 1, stripe);
    ctx.torso.fillRect(Math.round(fr.bx + d * fr.bodyRx - (d === 1 ? w2 : 0)), Math.round(fr.bodyCy + 2), w2, 1, stripe);
  }
  drawLegs(ctx, fr, cream);
  drawArms(ctx, fr, coat);
  return drawFace(ctx, fr, {
    eye: ["KK.", ".GE", ".EE"],
    spread: 4,
    eyeDy: -1,
    cheek: ["PP"],
    cheekDx: -1,
    cheekDy: 4,
    mouth: ["..N..", "K.K.K", ".KWK."],
    mouthDy: 4,
    muzzle: true,
    sideMouth: ["K", "W"],
  }, facePalette(ctx));
}

// 10. PUPPY (강아지): cream with caramel floppy ears + one eye patch, tongue out
function drawPuppy(ctx: DrawCtx): DirectionalAnchors {
  const p = ctx.palette;
  const fr = makeFrame(ctx);
  const coat = bodyRamp(p);
  const caramel = accentRamp(p);
  const collar = trimRamp(p);
  drawTail(ctx, fr, { r0: 2.2, r1: 1.8, ramp: caramel, reach: 5, lift: 7, curl: 1 });
  drawHead(ctx, fr, coat, coat);
  const earY = fr.crown + 7 + (ctx.motion.eyeMode === "happy" ? -1 : 0);
  if (fr.side) {
    ctx.frontOver.fillSoftEllipse(fr.hx - 4, earY, 3.2, 5.4, caramel);
  } else if (fr.q) {
    ctx.frontOver.fillSoftEllipse(fr.hx - fr.headRx + 3, earY, 3.3, 5.5, caramel);
    ctx.behindBody.fillSoftEllipse(fr.hx + fr.headRx - 0.5, earY, 2.5, 5.0, fr.isBack ? caramel : farRamp(caramel));
    if (!fr.isBack) ctx.head.fillSoftEllipse(fr.hx + 6.4, fr.headCy + 1.5, 2.6, 3.0, caramel);
  } else {
    ctx.frontOver.fillSoftEllipse(fr.hx - fr.headRx + 1, earY, 3.2, 5.4, caramel);
    ctx.frontOver.fillSoftEllipse(fr.hx + fr.headRx - 1, earY, 3.2, 5.4, caramel);
    if (!fr.isBack) ctx.head.fillSoftEllipse(fr.hx + 6, fr.headCy + 1.5, 3.6, 3.2, caramel);
  }
  drawBody(ctx, fr, coat);
  if (fr.s >= 1 && !fr.isBack) {
    const y = Math.round(fr.bodyCy - fr.bodyRy + 4);
    if (fr.side) ctx.torso.fillRect(Math.round(fr.bx), y, 6, 2, collar.main);
    else if (fr.q) {
      ctx.torso.fillRect(Math.round(fr.bx - 4.5), y, 10, 2, collar.main);
      ctx.frontOver.fillDisc(fr.bx + 2, y + 2.5, fr.s === 2 ? 1.6 : 1.2, [255, 226, 128, 255]);
    } else {
      ctx.torso.fillRect(Math.round(fr.bx - 6), y, 12, 2, collar.main);
      ctx.frontOver.fillDisc(fr.bx, y + 2.5, fr.s === 2 ? 1.6 : 1.2, [255, 226, 128, 255]);
    }
  }
  drawLegs(ctx, fr, coat);
  drawArms(ctx, fr, coat);
  return drawFace(ctx, fr, {
    eye: ["GEE", "EEE", ".E."],
    spread: 4,
    eyeDy: -1,
    cheek: ["PP"],
    cheekDx: -1,
    cheekDy: 4,
    mouth: [".NNN.", "..N..", "KK.KK", "..R..", "..R.."],
    mouthDy: 4,
    openMouth: [".NNN.", "..N..", "K.K.K", ".KRK.", "..R.."],
    muzzle: true,
    sideMouth: ["K", "R"],
  }, facePalette(ctx));
}

// 11. SPIRIT (별정령): floating sky head over a wisp body, halo, starry eyes
function drawSpirit(ctx: DrawCtx): DirectionalAnchors {
  const p = ctx.palette;
  const m = ctx.motion;
  const fr = makeFrame(ctx, { hover: true, bw: 0.9 });
  const coat = bodyRamp(p);
  const glow = accentRamp(p);
  const gold = trimRamp(p);
  const dir = fr.side || (fr.q && !fr.isBack) ? -1 : 1;
  const wx = fr.bx + (fr.isBack ? (fr.q ? -2 : 0) : dir * 2);
  ctx.torso.drawThickCurve(
    [[fr.bx, fr.bodyCy - 2], [wx + dir * 2 + m.tailDx, fr.bodyCy + fr.bodyRy], [wx + dir * 9 + m.tailDx, fr.bodyCy + fr.bodyRy - 1 + m.tailDy]],
    fr.bodyRx * 0.95,
    1.2,
    coat,
    { tipColor: p.accentMain, tipLight: p.accentLight, tipFrom: 0.75 }
  );
  if (fr.s === 2 && !fr.side) {
    for (const d of [-1, 1] as const) {
      // 3/4: the far wing (turn side) is foreshortened
      const k = fr.q && d === 1 ? 0.55 : 1;
      ctx.behindBody.drawThickCurve([[fr.bx + d * fr.bodyRx * 0.6, fr.bodyCy - 3], [fr.bx + d * (fr.bodyRx + 6 * k), fr.bodyCy - 8], [fr.bx + d * (fr.bodyRx + 8 * k), fr.bodyCy - 2]], 3.2, 1.6, glow);
    }
  }
  drawHead(ctx, fr, coat);
  drawArms(ctx, fr, coat);
  const hy = Math.round(fr.crown - 3 - fr.s);
  const hr = 5 + fr.s;
  const hcx = fr.hx + (fr.side ? -2 : fr.q ? -0.5 : 0);
  ctx.frontOver.fillSoftEllipse(hcx, hy, hr, 1.6, gold);
  for (let x = Math.round(hcx - hr + 3); x <= Math.round(hcx + hr - 3); x++) ctx.frontOver.clearPixel(x, hy);
  const a = drawFace(ctx, fr, {
    eye: [".E.", "EGE", ".E."],
    spread: 5,
    eyeDy: -1,
    cheek: ["PPP"],
    cheekDy: 4,
    mouth: ["K.K", ".K."],
    mouthDy: 4,
    openMouth: [".K.", "KRK", ".K."],
    extras: (cx) => {
      if (fr.s >= 1) sparkle(ctx.head, cx, Math.round(fr.headCy - 7), p.trimLight);
    },
  }, facePalette(ctx));
  return { ...a, hovering: true };
}

// 12. OWL (부엉이): taupe, ear tufts, cream heart face, BIG round owl eyes, wing arms
function drawOwl(ctx: DrawCtx): DirectionalAnchors {
  const p = ctx.palette;
  const fr = makeFrame(ctx, { bw: 1.05 });
  const coat = bodyRamp(p);
  const cream = accentRamp(p);
  const wing: ShadeRamp = { light: p.bodyMain, main: p.bodyShadow, shadow: p.bodyDeep };
  drawPointEars(ctx, fr, { spread: 0.7, height: 3 + fr.s * 2, width: 0.4, ramp: coat, tipR: 1 });
  drawHead(ctx, fr, coat);
  if (fr.side) {
    ctx.head.fillSoftEllipse(fr.hx + 5, fr.headCy + 1.5, 5.5, 6.5, cream);
    ctx.head.fillShadedPolygon([[fr.hx + fr.headRx - 2, fr.headCy + 2], [fr.hx + fr.headRx + 2, fr.headCy + 3.5], [fr.hx + fr.headRx - 2, fr.headCy + 5]], trimRamp(p), { dither: false });
  } else if (!fr.isBack && fr.q) {
    ctx.head.fillSoftEllipse(fr.hx - 3, fr.headCy + 1.5, 5.8, 6.5, cream);
    ctx.head.fillSoftEllipse(fr.hx + 6.2, fr.headCy + 1.5, 4.8, 6.2, cream);
    if (fr.s === 2) ctx.head.fillDisc(fr.hx + 1.5, fr.crown + 3, 1.2, p.trimLight);
  } else if (!fr.isBack) {
    ctx.head.fillSoftEllipse(fr.hx - 5, fr.headCy + 1.5, 6, 6.5, cream);
    ctx.head.fillSoftEllipse(fr.hx + 5, fr.headCy + 1.5, 6, 6.5, cream);
    if (fr.s === 2) ctx.head.fillDisc(fr.hx, fr.crown + 3, 1.2, p.trimLight);
  }
  drawBody(ctx, fr, coat, cream);
  if (!fr.isBack && !fr.side && fr.s >= 1) {
    const y = Math.round(fr.bodyCy + 1);
    const qShift = fr.q ? 1.5 : 0;
    for (const dx of fr.s === 2 ? [-3, 0, 3] : [-2, 2]) paint(ctx.torso, Math.round(fr.bx + qShift + dx) - 1, y, ["K.K", ".K."], { K: p.accentShadow });
  }
  const lift = ctx.motion.eyeMode === "happy" ? -2 : 0;
  if (fr.side) ctx.frontOver.fillSoftEllipse(fr.bx - 1, fr.bodyCy, 3.6, 5.2, wing);
  else if (fr.q) {
    (fr.isBack ? ctx.behindBody : ctx.frontOver).fillSoftEllipse(fr.bx - fr.bodyRx + 1.2, fr.bodyCy - 1 + lift, 2.8, 4.8, wing);
    (fr.isBack ? ctx.frontOver : ctx.behindBody).fillSoftEllipse(fr.bx + fr.bodyRx - 0.8, fr.bodyCy - 1 + lift, 2.1, 4.4, fr.isBack ? wing : farRamp(wing));
  } else {
    ctx.frontOver.fillSoftEllipse(fr.bx - fr.bodyRx, fr.bodyCy - 1 + lift, 2.6, 4.8, wing);
    ctx.frontOver.fillSoftEllipse(fr.bx + fr.bodyRx, fr.bodyCy - 1 + lift, 2.6, 4.8, wing);
  }
  drawLegs(ctx, fr, flatRamp(p.trimMain, p.trimShadow));
  return drawFace(ctx, fr, {
    eye: [".EE.", "EGEE", "EEEE", ".EE."],
    spread: 2,
    eyeDy: -1,
    cheek: ["PP"],
    cheekDx: -1,
    cheekDy: 5,
    mouth: ["TT", "S."],
    mouthDy: 4,
    openMouth: ["TT", "RR", "S."],
    sideMouth: [""],
  }, facePalette(ctx));
}

// 13. DRAGON (드래곤): mint, nub horns, peach wings, cream tummy, nostril dots + grin
function drawDragon(ctx: DrawCtx): DirectionalAnchors {
  const p = ctx.palette;
  const fr = makeFrame(ctx);
  const coat = bodyRamp(p);
  const belly = accentRamp(p);
  const wingR = trimRamp(p);
  const horn = flatRamp(p.accentLight, p.accentShadow);
  const wingH = 6 + fr.s * 2.5;
  const wingW = 6 + fr.s * 2;
  const wy = fr.bodyCy - fr.bodyRy + 2;
  const wing = (layer: PixelGrid, dir: -1 | 1, ramp: ShadeRamp, rootX: number, wScale = 1) => {
    const ww = wingW * wScale;
    layer.fillShadedPolygon([[rootX, wy + 4], [rootX + dir * ww, wy - wingH], [rootX + dir * (ww + 2 * wScale), wy - wingH + 3], [rootX + dir * ww * 0.75, wy + 3]], ramp, { dither: false });
    layer.fillDisc(rootX + dir * ww, wy - wingH + 1, 1.4, ramp.main);
  };
  const wl = fr.isBack ? ctx.frontOver : ctx.behindBody;
  if (fr.side) {
    wing(ctx.behindBody, -1, farRamp(wingR), fr.bx);
    wing(ctx.frontOver, -1, wingR, fr.bx - 2);
  } else if (fr.q) {
    wing(wl, -1, wingR, fr.bx - fr.bodyRx * 0.45, 1);
    wing(fr.isBack ? ctx.frontOver : ctx.behindBody, 1, fr.isBack ? wingR : farRamp(wingR), fr.bx + fr.bodyRx * 0.55, 0.58);
  } else {
    wing(wl, -1, wingR, fr.bx - fr.bodyRx * 0.5);
    wing(wl, 1, wingR, fr.bx + fr.bodyRx * 0.5);
  }
  drawTail(ctx, fr, { r0: 3.2, r1: 1.3, ramp: coat, reach: 8 + fr.s, lift: 2, curl: -1 });
  const hornH = 2 + fr.s;
  if (fr.side) {
    earShape(ctx.behindBody, [fr.hx + 1, fr.crown + 3], [fr.hx + 5, fr.crown + 3], [fr.hx + 2.5, fr.crown - hornH], farRamp(horn), undefined, 1.5);
    earShape(ctx.head, [fr.hx - 5, fr.crown + 3], [fr.hx - 1, fr.crown + 2], [fr.hx - 4, fr.crown - hornH], horn, undefined, 1.6);
  } else if (fr.q) {
    const xL = fr.hx - fr.headRx * 0.34;
    const xR = fr.hx + fr.headRx * 0.46;
    earShape(ctx.head, [xL - 2.8, fr.crown + 3], [xL + 2.8, fr.crown + 3], [xL - 0.8, fr.crown - hornH], horn, undefined, 1.6);
    earShape(ctx.behindBody, [xR - 2.3, fr.crown + 3], [xR + 2.3, fr.crown + 3], [xR + 0.8, fr.crown - hornH], fr.isBack ? horn : farRamp(horn), undefined, 1.4);
  } else {
    for (const d of [-1, 1] as const) {
      const x = fr.hx + d * fr.headRx * 0.4;
      earShape(ctx.head, [x - 2.8, fr.crown + 3], [x + 2.8, fr.crown + 3], [x + d * 0.8, fr.crown - hornH], horn, undefined, 1.6);
    }
  }
  drawHead(ctx, fr, coat, coat);
  if (fr.isBack) for (const dy of [-6, -2, 2]) ctx.head.fillDisc(fr.hx - (fr.q ? 2 : 0), fr.headCy + dy, 1.2, p.trimMain);
  else if (!fr.side && fr.s >= 1) {
    ctx.head.setPixel(Math.round(fr.hx - (fr.q ? 9 : 10)), Math.round(fr.headCy - 1), p.bodyShadow);
    ctx.head.setPixel(Math.round(fr.hx + (fr.q ? 10 : 10)), Math.round(fr.headCy - 1), p.bodyShadow);
  }
  drawBody(ctx, fr, coat, belly);
  if (!fr.isBack && !fr.side && fr.s === 2) for (const dy of [-1, 2]) ctx.torso.fillRect(Math.round(fr.bx - (fr.q ? 1.5 : 3)), Math.round(fr.bodyCy + dy), fr.q ? 5 : 6, 1, p.accentShadow);
  drawLegs(ctx, fr, coat);
  drawArms(ctx, fr, coat);
  return drawFace(ctx, fr, {
    eye: ["GEE", "EEE"],
    spread: 4,
    cheek: ["PP"],
    cheekDx: -1,
    cheekDy: 3,
    mouth: ["N...N", ".....", "K...K", ".KKK."],
    mouthDy: 2,
    openMouth: ["N...N", ".....", "K...K", ".KRK.", "..K.."],
    muzzle: true,
    sideMouth: ["KK"],
  }, facePalette(ctx));
}

// 14. SHIBA (시바): apricot, cream lower face + eyebrow dots, curled tail, open smile
function drawShiba(ctx: DrawCtx): DirectionalAnchors {
  const p = ctx.palette;
  const fr = makeFrame(ctx);
  const coat = bodyRamp(p);
  const cream = accentRamp(p);
  const scarf = trimRamp(p);
  drawTail(ctx, fr, { r0: 2.6, r1: 2.8 + fr.s * 0.3, ramp: coat, tip: cream, tipFrom: 0.7, reach: 6, lift: 9 + fr.s, curl: 6 });
  drawPointEars(ctx, fr, { spread: 0.62, height: 4 + fr.s, width: 0.62, ramp: coat, inner: p.accentMain, tipR: 1.7 });
  drawHead(ctx, fr, coat, cream);
  const ey = Math.round(fr.headCy + 1);
  if (fr.side) {
    ctx.head.fillSoftEllipse(fr.hx + 4, fr.headCy + 5, 6, 3.6, cream);
    ctx.head.fillRect(Math.round(fr.hx + fr.headRx * 0.42) - 1, ey - 3, 2, 1, p.accentLight);
  } else if (!fr.isBack && fr.q) {
    ctx.head.fillSoftEllipse(fr.hx + 2, fr.headCy + 5.5, fr.headRx * 0.76, 4.6, cream);
    ctx.head.fillRect(Math.round(fr.hx) - 4, ey - 3, 2, 1, p.accentLight);
    ctx.head.fillRect(Math.round(fr.hx) + 6, ey - 3, 1, 1, p.accentLight);
  } else if (!fr.isBack) {
    ctx.head.fillSoftEllipse(fr.hx, fr.headCy + 5.5, fr.headRx * 0.82, 4.8, cream);
    ctx.head.fillRect(Math.round(fr.hx) - 6, ey - 3, 2, 1, p.accentLight);
    ctx.head.fillRect(Math.round(fr.hx) + 5, ey - 3, 2, 1, p.accentLight);
  }
  drawBody(ctx, fr, coat, cream);
  if (fr.s >= 1 && !fr.isBack) {
    const y = fr.bodyCy - fr.bodyRy + 4;
    if (fr.side) ctx.torso.fillSoftEllipse(fr.bx + 1, y, fr.bodyRx * 0.85, 1.6, scarf);
    else if (fr.q) {
      ctx.torso.fillSoftEllipse(fr.bx + 1.5, y, fr.bodyRx * 0.86, 1.6, scarf);
      ctx.frontOver.fillShadedPolygon([[fr.bx + 3.5, y + 1], [fr.bx + 7, y + 1], [fr.bx + 5, y + 5 + fr.s]], scarf, { dither: false });
    } else {
      ctx.torso.fillSoftEllipse(fr.bx, y, fr.bodyRx * 0.9, 1.6, scarf);
      ctx.frontOver.fillShadedPolygon([[fr.bx + 2, y + 1], [fr.bx + 6, y + 1], [fr.bx + 4, y + 5 + fr.s]], scarf, { dither: false });
    }
  }
  drawLegs(ctx, fr, cream);
  drawArms(ctx, fr, cream);
  return drawFace(ctx, fr, {
    eye: ["GE", "EE"],
    spread: 5,
    cheek: ["PP"],
    cheekDx: -1,
    cheekDy: 3,
    mouth: [".N.", "...", "K.K", "KRK", ".K."],
    mouthDy: 2,
    openMouth: [".N.", "...", "K.K", "RRR", ".R."],
    muzzle: true,
    sideMouth: ["K", "R"],
  }, facePalette(ctx));
}

// 15. RABBIT (독서 토끼): raster sprite from the team's reading-pet design doc, not procedural.
const RABBIT_RGBA: Record<string, Rgba> = Object.fromEntries(
  Object.entries(RABBIT_PALETTE).map(([k, h]) => [k, [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), 255] as Rgba])
);

export function rabbitPose(view: FacingView, formStage: FormStage, motion: FrameMotion): RabbitPose {
  if (view === "back") return "back";
  if (view === "side") return "side";
  if (motion.eyeMode === "rest") return "sleep";
  if (motion.eyeMode === "happy" || motion.extraSparkle > 0) return "happy";
  if (motion.mouthMode === "open") return "talk";
  return formStage === 1 ? "form1" : formStage === 3 ? "form3" : "form2";
}

function drawRabbit(ctx: DrawCtx): DirectionalAnchors {
  const pose = rabbitPose(ctx.view, ctx.formStage, ctx.motion);
  const rows = RABBIT_SPRITES[pose];
  const h = rows.length;
  const w = rows[0].length;
  const footY = 58 + ctx.motion.bodyDy;
  const x0 = Math.round(32 - w / 2 + ctx.motion.bodyDx);
  const y0 = Math.round(footY - h + 1);
  for (let y = 0; y < h; y++) {
    const row = rows[y];
    for (let x = 0; x < w; x++) {
      const c = row[x];
      if (c !== ".") ctx.torso.setPixel(x0 + x, y0 + y, RABBIT_RGBA[c]);
    }
  }
  // Face sits about 60% down the sprite (below the long ears); anchors place wearables.
  const headX = 32 + ctx.motion.bodyDx;
  const eyeY = y0 + Math.round(h * 0.6);
  return {
    headX,
    headTopY: y0 + Math.round(h * 0.38),
    eyeY,
    leftEyeX: headX - 4,
    rightEyeX: headX + 4,
    sideEyeX: headX + 3,
    sideEyeY: eyeY,
    mouthX: headX,
    mouthY: eyeY + 3,
    cheekY: eyeY + 2,
    shoulderY: eyeY + 6,
    backX: headX,
    backY: eyeY + 10,
    tailX: headX - 8,
    tailY: footY - 4,
    customFace: true,
    raster: true,
  };
}

export function drawSpeciesLayers(
  species: SpeciesId,
  formStage: FormStage,
  view: FacingView,
  palette: PetPalette,
  motion: FrameMotion,
  q: 0 | 1 = 0
): SpeciesLayers {
  const behindBody = new PixelGrid();
  const torso = new PixelGrid();
  const head = new PixelGrid();
  const frontOver = new PixelGrid();
  const ctx: DrawCtx = { formStage, view, q: q && DIAGONAL_SPECIES.includes(species) ? 1 : 0, palette, motion, behindBody, torso, head, frontOver };
  const draw: Record<SpeciesId, (c: DrawCtx) => DirectionalAnchors> = {
    panda: drawPanda,
    deer: drawDeer,
    penguin: drawPenguin,
    koala: drawKoala,
    axolotl: drawAxolotl,
    fox: drawFox,
    cat: drawCat,
    redpanda: drawRedPanda,
    tiger: drawTiger,
    puppy: drawPuppy,
    spirit: drawSpirit,
    owl: drawOwl,
    dragon: drawDragon,
    shiba: drawShiba,
    rabbit: drawRabbit,
  };
  const anchors = draw[species](ctx);
  return { behindBody, torso, head, frontOver, anchors };
}

/** All 14 v4 species with hand-tuned 3/4 (diagonal) views. */
export const DIAGONAL_SPECIES: readonly SpeciesId[] = [
  "panda",
  "deer",
  "penguin",
  "koala",
  "axolotl",
  "fox",
  "cat",
  "redpanda",
  "tiger",
  "puppy",
  "spirit",
  "owl",
  "dragon",
  "shiba",
];

export function supportsDiagonalFacings(species: string): boolean {
  return (DIAGONAL_SPECIES as readonly string[]).includes(species);
}

export function isHoveringSpecies(species: SpeciesId): boolean {
  return species === "spirit";
}
