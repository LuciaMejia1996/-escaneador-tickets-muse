// Fotos sintéticas de tickets con las esquinas reales conocidas, para medir
// el recorte automático sin guardar fotos de nadie en el repositorio.
import type { PixelData, Point } from "../../client/src/scan";

export interface Scene {
  image: PixelData;
  corners: Point[]; // TL, TR, BR, BL normalizadas 0..1
}

export const BACKGROUNDS = [
  "mesa-oscura",
  "madera",
  "mesa-blanca",
  "mesa-gris",
  "marmol",
  "tela",
  "teclado",
  "papeles",
] as const;
export const LIGHTS = ["normal", "sombra", "calida", "degradado"] as const;
export type Background = (typeof BACKGROUNDS)[number];
export type Light = (typeof LIGHTS)[number];

type Rgb = [number, number, number];

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Ruido suave (interpolado) repetible, 0..1. */
function makeNoise(random: () => number): (x: number, y: number) => number {
  const n = 64;
  const grid = Float32Array.from({ length: n * n }, () => random());
  const at = (x: number, y: number) => grid[(y & 63) * n + (x & 63)] ?? 0;
  return (x, y) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const u = x - xi;
    const v = y - yi;
    const top = at(xi, yi) * (1 - u) + at(xi + 1, yi) * u;
    const low = at(xi, yi + 1) * (1 - u) + at(xi + 1, yi + 1) * u;
    return top * (1 - v) + low * v;
  };
}

const TEX_W = 360;

/** Ticket de TEX_W de ancho: letras de puntos, logotipo, QR y código de barras. */
function ticketTexture(random: () => number, height: number): Float32Array {
  const tex = new Float32Array(TEX_W * height).fill(1);
  const rect = (x: number, y: number, w: number, h: number, v: number) => {
    for (let j = Math.max(0, y); j < Math.min(height, y + h); j++) {
      for (let i = Math.max(0, x); i < Math.min(TEX_W, x + w); i++) {
        tex[j * TEX_W + i] = v;
      }
    }
  };
  const text = (x: number, y: number, chars: number, dot: number) => {
    for (let c = 0; c < chars; c++) {
      if (random() < 0.16) continue;
      for (let j = 0; j < 7; j++) {
        for (let i = 0; i < 5; i++) {
          if (random() < 0.45) rect(x + (c * 6 + i) * dot, y + j * dot, dot, dot, 0.2);
        }
      }
    }
  };
  text(80, 24, 11, 3);
  let y = 62;
  for (let i = 0; i < 4; i++, y += 20) text(70 + Math.floor(random() * 30), y, 17, 2);
  y += 12;
  const qrTop = height - 170;
  while (y < qrTop - 24) {
    text(24, y, 8 + Math.floor(random() * 10), 2);
    text(280, y, 5, 2);
    y += random() < 0.12 ? 34 : 20;
  }
  for (let j = 0; j < 25; j++) {
    for (let i = 0; i < 25; i++) if (random() < 0.5) rect(130 + i * 4, qrTop + j * 4, 4, 4, 0.12);
  }
  for (let x = 70; x < 290; x += 2 + Math.floor(random() * 5)) {
    rect(x, height - 56, 1 + Math.floor(random() * 3), 32, 0.15);
  }
  return tex;
}

function makeBackground(
  kind: Background,
  random: () => number,
  noise: (x: number, y: number) => number,
): (x: number, y: number) => Rgb {
  const shade = random();
  const angle = random() * Math.PI;
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  if (kind === "mesa-oscura") {
    return (x, y) => {
      const v = 45 + shade * 35 + noise(x / 9, y / 9) * 14;
      return [v, v * 0.95, v * 0.9];
    };
  }
  if (kind === "madera") {
    return (x, y) => {
      const u = x * ca + y * sa;
      const w = -x * sa + y * ca;
      const g = noise(u / 5, w / 160) * 0.6 + noise(u / 30, w / 300) * 0.4;
      const plank = Math.abs(((u / 210) % 1) + 0.0) < 0.012 ? 0.55 : 1;
      const k = (0.72 + g * 0.45) * plank * (0.85 + shade * 0.35);
      return [186 * k, 142 * k, 98 * k];
    };
  }
  if (kind === "mesa-blanca") {
    return (x, y) => {
      const v = 206 + shade * 14 + noise(x / 60, y / 60) * 8;
      return [v, v, v * 0.985];
    };
  }
  if (kind === "mesa-gris") {
    return (x, y) => {
      const v = 140 + shade * 45 + noise(x / 7, y / 7) * 10;
      return [v, v, v * 1.02];
    };
  }
  if (kind === "marmol") {
    return (x, y) => {
      const n = noise(x / 90 + noise(x / 25, y / 25) * 2, y / 90);
      const vein = Math.exp(-Math.abs(n - 0.5) * 38) * 75;
      const v = 205 + noise(x / 40, y / 40) * 18 - vein;
      return [v, v * 0.99, v * 0.97];
    };
  }
  if (kind === "tela") {
    const a: Rgb = [70 + shade * 120, 80, 150 - shade * 80];
    return (x, y) => {
      const u = x * ca + y * sa;
      const w = -x * sa + y * ca;
      const band = ((Math.floor(u / 55) + Math.floor(w / 55)) & 1) * 0.5 + 0.7;
      const weave = 0.9 + ((Math.floor(x / 2) + Math.floor(y / 2)) & 1) * 0.12;
      return [a[0] * band * weave, a[1] * band * weave, a[2] * band * weave];
    };
  }
  if (kind === "teclado") {
    return (x, y) => {
      const u = x * ca + y * sa + 5000;
      const w = -x * sa + y * ca + 5000;
      const key = u % 78 > 9 && w % 78 > 9;
      const v = key ? 38 + noise(x / 8, y / 8) * 8 : 178 + shade * 20;
      return [v, v, v * 1.01];
    };
  }
  // Otros papeles blancos debajo, con su propio borde y su texto.
  const sheets = Array.from({ length: 3 }, () => ({
    x: random() * 900,
    y: random() * 1200,
    a: random() * Math.PI,
    w: 230 + random() * 120,
    h: 300 + random() * 160,
    v: 212 + random() * 26,
  }));
  return (x, y) => {
    for (const s of sheets) {
      const dx = x - s.x;
      const dy = y - s.y;
      const u = dx * Math.cos(s.a) + dy * Math.sin(s.a);
      const w = -dx * Math.sin(s.a) + dy * Math.cos(s.a);
      if (Math.abs(u) < s.w && Math.abs(w) < s.h) {
        const line = Math.abs(w) % 26 < 7 && Math.abs(u) < s.w * 0.8;
        const v = line && noise(u / 4 + 9, Math.floor(w / 26) * 7) > 0.5 ? 95 : s.v;
        return [v, v, v];
      }
    }
    const v = 95 + noise(x / 20, y / 20) * 20;
    return [v * 1.1, v, v * 0.85];
  };
}

/** Homografía del cuadrado unidad a cuatro puntos, invertida punto a punto. */
function inverseQuad(q: Point[]): (x: number, y: number) => Point {
  const [p0, p1, p2, p3] = q as [Point, Point, Point, Point];
  const dx1 = p1.x - p2.x;
  const dx2 = p3.x - p2.x;
  const dx3 = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y;
  const dy2 = p3.y - p2.y;
  const dy3 = p0.y - p1.y + p2.y - p3.y;
  const den = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / den;
  const h = (dx1 * dy3 - dx3 * dy1) / den;
  const a = p1.x - p0.x + g * p1.x;
  const b = p3.x - p0.x + h * p3.x;
  const c = p0.x;
  const d = p1.y - p0.y + g * p1.y;
  const e = p3.y - p0.y + h * p3.y;
  const f = p0.y;
  return (x, y) => {
    const A = a - g * x;
    const B = b - h * x;
    const C = x - c;
    const D = d - g * y;
    const E = e - h * y;
    const F = y - f;
    const det = A * E - B * D;
    return { x: (C * E - B * F) / det, y: (A * F - C * D) / det };
  };
}

export function makeScene(
  background: Background,
  light: Light,
  seed: number,
  width = 675,
  height = 900,
): Scene {
  const random = rng(seed * 7919 + 13);
  const noise = makeNoise(random);
  const scale = width / 900;
  const bg = makeBackground(background, random, noise);

  // Un ticket estrecho o ancho, girado, desplazado y en perspectiva.
  const long = 0.55 + random() * 0.33;
  const ratio = 1.5 + random() * 1.6;
  const h = height * long;
  const w = Math.min(h / ratio, width * 0.72);
  const tilt = (random() - 0.5) * 0.7;
  const cx = width * (0.5 + (random() - 0.5) * 0.1);
  const cy = height * (0.5 + (random() - 0.5) * 0.06);
  const keystone = (random() - 0.5) * 0.24;
  const px = ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([sx, sy]) => {
    const kx = (sx * w * (1 + sy * keystone)) / 2 + (random() - 0.5) * w * 0.04;
    const ky = (sy * h) / 2 + (random() - 0.5) * w * 0.04;
    return {
      x: Math.min(width * 0.985, Math.max(width * 0.015, cx + kx * Math.cos(tilt) - ky * Math.sin(tilt))),
      y: Math.min(height * 0.985, Math.max(height * 0.015, cy + kx * Math.sin(tilt) + ky * Math.cos(tilt))),
    };
  });
  const texH = Math.round((TEX_W * h) / w);
  const tex = ticketTexture(random, texH);
  const toTicket = inverseQuad(px);
  const curl = random() * 0.012;
  const curlPhase = random() * 6;
  const paper = 232 + random() * 14;
  const dropX = 5 * scale;
  const dropY = 7 * scale;

  const shadowAngle = random() * Math.PI * 2;
  const sx = Math.cos(shadowAngle);
  const sy = Math.sin(shadowAngle);
  const illum = (x: number, y: number): Rgb => {
    const d = ((x - width / 2) * sx + (y - height / 2) * sy) / height;
    if (light === "sombra") {
      const k = 0.52 + 0.48 / (1 + Math.exp(-(d + noise(x / 200, y / 200) * 0.1) * 45));
      return [k, k, k * 1.02];
    }
    if (light === "calida") {
      const k = 0.68 - d * 0.18;
      return [k, k * 0.86, k * 0.64];
    }
    if (light === "degradado") {
      const k = 0.72 + d * 0.5;
      return [k, k, k];
    }
    return [0.97, 0.97, 0.96];
  };

  const inside = (x: number, y: number): Point | null => {
    const p = toTicket(x, y);
    const e = curl * Math.sin(p.y * 7 + curlPhase);
    p.x += e;
    return p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 ? p : null;
  };
  const colour = (x: number, y: number): Rgb => {
    const p = inside(x, y);
    if (p) {
      const tx = Math.min(TEX_W - 1, Math.floor(p.x * TEX_W));
      const ty = Math.min(texH - 1, Math.floor(p.y * texH));
      const crease = 1 - 0.05 * Math.max(0, Math.sin(p.y * 7 + curlPhase)) - noise(x / 45, y / 45) * 0.05;
      const v = paper * (tex[ty * TEX_W + tx] ?? 1) * crease;
      return [v, v * 0.995, v * 0.98];
    }
    const c = bg(x / scale, y / scale);
    // Sombra fina que el papel deja sobre la superficie.
    const k = inside(x - dropX, y - dropY) ? 0.8 : inside(x - dropX * 2, y - dropY * 2) ? 0.92 : 1;
    return [c[0] * k, c[1] * k, c[2] * k];
  };

  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = colour(x + 0.25, y + 0.25);
      const b = colour(x + 0.75, y + 0.75);
      const l = illum(x, y);
      const grain = (random() - 0.5) * 9;
      const o = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        data[o + c] = (((a[c] ?? 0) + (b[c] ?? 0)) / 2) * (l[c] ?? 1) + grain;
      }
      data[o + 3] = 255;
    }
  }
  return {
    image: { data, width, height },
    corners: px.map((p) => ({ x: p.x / width, y: p.y / height })),
  };
}

function polygonArea(p: Point[]): number {
  let sum = 0;
  p.forEach((a, i) => {
    const b = p[(i + 1) % p.length] as Point;
    sum += a.x * b.y - b.x * a.y;
  });
  return Math.abs(sum) / 2;
}

/** Área común a dos cuadriláteros convexos (Sutherland-Hodgman). */
function overlapArea(subject: Point[], clip: Point[]): number {
  let out = subject;
  for (let i = 0; i < clip.length && out.length > 0; i++) {
    const a = clip[i] as Point;
    const b = clip[(i + 1) % clip.length] as Point;
    const side = (p: Point) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    const next: Point[] = [];
    out.forEach((p, j) => {
      const q = out[(j + 1) % out.length] as Point;
      const sp = side(p);
      const sq = side(q);
      if (sp >= 0) next.push(p);
      if (sp >= 0 !== sq >= 0) {
        const t = sp / (sp - sq);
        next.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      }
    });
    out = next;
  }
  return out.length < 3 ? 0 : polygonArea(out);
}

/** `cut`: parte del ticket perdida. `extra`: fondo que se ha colado. */
export function compareCrop(found: Point[] | null, real: Point[]) {
  if (!found) return { iou: 0, cut: 1, extra: 0 };
  const common = overlapArea(found, real);
  const f = polygonArea(found);
  const r = polygonArea(real);
  return { iou: common / (f + r - common), cut: 1 - common / r, extra: 1 - common / f };
}
