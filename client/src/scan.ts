// Scanner-style image processing on canvas, CamScanner-"Mejorar" style:
// there are no grey / black-and-white / colour modes to pick — one automatic
// enhancement always runs (paper whitening, shadow/illumination correction,
// contrast curve and sharpening that keeps the text readable).
//
// The assumed photo is a ticket lying on something with background around
// it — a table, but also a laptop keyboard and silver deck, fabric, a pale
// surface. Right after the photo, the ticket is found inside that
// background and the background is removed: candidate quadrilaterals from
// paper masks at several thresholds (several components each, plus an
// eroded variant that breaks bridges to the surface beneath), from the
// printed-text ink cluster (orientation, extents, printed blocks, grown
// out to the paper edge) and anchored by a readable QR are each warped
// and scored by how straight the text comes out, how much print and paper
// they keep — the ticket must come out whole, header, QR, barcode and
// footer, even with a little margin — and how much foreign surface they
// let in (keyboard keys and other solid dark blobs, mid-grey deck,
// saturated fabric). A single trusted corner fit is what used to leave
// the ticket trapezoidal, crooked or with half a keyboard inside. Then an
// iterative fine deskew by the text-line
// inclination (re-measured after every rotation, reverted if it gets worse)
// leaves the lines horizontal, and white borders are trimmed so the ticket
// fills the frame. The detected corners are handed back so the optional
// interactive crop (CamScanner-style draggable frame) can start from them.

import { bytesToBase64 } from "./base64";
import jsQR from "jsqr";
import { bend, traceEdges, type EdgeCurves } from "./edge-curves";
import { findEdgeQuads, refineCorners, scoreCorners } from "./edge-quads";

export interface Crop {
  top: number; // percent of height, 0..45
  bottom: number;
  left: number; // percent of width, 0..45
  right: number;
}


// Working resolution for the original photo. 3600 px on the long side
// (raised from 2400) keeps the paper edges and the small print crisp
// enough for the corner detection and the perspective warp — above all
// for a photo sent from the phone to the PC, which used to arrive
// already reduced to 2400 px and recompressed, so its edges were
// softer than a photo taken directly and the automatic crop needed
// manual fixing more often. Everything downstream caps its own size
// (detection, preview, analysis, saved scan), so this only sharpens
// the source they all work from.
const MAX_SOURCE_DIM = 3600;

/**
 * Load a picked photo into a canvas, honoring EXIF orientation. The
 * orientation is baked into the pixels here, so a photo re-encoded for
 * the phone→PC transfer (which strips EXIF) still arrives upright.
 * Downscaling goes in halving steps with high-quality smoothing: one
 * big jump aliases and frays the paper edge the detection relies on.
 */
export async function loadPhoto(
  file: File,
  maxDim: number = MAX_SOURCE_DIM,
): Promise<HTMLCanvasElement> {
  let source: CanvasImageSource;
  let sourceWidth: number;
  let sourceHeight: number;
  let bitmap: ImageBitmap | null = null;
  let objectUrl: string | null = null;
  try {
    try {
      bitmap = await createImageBitmap(file, {
        imageOrientation: "from-image",
      });
    } catch {
      bitmap = await createImageBitmap(file);
    }
    source = bitmap;
    sourceWidth = bitmap.width;
    sourceHeight = bitmap.height;
  } catch {
    // Last resort: an <img>, which browsers also orient from EXIF.
    objectUrl = URL.createObjectURL(file);
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Sin imagen"));
      image.src = objectUrl as string;
    });
    source = image;
    sourceWidth = image.naturalWidth;
    sourceHeight = image.naturalHeight;
  }
  try {
    let current: CanvasImageSource = source;
    let currentWidth = sourceWidth;
    let currentHeight = sourceHeight;
    while (Math.max(currentWidth, currentHeight) > maxDim * 2) {
      const half = document.createElement("canvas");
      half.width = Math.max(1, Math.round(currentWidth / 2));
      half.height = Math.max(1, Math.round(currentHeight / 2));
      const halfCtx = half.getContext("2d");
      if (!halfCtx) throw new Error("Canvas no disponible");
      halfCtx.imageSmoothingEnabled = true;
      halfCtx.imageSmoothingQuality = "high";
      halfCtx.drawImage(current, 0, 0, half.width, half.height);
      current = half;
      currentWidth = half.width;
      currentHeight = half.height;
    }
    const scale = Math.min(
      1,
      maxDim / Math.max(currentWidth, currentHeight),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(currentWidth * scale));
    canvas.height = Math.max(1, Math.round(currentHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas no disponible");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(current, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    bitmap?.close();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

export interface Point {
  x: number;
  y: number;
}

export interface PixelData {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Render the enhanced scan. `maxDim` caps the longest side (preview vs export). */
export function renderScan(
  source: HTMLCanvasElement,
  maxDim: number,
): HTMLCanvasElement {
  const scale = Math.min(1, maxDim / Math.max(source.width, source.height));
  const outW = Math.max(1, Math.round(source.width * scale));
  const outH = Math.max(1, Math.round(source.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, outW, outH);
  ctx.drawImage(source, 0, 0, outW, outH);
  const image = ctx.getImageData(0, 0, outW, outH);
  enhancePixels(image, 0, 0);
  ctx.putImageData(image, 0, 0);
  return canvas;
}

// ---------------------------------------------------------------------------
// «Mejorar» enhancement: estimate the paper/illumination background on a
// coarse grid (high percentile per cell = paper level there), divide it out
// so shadows and grey paper become white while ink stays black, mostly
// desaturate (a hint of colour survives, like CamScanner's Mejorar), apply a
// soft contrast curve and unsharp masking. Pure pixel code, no canvas, so
// it can be verified headlessly against the user's reference photo.
// ---------------------------------------------------------------------------

interface BackgroundGrid {
  grid: Float32Array;
  gridW: number;
  gridH: number;
  cell: number;
}

function backgroundGrid(
  gray: Float32Array,
  width: number,
  height: number,
  cell: number,
  percentile: number,
): BackgroundGrid {
  const gridW = Math.max(1, Math.ceil(width / cell));
  const gridH = Math.max(1, Math.ceil(height / cell));
  const grid = new Float32Array(gridW * gridH);
  const hist = new Uint32Array(256);
  for (let gy = 0; gy < gridH; gy++) {
    for (let gx = 0; gx < gridW; gx++) {
      hist.fill(0);
      const x0 = gx * cell;
      const y0 = gy * cell;
      const x1 = Math.min(width, x0 + cell);
      const y1 = Math.min(height, y0 + cell);
      let count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const v = Math.round(clamp255(gray[y * width + x] ?? 0));
          hist[v] = (hist[v] ?? 0) + 1;
          count++;
        }
      }
      const target = count * percentile;
      let acc = 0;
      let level = 255;
      for (let v = 0; v < 256; v++) {
        acc += hist[v] ?? 0;
        if (acc >= target) {
          level = v;
          break;
        }
      }
      grid[gy * gridW + gx] = level;
    }
  }
  // Smooth the grid twice so illumination changes gradually, no cell seams.
  for (let pass = 0; pass < 2; pass++) {
    const src = new Float32Array(grid);
    for (let gy = 0; gy < gridH; gy++) {
      for (let gx = 0; gx < gridW; gx++) {
        let sum = 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = Math.min(gridW - 1, Math.max(0, gx + dx));
            const ny = Math.min(gridH - 1, Math.max(0, gy + dy));
            sum += src[ny * gridW + nx] ?? 0;
            n++;
          }
        }
        grid[gy * gridW + gx] = sum / n;
      }
    }
  }
  return { grid, gridW, gridH, cell };
}

function sampleBackground(bg: BackgroundGrid, x: number, y: number): number {
  const fx = Math.min(
    bg.gridW - 1,
    Math.max(0, (x + 0.5) / bg.cell - 0.5),
  );
  const fy = Math.min(
    bg.gridH - 1,
    Math.max(0, (y + 0.5) / bg.cell - 0.5),
  );
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(bg.gridW - 1, x0 + 1);
  const y1 = Math.min(bg.gridH - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const top =
    (bg.grid[y0 * bg.gridW + x0] ?? 255) * (1 - tx) +
    (bg.grid[y0 * bg.gridW + x1] ?? 255) * tx;
  const bottom =
    (bg.grid[y1 * bg.gridW + x0] ?? 255) * (1 - tx) +
    (bg.grid[y1 * bg.gridW + x1] ?? 255) * tx;
  return top * (1 - ty) + bottom * ty;
}

/** The single automatic «Mejorar» enhancement, applied in place. */
export function enhancePixels(
  image: PixelData,
  brightness = 0,
  contrast = 0,
): void {
  const { data, width, height } = image;
  const count = width * height;
  const gray = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    gray[i] =
      0.299 * (data[o] ?? 0) +
      0.587 * (data[o + 1] ?? 0) +
      0.114 * (data[o + 2] ?? 0);
  }

  const cell = Math.min(
    80,
    Math.max(24, Math.round(Math.min(width, height) / 14)),
  );
  const bg = backgroundGrid(gray, width, height, cell, 0.95);

  // Contrast curve: near-paper values snap to white, ink deepens to black,
  // midtones keep their detail (no hard threshold, faint print survives).
  const lut = new Float32Array(256);
  for (let v = 0; v < 256; v++) {
    const t = Math.min(1, Math.max(0, (v - 8) / (228 - 8)));
    lut[v] = 255 * Math.pow(t, 1.35);
  }
  const curve = (v: number): number => {
    const clamped = clamp255(v);
    const lo = Math.floor(clamped);
    const hi = Math.min(255, lo + 1);
    return (lut[lo] ?? 0) * (1 - (clamped - lo)) + (lut[hi] ?? 255) * (clamped - lo);
  };

  const out = new Float32Array(count * 3);
  const lum = new Float32Array(count);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const o = i * 4;
      // Divide out the local paper/illumination level: shadowed or grey
      // paper normalises to white, ink (far below paper level) stays dark.
      const level = Math.max(55, sampleBackground(bg, x, y));
      const scale = 255 / level;
      const r = clamp255((data[o] ?? 0) * scale);
      const g = clamp255((data[o + 1] ?? 0) * scale);
      const b = clamp255((data[o + 2] ?? 0) * scale);
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      // Mostly desaturate, keep a hint of colour (logos, stamps).
      const keep = 0.18;
      out[i * 3] = curve(l + (r - l) * keep);
      out[i * 3 + 1] = curve(l + (g - l) * keep);
      out[i * 3 + 2] = curve(l + (b - l) * keep);
      lum[i] = curve(l);
    }
  }

  // Unsharp mask on luminance, added to every channel: crisp text edges
  // without colour fringing or burning the strokes solid.
  const radius = Math.min(
    3,
    Math.max(1, Math.round(Math.min(width, height) / 300)),
  );
  const blurred = boxBlur(lum, width, height, radius);
  const amount = 0.8;

  const brightnessShift = brightness * 1.2;
  const contrastFactor =
    (259 * (contrast * 2.55 + 255)) / (255 * (259 - contrast * 2.55));
  const adjust = (v: number) =>
    clamp255(contrastFactor * (v - 128) + 128 + brightnessShift);

  for (let i = 0; i < count; i++) {
    const o = i * 4;
    const delta = amount * ((lum[i] ?? 0) - (blurred[i] ?? 0));
    data[o] = adjust((out[i * 3] ?? 255) + delta);
    data[o + 1] = adjust((out[i * 3 + 1] ?? 255) + delta);
    data[o + 2] = adjust((out[i * 3 + 2] ?? 255) + delta);
    data[o + 3] = 255;
  }
}

/** Separable box blur with sliding-window sums. */
function boxBlur(
  src: Float32Array,
  width: number,
  height: number,
  radius: number,
): Float32Array {
  const horizontal = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    let sum = 0;
    for (let x = -radius; x <= radius; x++) {
      sum += src[y * width + Math.min(width - 1, Math.max(0, x))] ?? 0;
    }
    for (let x = 0; x < width; x++) {
      horizontal[y * width + x] = sum / (2 * radius + 1);
      const leaving =
        src[y * width + Math.min(width - 1, Math.max(0, x - radius))] ?? 0;
      const entering =
        src[y * width + Math.min(width - 1, x + radius + 1)] ?? 0;
      sum += entering - leaving;
    }
  }
  const out = new Float32Array(width * height);
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = -radius; y <= radius; y++) {
      sum +=
        horizontal[Math.min(height - 1, Math.max(0, y)) * width + x] ?? 0;
    }
    for (let y = 0; y < height; y++) {
      out[y * width + x] = sum / (2 * radius + 1);
      const leaving =
        horizontal[
          Math.min(height - 1, Math.max(0, y - radius)) * width + x
        ] ?? 0;
      const entering =
        horizontal[Math.min(height - 1, y + radius + 1) * width + x] ?? 0;
      sum += entering - leaving;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Fine deskew by text-line inclination. Even with a good quadrilateral the
// printed lines can sit a degree or two off horizontal (torn paper edge,
// slight curl, an already-scanned image fed back in).
//
// Only text-like ink counts: dark against the local paper level, then
// connected-component filtered so fabric wedges, shadows and the QR block
// (large components) cannot drag the estimate. Ink points are projected
// onto candidate row axes; the angle whose row profile is sharpest is the
// text inclination. The profile is accumulated with linear interpolation
// and smoothed — plain integer bins alias badly (a spurious spike at
// exactly 0° hid real tilts of a few degrees, which is how crooked results
// survived the old deskew).
// ---------------------------------------------------------------------------

export interface InkPoints {
  xs: number[];
  ys: number[];
  width: number;
  height: number;
}

/** Text-like ink points at a sampled scale (width <= ~440). */
export function extractInkPoints(image: PixelData): InkPoints | null {
  const { data, width, height } = image;
  if (width < 60 || height < 60) return null;
  const step = Math.max(1, Math.ceil(width / 440));
  const w = Math.floor(width / step);
  const h = Math.floor(height / step);
  const gray = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * step * width + x * step) * 4;
      gray[y * w + x] =
        0.299 * (data[o] ?? 0) +
        0.587 * (data[o + 1] ?? 0) +
        0.114 * (data[o + 2] ?? 0);
    }
  }
  const cell = Math.min(60, Math.max(16, Math.round(w / 12)));
  const bg = backgroundGrid(gray, w, h, cell, 0.9);

  const ink = new Uint8Array(w * h);
  const sideMargin = Math.round(w * 0.09);
  for (let y = 0; y < h; y++) {
    for (let x = sideMargin; x < w - sideMargin; x++) {
      const v = gray[y * w + x] ?? 255;
      if (v < 205 && v < sampleBackground(bg, x, y) - 32) {
        ink[y * w + x] = 1;
      }
    }
  }

  // Keep only text-sized components: glyphs and word fragments are short;
  // fabric, shadow bands and the QR block are tall or huge.
  const maxCompHeight = Math.max(10, h * 0.012);
  const maxCompWidth = w * 0.45;
  const maxCompArea = w * h * 0.004;
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (!ink[start] || seen[start]) continue;
    let top = 0;
    stack[top++] = start;
    seen[start] = 1;
    const component: number[] = [];
    let minX = w;
    let maxX = 0;
    let minY = h;
    let maxY = 0;
    while (top > 0) {
      const current = stack[--top] ?? 0;
      component.push(current);
      const x = current % w;
      const y = (current - x) / w;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const next = ny * w + nx;
          if (ink[next] && !seen[next]) {
            seen[next] = 1;
            stack[top++] = next;
          }
        }
      }
    }
    if (
      maxY - minY + 1 <= maxCompHeight &&
      maxX - minX + 1 <= maxCompWidth &&
      component.length <= maxCompArea
    ) {
      for (const index of component) {
        xs.push(index % w);
        ys.push(Math.floor(index / w));
      }
    }
  }
  if (xs.length < 600 || xs.length > w * h * 0.42) return null;
  return { xs, ys, width: w, height: h };
}

export interface TiltEstimate {
  /** Text inclination in degrees; positive = lines slope down to the right. */
  angle: number;
  /** Profile sharpness at the best angle vs at 0 (confidence). */
  gain: number;
}

/** Search the text inclination of ink points (optionally a y-band of them). */
export function searchTilt(
  ink: InkPoints,
  yFrom = 0,
  yTo = 1,
): TiltEstimate | null {
  const { width: w, height: h } = ink;
  const yMin = h * yFrom;
  const yMax = h * yTo;
  const px: number[] = [];
  const py: number[] = [];
  for (let i = 0; i < ink.xs.length; i++) {
    const y = ink.ys[i] ?? 0;
    if (y >= yMin && y < yMax) {
      px.push(ink.xs[i] ?? 0);
      py.push(y);
    }
  }
  if (px.length < 300) return null;

  const cx = w / 2;
  const cy = h / 2;
  const profile = new Float64Array(h + w + 8);
  const smoothed = new Float64Array(h + w + 8);
  const score = (degrees: number): number => {
    profile.fill(0);
    const t = (degrees * Math.PI) / 180;
    const cos = Math.cos(t);
    const sin = Math.sin(t);
    const offset = (h + w) / 2 + 2;
    for (let i = 0; i < px.length; i++) {
      const r =
        ((py[i] ?? 0) - cy) * cos - ((px[i] ?? 0) - cx) * sin + offset;
      const bin = Math.floor(r);
      const frac = r - bin;
      if (bin >= 0 && bin + 1 < profile.length) {
        profile[bin] = (profile[bin] ?? 0) + (1 - frac);
        profile[bin + 1] = (profile[bin + 1] ?? 0) + frac;
      }
    }
    let sum = 0;
    for (let i = 0; i < profile.length; i++) {
      const v =
        0.25 * (profile[i - 1] ?? 0) +
        0.5 * (profile[i] ?? 0) +
        0.25 * (profile[i + 1] ?? 0);
      smoothed[i] = v;
      sum += v * v;
    }
    return sum;
  };

  let bestAngle = 0;
  let bestScore = -1;
  for (let a = -12; a <= 12.001; a += 0.25) {
    const s = score(a);
    if (s > bestScore) {
      bestScore = s;
      bestAngle = a;
    }
  }
  for (let a = bestAngle - 0.3; a <= bestAngle + 0.301; a += 0.05) {
    const s = score(a);
    if (s > bestScore) {
      bestScore = s;
      bestAngle = a;
    }
  }
  return { angle: bestAngle, gain: bestScore / Math.max(1, score(0)) };
}

/** Measured text inclination of an image, or null when not measurable. */
export function estimateTextTilt(image: PixelData): TiltEstimate | null {
  const ink = extractInkPoints(image);
  return ink ? searchTilt(ink) : null;
}

/**
 * Canvas rotation in degrees (positive = clockwise, as ctx.rotate) that
 * makes the text lines horizontal, or 0 when no confident tilt is found.
 */
export function estimateSkewCorrection(image: PixelData): number {
  const tilt = estimateTextTilt(image);
  if (!tilt || Math.abs(tilt.angle) < 0.35 || tilt.gain < 1.008) return 0;
  return Math.min(12, Math.max(-12, -tilt.angle));
}

/** Rotate pixels by a small angle, expanding the frame, white fill. */
export function rotatePixels(
  source: PixelData,
  degrees: number,
): PixelData {
  if (Math.abs(degrees) < 0.05) return source;
  const t = (degrees * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  const outW = Math.ceil(
    source.width * Math.abs(cos) + source.height * Math.abs(sin),
  );
  const outH = Math.ceil(
    source.width * Math.abs(sin) + source.height * Math.abs(cos),
  );
  const data = new Uint8ClampedArray(outW * outH * 4).fill(255);
  const maxX = source.width - 1;
  const maxY = source.height - 1;
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const dx = x - outW / 2;
      const dy = y - outH / 2;
      const sx = dx * cos + dy * sin + source.width / 2;
      const sy = -dx * sin + dy * cos + source.height / 2;
      if (sx < 0 || sy < 0 || sx > maxX || sy > maxY) continue;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(maxX, x0 + 1);
      const y1 = Math.min(maxY, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const o = (y * outW + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        const top =
          (source.data[(y0 * source.width + x0) * 4 + channel] ?? 0) *
            (1 - fx) +
          (source.data[(y0 * source.width + x1) * 4 + channel] ?? 0) * fx;
        const bottom =
          (source.data[(y1 * source.width + x0) * 4 + channel] ?? 0) *
            (1 - fx) +
          (source.data[(y1 * source.width + x1) * 4 + channel] ?? 0) * fx;
        data[o + channel] = top * (1 - fy) + bottom * fy;
      }
      data[o + 3] = 255;
    }
  }
  return { data, width: outW, height: outH };
}

/**
 * Iteratively rotate until the text lines measure horizontal. The tilt is
 * re-measured after every rotation (the estimator slightly under-reads, so
 * one pass is not always enough); a rotation that makes the measured tilt
 * worse is reverted, so deskew can never leave the ticket more crooked
 * than it found it.
 */
export function deskewPixels(source: PixelData): PixelData {
  let current = source;
  let previous: PixelData | null = null;
  let previousAbsTilt = Infinity;
  let total = 0;
  for (let iteration = 0; iteration < 3; iteration++) {
    const tilt = estimateTextTilt(current);
    if (!tilt) break;
    const absTilt = Math.abs(tilt.angle);
    if (absTilt > previousAbsTilt + 0.5 && previous) {
      current = previous;
      break;
    }
    if (absTilt < 0.35 || tilt.gain < 1.008) break;
    const correction = Math.min(12, Math.max(-12, -tilt.angle));
    if (Math.abs(total + correction) > 14) break;
    previous = current;
    previousAbsTilt = absTilt;
    total += correction;
    current = rotatePixels(current, correction);
  }
  return current;
}

/**
 * Trim near-white borders (the empty wedges a deskew rotation leaves) so
 * the ticket fills the frame and shows as large as possible. Only rows and
 * columns that are essentially all white are removed, never paper.
 */
export function trimWhitePixels(source: PixelData): PixelData {
  const { data, width, height } = source;
  const isWhite = (x: number, y: number): boolean => {
    const o = (y * width + x) * 4;
    return (
      (data[o] ?? 0) > 242 &&
      (data[o + 1] ?? 0) > 242 &&
      (data[o + 2] ?? 0) > 242
    );
  };
  const rowWhite = (y: number): boolean => {
    let white = 0;
    let total = 0;
    for (let x = 0; x < width; x += 2) {
      total++;
      if (isWhite(x, y)) white++;
    }
    return white / total > 0.992;
  };
  const colWhite = (x: number): boolean => {
    let white = 0;
    let total = 0;
    for (let y = 0; y < height; y += 2) {
      total++;
      if (isWhite(x, y)) white++;
    }
    return white / total > 0.992;
  };
  let top = 0;
  let bottom = height - 1;
  let left = 0;
  let right = width - 1;
  const maxTrimY = Math.floor(height * 0.14);
  const maxTrimX = Math.floor(width * 0.14);
  while (top < maxTrimY && rowWhite(top)) top++;
  while (height - 1 - bottom < maxTrimY && rowWhite(bottom)) bottom--;
  while (left < maxTrimX && colWhite(left)) left++;
  while (width - 1 - right < maxTrimX && colWhite(right)) right--;
  if (top === 0 && left === 0 && bottom === height - 1 && right === width - 1) {
    return source;
  }
  const outW = right - left + 1;
  const outH = bottom - top + 1;
  if (outW < width * 0.5 || outH < height * 0.5) return source;
  const out = new Uint8ClampedArray(outW * outH * 4);
  for (let y = 0; y < outH; y++) {
    const srcRow = ((y + top) * width + left) * 4;
    out.set(data.subarray(srcRow, srcRow + outW * 4), y * outW * 4);
  }
  return { data: out, width: outW, height: outH };
}

function canvasToPixels(canvas: HTMLCanvasElement): PixelData | null {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { data: image.data, width: image.width, height: image.height };
}

function pixelsToCanvas(pixels: PixelData): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.putImageData(
      new ImageData(
        new Uint8ClampedArray(pixels.data),
        pixels.width,
        pixels.height,
      ),
      0,
      0,
    );
  }
  return canvas;
}

/** Deskew a canvas and trim the white wedges, ticket filling the frame. */
function deskewCanvas(
  source: HTMLCanvasElement,
  minTilt = 0,
): HTMLCanvasElement {
  const pixels = canvasToPixels(source);
  if (!pixels) return source;
  // A ticket cut along its own edges is already straight; rotating it over
  // a small text tilt would only tilt the paper and bring wedges back.
  if (minTilt > 0) {
    const tilt = estimateTextTilt(pixels);
    if (!tilt || Math.abs(tilt.angle) < minTilt) return source;
  }
  const straight = trimWhitePixels(deskewPixels(pixels));
  return straight === pixels ? source : pixelsToCanvas(straight);
}

/**
 * Fallback automatic crop: bounding box of strong edges (printed text),
 * expanded by a margin. Returns null when the ticket already fills the
 * frame or nothing convincing is found — the manual sliders still work.
 */
export function autoCrop(source: HTMLCanvasElement): Crop | null {
  const w = 360;
  const h = Math.max(1, Math.round((source.height / source.width) * w));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    gray[i] =
      0.299 * (data[o] ?? 0) + 0.587 * (data[o + 1] ?? 0) + 0.114 * (data[o + 2] ?? 0);
  }
  const rowHits = new Uint32Array(h);
  const colHits = new Uint32Array(w);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = Math.abs((gray[i + 1] ?? 0) - (gray[i - 1] ?? 0));
      const gy = Math.abs((gray[i + w] ?? 0) - (gray[i - w] ?? 0));
      if (gx + gy > 60) {
        rowHits[y] = (rowHits[y] ?? 0) + 1;
        colHits[x] = (colHits[x] ?? 0) + 1;
      }
    }
  }
  const bounds = (hits: Uint32Array, size: number, other: number) => {
    const min = Math.max(2, other * 0.004);
    let first = -1;
    let last = -1;
    for (let i = 0; i < size; i++) {
      if ((hits[i] ?? 0) >= min) {
        if (first < 0) first = i;
        last = i;
      }
    }
    return { first, last };
  };
  const rows = bounds(rowHits, h, w);
  const cols = bounds(colHits, w, h);
  if (rows.first < 0 || cols.first < 0) return null;
  const marginX = w * 0.035;
  const marginY = h * 0.035;
  const left = Math.max(0, cols.first - marginX);
  const right = Math.min(w, cols.last + marginX);
  const top = Math.max(0, rows.first - marginY);
  const bottom = Math.min(h, rows.last + marginY);
  if ((right - left) / w > 0.94 && (bottom - top) / h > 0.94) return null;
  const pct = (v: number) => Math.min(45, Math.max(0, Math.round(v * 10) / 10));
  return {
    left: pct((left / w) * 100),
    right: pct(((w - right) / w) * 100),
    top: pct((top / h) * 100),
    bottom: pct(((h - bottom) / h) * 100),
  };
}

/** Export a canvas as JPEG bytes + base64. */
export async function canvasToJpeg(
  canvas: HTMLCanvasElement,
  quality = 0.88,
): Promise<{ bytes: Uint8Array; base64: string }> {
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", quality),
  );
  if (!blob) throw new Error("No se ha podido generar la imagen");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { bytes, base64: bytesToBase64(bytes) };
}

// ---------------------------------------------------------------------------
// Automatic ticket detection + perspective warp.
//
// The paper is bright and nearly colourless compared with most backgrounds
// (fabric, table, hands), so a "bright + low saturation" mask isolates it.
// The largest connected component is the ticket. Several corner methods
// propose quadrilaterals from its hull (including robust edge refits from
// boundary points, offset slightly outward so header and footer text never
// get cut) at several mask thresholds, and the winner is chosen by warping
// each finalist and measuring how straight the text comes out — see
// detectDocumentCorners.
// ---------------------------------------------------------------------------

function paperMask(
  image: PixelData,
  minChannel: number,
  maxSaturation: number,
): Uint8Array {
  const { data, width, height } = image;
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    const r = data[o] ?? 0;
    const g = data[o + 1] ?? 0;
    const b = data[o + 2] ?? 0;
    const mn = Math.min(r, g, b);
    const mx = Math.max(r, g, b);
    if (mn > minChannel && mx - mn < maxSaturation) mask[i] = 1;
  }
  return mask;
}

/** Dilate (grow=true) or erode with a separable box, via prefix sums. */
function morphPass(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number,
  grow: boolean,
): Uint8Array {
  const horizontal = new Uint8Array(width * height);
  const rowPrefix = new Int32Array(width + 1);
  for (let y = 0; y < height; y++) {
    rowPrefix[0] = 0;
    for (let x = 0; x < width; x++) {
      rowPrefix[x + 1] = (rowPrefix[x] ?? 0) + (mask[y * width + x] ?? 0);
    }
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width, x + radius + 1);
      const sum = (rowPrefix[x1] ?? 0) - (rowPrefix[x0] ?? 0);
      horizontal[y * width + x] = grow
        ? sum > 0
          ? 1
          : 0
        : sum === x1 - x0
          ? 1
          : 0;
    }
  }
  const out = new Uint8Array(width * height);
  const colPrefix = new Int32Array(height + 1);
  for (let x = 0; x < width; x++) {
    colPrefix[0] = 0;
    for (let y = 0; y < height; y++) {
      colPrefix[y + 1] =
        (colPrefix[y] ?? 0) + (horizontal[y * width + x] ?? 0);
    }
    for (let y = 0; y < height; y++) {
      const y0 = Math.max(0, y - radius);
      const y1 = Math.min(height, y + radius + 1);
      const sum = (colPrefix[y1] ?? 0) - (colPrefix[y0] ?? 0);
      out[y * width + x] = grow
        ? sum > 0
          ? 1
          : 0
        : sum === y1 - y0
          ? 1
          : 0;
    }
  }
  return out;
}

/** Closing (dilate then erode) bridges text/shadow gaps inside the paper.
 * The radius stays small on purpose: a wide closing also bridges the thin
 * shadow line between the ticket and a bright surface under it (a silver
 * laptop deck, a pale table), fusing paper and background into one blob —
 * exactly how a ticket photographed on a keyboard used to come out with
 * half the keyboard inside the crop. */
function closeMask(
  mask: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const radius = Math.min(width, height) >= 500 ? 2 : 1;
  return morphPass(
    morphPass(mask, width, height, radius, true),
    width,
    height,
    radius,
    false,
  );
}

/** Erosion breaks thin bridges between the ticket and a bright surface. */
function erodeMask(
  mask: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const radius = Math.min(width, height) >= 500 ? 3 : 2;
  return morphPass(mask, width, height, radius, false);
}

interface Component {
  boundary: Point[];
  count: number;
  /** Subsampled interior points, for quad coverage scoring. */
  sample: Point[];
}

/**
 * The biggest connected components of a mask, largest first. The ticket is
 * not always the largest bright thing in the photo — a silver laptop deck
 * or a pale table can outweigh it — so several components propose
 * candidates and the warp scoring decides which one is the paper.
 */
function componentsOf(
  mask: Uint8Array,
  width: number,
  height: number,
  limit: number,
): Component[] {
  const seen = new Uint8Array(width * height);
  const stack = new Int32Array(width * height);
  const minCount = Math.max(200, width * height * 0.008);
  const found: number[][] = [];
  for (let start = 0; start < width * height; start++) {
    if (!mask[start] || seen[start]) continue;
    let top = 0;
    stack[top++] = start;
    seen[start] = 1;
    const component: number[] = [];
    while (top > 0) {
      const current = stack[--top] ?? 0;
      component.push(current);
      const x = current % width;
      const y = (current - x) / width;
      const neighbours = [
        x > 0 ? current - 1 : -1,
        x < width - 1 ? current + 1 : -1,
        y > 0 ? current - width : -1,
        y < height - 1 ? current + width : -1,
      ];
      for (const next of neighbours) {
        if (next >= 0 && mask[next] && !seen[next]) {
          seen[next] = 1;
          stack[top++] = next;
        }
      }
    }
    if (component.length >= minCount) found.push(component);
  }
  found.sort((a, b) => b.length - a.length);
  return found.slice(0, limit).map((indices) => {
    const inComponent = new Uint8Array(width * height);
    for (const index of indices) inComponent[index] = 1;
    const boundary: Point[] = [];
    for (const index of indices) {
      const x = index % width;
      const y = (index - x) / width;
      if (
        x === 0 ||
        y === 0 ||
        x === width - 1 ||
        y === height - 1 ||
        !inComponent[index - 1] ||
        !inComponent[index + 1] ||
        !inComponent[index - width] ||
        !inComponent[index + width]
      ) {
        boundary.push({ x, y });
      }
    }
    const sample: Point[] = [];
    const stride = Math.max(1, Math.floor(indices.length / 6000));
    for (let i = 0; i < indices.length; i += stride) {
      const index = indices[i] ?? 0;
      sample.push({ x: index % width, y: Math.floor(index / width) });
    }
    return { boundary, count: indices.length, sample };
  });
}

function convexHull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point[] = [];
  for (const p of sorted) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2] as Point, lower[lower.length - 1] as Point, p) <= 0
    ) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i] as Point;
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2] as Point, upper[upper.length - 1] as Point, p) <= 0
    ) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function quadArea(corners: Point[]): number {
  let area = 0;
  for (let i = 0; i < corners.length; i++) {
    const p = corners[i] as Point;
    const q = corners[(i + 1) % corners.length] as Point;
    area += p.x * q.y - q.x * p.y;
  }
  return Math.abs(area) / 2;
}

function isConvex(corners: Point[]): boolean {
  let sign = 0;
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i] as Point;
    const b = corners[(i + 1) % corners.length] as Point;
    const c = corners[(i + 2) % corners.length] as Point;
    const cross =
      (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (cross !== 0) {
      if (sign === 0) sign = Math.sign(cross);
      else if (Math.sign(cross) !== sign) return false;
    }
  }
  return sign !== 0;
}

interface Line {
  point: Point;
  normal: Point;
}

function percentileOf(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
}

/**
 * Refit each edge as a supporting line. Boundary points near the initial
 * edge (away from the corners, where curl lives) get a robust
 * total-least-squares fit with outlier rejection; the line is then offset
 * outward to cover ~90% of them plus a small margin, so no text is cut.
 * Falls back to the hull points of that edge when boundary support is thin.
 */
function fitQuad(
  hull: Point[],
  boundary: Point[],
  corners: Point[],
  width: number,
): Point[] {
  const centroid = {
    x: corners.reduce((sum, p) => sum + p.x, 0) / corners.length,
    y: corners.reduce((sum, p) => sum + p.y, 0) / corners.length,
  };
  const margin = Math.max(1, width * 0.0028);
  const maxDistance = Math.max(4, width * 0.025);

  const lines: Line[] = corners.map((p, i) => {
    const q = corners[(i + 1) % corners.length] as Point;
    const vx = q.x - p.x;
    const vy = q.y - p.y;
    const length = Math.hypot(vx, vy) || 1;
    const direction = { x: vx / length, y: vy / length };
    let outward = { x: -direction.y, y: direction.x };
    const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    if (
      outward.x * (mid.x - centroid.x) + outward.y * (mid.y - centroid.y) <
      0
    ) {
      outward = { x: -outward.x, y: -outward.y };
    }

    let pts = boundary.filter((pt) => {
      const t = ((pt.x - p.x) * vx + (pt.y - p.y) * vy) / (length * length);
      if (t < 0.05 || t > 0.95) return false;
      const d = (pt.x - p.x) * outward.x + (pt.y - p.y) * outward.y;
      return d > -maxDistance && d < maxDistance * 0.6;
    });
    if (pts.length < 14) {
      pts = hull.filter((pt) => {
        const t =
          ((pt.x - p.x) * vx + (pt.y - p.y) * vy) / (length * length);
        const d = (pt.x - p.x) * outward.x + (pt.y - p.y) * outward.y;
        return t >= 0 && t <= 1 && Math.abs(d) < maxDistance;
      });
    }
    if (pts.length < 3) {
      return {
        point: { x: mid.x + outward.x * margin, y: mid.y + outward.y * margin },
        normal: outward,
      };
    }

    // Robust TLS: refit direction by PCA, drop points far from the line
    // (shadow bites, fabric specks, inner text-hole boundaries).
    let kept = pts;
    let center = { x: 0, y: 0 };
    let dir = direction;
    let normal = outward;
    for (let iteration = 0; iteration < 3; iteration++) {
      center = {
        x: kept.reduce((sum, pt) => sum + pt.x, 0) / kept.length,
        y: kept.reduce((sum, pt) => sum + pt.y, 0) / kept.length,
      };
      let covXX = 0;
      let covXY = 0;
      let covYY = 0;
      for (const pt of kept) {
        covXX += (pt.x - center.x) * (pt.x - center.x);
        covXY += (pt.x - center.x) * (pt.y - center.y);
        covYY += (pt.y - center.y) * (pt.y - center.y);
      }
      const angle = 0.5 * Math.atan2(2 * covXY, covXX - covYY);
      dir = { x: Math.cos(angle), y: Math.sin(angle) };
      if (dir.x * direction.x + dir.y * direction.y < 0) {
        dir = { x: -dir.x, y: -dir.y };
      }
      normal = { x: -dir.y, y: dir.x };
      if (
        normal.x * (center.x - centroid.x) +
          normal.y * (center.y - centroid.y) <
        0
      ) {
        normal = { x: -normal.x, y: -normal.y };
      }
      const distances = kept.map(
        (pt) => (pt.x - center.x) * normal.x + (pt.y - center.y) * normal.y,
      );
      const median = percentileOf(distances, 0.5);
      const mad = percentileOf(
        distances.map((d) => Math.abs(d - median)),
        0.5,
      );
      const limit = Math.max(2.5, 3 * 1.4826 * mad);
      const next = kept.filter(
        (_, index) => Math.abs((distances[index] ?? 0) - median) <= limit,
      );
      if (next.length < 3 || next.length === kept.length) break;
      kept = next;
    }
    const distances = kept.map(
      (pt) => (pt.x - center.x) * normal.x + (pt.y - center.y) * normal.y,
    );
    const offset = percentileOf(distances, 0.9) + margin;
    return {
      point: {
        x: center.x + normal.x * offset,
        y: center.y + normal.y * offset,
      },
      normal,
    };
  });

  return corners.map((_, i) => {
    const prev = lines[(i + lines.length - 1) % lines.length] as Line;
    const next = lines[i] as Line;
    const det =
      prev.normal.x * next.normal.y - prev.normal.y * next.normal.x;
    if (Math.abs(det) < 1e-9) return corners[i] as Point;
    const b1 = prev.normal.x * prev.point.x + prev.normal.y * prev.point.y;
    const b2 = next.normal.x * next.point.x + next.normal.y * next.point.y;
    return {
      x: (b1 * next.normal.y - b2 * prev.normal.y) / det,
      y: (prev.normal.x * b2 - next.normal.x * b1) / det,
    };
  });
}

/** Fraction of boundary points lying within `tolerance` px of a quad edge. */
function edgeSupport(
  boundary: Point[],
  corners: Point[],
  width: number,
): number {
  if (boundary.length === 0) return 0;
  // ~2.5 px at the old 880 px detection size, scaled with the image so
  // the support measure means the same at the current 1200 px.
  const tolerance = Math.max(2.5, width * 0.0028);
  let supported = 0;
  for (const pt of boundary) {
    let best = Infinity;
    for (let i = 0; i < corners.length; i++) {
      const p = corners[i] as Point;
      const q = corners[(i + 1) % corners.length] as Point;
      const vx = q.x - p.x;
      const vy = q.y - p.y;
      const lengthSq = vx * vx + vy * vy || 1;
      const t = Math.min(
        1,
        Math.max(0, ((pt.x - p.x) * vx + (pt.y - p.y) * vy) / lengthSq),
      );
      const dx = pt.x - (p.x + t * vx);
      const dy = pt.y - (p.y + t * vy);
      best = Math.min(best, dx * dx + dy * dy);
    }
    if (best <= tolerance * tolerance) supported++;
  }
  return supported / boundary.length;
}

/** Order four corners as TL, TR, BR, BL around their centroid. */
function orderQuad(points: Point[]): Point[] {
  const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  const sorted = [...points].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx),
  );
  // In image coordinates (y down) a clockwise cycle has positive shoelace.
  let area = 0;
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i] as Point;
    const q = sorted[(i + 1) % sorted.length] as Point;
    area += p.x * q.y - q.x * p.y;
  }
  if (area < 0) sorted.reverse();
  let start = 0;
  for (let i = 1; i < sorted.length; i++) {
    const p = sorted[i] as Point;
    const s = sorted[start] as Point;
    if (p.x + p.y < s.x + s.y) start = i;
  }
  return [...sorted.slice(start), ...sorted.slice(0, start)];
}

/** Hull extremes by x+y / x-y — good when the ticket is near axis-aligned. */
function extremesQuad(hull: Point[]): Point[] {
  const extreme = (score: (p: Point) => number, pickMax: boolean) =>
    hull.reduce((bestPt, p) =>
      pickMax
        ? score(p) > score(bestPt)
          ? p
          : bestPt
        : score(p) < score(bestPt)
          ? p
          : bestPt,
    );
  return [
    extreme((p) => p.x + p.y, false),
    extreme((p) => p.x - p.y, true),
    extreme((p) => p.x + p.y, true),
    extreme((p) => p.x - p.y, false),
  ];
}

/** Douglas-Peucker simplification of one open chain. */
function simplifyChain(points: Point[], epsilon: number): Point[] {
  if (points.length <= 2) return [...points];
  const a = points[0] as Point;
  const b = points[points.length - 1] as Point;
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const length = Math.hypot(vx, vy);
  let farthest = -1;
  let farthestDist = -1;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i] as Point;
    const dist =
      length === 0
        ? Math.hypot(p.x - a.x, p.y - a.y)
        : Math.abs(vx * (p.y - a.y) - vy * (p.x - a.x)) / length;
    if (dist > farthestDist) {
      farthestDist = dist;
      farthest = i;
    }
  }
  if (farthest < 0 || farthestDist <= epsilon) return [a, b];
  const left = simplifyChain(points.slice(0, farthest + 1), epsilon);
  const right = simplifyChain(points.slice(farthest), epsilon);
  return [...left.slice(0, -1), ...right];
}

/**
 * Polygon approximation of the hull down to four corners (the classic
 * document-scanner approach): binary-search the simplification epsilon
 * that leaves exactly four vertices.
 */
function approxPolyQuad(hull: Point[]): Point[] | null {
  if (hull.length < 4) return null;
  const centroid = {
    x: hull.reduce((sum, p) => sum + p.x, 0) / hull.length,
    y: hull.reduce((sum, p) => sum + p.y, 0) / hull.length,
  };
  let i0 = 0;
  let farthest = -1;
  hull.forEach((p, i) => {
    const d = Math.hypot(p.x - centroid.x, p.y - centroid.y);
    if (d > farthest) {
      farthest = d;
      i0 = i;
    }
  });
  let i1 = 0;
  farthest = -1;
  hull.forEach((p, i) => {
    const q = hull[i0] as Point;
    const d = Math.hypot(p.x - q.x, p.y - q.y);
    if (d > farthest) {
      farthest = d;
      i1 = i;
    }
  });
  const [lo, hi] = i0 < i1 ? [i0, i1] : [i1, i0];
  const chain1 = hull.slice(lo, hi + 1);
  const chain2 = [...hull.slice(hi), ...hull.slice(0, lo + 1)];
  let perimeter = 0;
  for (let i = 0; i < hull.length; i++) {
    const p = hull[i] as Point;
    const q = hull[(i + 1) % hull.length] as Point;
    perimeter += Math.hypot(q.x - p.x, q.y - p.y);
  }
  const simplify = (epsilon: number): Point[] => [
    ...simplifyChain(chain1, epsilon).slice(0, -1),
    ...simplifyChain(chain2, epsilon).slice(0, -1),
  ];
  let low = 0;
  let high = perimeter;
  for (let iteration = 0; iteration < 50; iteration++) {
    const epsilon = (low + high) / 2;
    const points = simplify(epsilon);
    if (points.length === 4) return points;
    if (points.length > 4) low = epsilon;
    else high = epsilon;
  }
  const points = simplify((low + high) / 2);
  return points.length === 4 ? points : null;
}

/** Minimum-area rectangle around the hull (rotating calipers). */
function minAreaRectQuad(hull: Point[]): Point[] | null {
  let best: { area: number; corners: Point[] } | null = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i] as Point;
    const b = hull[(i + 1) % hull.length] as Point;
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of hull) {
      const rx = p.x * cos - p.y * sin;
      const ry = p.x * sin + p.y * cos;
      if (rx < minX) minX = rx;
      if (rx > maxX) maxX = rx;
      if (ry < minY) minY = ry;
      if (ry > maxY) maxY = ry;
    }
    const area = (maxX - minX) * (maxY - minY);
    if (!best || area < best.area) {
      const backCos = Math.cos(angle);
      const backSin = Math.sin(angle);
      const corners = [
        { x: minX, y: minY },
        { x: maxX, y: minY },
        { x: maxX, y: maxY },
        { x: minX, y: maxY },
      ].map((p) => ({
        x: p.x * backCos - p.y * backSin,
        y: p.x * backSin + p.y * backCos,
      }));
      best = { area, corners };
    }
  }
  return best?.corners ?? null;
}

/** Fraction of sampled paper points inside the quadrilateral. */
function quadCoverage(sample: Point[], corners: Point[]): number {
  if (sample.length === 0) return 0;
  let inside = 0;
  for (const pt of sample) {
    let allPositive = true;
    let allNegative = true;
    for (let i = 0; i < corners.length; i++) {
      const p = corners[i] as Point;
      const q = corners[(i + 1) % corners.length] as Point;
      const vx = q.x - p.x;
      const vy = q.y - p.y;
      const length = Math.hypot(vx, vy) || 1;
      const dist = (vx * (pt.y - p.y) - vy * (pt.x - p.x)) / length;
      if (dist < -2) allPositive = false;
      if (dist > 2) allNegative = false;
    }
    if (allPositive || allNegative) inside++;
  }
  return inside / sample.length;
}

/** Fraction of bright, low-saturation (paper-like) pixels, sampled. */
/** Brightness level of the paper itself (95th percentile of grey). */
function paperLevel(image: PixelData): number {
  const { data, width, height } = image;
  const hist = new Uint32Array(256);
  let total = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const o = (y * width + x) * 4;
      const gray = Math.round(
        0.299 * (data[o] ?? 0) +
          0.587 * (data[o + 1] ?? 0) +
          0.114 * (data[o + 2] ?? 0),
      );
      hist[gray] = (hist[gray] ?? 0) + 1;
      total++;
    }
  }
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v] ?? 0;
    if (acc >= total * 0.95) return Math.max(90, v);
  }
  return 240;
}

function pixelGraySat(
  image: PixelData,
  x: number,
  y: number,
): { gray: number; mn: number; sat: number } | null {
  const xi = Math.round(x);
  const yi = Math.round(y);
  if (xi < 0 || yi < 0 || xi >= image.width || yi >= image.height) return null;
  const o = (yi * image.width + xi) * 4;
  const r = image.data[o] ?? 0;
  const g = image.data[o + 1] ?? 0;
  const b = image.data[o + 2] ?? 0;
  return {
    gray: 0.299 * r + 0.587 * g + 0.114 * b,
    mn: Math.min(r, g, b),
    sat: Math.max(r, g, b) - Math.min(r, g, b),
  };
}

function pointInQuad(pt: Point, corners: Point[], tolerance = 0): boolean {
  let allPositive = true;
  let allNegative = true;
  for (let i = 0; i < corners.length; i++) {
    const p = corners[i] as Point;
    const q = corners[(i + 1) % corners.length] as Point;
    const vx = q.x - p.x;
    const vy = q.y - p.y;
    const length = Math.hypot(vx, vy) || 1;
    const dist = (vx * (pt.y - p.y) - vy * (pt.x - p.x)) / length;
    if (dist < -tolerance) allPositive = false;
    if (dist > tolerance) allNegative = false;
  }
  return allPositive || allNegative;
}

/**
 * Printed-text ink points in the whole photo: small dark components on a
 * bright local background. Keyboard keys are dark too, but each key is a
 * huge solid component and its letter is white on black, so neither
 * passes; fabric and shadow bands are likewise too big. What survives is
 * essentially the ticket's print (plus the odd speckle), which makes the
 * ink cluster a reliable anchor for where the ticket is and which way it
 * lies, even when the paper mask merges with a silver laptop deck or a
 * pale table.
 */
interface InkBlock {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function collectTextInk(
  image: PixelData,
  level: number,
): { points: Point[]; blocks: InkBlock[] } {
  const { data, width, height } = image;
  const gray = new Float32Array(width * height);
  const sat = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    const r = data[o] ?? 0;
    const g = data[o + 1] ?? 0;
    const b = data[o + 2] ?? 0;
    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    sat[i] = Math.max(r, g, b) - Math.min(r, g, b);
  }
  const cell = Math.min(
    90,
    Math.max(24, Math.round(Math.min(width, height) / 10)),
  );
  const bg = backgroundGrid(gray, width, height, cell, 0.92);
  const ink = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const v = gray[i] ?? 255;
      if (v < 218 && v < sampleBackground(bg, x, y) - 36 && (sat[i] ?? 0) < 85) {
        ink[i] = 1;
      }
    }
  }
  const maxCompHeight = Math.max(18, Math.min(width, height) * 0.03);
  const maxCompWidth = Math.max(110, width * 0.18);
  const maxCompArea = width * height * 0.0016;
  const seen = new Uint8Array(width * height);
  const stack = new Int32Array(width * height);
  const points: Point[] = [];
  const blocks: InkBlock[] = [];
  for (let start = 0; start < width * height; start++) {
    if (!ink[start] || seen[start]) continue;
    let top = 0;
    stack[top++] = start;
    seen[start] = 1;
    const component: number[] = [];
    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;
    while (top > 0) {
      const current = stack[--top] ?? 0;
      component.push(current);
      const x = current % width;
      const y = (current - x) / width;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const next = ny * width + nx;
          if (ink[next] && !seen[next]) {
            seen[next] = 1;
            stack[top++] = next;
          }
        }
      }
    }
    const compW = maxX - minX + 1;
    const compH = maxY - minY + 1;
    if (
      compH < 2 ||
      compH > maxCompHeight ||
      compW > maxCompWidth ||
      component.length < 3 ||
      component.length > maxCompArea ||
      component.length / (compW * compH) < 0.07
    ) {
      // Bigger printed blocks — a solid header/logo, the QR, barcode
      // bars — are not text points, but they are ticket data the frame
      // must not cut. Keep the ones ringed by paper (a keyboard key is
      // ringed by silver deck, not paper) so the ink frame can stretch
      // to include them.
      if (
        component.length >= 200 &&
        compW >= 14 &&
        compW <= width * 0.6 &&
        compH >= 6 &&
        compH <= height * 0.4 &&
        component.length / (compW * compH) >= 0.25 &&
        blocks.length < 400
      ) {
        let ringPaper = 0;
        let ringTotal = 0;
        const ringSample = (x: number, y: number) => {
          const sample = pixelGraySat(image, x, y);
          if (!sample) return;
          ringTotal++;
          if (sample.mn > level - 40 && sample.sat < 82) ringPaper++;
        };
        for (let x = minX; x <= maxX; x += Math.max(2, compW / 24)) {
          ringSample(x, minY - 5);
          ringSample(x, maxY + 5);
        }
        for (let y = minY; y <= maxY; y += Math.max(2, compH / 24)) {
          ringSample(minX - 5, y);
          ringSample(maxX + 5, y);
        }
        if (ringTotal > 0 && ringPaper / ringTotal >= 0.6) {
          blocks.push({ minX, maxX, minY, maxY });
        }
      }
      continue;
    }
    const stride = Math.max(1, Math.floor(component.length / 40));
    for (let i = 0; i < component.length; i += stride) {
      const index = component[i] ?? 0;
      points.push({ x: index % width, y: Math.floor(index / width) });
    }
  }
  // Density filter: print is dense, surface texture is not. Speckles on
  // a palm rest or table grain pass the component filter in ones and
  // twos and would stretch the ink extents (and the frame) out over the
  // background; a point only survives with plenty of print around it.
  const cellSize = 24;
  const gridW = Math.ceil(width / cellSize);
  const gridH = Math.ceil(height / cellSize);
  const cellCounts = new Uint32Array(gridW * gridH);
  for (const pt of points) {
    const gx = Math.min(gridW - 1, Math.floor(pt.x / cellSize));
    const gy = Math.min(gridH - 1, Math.floor(pt.y / cellSize));
    cellCounts[gy * gridW + gx] = (cellCounts[gy * gridW + gx] ?? 0) + 1;
  }
  const densePoints = points.filter((pt) => {
    const gx = Math.min(gridW - 1, Math.floor(pt.x / cellSize));
    const gy = Math.min(gridH - 1, Math.floor(pt.y / cellSize));
    let around = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = gx + dx;
        const ny = gy + dy;
        if (nx < 0 || ny < 0 || nx >= gridW || ny >= gridH) continue;
        around += cellCounts[ny * gridW + nx] ?? 0;
      }
    }
    return around >= 14;
  });
  return { points: densePoints, blocks };
}

/**
 * Text-line direction(s) of the ink cluster, in degrees: the angle whose
 * row projection is sharpest, searched over the full half-turn so a
 * ticket lying diagonally (or sideways) is found, not just near-upright
 * ones. Returns the best direction and, when it is nearly as sharp, a
 * second distinct one.
 */
function inkOrientations(points: Point[]): number[] {
  if (points.length < 800) return [];
  const stride = Math.max(1, Math.floor(points.length / 9000));
  const sample: Point[] = [];
  for (let i = 0; i < points.length; i += stride) {
    sample.push(points[i] as Point);
  }
  const cx = sample.reduce((sum, p) => sum + p.x, 0) / sample.length;
  const cy = sample.reduce((sum, p) => sum + p.y, 0) / sample.length;
  const diag = Math.max(
    ...sample.map((p) => Math.hypot(p.x - cx, p.y - cy)),
    50,
  );
  const binSize = 2;
  const profile = new Float64Array(Math.ceil((2 * diag) / binSize) + 4);
  const score = (degrees: number): number => {
    profile.fill(0);
    const t = (degrees * Math.PI) / 180;
    const cos = Math.cos(t);
    const sin = Math.sin(t);
    for (const p of sample) {
      const v = -(p.x - cx) * sin + (p.y - cy) * cos;
      const bin = Math.floor((v + diag) / binSize);
      if (bin >= 0 && bin < profile.length) {
        profile[bin] = (profile[bin] ?? 0) + 1;
      }
    }
    let sum = 0;
    for (let i = 0; i < profile.length; i++) {
      const smoothed =
        0.25 * (profile[i - 1] ?? 0) +
        0.5 * (profile[i] ?? 0) +
        0.25 * (profile[i + 1] ?? 0);
      sum += smoothed * smoothed;
    }
    return sum;
  };
  const coarse: { angle: number; score: number }[] = [];
  for (let a = -90; a < 90; a += 2) coarse.push({ angle: a, score: score(a) });
  coarse.sort((a, b) => b.score - a.score);
  const picked: { angle: number; score: number }[] = [];
  for (const entry of coarse) {
    if (picked.length >= 2) break;
    const separated = picked.every((p) => {
      const diff = Math.abs(p.angle - entry.angle) % 180;
      return Math.min(diff, 180 - diff) > 14;
    });
    if (!separated) continue;
    if (picked.length === 1 && entry.score < (picked[0]?.score ?? 0) * 0.8) {
      break;
    }
    picked.push(entry);
  }
  return picked.map((entry) => {
    let bestAngle = entry.angle;
    let bestScore = entry.score;
    for (let a = entry.angle - 2; a <= entry.angle + 2.001; a += 0.25) {
      const s = score(a);
      if (s > bestScore) {
        bestScore = s;
        bestAngle = a;
      }
    }
    return bestAngle;
  });
}

/**
 * Grow a quadrilateral outward, edge by edge, while the strip just
 * outside the edge still looks like paper. This walks an ink-based frame
 * out to the real paper boundary — and stops at keyboard keys, fabric or
 * a darker table instead of swallowing them.
 */
function growQuadToPaper(
  image: PixelData,
  corners: Point[],
  level: number,
  maxGrow: number[],
): Point[] {
  const grown = corners.map((p) => ({ ...p }));
  const step = Math.max(3, Math.min(image.width, image.height) * 0.006);
  for (let edge = 0; edge < 4; edge++) {
    const limit = maxGrow[edge] ?? 0;
    if (limit <= 0) continue;
    const p = grown[edge] as Point;
    const q = grown[(edge + 1) % 4] as Point;
    const centroid = {
      x: grown.reduce((sum, pt) => sum + pt.x, 0) / 4,
      y: grown.reduce((sum, pt) => sum + pt.y, 0) / 4,
    };
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const length = Math.hypot(dx, dy) || 1;
    let normal = { x: -dy / length, y: dx / length };
    const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    if (
      normal.x * (mid.x - centroid.x) + normal.y * (mid.y - centroid.y) <
      0
    ) {
      normal = { x: -normal.x, y: -normal.y };
    }
    let amount = 0;
    while (amount < limit) {
      // Sample a 2D strip, not a line: a line parallel to the print
      // lands inside a text row and reads as mostly ink, while the
      // strip shows paper with print on it. The paper threshold is
      // stricter than the mask's, so growth stops where the ticket's
      // white gives way to a pale table or silver deck instead of
      // walking out across them.
      let paper = 0;
      let saturatedForeign = 0;
      let total = 0;
      for (const depth of [0.3, 0.9, 1.5, 2.1, 2.7]) {
        const offset = amount + step * depth;
        for (let s = 0; s < 36; s++) {
          const t = 0.07 + (0.86 * s) / 35;
          const px = p.x + dx * t + normal.x * offset;
          const py = p.y + dy * t + normal.y * offset;
          const sample = pixelGraySat(image, px, py);
          if (!sample) continue;
          total++;
          if (sample.mn > level - 30 && sample.sat < 82) paper++;
          else if (sample.sat > 78 && sample.gray < level - 60) {
            saturatedForeign++;
          }
        }
      }
      if (total === 0) break;
      // Dark print (a dense header, the QR) is not foreign surface:
      // what stops growth is paper running out, or saturated colour
      // (fabric) taking over. A keyboard strip has almost no strict
      // paper in it, so it stops on the first condition.
      if (paper / total >= 0.34 && saturatedForeign / total <= 0.3) {
        amount += step;
      }
      else break;
    }
    if (amount > 0) {
      p.x += normal.x * amount;
      p.y += normal.y * amount;
      q.x += normal.x * amount;
      q.y += normal.y * amount;
    }
  }
  return grown;
}

/**
 * Quadrilaterals from the ink cluster alone: robust extents of the print
 * along the text direction, expanded with a generous margin (the ticket
 * must come out whole — header, QR, barcode and footer — even if a
 * little margin stays, rather than a tight crop that eats data), plus a
 * medium frame grown out to the paper edge.
 */
function inkQuadCandidates(
  image: PixelData,
  points: Point[],
  blocks: InkBlock[],
  level: number,
): { quads: Point[][]; inkArea: number } {
  const quads: Point[][] = [];
  let inkArea = 0;
  if (points.length < 800) return { quads, inkArea };
  const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  // The row-profile peak can land on the perpendicular axis instead:
  // aligned left margins and price columns make the column profile just
  // as sharp as the row profile. Try both axes of every orientation;
  // the extent ratio and the warp scoring reject the wrong one.
  const angles: number[] = [];
  for (const angle of inkOrientations(points)) {
    for (const candidate of [angle, angle + 90]) {
      const normalized = ((candidate + 90) % 180) - 90;
      if (
        !angles.some((existing) => {
          const diff = Math.abs(existing - normalized) % 180;
          return Math.min(diff, 180 - diff) < 3;
        })
      ) {
        angles.push(normalized);
      }
    }
  }
  for (const angle of angles) {
    const t = (angle * Math.PI) / 180;
    const cos = Math.cos(t);
    const sin = Math.sin(t);
    const us = points
      .map((p) => (p.x - cx) * cos + (p.y - cy) * sin)
      .sort((a, b) => a - b);
    const vs = points
      .map((p) => -(p.x - cx) * sin + (p.y - cy) * cos)
      .sort((a, b) => a - b);
    const at = (sorted: number[], fraction: number) =>
      sorted[
        Math.min(
          sorted.length - 1,
          Math.max(0, Math.floor(sorted.length * fraction)),
        )
      ] ?? 0;
    let uLo = at(us, 0.008);
    let uHi = at(us, 0.992);
    let vLo = at(vs, 0.008);
    let vHi = at(vs, 0.992);
    let extU = uHi - uLo;
    let extV = vHi - vLo;
    if (extU < image.width * 0.07 || extV < image.height * 0.07) continue;
    if (extV / extU < 0.45 || extV / extU > 6.5) continue;
    // Stretch the extents over printed blocks near the print cluster
    // (header/logo above the first text line, QR, barcode below the
    // last one), clamped so a stray block cannot drag the frame far.
    const baseULo = uLo;
    const baseUHi = uHi;
    const baseVLo = vLo;
    const baseVHi = vHi;
    for (const block of blocks) {
      const corners = [
        { x: block.minX, y: block.minY },
        { x: block.maxX, y: block.minY },
        { x: block.maxX, y: block.maxY },
        { x: block.minX, y: block.maxY },
      ].map((pt) => ({
        u: (pt.x - cx) * cos + (pt.y - cy) * sin,
        v: -(pt.x - cx) * sin + (pt.y - cy) * cos,
      }));
      const blockULo = Math.min(...corners.map((c) => c.u));
      const blockUHi = Math.max(...corners.map((c) => c.u));
      const blockVLo = Math.min(...corners.map((c) => c.v));
      const blockVHi = Math.max(...corners.map((c) => c.v));
      const centerU = (blockULo + blockUHi) / 2;
      const centerV = (blockVLo + blockVHi) / 2;
      if (
        centerU < baseULo - extU * 0.18 ||
        centerU > baseUHi + extU * 0.18 ||
        centerV < baseVLo - extV * 0.22 ||
        centerV > baseVHi + extV * 0.22 ||
        blockUHi - blockULo > extU * 0.95 ||
        blockVHi - blockVLo > extV * 0.45
      ) {
        continue;
      }
      uLo = Math.min(uLo, Math.max(blockULo, baseULo - extU * 0.15));
      uHi = Math.max(uHi, Math.min(blockUHi, baseUHi + extU * 0.15));
      vLo = Math.min(vLo, Math.max(blockVLo, baseVLo - extV * 0.18));
      vHi = Math.max(vHi, Math.min(blockVHi, baseVHi + extV * 0.18));
    }
    extU = uHi - uLo;
    extV = vHi - vLo;
    if (inkArea === 0) inkArea = extU * extV;
    const toPoint = (u: number, v: number): Point => ({
      x: cx + u * cos - v * sin,
      y: cy + u * sin + v * cos,
    });
    const frame = (marginU: number, marginV: number): Point[] => [
      toPoint(uLo - marginU, vLo - marginV),
      toPoint(uHi + marginU, vLo - marginV),
      toPoint(uHi + marginU, vHi + marginV),
      toPoint(uLo - marginU, vHi + marginV),
    ];
    // Generous first: a little margin is fine, cut data is not. The
    // print extents can miss a solid header/logo and the barcode, so
    // the end margins are the larger ones.
    quads.push(frame(extU * 0.12 + 6, extV * 0.06 + 6));
    const medium = frame(extU * 0.08 + 4, extV * 0.035 + 4);
    quads.push(medium);
    quads.push(frame(extU * 0.045 + 3, extV * 0.018 + 3));
    quads.push(
      growQuadToPaper(image, medium, level, [
        extV * 0.16,
        extU * 0.15,
        extV * 0.16,
        extU * 0.15,
      ]),
    );
  }
  return { quads, inkArea };
}

/**
 * Mean brightness step across the quadrilateral's edges (inside minus
 * outside). A frame sitting on the real paper boundary steps down to the
 * table/keyboard; a frame floating inside the paper or out in the
 * background steps nowhere.
 */
function edgeContrast(
  image: PixelData,
  corners: Point[],
): number {
  const centroid = {
    x: corners.reduce((sum, p) => sum + p.x, 0) / corners.length,
    y: corners.reduce((sum, p) => sum + p.y, 0) / corners.length,
  };
  const dist = Math.max(4, Math.min(image.width, image.height) * 0.008);
  let sum = 0;
  let edges = 0;
  for (let i = 0; i < corners.length; i++) {
    const p = corners[i] as Point;
    const q = corners[(i + 1) % corners.length] as Point;
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const length = Math.hypot(dx, dy) || 1;
    let outward = { x: -dy / length, y: dx / length };
    const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    if (
      outward.x * (mid.x - centroid.x) + outward.y * (mid.y - centroid.y) <
      0
    ) {
      outward = { x: -outward.x, y: -outward.y };
    }
    let edgeSum = 0;
    let samples = 0;
    for (let s = 0; s < 28; s++) {
      const t = 0.08 + (0.84 * s) / 27;
      const bx = p.x + dx * t;
      const by = p.y + dy * t;
      const inside = pixelGraySat(
        image,
        bx - outward.x * dist,
        by - outward.y * dist,
      );
      const outside = pixelGraySat(
        image,
        bx + outward.x * dist,
        by + outward.y * dist,
      );
      if (!inside || !outside) continue;
      edgeSum += Math.min(90, Math.max(-40, inside.gray - outside.gray));
      samples++;
    }
    if (samples >= 8) {
      sum += edgeSum / samples;
      edges++;
    }
  }
  return edges === 0 ? 0 : sum / edges;
}

interface WarpedMetrics {
  /** Bright, near-colourless like the paper itself (relative to its level). */
  bright: number;
  /** Loosely paper-like (the old fixed threshold). */
  loose: number;
  /** Mid-grey low-saturation surface: silver deck, shaded foreign plane. */
  mid: number;
  /** Saturated colour that is not paper: fabric, coloured table. */
  saturated: number;
  /** Large solid dark blobs: keyboard keys, dark furniture. The QR block
   * is not solid (its dark modules fill under half its box) and barcode
   * bars are thin, so neither counts. */
  blob: number;
  /** Dark pixels that are not blobs: print, QR, barcode. */
  darkNonBlob: number;
}

function warpedMetrics(warped: PixelData, level: number): WarpedMetrics {
  const { data, width, height } = warped;
  const step = Math.max(1, Math.floor(Math.max(width, height) / 700));
  let bright = 0;
  let loose = 0;
  let mid = 0;
  let saturated = 0;
  let dark = 0;
  let total = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const o = (y * width + x) * 4;
      const r = data[o] ?? 0;
      const g = data[o + 1] ?? 0;
      const b = data[o + 2] ?? 0;
      const mn = Math.min(r, g, b);
      const sat = Math.max(r, g, b) - mn;
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      total++;
      if (mn > level - 52 && sat < 82) bright++;
      if (mn > 95 && sat < 52) loose++;
      if (sat < 60 && gray <= level - 52 && gray > level - 112) mid++;
      if (sat > 68 && gray < level - 30) saturated++;
      if (gray < level - 98) dark++;
    }
  }
  // Solid dark blobs on a downscaled mask.
  const factor = Math.max(1, Math.ceil(width / 420));
  const maskW = Math.floor(width / factor);
  const maskH = Math.floor(height / factor);
  let blob = 0;
  if (maskW >= 20 && maskH >= 20) {
    const mask = new Uint8Array(maskW * maskH);
    for (let y = 0; y < maskH; y++) {
      for (let x = 0; x < maskW; x++) {
        const o = (y * factor * width + x * factor) * 4;
        const gray =
          0.299 * (data[o] ?? 0) +
          0.587 * (data[o + 1] ?? 0) +
          0.114 * (data[o + 2] ?? 0);
        if (gray < level - 98) mask[y * maskW + x] = 1;
      }
    }
    const seen = new Uint8Array(maskW * maskH);
    const stack = new Int32Array(maskW * maskH);
    let blobPixels = 0;
    for (let start = 0; start < maskW * maskH; start++) {
      if (!mask[start] || seen[start]) continue;
      let top = 0;
      stack[top++] = start;
      seen[start] = 1;
      let count = 0;
      let minX = maskW;
      let maxX = 0;
      let minY = maskH;
      let maxY = 0;
      while (top > 0) {
        const current = stack[--top] ?? 0;
        count++;
        const x = current % maskW;
        const y = (current - x) / maskW;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        const neighbours = [
          x > 0 ? current - 1 : -1,
          x < maskW - 1 ? current + 1 : -1,
          y > 0 ? current - maskW : -1,
          y < maskH - 1 ? current + maskW : -1,
        ];
        for (const next of neighbours) {
          if (next >= 0 && mask[next] && !seen[next]) {
            seen[next] = 1;
            stack[top++] = next;
          }
        }
      }
      const boxW = maxX - minX + 1;
      const boxH = maxY - minY + 1;
      if (
        count > maskW * maskH * 0.0025 &&
        Math.min(boxW, boxH) > maskW * 0.028 &&
        count / (boxW * boxH) > 0.7
      ) {
        // A dark margin of background spans the whole frame; keys and
        // furniture do not. Count the spanning kind only lightly, so a
        // generous margin on a dark table is not punished like a
        // keyboard inside the crop.
        const spansFrame =
          (boxW > maskW * 0.93 || boxH > maskH * 0.93) &&
          (minX === 0 || minY === 0 || maxX === maskW - 1 || maxY === maskH - 1);
        blobPixels += count * (spansFrame ? 0.3 : 1);
      }
    }
    blob = blobPixels / (maskW * maskH);
  }
  const darkFraction = total === 0 ? 0 : dark / total;
  return {
    bright: total === 0 ? 0 : bright / total,
    loose: total === 0 ? 0 : loose / total,
    mid: total === 0 ? 0 : mid / total,
    saturated: total === 0 ? 0 : saturated / total,
    blob,
    darkNonBlob: Math.max(0, darkFraction - blob),
  };
}

interface QrAnchor {
  corners: Point[];
  center: Point;
  /** Direction of the QR's top edge, degrees. */
  angle: number;
}

/**
 * A QR printed on the ticket (tax QR or club QR) as a geometric anchor:
 * its sides are parallel to the paper edges and a crop that cuts it or
 * leaves it out is wrong. Only trusted when it sits near the print
 * cluster, so a QR elsewhere in the room cannot drag the crop.
 */
function findQrAnchor(image: PixelData, inkPoints: Point[]): QrAnchor | null {
  try {
    const found = jsQR(image.data, image.width, image.height, {
      inversionAttempts: "dontInvert",
    });
    if (!found) return null;
    const loc = found.location;
    const corners = [
      loc.topLeftCorner,
      loc.topRightCorner,
      loc.bottomRightCorner,
      loc.bottomLeftCorner,
    ].map((p) => ({ x: p.x, y: p.y }));
    const size =
      (Math.hypot(
        (corners[1]?.x ?? 0) - (corners[0]?.x ?? 0),
        (corners[1]?.y ?? 0) - (corners[0]?.y ?? 0),
      ) +
        Math.hypot(
          (corners[3]?.x ?? 0) - (corners[0]?.x ?? 0),
          (corners[3]?.y ?? 0) - (corners[0]?.y ?? 0),
        )) /
      2;
    const minDim = Math.min(image.width, image.height);
    if (size < minDim * 0.035 || size > minDim * 0.65) return null;
    const center = {
      x: corners.reduce((sum, p) => sum + p.x, 0) / 4,
      y: corners.reduce((sum, p) => sum + p.y, 0) / 4,
    };
    if (inkPoints.length >= 800) {
      const cx = inkPoints.reduce((sum, p) => sum + p.x, 0) / inkPoints.length;
      const cy = inkPoints.reduce((sum, p) => sum + p.y, 0) / inkPoints.length;
      const spread = Math.sqrt(
        inkPoints.reduce(
          (sum, p) => sum + (p.x - cx) * (p.x - cx) + (p.y - cy) * (p.y - cy),
          0,
        ) / inkPoints.length,
      );
      if (Math.hypot(center.x - cx, center.y - cy) > spread * 3.2 + size) {
        return null;
      }
    }
    const angle =
      (Math.atan2(
        (corners[1]?.y ?? 0) - (corners[0]?.y ?? 0),
        (corners[1]?.x ?? 0) - (corners[0]?.x ?? 0),
      ) *
        180) /
      Math.PI;
    return { corners, center, angle };
  } catch {
    return null;
  }
}

interface QuadCandidate {
  corners: Point[];
  cheapScore: number;
  source: "paper" | "ink";
}

/**
 * Find the ticket's four corners (TL, TR, BR, BL), normalised to 0..1,
 * or null when no convincing ticket quadrilateral is present.
 *
 * Hypotheses come from three independent readings of the photo, because
 * each one fails somewhere real:
 *  - paper masks at several brightness/saturation thresholds (strict ones
 *    separate white paper from a silver laptop deck or pale table, loose
 *    warm ones survive dim lamplight), taking several components per mask
 *    since the ticket is not always the largest bright thing, plus an
 *    eroded variant that breaks thin bridges to the surface beneath;
 *  - the printed-text ink cluster, whose orientation and extents locate
 *    the ticket even when the paper mask has fused with the background;
 *  - a QR printed on the ticket, used as an anchor when readable.
 * Every hypothesis is warped and scored on the result: how straight the
 * text comes out, how much of the print and paper it keeps (cutting data
 * is the worst outcome — a little margin is fine), how paper-like the
 * inside is, whether the frame sits on a real paper edge, and how much
 * foreign surface it lets in (keyboard keys and other solid dark blobs,
 * mid-grey deck, saturated fabric). A crop that swallows half a keyboard
 * loses on blobs and mid-grey even when its text looks straight.
 */
export function detectDocumentCorners(image: PixelData): Point[] | null {
  if (image.width < 40 || image.height < 40) return null;
  // First the ticket's own straight edges: local contrast, so shadows,
  // pale tables and warm light do not matter. Only when they are not
  // convincing does the brightness-based reading below get a say.
  const edge = findEdgeQuads(image, 1)[0];
  if (edge && edge.score > EDGE_TRUST) return refineCorners(image, edge.corners);
  const byPaper = detectByPaper(image);
  if (!edge) return byPaper;
  if (byPaper && scoreCorners(image, byPaper) > edge.score) return byPaper;
  return edge.score > EDGE_MINIMUM ? refineCorners(image, edge.corners) : byPaper;
}

/** Above this the four edges speak for themselves (4 full sides ≈ 3). */
const EDGE_TRUST = 1.2;
/** Below this the "edges" are texture, not a ticket. */
const EDGE_MINIMUM = 0.4;

function detectByPaper(image: PixelData): Point[] | null {
  const { width, height } = image;
  if (width < 40 || height < 40) return null;
  const level = paperLevel(image);
  const { points: inkPoints, blocks: inkBlocks } = collectTextInk(
    image,
    level,
  );
  const { quads: inkQuads, inkArea } = inkQuadCandidates(
    image,
    inkPoints,
    inkBlocks,
    level,
  );
  const qrAnchor = findQrAnchor(image, inkPoints);

  const attempts: { minChannel: number; maxSaturation: number; erode: boolean }[] = [
    { minChannel: 175, maxSaturation: 38, erode: false },
    { minChannel: 150, maxSaturation: 42, erode: false },
    { minChannel: 150, maxSaturation: 42, erode: true },
    { minChannel: 120, maxSaturation: 55, erode: false },
    { minChannel: 100, maxSaturation: 45, erode: false },
    { minChannel: 100, maxSaturation: 45, erode: true },
    { minChannel: 110, maxSaturation: 70, erode: false },
    { minChannel: 85, maxSaturation: 65, erode: false },
    { minChannel: 80, maxSaturation: 40, erode: false },
    { minChannel: 80, maxSaturation: 40, erode: true },
    // Warm, dim light (a lamp at night) tints the paper yellow: its
    // channel spread grows past the tighter saturation caps above, so
    // the last attempts allow a wider spread. They only add candidates;
    // the warp scoring still decides.
    { minChannel: 70, maxSaturation: 85, erode: false },
  ];
  const candidates: QuadCandidate[] = [];
  const seenKeys = new Set<string>();

  const consider = (
    raw: Point[] | null,
    component: Component | null,
    source: "paper" | "ink",
  ): void => {
    if (!raw || raw.length !== 4) return;
    const corners = orderQuad(raw);
    const area = quadArea(corners);
    const areaFraction = area / (width * height);
    if (areaFraction < 0.04 || areaFraction > 0.995) return;
    if (!isConvex(corners)) return;
    const edges = corners.map((p, i) => {
      const q = corners[(i + 1) % corners.length] as Point;
      return Math.hypot(q.x - p.x, q.y - p.y);
    });
    const minEdge = Math.min(...edges);
    const maxEdge = Math.max(...edges);
    if (minEdge < Math.max(width, height) * 0.055) return;
    if (maxEdge / minEdge > 9) return;
    const withinFrame = corners.every(
      (p) =>
        p.x >= -width * 0.1 &&
        p.x <= width * 1.1 &&
        p.y >= -height * 0.1 &&
        p.y <= height * 1.1,
    );
    if (!withinFrame) return;
    const key = corners
      .map(
        (p) =>
          `${Math.round((p.x / width) * 160)},${Math.round((p.y / height) * 160)}`,
      )
      .join(";");
    if (seenKeys.has(key)) return;
    let cheapScore = 1.25;
    if (component) {
      const fill = component.count / area;
      if (fill < 0.42 || fill > 1.3) return;
      const coverage = quadCoverage(component.sample, corners);
      if (coverage < 0.82) return;
      const support = edgeSupport(component.boundary, corners, width);
      cheapScore =
        Math.min(fill, 1) * 0.5 +
        coverage * 0.8 +
        support * 0.5 -
        Math.max(0, fill - 1) * 1.5;
    }
    seenKeys.add(key);
    candidates.push({ corners, cheapScore, source });
  };

  for (const attempt of attempts) {
    let mask = paperMask(image, attempt.minChannel, attempt.maxSaturation);
    mask = attempt.erode
      ? erodeMask(mask, width, height)
      : closeMask(mask, width, height);
    const components = componentsOf(mask, width, height, 3);
    const largest = components[0]?.count ?? 0;
    for (const component of components) {
      const fraction = component.count / (width * height);
      if (fraction < 0.025 || fraction > 0.97) continue;
      if (component.count < largest * 0.1) continue;
      const hull = convexHull(component.boundary);
      if (hull.length < 4) continue;
      const extremes = extremesQuad(hull);
      const approx = approxPolyQuad(hull);
      consider(extremes, component, "paper");
      consider(approx, component, "paper");
      consider(minAreaRectQuad(hull), component, "paper");
      consider(fitQuad(hull, component.boundary, extremes, width), component, "paper");
      if (approx) {
        consider(
          fitQuad(hull, component.boundary, orderQuad(approx), width),
          component,
          "paper",
        );
      }
    }
  }
  for (const quad of inkQuads) consider(quad, null, "ink");
  if (candidates.length === 0) return null;

  // Finalists: the best paper geometry plus every ink hypothesis, so a
  // fused paper mask can never crowd the ink reading out of the scoring.
  candidates.sort((a, b) => b.cheapScore - a.cheapScore);
  const finalists: QuadCandidate[] = [];
  for (const candidate of candidates) {
    if (finalists.length < 8) finalists.push(candidate);
    else if (candidate.source === "ink" && finalists.length < 12) {
      finalists.push(candidate);
    }
  }

  // Reference sets for coverage: print points and strict-paper points.
  const inkStride = Math.max(1, Math.floor(inkPoints.length / 12000));
  const inkSample: Point[] = [];
  for (let i = 0; i < inkPoints.length; i += inkStride) {
    inkSample.push(inkPoints[i] as Point);
  }
  const paperSample: Point[] = [];
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4) {
      const sample = pixelGraySat(image, x, y);
      if (sample && sample.mn > level - 52 && sample.sat < 82) {
        paperSample.push({ x, y });
      }
    }
  }
  const paperInsideCounts = finalists.map(
    (candidate) =>
      paperSample.filter((pt) => pointInQuad(pt, candidate.corners)).length,
  );
  const maxPaperInside = Math.max(1, ...paperInsideCounts);

  interface Scored {
    corners: Point[];
    score: number;
    blob: number;
    bright: number;
    source: "paper" | "ink";
  }
  let best: Scored | null = null;
  let bestInk: Scored | null = null;
  finalists.forEach((candidate, index) => {
    const normalized = candidate.corners.map((p) => ({
      x: p.x / width,
      y: p.y / height,
    }));
    const warped = warpPerspectivePixels(image, normalized);
    if (!warped) return;
    const metrics = warpedMetrics(warped, level);
    const ink = extractInkPoints(warped);
    const tiltAll = ink ? searchTilt(ink) : null;
    const tiltTop = ink ? searchTilt(ink, 0, 0.4) : null;
    const tiltBottom = ink ? searchTilt(ink, 0.6, 1) : null;
    const tiltPenalty = tiltAll ? Math.abs(tiltAll.angle) : 4;
    const bandPenalty =
      tiltTop && tiltBottom
        ? Math.abs(tiltTop.angle - tiltBottom.angle)
        : 2;
    const textCoverage =
      inkSample.length === 0
        ? 0.85
        : inkSample.filter((pt) => pointInQuad(pt, candidate.corners, 2))
            .length / inkSample.length;
    const paperInsideRatio =
      (paperInsideCounts[index] ?? 0) / maxPaperInside;
    const contrast = edgeContrast(image, candidate.corners);
    const contrastReward =
      Math.min(1, Math.max(-0.3, contrast / 60)) * 0.9;
    // A frame far larger than the print cluster is mostly background,
    // however paper-like that background is (pale table, silver deck).
    const area = quadArea(candidate.corners);
    const oversizePenalty =
      inkArea > 0
        ? Math.max(0, Math.log2(area / inkArea) - 0.45) * 1.4
        : 0;
    let qrTerm = 0;
    if (qrAnchor) {
      const centerInside = pointInQuad(qrAnchor.center, candidate.corners);
      const cornersInside = qrAnchor.corners.every((pt) =>
        pointInQuad(pt, candidate.corners, 4),
      );
      if (cornersInside) qrTerm += 0.55;
      else if (centerInside) qrTerm -= 1.2;
      else qrTerm -= 2;
      const topEdge = candidate.corners[1] as Point;
      const topStart = candidate.corners[0] as Point;
      const quadAngle =
        (Math.atan2(topEdge.y - topStart.y, topEdge.x - topStart.x) * 180) /
        Math.PI;
      const diff = Math.abs(quadAngle - qrAnchor.angle) % 90;
      qrTerm -= Math.min(diff, 90 - diff) * 0.02;
    }
    const score =
      candidate.cheapScore * 0.65 +
      metrics.bright * 1.55 +
      metrics.loose * 0.35 +
      textCoverage * 1.7 +
      paperInsideRatio * 1.1 +
      Math.min(metrics.darkNonBlob / 0.055, 1) * 0.9 -
      Math.max(0, 0.025 - metrics.darkNonBlob) * 24 +
      contrastReward -
      tiltPenalty * 0.5 -
      bandPenalty * 0.4 -
      metrics.blob * 6.5 -
      metrics.saturated * 2.4 -
      metrics.mid * 1.7 -
      oversizePenalty +
      qrTerm;
    const scored: Scored = {
      corners: normalized,
      score,
      blob: metrics.blob,
      bright: metrics.bright,
      source: candidate.source,
    };
    if (!best || score > best.score) best = scored;
    if (candidate.source === "ink" && (!bestInk || score > bestInk.score)) {
      bestInk = scored;
    }
  });
  if (!best) return null;
  const winner: Scored = best;
  // Last-resort guards: never hand back a frame full of solid dark blobs
  // (a keyboard) when the print cluster offered a clean frame, and
  // rather report no crop than a foreign surface with little paper.
  if (winner.blob > 0.2 && bestInk && (bestInk as Scored).blob < 0.1) {
    return (bestInk as Scored).corners;
  }
  if (winner.bright < 0.28 && winner.blob > 0.14 && !bestInk) return null;
  return winner.corners;
}

/** Solve the 8x8 homography system mapping output corners to source corners. */
function homography(from: Point[], to: Point[]): number[] | null {
  const rows: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const s = from[i] as Point;
    const d = to[i] as Point;
    rows.push([s.x, s.y, 1, 0, 0, 0, -d.x * s.x, -d.x * s.y, d.x]);
    rows.push([0, 0, 0, s.x, s.y, 1, -d.y * s.x, -d.y * s.y, d.y]);
  }
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let row = col + 1; row < 8; row++) {
      if (Math.abs(rows[row]?.[col] ?? 0) > Math.abs(rows[pivot]?.[col] ?? 0)) {
        pivot = row;
      }
    }
    if (Math.abs(rows[pivot]?.[col] ?? 0) < 1e-12) return null;
    const swap = rows[col] as number[];
    rows[col] = rows[pivot] as number[];
    rows[pivot] = swap;
    const pivotRow = rows[col] as number[];
    const divisor = pivotRow[col] as number;
    for (let j = col; j < 9; j++) pivotRow[j] = (pivotRow[j] ?? 0) / divisor;
    for (let row = 0; row < 8; row++) {
      if (row === col) continue;
      const factor = rows[row]?.[col] ?? 0;
      if (factor === 0) continue;
      const target = rows[row] as number[];
      for (let j = col; j < 9; j++) {
        target[j] = (target[j] ?? 0) - factor * (pivotRow[j] ?? 0);
      }
    }
  }
  return rows.map((row) => row[8] ?? 0);
}

/** Warp the quadrilateral (normalised corners) into a straight rectangle. */
export function warpPerspectivePixels(
  source: PixelData,
  corners: Point[],
  curves: EdgeCurves | null = null,
  maxSide = 2200,
  pad = 0,
): PixelData | null {
  const src = corners.map((p) => ({
    x: p.x * source.width,
    y: p.y * source.height,
  }));
  const edge = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
  const [tl, tr, br, bl] = src as [Point, Point, Point, Point];
  let outW = Math.round((edge(tl, tr) + edge(bl, br)) / 2);
  let outH = Math.round((edge(tl, bl) + edge(tr, br)) / 2);
  if (outW < 40 || outH < 40) return null;
  const scale = Math.min(1, maxSide / Math.max(outW, outH));
  outW = Math.max(1, Math.round(outW * scale));
  outH = Math.max(1, Math.round(outH * scale));
  const matrix = homography(
    [
      { x: 0, y: 0 },
      { x: outW, y: 0 },
      { x: outW, y: outH },
      { x: 0, y: outH },
    ],
    src,
  );
  if (!matrix) return null;
  const [a, b, c, d, e, f, g, h] = matrix as [
    number, number, number, number, number, number, number, number,
  ];

  // `pad` keeps that many extra pixels around the quad (to look for the
  // real paper edge there).
  const innerW = outW;
  const innerH = outH;
  outW += pad * 2;
  outH += pad * 2;
  const sData = source.data;
  const oData = new Uint8ClampedArray(outW * outH * 4);
  const maxX = source.width - 1;
  const maxY = source.height - 1;
  // When the source ticket is bigger than the warped output (a 3600 px
  // photo straightened to at most 2200 px), a single bilinear sample
  // per output pixel aliases the small print into jagged strokes.
  // Averaging a 2×2 grid of sub-samples across the output pixel keeps
  // the text smooth. Candidate scoring warps the 1200 px detection
  // image at ~1:1, so it never pays for the extra samples.
  const shrink = Math.max(
    ((edge(tl, tr) + edge(bl, br)) / 2) / innerW,
    ((edge(tl, bl) + edge(tr, br)) / 2) / innerH,
  );
  const offsets = shrink > 1.25 ? [-0.25, 0.25] : [0];
  const sampleCount = offsets.length * offsets.length;
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const o = (y * outW + x) * 4;
      let red = 0;
      let green = 0;
      let blue = 0;
      for (const oy of offsets) {
        for (const ox of offsets) {
          let px = x + ox - pad;
          let py = y + oy - pad;
          if (curves) {
            const [u, v] = bend(curves, px / innerW, py / innerH);
            px = u * innerW;
            py = v * innerH;
          }
          const denom = g * px + h * py + 1;
          const sx = (a * px + b * py + c) / denom;
          const sy = (d * px + e * py + f) / denom;
          if (sx < -1 || sy < -1 || sx > maxX + 1 || sy > maxY + 1) {
            red += 255;
            green += 255;
            blue += 255;
            continue;
          }
          const x0 = Math.min(maxX, Math.max(0, Math.floor(sx)));
          const y0 = Math.min(maxY, Math.max(0, Math.floor(sy)));
          const x1 = Math.min(maxX, x0 + 1);
          const y1 = Math.min(maxY, y0 + 1);
          const fx = Math.min(1, Math.max(0, sx - x0));
          const fy = Math.min(1, Math.max(0, sy - y0));
          const sample = (channel: number): number => {
            const top =
              (sData[(y0 * source.width + x0) * 4 + channel] ?? 0) *
                (1 - fx) +
              (sData[(y0 * source.width + x1) * 4 + channel] ?? 0) * fx;
            const bottom =
              (sData[(y1 * source.width + x0) * 4 + channel] ?? 0) *
                (1 - fx) +
              (sData[(y1 * source.width + x1) * 4 + channel] ?? 0) * fx;
            return top * (1 - fy) + bottom * fy;
          };
          red += sample(0);
          green += sample(1);
          blue += sample(2);
        }
      }
      oData[o] = red / sampleCount;
      oData[o + 1] = green / sampleCount;
      oData[o + 2] = blue / sampleCount;
      oData[o + 3] = 255;
    }
  }
  return { data: oData, width: outW, height: outH };
}

/**
 * Straighten the quad and then follow the paper's real, curved edges, so no
 * strip of table is left beside a curled ticket and no paper is lost.
 */
export function flattenTicket(source: PixelData, corners: Point[]): PixelData | null {
  const pad = 26;
  const probe = warpPerspectivePixels(source, corners, null, 900, pad);
  const [tl, tr, br, bl] = corners as [Point, Point, Point, Point];
  const near = 0.012;
  const curves = probe
    ? traceEdges(probe, pad, pad, {
        left: tl.x < near && bl.x < near,
        right: tr.x > 1 - near && br.x > 1 - near,
        top: tl.y < near && tr.y < near,
        bottom: bl.y > 1 - near && br.y > 1 - near,
      })
    : null;
  return warpPerspectivePixels(source, corners, curves);
}

/** Warp the quadrilateral (normalised corners) of a canvas, straight. */
export function warpPerspective(
  source: HTMLCanvasElement,
  corners: Point[],
): HTMLCanvasElement | null {
  const sourceCtx = source.getContext("2d");
  if (!sourceCtx) return null;
  const sourceImage = sourceCtx.getImageData(0, 0, source.width, source.height);
  const warped = flattenTicket(sourceImage, corners);
  if (!warped) return null;
  const canvas = document.createElement("canvas");
  canvas.width = warped.width;
  canvas.height = warped.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.putImageData(
    new ImageData(
      new Uint8ClampedArray(warped.data),
      warped.width,
      warped.height,
    ),
    0,
    0,
  );
  return canvas;
}

export type AutoCropStatus = "recortado" | "completo" | "sin-recorte";

/**
 * The automatic step that runs right after the photo: find the ticket
 * inside the table/background around it, remove that background, warp the
 * ticket straight and tight to its edges, then fine-deskew by the text
 * inclination. Falls back to an axis-aligned content crop (also deskewed),
 * and finally to deskewing the whole photo — never returns it crooked when
 * the text inclination is measurable.
 */
export const FRAME_CORNERS: Point[] = [
  { x: 0.01, y: 0.01 },
  { x: 0.99, y: 0.01 },
  { x: 0.99, y: 0.99 },
  { x: 0.01, y: 0.99 },
];

/**
 * Run the document detection on a photo canvas: downscale in halving
 * steps (a single big jump aliases in some browsers and can fuse the
 * paper mask with bright background specks), then detect at up to
 * 1200 px on the long side (raised from 880): more boundary points
 * along each edge, so the fitted corners land closer to the real paper
 * edge on a long, narrow ticket. Returns normalised corners
 * (TL, TR, BR, BL) or null when no ticket quadrilateral is found.
 */
function detectCornersOnCanvas(source: HTMLCanvasElement): Point[] | null {
  let detectSource: HTMLCanvasElement = source;
  while (Math.max(detectSource.width, detectSource.height) > 2400) {
    const half = document.createElement("canvas");
    half.width = Math.max(1, Math.round(detectSource.width / 2));
    half.height = Math.max(1, Math.round(detectSource.height / 2));
    const halfCtx = half.getContext("2d");
    if (!halfCtx) break;
    halfCtx.imageSmoothingEnabled = true;
    halfCtx.imageSmoothingQuality = "high";
    halfCtx.drawImage(detectSource, 0, 0, half.width, half.height);
    detectSource = half;
  }
  const detectScale = Math.min(
    1,
    1200 / Math.max(detectSource.width, detectSource.height),
  );
  const detectCanvas = document.createElement("canvas");
  detectCanvas.width = Math.max(
    1,
    Math.round(detectSource.width * detectScale),
  );
  detectCanvas.height = Math.max(
    1,
    Math.round(detectSource.height * detectScale),
  );
  const detectCtx = detectCanvas.getContext("2d");
  if (!detectCtx) return null;
  detectCtx.imageSmoothingEnabled = true;
  detectCtx.imageSmoothingQuality = "high";
  detectCtx.drawImage(
    detectSource,
    0,
    0,
    detectCanvas.width,
    detectCanvas.height,
  );
  const image = detectCtx.getImageData(
    0,
    0,
    detectCanvas.width,
    detectCanvas.height,
  );
  return detectDocumentCorners(image);
}

export function autoScanCrop(source: HTMLCanvasElement): {
  canvas: HTMLCanvasElement;
  status: AutoCropStatus;
  /** Detected ticket corners (TL, TR, BR, BL, normalised 0..1) so the
   * interactive crop can start from them; the full frame when none found. */
  corners: Point[];
} {
  const corners = detectCornersOnCanvas(source);
  if (corners) {
    // Already a scan filling the frame: warping a near-full-frame quad
    // only risks tilting straight text, so keep the image as it is and
    // let the fine deskew handle any residual inclination.
    const frameCorners = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    const fillsFrame = corners.every((p, i) => {
      const frame = frameCorners[i] as Point;
      return Math.abs(p.x - frame.x) < 0.04 && Math.abs(p.y - frame.y) < 0.04;
    });
    if (fillsFrame) {
      return { canvas: deskewCanvas(source), status: "completo", corners };
    }
    const warped = warpPerspective(source, corners);
    if (warped) {
      const areaFraction = quadArea(corners);
      return {
        canvas: deskewCanvas(warped, 3),
        status: areaFraction < 0.97 ? "recortado" : "completo",
        corners,
      };
    }
  }
  const crop = autoCrop(source);
  if (crop && crop.top + crop.bottom + crop.left + crop.right > 2) {
    const sx = (source.width * crop.left) / 100;
    const sy = (source.height * crop.top) / 100;
    const sw = source.width * (1 - (crop.left + crop.right) / 100);
    const sh = source.height * (1 - (crop.top + crop.bottom) / 100);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(sw));
    canvas.height = Math.max(1, Math.round(sh));
    canvas
      .getContext("2d")
      ?.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    return {
      canvas: deskewCanvas(canvas),
      status: "recortado",
      corners: [
        { x: crop.left / 100, y: crop.top / 100 },
        { x: 1 - crop.right / 100, y: crop.top / 100 },
        { x: 1 - crop.right / 100, y: 1 - crop.bottom / 100 },
        { x: crop.left / 100, y: 1 - crop.bottom / 100 },
      ],
    };
  }
  // No quadrilateral found (e.g. ticket on a white table, paper mask merges
  // with the background): still straighten by the text inclination and trim
  // white borders instead of handing back the tilted photo.
  return { canvas: deskewCanvas(source), status: "sin-recorte", corners: FRAME_CORNERS };
}

/**
 * Grow a detected quad outward, edge by edge, by `fraction` of its short
 * side (a standard ticket is ~8 cm wide, so 0.11 of the short side is
 * roughly 1 cm of margin around the paper). Works in aspect-corrected
 * coordinates so the margin is the same physical distance on every side,
 * intersects the shifted edges for the new corners, and clamps to the
 * photo. Returns null when the result would not be a usable frame.
 */
function expandQuadWithMargin(
  corners: Point[],
  aspect: number,
  fraction: number,
): Point[] | null {
  if (corners.length !== 4) return null;
  const pts = corners.map((p) => ({ x: p.x * aspect, y: p.y }));
  const edges = pts.map((a, i) => {
    const b = pts[(i + 1) % 4] as Point;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    // Corners run TL→TR→BR→BL (clockwise, y down), so (dy, -dx) is the
    // outward normal of every edge.
    return { a, dx, dy, len, nx: len ? dy / len : 0, ny: len ? -dx / len : 0 };
  });
  const shortSide = Math.min(...edges.map((e) => e.len));
  if (!(shortSide > 0)) return null;
  const dist = shortSide * fraction;
  const shifted = edges.map((e) => ({
    x: e.a.x + e.nx * dist,
    y: e.a.y + e.ny * dist,
    dx: e.dx,
    dy: e.dy,
  }));
  const expanded: Point[] = [];
  for (let i = 0; i < 4; i++) {
    const prev = shifted[(i + 3) % 4] as (typeof shifted)[number];
    const next = shifted[i] as (typeof shifted)[number];
    const denom = prev.dx * next.dy - prev.dy * next.dx;
    if (Math.abs(denom) < 1e-9) return null;
    const t =
      ((next.x - prev.x) * next.dy - (next.y - prev.y) * next.dx) / denom;
    expanded.push({
      x: clamp01((prev.x + prev.dx * t) / aspect),
      y: clamp01(prev.y + prev.dy * t),
    });
  }
  return isValidQuad(expanded, aspect) ? expanded : null;
}

/**
 * «Detección automática» inside the interactive crop: run the same
 * detection as the automatic step on the full photo again — wherever
 * the user has dragged the points meanwhile — and hand back corners to
 * place on the ticket with a hair of margin around it, so no data at
 * the paper's edge is cut and no background shows. Falls back to the content bounding
 * box when no quadrilateral is found; null when neither works, so the
 * editor keeps the current frame and warns instead of guessing.
 */
export function detectTicketCorners(source: HTMLCanvasElement): Point[] | null {
  const aspect = source.width / Math.max(1, source.height);
  let corners = detectCornersOnCanvas(source);
  if (!corners) {
    const crop = autoCrop(source);
    if (crop && crop.top + crop.bottom + crop.left + crop.right > 2) {
      corners = [
        { x: crop.left / 100, y: crop.top / 100 },
        { x: 1 - crop.right / 100, y: crop.top / 100 },
        { x: 1 - crop.right / 100, y: 1 - crop.bottom / 100 },
        { x: crop.left / 100, y: 1 - crop.bottom / 100 },
      ];
    }
  }
  if (!corners) return null;
  // Barely outside the paper: the final cut then follows its real edge.
  for (const fraction of [0.012, 0]) {
    const expanded = expandQuadWithMargin(corners, aspect, fraction);
    if (expanded) return expanded;
  }
  return null;
}

/**
 * Apply the corners the user dragged in the interactive crop: same perspective
 * warp + fine deskew as the automatic path, so the result is straight and
 * ready for the «Mejorar» enhancement and a fresh data read.
 */
export function applyManualCrop(
  source: HTMLCanvasElement,
  corners: Point[],
): HTMLCanvasElement | null {
  const warped = warpPerspective(source, corners);
  if (!warped) return null;
  return deskewCanvas(warped, 3);
}

/** Clamp a normalised coordinate inside the photo, with a hair of margin. */
export function clamp01(v: number): number {
  return Math.min(0.995, Math.max(0.005, v));
}

/** A crop frame must stay convex, sizable and with no degenerate side. */
export function isValidQuad(corners: Point[], aspect: number): boolean {
  if (corners.length !== 4) return false;
  let sign = 0;
  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const a = corners[i] as Point;
    const b = corners[(i + 1) % 4] as Point;
    const c = corners[(i + 2) % 4] as Point;
    const cross =
      (b.x - a.x) * aspect * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) * aspect;
    if (Math.abs(cross) < 1e-5) return false;
    const s = Math.sign(cross);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
    const edgeLen = Math.hypot((b.x - a.x) * aspect, b.y - a.y);
    if (edgeLen < 0.05) return false;
    area2 += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area2) / 2 > 0.02;
}

/**
 * Move one interactive-crop handle by a normalised delta: a corner follows
 * the finger; a side only moves perpendicular to itself (CamScanner-style).
 * Returns null when the result would be a concave/degenerate frame, so the
 * editor simply keeps the last good position.
 */
export function moveCropHandle(
  from: Point[],
  kind: "corner" | "edge",
  index: number,
  delta: Point,
  aspect: number,
): Point[] | null {
  const next = from.map((p) => ({ ...p }));
  if (kind === "corner") {
    const target = next[index];
    if (!target) return null;
    target.x = clamp01(target.x + delta.x);
    target.y = clamp01(target.y + delta.y);
  } else {
    const a = next[index];
    const b = next[(index + 1) % 4];
    if (!a || !b) return null;
    const ex = (b.x - a.x) * aspect;
    const ey = b.y - a.y;
    const len = Math.hypot(ex, ey) || 1;
    const nx = -ey / len;
    const ny = ex / len;
    const proj = delta.x * aspect * nx + delta.y * ny;
    const mx = (nx * proj) / aspect;
    const my = ny * proj;
    a.x = clamp01(a.x + mx);
    a.y = clamp01(a.y + my);
    b.x = clamp01(b.x + mx);
    b.y = clamp01(b.y + my);
  }
  return isValidQuad(next, aspect) ? next : null;
}
