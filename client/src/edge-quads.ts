// Busca el ticket por sus cuatro bordes rectos, no por su brillo.
//
// Todo se mide en luminancia logarítmica y comparando cada lado de un borde
// con el otro, así que una sombra, una mesa clara o una bombilla cálida no
// cambian la respuesta: el papel sigue siendo un poco más claro que lo que
// tiene justo al lado, o deja una sombra fina junto al borde.
import type { PixelData, Point } from "./scan";

/** Lado largo de la imagen de trabajo. */
const WORK_SIZE = 560;
const ANGLES = 180;

interface Plane {
  width: number;
  height: number;
  /** log-luminancia, con la impresión borrada (`clean`) y sin borrar. */
  raw: Float32Array;
  clean: Float32Array;
  /** Dos canales de color independientes de la iluminación. */
  c1: Float32Array;
  c2: Float32Array;
  /** 1 donde hay trazo oscuro y fino: letras, QR, barras. */
  ink: Uint8Array;
  /** Tono de lo más claro de la foto, la mejor pista de cómo se ve el papel. */
  white: { light: number; c1: number; c2: number };
}

/** x·cos + y·sin = rho; `frame` marca los bordes de la propia foto. */
interface EdgeLine {
  cos: number;
  sin: number;
  rho: number;
  angle: number;
  votes: number;
  frame: boolean;
}

export interface EdgeQuad {
  /** TL, TR, BR, BL normalizadas 0..1. */
  corners: Point[];
  score: number;
  /** Fracción de borde visible en el lado peor. */
  weakest: number;
}

function slidingExtreme(
  src: Float32Array,
  width: number,
  height: number,
  radius: number,
  sign: 1 | -1,
): Float32Array {
  const pass = (
    input: Float32Array,
    count: number,
    length: number,
    lineStep: number,
    step: number,
  ): Float32Array => {
    const out = new Float32Array(input.length);
    const queue = new Int32Array(length);
    for (let line = 0; line < count; line++) {
      const base = line * lineStep;
      let head = 0;
      let tail = 0;
      for (let i = 0; i < length + radius; i++) {
        if (i < length) {
          const v = sign * (input[base + i * step] ?? 0);
          while (
            tail > head &&
            sign * (input[base + (queue[tail - 1] ?? 0) * step] ?? 0) <= v
          ) {
            tail--;
          }
          queue[tail++] = i;
        }
        const at = i - radius;
        if (at < 0) continue;
        while ((queue[head] ?? 0) < at - radius) head++;
        out[base + at * step] = input[base + (queue[head] ?? 0) * step] ?? 0;
      }
    }
    return out;
  };
  return pass(pass(src, height, width, width, 1), width, height, 1, width);
}

function blur3(src: Float32Array, width: number, height: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const a = src[x > 0 ? i - 1 : i] ?? 0;
      const b = src[x < width - 1 ? i + 1 : i] ?? 0;
      tmp[i] = (a + 2 * (src[i] ?? 0) + b) / 4;
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const a = tmp[y > 0 ? i - width : i] ?? 0;
      const b = tmp[y < height - 1 ? i + width : i] ?? 0;
      out[i] = (a + 2 * (tmp[i] ?? 0) + b) / 4;
    }
  }
  return out;
}

function makePlane(image: PixelData, size: number): Plane {
  const scale = Math.min(1, size / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const lum = new Float32Array(width * height);
  const c1 = new Float32Array(width * height);
  const c2 = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor((y * image.height) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * image.height) / height));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor((x * image.width) / width);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * image.width) / width));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const o = (yy * image.width + xx) * 4;
          r += image.data[o] ?? 0;
          g += image.data[o + 1] ?? 0;
          b += image.data[o + 2] ?? 0;
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      r = r / n + 12;
      g = g / n + 12;
      b = b / n + 12;
      const i = y * width + x;
      lum[i] = Math.log(0.299 * r + 0.587 * g + 0.114 * b);
      c1[i] = Math.log(r / g);
      c2[i] = Math.log(b / g);
    }
  }
  const raw = blur3(lum, width, height);
  // Cierre: tapa lo oscuro más fino que un trazo de letra.
  const radius = Math.max(2, Math.round(Math.max(width, height) / 130));
  const clean = slidingExtreme(
    slidingExtreme(raw, width, height, radius, 1),
    width,
    height,
    radius,
    -1,
  );
  const ink = new Uint8Array(width * height);
  for (let i = 0; i < ink.length; i++) {
    if ((clean[i] ?? 0) - (lum[i] ?? 0) > 0.22) ink[i] = 1;
  }
  const levels = Float32Array.from(clean).sort();
  const light = levels[Math.floor(levels.length * 0.93)] ?? 0;
  const w1: number[] = [];
  const w2: number[] = [];
  for (let i = 0; i < clean.length; i += 3) {
    if ((clean[i] ?? 0) < light) continue;
    w1.push(c1[i] ?? 0);
    w2.push(c2[i] ?? 0);
  }
  const middle = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1] ?? 0;
  return {
    width,
    height,
    raw,
    white: { light, c1: middle(w1), c2: middle(w2) },
    clean: blur3(clean, width, height),
    c1: blur3(blur3(c1, width, height), width, height),
    c2: blur3(blur3(c2, width, height), width, height),
    ink,
  };
}

/** Hough ponderado: cada píxel vota solo cerca de la dirección de su borde. */
function findLines(plane: Plane): EdgeLine[] {
  const { width, height } = plane;
  const diag = Math.ceil(Math.hypot(width, height));
  const rhoCount = diag * 2 + 1;
  const cos = Float32Array.from({ length: ANGLES }, (_, i) => Math.cos((i * Math.PI) / ANGLES));
  const sin = Float32Array.from({ length: ANGLES }, (_, i) => Math.sin((i * Math.PI) / ANGLES));
  const lines: EdgeLine[] = [];

  const collect = (channels: { map: Float32Array; gain: number }[], limit: number): void => {
    const acc = new Float32Array(ANGLES * rhoCount);
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const i = y * width + x;
        let gx = 0;
        let gy = 0;
        let mag = 0;
        for (const { map, gain } of channels) {
          const dx = ((map[i + 1] ?? 0) - (map[i - 1] ?? 0)) * gain;
          const dy = ((map[i + width] ?? 0) - (map[i - width] ?? 0)) * gain;
          const m = Math.hypot(dx, dy);
          if (m > mag) {
            mag = m;
            gx = dx;
            gy = dy;
          }
        }
        if (mag < 0.018) continue;
        // El voto se satura: un borde tenue pero largo vale tanto como uno
        // muy marcado.
        const vote = Math.min(1, mag / 0.07);
        const theta = Math.round((Math.atan2(gy, gx) * ANGLES) / Math.PI);
        for (let d = -5; d <= 5; d++) {
          const t = (((theta + d) % ANGLES) + ANGLES) % ANGLES;
          const rho = Math.round(x * (cos[t] ?? 0) + y * (sin[t] ?? 0)) + diag;
          const at = t * rhoCount + rho;
          acc[at] = (acc[at] ?? 0) + vote;
        }
      }
    }
    // Suma de tres rho vecinos: un papel algo curvo no cae en uno solo.
    const smooth = new Float32Array(acc.length);
    for (let i = 1; i < acc.length - 1; i++) {
      smooth[i] = (acc[i - 1] ?? 0) + (acc[i] ?? 0) + (acc[i + 1] ?? 0);
    }
    const minVotes = Math.min(width, height) * 0.13;
    const order: number[] = [];
    for (let i = 0; i < smooth.length; i++) {
      const v = smooth[i] ?? 0;
      if (v < minVotes) continue;
      if (v >= (smooth[i - 1] ?? 0) && v >= (smooth[i + 1] ?? 0)) order.push(i);
    }
    order.sort((a, b) => (smooth[b] ?? 0) - (smooth[a] ?? 0));
    let taken = 0;
    for (const i of order) {
      if (taken >= limit) break;
      const t = Math.floor(i / rhoCount);
      const line: EdgeLine = {
        cos: cos[t] ?? 0,
        sin: sin[t] ?? 0,
        rho: (i % rhoCount) - diag,
        angle: (t * Math.PI) / ANGLES,
        votes: smooth[i] ?? 0,
        frame: false,
      };
      if (lines.some((other) => sameLine(line, other, width, height))) continue;
      lines.push(line);
      taken++;
    }
  };

  collect([{ map: plane.clean, gain: 1 }], 30);
  collect([{ map: plane.raw, gain: 1 }], 14);
  collect([{ map: plane.c1, gain: 1.5 }, { map: plane.c2, gain: 1.5 }], 10);
  // El ticket puede salirse de la foto: sus bordes también cuentan.
  for (const [angle, rho] of [
    [0, 1],
    [0, width - 2],
    [Math.PI / 2, 1],
    [Math.PI / 2, height - 2],
  ] as const) {
    lines.push({ cos: Math.cos(angle), sin: Math.sin(angle), rho, angle, votes: 0, frame: true });
  }
  return lines;
}

function sameLine(a: EdgeLine, b: EdgeLine, width: number, height: number): boolean {
  let diff = Math.abs(a.angle - b.angle);
  diff = Math.min(diff, Math.PI - diff);
  if (diff > 0.06) return false;
  // Distancia medida en el centro de la foto, no en el origen.
  const cx = width / 2;
  const cy = height / 2;
  const da = cx * a.cos + cy * a.sin - a.rho;
  const db = cx * b.cos + cy * b.sin - b.rho;
  const flip = a.cos * b.cos + a.sin * b.sin < 0 ? -1 : 1;
  return Math.abs(da - flip * db) < 4;
}

function intersect(a: EdgeLine, b: EdgeLine): Point | null {
  const det = a.cos * b.sin - a.sin * b.cos;
  if (Math.abs(det) < 0.25) return null;
  return {
    x: (a.rho * b.sin - b.rho * a.sin) / det,
    y: (a.cos * b.rho - b.cos * a.rho) / det,
  };
}

function sampleAt(map: Float32Array, width: number, height: number, x: number, y: number): number {
  const xi = Math.min(width - 1, Math.max(0, Math.round(x)));
  const yi = Math.min(height - 1, Math.max(0, Math.round(y)));
  return map[yi * width + xi] ?? 0;
}

/**
 * Cuánto se nota el borde en un punto: papel más claro dentro que fuera,
 * o un cambio de color. Un borde al revés (papel más oscuro que la mesa)
 * también existe, pero convence menos.
 */
function edgeStrength(plane: Plane, x: number, y: number, nx: number, ny: number): number {
  const { width, height, raw, clean, c1, c2, ink } = plane;
  let best = 0;
  for (let off = -2; off <= 2; off++) {
    const ix = x + nx * (off - 2);
    const iy = y + ny * (off - 2);
    const ox = x + nx * (off + 2);
    const oy = y + ny * (off + 2);
    const inside = sampleAt(clean, width, height, ix, iy);
    const step = inside - sampleAt(clean, width, height, ox, oy);
    // Una sombra fina cuenta como borde; un trazo de letra, no.
    const thin =
      (ink[Math.min(height - 1, Math.max(0, Math.round(oy))) * width +
        Math.min(width - 1, Math.max(0, Math.round(ox)))] ?? 0) === 1
        ? 0
        : inside - sampleAt(raw, width, height, ox, oy);
    const chroma =
      Math.abs(sampleAt(c1, width, height, ix, iy) - sampleAt(c1, width, height, ox, oy)) +
      Math.abs(sampleAt(c2, width, height, ix, iy) - sampleAt(c2, width, height, ox, oy));
    const v = Math.max(step, thin * 0.8, -step * 0.45, chroma * 0.7);
    if (v > best) best = v;
  }
  return Math.min(1, Math.max(0, (best - 0.025) / 0.065));
}

interface SideCheck {
  support: number;
  /** Cuánto sigue el borde más allá del final / antes del principio. */
  before: number;
  after: number;
}

function checkSide(plane: Plane, p: Point, q: Point): SideCheck {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const length = Math.hypot(dx, dy) || 1;
  // Recorrido TL→TR→BR→BL: (dy, -dx) apunta hacia fuera.
  const nx = dy / length;
  const ny = -dx / length;
  const samples = Math.max(16, Math.min(60, Math.round(length / 6)));
  let sum = 0;
  for (let i = 0; i < samples; i++) {
    const t = 0.02 + (0.96 * (i + 0.5)) / samples;
    sum += edgeStrength(plane, p.x + dx * t, p.y + dy * t, nx, ny);
  }
  const beyond = (from: Point, direction: 1 | -1): number => {
    let total = 0;
    let count = 0;
    for (let i = 0; i < 8; i++) {
      const d = (7 + i * 4) * direction;
      const x = from.x + (dx / length) * d;
      const y = from.y + (dy / length) * d;
      if (x < 3 || y < 3 || x > plane.width - 4 || y > plane.height - 4) break;
      total += edgeStrength(plane, x, y, nx, ny);
      count++;
    }
    return count < 3 ? 0 : total / count;
  };
  return { support: sum / samples, before: beyond(p, -1), after: beyond(q, 1) };
}

/** Papel liso con algo de letra dentro: ni teclas, ni vetas, ni vacío. */
function interior(plane: Plane, c: Point[]): { ink: number; rough: number; tinted: number; foreign: number } {
  const { width, height, clean, ink } = plane;
  const [a, b, d, e] = c as [Point, Point, Point, Point];
  const steps = 26;
  let inkCount = 0;
  let rough = 0;
  const lights: number[] = [];
  const tones1: number[] = [];
  const tones2: number[] = [];
  const at = (u: number, v: number): Point => ({
    x: (a.x * (1 - u) + b.x * u) * (1 - v) + (e.x * (1 - u) + d.x * u) * v,
    y: (a.y * (1 - u) + b.y * u) * (1 - v) + (e.y * (1 - u) + d.y * u) * v,
  });
  for (let j = 0; j < steps; j++) {
    for (let i = 0; i < steps; i++) {
      const p = at(0.05 + (0.9 * i) / (steps - 1), 0.04 + (0.92 * j) / (steps - 1));
      const x = Math.min(width - 4, Math.max(3, Math.round(p.x)));
      const y = Math.min(height - 4, Math.max(3, Math.round(p.y)));
      const k = y * width + x;
      inkCount += (ink[k] ?? 0) + (ink[k + 1] ?? 0) + (ink[k + width] ?? 0) + (ink[k + width + 1] ?? 0);
      const g = Math.hypot(
        (clean[k + 3] ?? 0) - (clean[k - 3] ?? 0),
        (clean[k + 3 * width] ?? 0) - (clean[k - 3 * width] ?? 0),
      );
      if (g > 0.09) rough++;
      lights.push(clean[k] ?? 0);
      tones1.push(plane.c1[k] ?? 0);
      tones2.push(plane.c2[k] ?? 0);
    }
  }
  const n = steps * steps;
  // El papel tiene un solo color; si parte del interior es de otro, se ha
  // colado la tela o la mesa.
  const middle = (values: number[]) => [...values].sort((p, q) => p - q)[n >> 1] ?? 0;
  const m1 = middle(tones1);
  const m2 = middle(tones2);
  const { white } = plane;
  const foreign =
    Math.min(0.5, Math.max(0, white.light - middle(lights) - 0.12)) +
    Math.min(0.5, Math.max(0, Math.abs(m1 - white.c1) + Math.abs(m2 - white.c2) - 0.08)) * 2;
  let tinted = 0;
  for (let i = 0; i < n; i++) {
    if (Math.abs((tones1[i] ?? 0) - m1) + Math.abs((tones2[i] ?? 0) - m2) > 0.14) tinted++;
  }
  return { ink: inkCount / (n * 4), rough: rough / n, tinted: tinted / n, foreign };
}

/** Cuánto borde hay por ahí fuera sin buscarlo: teclas, cuadros, vetas. */
function outsideTexture(plane: Plane, corners: Point[]): number {
  let sum = 0;
  let count = 0;
  corners.forEach((p, i) => {
    const q = corners[(i + 1) % 4] as Point;
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const length = Math.hypot(dx, dy) || 1;
    const nx = dy / length;
    const ny = -dx / length;
    for (let k = 0; k < 14; k++) {
      const t = (k + 0.5) / 14;
      const d = 9 + (k % 4) * 5;
      const x = p.x + dx * t + nx * d;
      const y = p.y + dy * t + ny * d;
      if (x < 4 || y < 4 || x > plane.width - 5 || y > plane.height - 5) continue;
      sum += edgeStrength(plane, x, y, -ny, nx);
      count++;
    }
  });
  return count < 8 ? 0 : sum / count;
}

/**
 * 1 si al otro lado del borde `side` sigue el mismo papel (mismo tono a
 * ambos lados); 0 si empieza otra superficie. Una raya impresa o un doblez
 * parecen un borde, pero el papel continúa detrás.
 */
function samePaperBeyond(plane: Plane, corners: Point[], side: number): number {
  const p = corners[side] as Point;
  const q = corners[(side + 1) % 4] as Point;
  const length = Math.hypot(q.x - p.x, q.y - p.y) || 1;
  const nx = (q.y - p.y) / length;
  const ny = -(q.x - p.x) / length;
  const diffs: number[] = [];
  for (let k = 0; k < 15; k++) {
    const t = 0.08 + (0.84 * k) / 14;
    const x = p.x + (q.x - p.x) * t;
    const y = p.y + (q.y - p.y) * t;
    for (const d of [8, 14]) {
      const ox = x + nx * d;
      const oy = y + ny * d;
      if (ox < 2 || oy < 2 || ox > plane.width - 3 || oy > plane.height - 3) continue;
      const delta = (map: Float32Array) =>
        Math.abs(
          sampleAt(map, plane.width, plane.height, ox, oy) -
            sampleAt(map, plane.width, plane.height, x - nx * 8, y - ny * 8),
        );
      diffs.push(delta(plane.clean) + delta(plane.c1) + delta(plane.c2));
    }
  }
  if (diffs.length < 12) return 0;
  diffs.sort((a, b) => a - b);
  const typical = diffs[Math.floor(diffs.length * 0.6)] ?? 1;
  return Math.max(0, 1 - Math.max(0, typical - 0.03) / 0.05);
}

/** Densidad de letra justo detrás de un lado, en la prolongación del papel. */
function inkBeyond(plane: Plane, corners: Point[], side: number): number {
  const p = corners[side] as Point;
  const q = corners[(side + 1) % 4] as Point;
  const length = Math.hypot(q.x - p.x, q.y - p.y) || 1;
  const nx = (q.y - p.y) / length;
  const ny = -(q.x - p.x) / length;
  const across = Math.max(12, Math.min(60, Math.round(length / 4)));
  let hits = 0;
  let count = 0;
  for (let k = 0; k < across; k++) {
    const t = 0.05 + (0.9 * k) / (across - 1);
    for (let d = 5; d <= 47; d += 6) {
      const x = Math.round(p.x + (q.x - p.x) * t + nx * d);
      const y = Math.round(p.y + (q.y - p.y) * t + ny * d);
      if (x < 1 || y < 1 || x >= plane.width - 1 || y >= plane.height - 1) continue;
      count++;
      hits += plane.ink[y * plane.width + x] ?? 0;
    }
  }
  return count < 30 ? 0 : hits / count;
}

/** Letra atravesada por el borde: señal de que el corte pasa por el texto. */
function inkOnEdges(plane: Plane, corners: Point[]): number {
  let hits = 0;
  let count = 0;
  corners.forEach((p, i) => {
    const q = corners[(i + 1) % 4] as Point;
    const length = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    const nx = (q.y - p.y) / length;
    const ny = -(q.x - p.x) / length;
    for (let k = 0; k < 40; k++) {
      const t = 0.04 + (0.92 * k) / 39;
      const x = Math.round(p.x + (q.x - p.x) * t - nx * 2);
      const y = Math.round(p.y + (q.y - p.y) * t - ny * 2);
      if (x < 1 || y < 1 || x >= plane.width - 1 || y >= plane.height - 1) continue;
      count++;
      hits += plane.ink[y * plane.width + x] ?? 0;
    }
  });
  return count === 0 ? 0 : hits / count;
}

function area(c: Point[]): number {
  let sum = 0;
  c.forEach((p, i) => {
    const q = c[(i + 1) % 4] as Point;
    sum += p.x * q.y - q.x * p.y;
  });
  return sum / 2;
}

/** Ordena TL, TR, BR, BL (sentido horario con y hacia abajo). */
function orderCorners(points: Point[]): Point[] {
  const cx = points.reduce((s, p) => s + p.x, 0) / 4;
  const cy = points.reduce((s, p) => s + p.y, 0) / 4;
  const sorted = [...points].sort(
    (p, q) => Math.atan2(p.y - cy, p.x - cx) - Math.atan2(q.y - cy, q.x - cx),
  );
  let first = 0;
  sorted.forEach((p, i) => {
    const best = sorted[first] as Point;
    if (p.x + p.y < best.x + best.y) first = i;
  });
  return sorted.map((_, i) => sorted[(first + i) % 4] as Point);
}

function scoreQuad(plane: Plane, corners: Point[], frameSides: number): { score: number; weakest: number } {
  const sides = corners.map((p, i) => checkSide(plane, p, corners[(i + 1) % 4] as Point));
  const margin = 5;
  const supports = sides.map((side, i) => {
    const p = corners[i] as Point;
    const q = corners[(i + 1) % 4] as Point;
    const onFrame =
      (p.x < margin && q.x < margin) ||
      (p.y < margin && q.y < margin) ||
      (p.x > plane.width - margin && q.x > plane.width - margin) ||
      (p.y > plane.height - margin && q.y > plane.height - margin);
    return onFrame ? 0.5 : side.support;
  });
  const mean = supports.reduce((s, v) => s + v, 0) / 4;
  const weakest = Math.min(...supports);
  // Si los dos bordes vecinos siguen más allá de un lado, ese lado corta el
  // ticket por la mitad (una sombra, un doblez, una línea impresa).
  const texture = outsideTexture(plane, corners);
  let truncated = 0;
  for (let i = 0; i < 4; i++) {
    const prev = sides[(i + 3) % 4] as SideCheck;
    const next = sides[(i + 1) % 4] as SideCheck;
    const goesOn = Math.min(prev.after, next.before);
    const same = samePaperBeyond(plane, corners, i);
    truncated += Math.max(goesOn - texture, goesOn * same * 1.6, 0);
    truncated += Math.min(1, inkBeyond(plane, corners, i) / 0.06) * same * 1.3;
  }
  const inner = interior(plane, corners);
  const areaFraction = area(corners) / (plane.width * plane.height);
  const score =
    mean * 1.6 +
    weakest * 1.4 -
    truncated * 0.8 -
    Math.max(0, inner.rough - 0.07) * 7 -
    Math.max(0, inner.tinted - 0.03) * 6 -
    inner.foreign * 1.2 -
    inkOnEdges(plane, corners) * 2 -
    Math.max(0, 0.03 - inner.ink) * 14 -
    Math.max(0, inner.ink - 0.42) * 2 +
    Math.min(0.5, areaFraction) * 0.5 -
    frameSides * 0.1;
  return { score, weakest };
}

/**
 * Tramo más largo en que las dos rectas encierran una franja lisa y más
 * clara que lo de fuera: así se distinguen los lados del papel de los
 * cientos de rectas de un teclado o una tela.
 */
function corridorRun(plane: Plane, a: EdgeLine, b: EdgeLine): number {
  const { width, height, clean } = plane;
  const flip = a.cos * b.cos + a.sin * b.sin < 0 ? -1 : 1;
  const mx = a.cos + flip * b.cos;
  const my = a.sin + flip * b.sin;
  const norm = Math.hypot(mx, my) || 1;
  const cos = mx / norm;
  const sin = my / norm;
  const diag = Math.hypot(width, height);
  let run = 0;
  let best = 0;
  let gap = 0;
  for (let at = -diag / 2; at < diag / 2; at += 7) {
    const cross = {
      cos: -sin,
      sin: cos,
      rho: (width / 2 - sin * at) * -sin + (height / 2 + cos * at) * cos,
    } as EdgeLine;
    const p = intersect(a, cross);
    const q = intersect(b, cross);
    let good = false;
    if (p && q && Math.min(p.x, q.x, p.y, q.y) >= -3 && Math.max(p.x, q.x) < width + 3 && Math.max(p.y, q.y) < height + 3) {
      const length = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      const dx = (q.x - p.x) / length;
      const dy = (q.y - p.y) / length;
      const left = edgeStrength(plane, p.x, p.y, -dx, -dy);
      const right = edgeStrength(plane, q.x, q.y, dx, dy);
      let rough = 0;
      let last = sampleAt(clean, width, height, p.x + dx * 6, p.y + dy * 6);
      for (let k = 1; k <= 8; k++) {
        const d = 6 + ((length - 12) * k) / 8;
        const v = sampleAt(clean, width, height, p.x + dx * d, p.y + dy * d);
        if (Math.abs(v - last) > 0.12) rough++;
        last = v;
      }
      good = left + right > 0.7 && rough <= 2;
    }
    if (good) {
      run += 1;
      gap = 0;
    } else if (++gap > 2) {
      run = 0;
    }
    best = Math.max(best, run);
  }
  return best;
}

/**
 * Con los dos lados largos ya localizados, recorre el pasillo entre ellos y
 * busca dónde empieza y dónde acaba el papel. Los lados cortos de un ticket
 * apenas suman votos en Hough, y así no se pierden.
 */
function findEnds(plane: Plane, a: EdgeLine, b: EdgeLine): [Point, Point][] {
  const { width, height, clean, raw } = plane;
  let angle = a.angle;
  if (Math.abs(a.angle - b.angle) > Math.PI / 2) angle += Math.PI;
  const mid = (angle + b.angle) / 2;
  const ux = -Math.sin(mid);
  const uy = Math.cos(mid);
  const found: { p: Point; q: Point; s: number; at: number; end: number }[] = [];
  const diag = Math.hypot(width, height);
  const cross = 14;
  for (const tilt of [-0.16, -0.08, 0, 0.08, 0.16]) {
    const cos = Math.cos(mid + Math.PI / 2 + tilt);
    const sin = Math.sin(mid + Math.PI / 2 + tilt);
    for (let at = -diag / 2; at < diag / 2; at += 2) {
      const x0 = width / 2 + ux * at;
      const y0 = height / 2 + uy * at;
      const line = { cos, sin, rho: x0 * cos + y0 * sin };
      const p = intersect(a, line as EdgeLine);
      const q = intersect(b, line as EdgeLine);
      if (!p || !q) continue;
      if (Math.min(p.x, q.x) < 0 || Math.min(p.y, q.y) < 0) continue;
      if (Math.max(p.x, q.x) > width || Math.max(p.y, q.y) > height) continue;
      let start = 0;
      let end = 0;
      for (let k = 0; k < cross; k++) {
        const t = (k + 0.5) / cross;
        const x = p.x + (q.x - p.x) * t;
        const y = p.y + (q.y - p.y) * t;
        const ahead = sampleAt(clean, width, height, x + ux * 3, y + uy * 3);
        const behind = sampleAt(clean, width, height, x - ux * 3, y - uy * 3);
        const thinA = sampleAt(raw, width, height, x + ux * 2, y + uy * 2);
        const thinB = sampleAt(raw, width, height, x - ux * 2, y - uy * 2);
        start += Math.min(0.1, Math.max(-0.05, ahead - behind, (ahead - thinB) * 0.7));
        end += Math.min(0.1, Math.max(-0.05, behind - ahead, (behind - thinA) * 0.7));
      }
      found.push({ p, q, s: start / cross, at, end: 0 });
      found.push({ p, q, s: end / cross, at, end: 1 });
    }
  }
  found.sort((m, n) => n.s - m.s);
  const ends: (typeof found)[] = [[], []];
  for (const f of found) {
    if (f.s < 0.02) break;
    const list = ends[f.end] as typeof found;
    if (list.length >= 5 || list.some((o) => Math.abs(o.at - f.at) < 9)) continue;
    list.push(f);
  }
  // Y los márgenes de la foto, por si el ticket se sale de ella.
  const quads: [Point, Point][] = [];
  for (const [cos, sin, rho] of [[1, 0, 1], [1, 0, width - 2], [0, 1, 1], [0, 1, height - 2]] as const) {
    if (Math.abs(ux * cos + uy * sin) < 0.8) continue;
    const p = intersect(a, { cos, sin, rho } as EdgeLine);
    const q = intersect(b, { cos, sin, rho } as EdgeLine);
    if (p && q && Math.min(p.x, q.x, p.y, q.y) > -2 && Math.max(p.x, q.x) < width + 2 && Math.max(p.y, q.y) < height + 2) {
      quads.push([p, q]);
    }
  }
  for (const list of ends) for (const f of list) quads.push([f.p, f.q]);
  return quads;
}

/** Los mejores cuadriláteros por sus bordes, del más al menos convincente. */
export function findEdgeQuads(image: PixelData, limit = 6): EdgeQuad[] {
  const plane = makePlane(image, WORK_SIZE);
  const { width, height } = plane;
  const lines = findLines(plane);
  const pairs: [EdgeLine, EdgeLine][] = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const a = lines[i] as EdgeLine;
      const b = lines[j] as EdgeLine;
      let diff = Math.abs(a.angle - b.angle);
      diff = Math.min(diff, Math.PI - diff);
      if (diff > 0.42) continue;
      const flip = a.cos * b.cos + a.sin * b.sin < 0 ? -1 : 1;
      const da = (width / 2) * a.cos + (height / 2) * a.sin - a.rho;
      const db = (width / 2) * b.cos + (height / 2) * b.sin - b.rho;
      if (Math.abs(da - flip * db) < Math.min(width, height) * 0.12) continue;
      pairs.push([a, b]);
    }
  }
  const drafts: { corners: Point[]; frameSides: number; quick: number }[] = [];
  const strongest = pairs
    .filter(([a, b]) => !a.frame && !b.frame)
    .map(([a, b]) => ({ a, b, run: corridorRun(plane, a, b) }))
    .filter((pair) => pair.run >= 6)
    .sort((p, q) => q.run - p.run)
    .slice(0, 45);
  for (const { a, b } of strongest) {
    const ends = findEnds(plane, a, b);
    for (let i = 0; i < ends.length; i++) {
      for (let j = i + 1; j < ends.length; j++) {
        const [p, q] = ends[i] as [Point, Point];
        const [r, s] = ends[j] as [Point, Point];
        if (Math.hypot(p.x - r.x, p.y - r.y) < Math.hypot(p.x - q.x, p.y - q.y) * 0.5) continue;
        const corners = orderCorners([p, q, s, r]);
        if (area(corners) < width * height * 0.05 || !plausibleAngles(corners)) continue;
        const quick = quickCheck(plane, corners, 0);
        if (quick > 0) drafts.push({ corners, frameSides: 0, quick });
      }
    }
  }
  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j++) {
      const [a, b] = pairs[i] as [EdgeLine, EdgeLine];
      const [c, d] = pairs[j] as [EdgeLine, EdgeLine];
      const points = [intersect(a, c), intersect(c, b), intersect(b, d), intersect(d, a)];
      if (points.some((p) => !p)) continue;
      const quad = points as Point[];
      if (quad.some((p) => p.x < -4 || p.y < -4 || p.x > width + 4 || p.y > height + 4)) continue;
      const corners = orderCorners(quad);
      const size = area(corners);
      if (size < width * height * 0.05) continue;
      if (!plausibleAngles(corners)) continue;
      const frameSides = [a, b, c, d].filter((l) => l.frame).length;
      if (frameSides > 2) continue;
      // Criba barata antes de medir con detalle.
      const quick = quickCheck(plane, corners, frameSides);
      if (quick > 0) drafts.push({ corners, frameSides, quick });
    }
  }
  drafts.sort((p, q) => q.quick - p.quick);
  const found = drafts.slice(0, 500).map(({ corners, frameSides }) => ({
    corners,
    ...scoreQuad(plane, corners, frameSides),
  }));
  found.sort((p, q) => q.score - p.score);
  const result: EdgeQuad[] = [];
  for (const quad of found) {
    if (result.length >= limit) break;
    const corners = quad.corners.map((p) => ({ x: p.x / width, y: p.y / height }));
    const repeated = result.some((other) =>
      other.corners.every((p, i) => {
        const q = corners[i] as Point;
        return Math.hypot(p.x - q.x, p.y - q.y) < 0.015;
      }),
    );
    if (!repeated) result.push({ corners, score: quad.score, weakest: quad.weakest });
  }
  return result;
}

function plausibleAngles(c: Point[]): boolean {
  for (let i = 0; i < 4; i++) {
    const p = c[(i + 3) % 4] as Point;
    const q = c[i] as Point;
    const r = c[(i + 1) % 4] as Point;
    const ux = p.x - q.x;
    const uy = p.y - q.y;
    const vx = r.x - q.x;
    const vy = r.y - q.y;
    const cosine = (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1);
    if (Math.abs(cosine) > 0.5) return false;
    if (ux * vy - uy * vx > 0) return false;
  }
  return true;
}

/** Suma rápida de borde visible; 0 si hay más lados flojos de la cuenta. */
function quickCheck(plane: Plane, corners: Point[], frameSides: number): number {
  let weak = 0;
  let total = 0;
  for (let i = 0; i < 4; i++) {
    const p = corners[i] as Point;
    const q = corners[(i + 1) % 4] as Point;
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const length = Math.hypot(dx, dy) || 1;
    let sum = 0;
    for (let k = 0; k < 7; k++) {
      const t = 0.08 + k * 0.14;
      sum += edgeStrength(plane, p.x + dx * t, p.y + dy * t, dy / length, -dx / length);
    }
    if (sum < 2 && ++weak > Math.max(1, frameSides)) return 0;
    total += sum;
  }
  return total + 1 + Math.sqrt(area(corners) / (plane.width * plane.height)) * 6;
}

/** Puntúa con la misma vara un recorte propuesto por otro método. */
export function scoreCorners(image: PixelData, corners: Point[]): number {
  const plane = makePlane(image, WORK_SIZE);
  return scoreQuad(
    plane,
    corners.map((p) => ({ x: p.x * plane.width, y: p.y * plane.height })),
    0,
  ).score;
}

/**
 * Ajuste fino: en cada lado busca dónde está de verdad el salto de papel a
 * fondo y traza la recta que más puntos siguen. Deja un pelo de margen
 * hacia fuera para no morder el papel si está algo curvado.
 */
export function refineCorners(image: PixelData, corners: Point[]): Point[] {
  const plane = makePlane(image, 1000);
  const { width, height, clean, raw } = plane;
  const c = corners.map((p) => ({ x: p.x * width, y: p.y * height }));
  const reach = Math.max(4, Math.round(Math.max(width, height) * 0.009));
  const lines = c.map((p, side) => {
    const q = c[(side + 1) % 4] as Point;
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const length = Math.hypot(dx, dy) || 1;
    const nx = dy / length;
    const ny = -dx / length;
    const hits: { t: number; d: number }[] = [];
    const samples = 90;
    for (let i = 0; i < samples; i++) {
      const t = 0.03 + (0.94 * i) / (samples - 1);
      const x = p.x + dx * t;
      const y = p.y + dy * t;
      let best = 0.035;
      let at = NaN;
      for (let off = -reach; off <= reach; off++) {
        const inside = sampleAt(clean, width, height, x + nx * (off - 2), y + ny * (off - 2));
        const outside = Math.min(
          sampleAt(clean, width, height, x + nx * (off + 2), y + ny * (off + 2)),
          sampleAt(raw, width, height, x + nx * (off + 2), y + ny * (off + 2)) + 0.02,
        );
        const step = inside - outside;
        if (step > best) {
          best = step;
          at = off;
        }
      }
      if (!Number.isNaN(at)) hits.push({ t, d: at });
    }
    // Recta d = m·t + n con más puntos a menos de 1,5 px (RANSAC exhaustivo).
    let bestCount = 0;
    let m = 0;
    let n = 0;
    for (let i = 0; i < hits.length; i += 2) {
      for (let j = i + 12; j < hits.length; j += 3) {
        const a = hits[i] as { t: number; d: number };
        const b = hits[j] as { t: number; d: number };
        const slope = (b.d - a.d) / (b.t - a.t);
        const base = a.d - slope * a.t;
        let count = 0;
        for (const h of hits) if (Math.abs(h.d - slope * h.t - base) < 1.5) count++;
        if (count > bestCount) {
          bestCount = count;
          m = slope;
          n = base;
        }
      }
    }
    if (bestCount < samples * 0.3) {
      m = 0;
      n = 0;
    }
    const extra = n + 1;
    const start = { x: p.x + nx * extra, y: p.y + ny * extra };
    const end = { x: q.x + nx * (extra + m), y: q.y + ny * (extra + m) };
    return { start, end };
  });
  const refined = c.map((corner, i) => {
    const a = lines[(i + 3) % 4] as { start: Point; end: Point };
    const b = lines[i] as { start: Point; end: Point };
    const ax = a.end.x - a.start.x;
    const ay = a.end.y - a.start.y;
    const bx = b.end.x - b.start.x;
    const by = b.end.y - b.start.y;
    const det = ax * by - ay * bx;
    if (Math.abs(det) < 1e-6) return corner;
    const t = ((b.start.x - a.start.x) * by - (b.start.y - a.start.y) * bx) / det;
    const point = { x: a.start.x + ax * t, y: a.start.y + ay * t };
    return Math.hypot(point.x - corner.x, point.y - corner.y) > reach * 3 ? corner : point;
  });
  return refined.map((p) => ({
    x: Math.min(1, Math.max(0, p.x / width)),
    y: Math.min(1, Math.max(0, p.y / height)),
  }));
}
