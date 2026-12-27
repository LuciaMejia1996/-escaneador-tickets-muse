// Un ticket casi nunca está plano: sus bordes se curvan y un recorte de
// cuatro lados rectos deja tiras de mesa o se come papel. Aquí, con el ticket
// ya enderezado en un rectángulo, se sigue el borde real punto a punto; el
// recorte final estira cada fila y columna hasta él.
import type { PixelData } from "./scan";

/** Puntos por lado. */
const STATIONS = 80;

/**
 * Desplazamiento del borde real respecto al rectángulo, en fracción del
 * ancho (izquierda, derecha) o del alto (arriba, abajo). Positivo = hacia la
 * derecha o hacia abajo.
 */
export interface EdgeCurves {
  left: Float32Array;
  right: Float32Array;
  top: Float32Array;
  bottom: Float32Array;
}

/**
 * `image` es el ticket enderezado con un margen `pad` (en píxeles) por cada
 * lado. Devuelve las cuatro curvas.
 */
export function traceEdges(
  image: PixelData,
  padX: number,
  padY: number,
  /** Lados que coinciden con el final de la foto: ahí no hay borde que buscar. */
  skip: { [side in keyof EdgeCurves]?: boolean } = {},
): EdgeCurves {
  const { data, width, height } = image;
  const channels = [0, 1, 2].map((c) => {
    const map = new Float32Array(width * height);
    for (let i = 0; i < map.length; i++) map[i] = Math.log((data[i * 4 + c] ?? 0) + 12);
    return map;
  }) as [Float32Array, Float32Array, Float32Array];

  // Mediana de una tirita paralela al borde: ignora letras y granos.
  const strip = (map: Float32Array, x: number, y: number, vertical: boolean, half: number): number => {
    const values: number[] = [];
    for (let k = -half; k <= half; k++) {
      const xx = Math.min(width - 1, Math.max(0, vertical ? x : x + k));
      const yy = Math.min(height - 1, Math.max(0, vertical ? y + k : y));
      values.push(map[yy * width + xx] ?? 0);
    }
    values.sort((a, b) => a - b);
    // Dentro interesa el papel, no la tinta: percentil alto.
    return values[Math.floor(values.length * 0.65)] ?? 0;
  };

  const trace = (side: "left" | "right" | "top" | "bottom"): Float32Array => {
    if (skip[side]) return new Float32Array(STATIONS);
    const vertical = side === "left" || side === "right";
    const pad = vertical ? padX : padY;
    const size = vertical ? width : height;
    const length = vertical ? height - 2 * padY : width - 2 * padX;
    const origin = side === "left" || side === "top" ? pad : size - pad;
    const inward = side === "left" || side === "top" ? 1 : -1;
    const reach = Math.max(2, pad - 5);
    const offsets = reach * 2 + 1;
    const half = Math.max(2, Math.round(length / STATIONS / 2));
    const gain = new Float32Array(STATIONS * offsets);
    for (let s = 0; s < STATIONS; s++) {
      const along = Math.round((vertical ? padY : padX) + ((s + 0.5) * length) / STATIONS);
      const profile = channels.map((map) => {
        const line = new Float32Array(size);
        for (let k = 0; k <= pad * 2; k++) {
          const at = origin - pad * inward + k * inward;
          if (at < 0 || at >= size) continue;
          line[at] = vertical ? strip(map, at, along, true, half) : strip(map, along, at, false, half);
        }
        return line;
      });
      for (let o = 0; o < offsets; o++) {
        const at = origin + (o - reach) * inward;
        let step = 0;
        let colour = 0;
        for (const line of profile) {
          const inside = ((line[at + inward] ?? 0) + (line[at + 2 * inward] ?? 0) + (line[at + 3 * inward] ?? 0)) / 3;
          const outside = ((line[at - inward] ?? 0) + (line[at - 2 * inward] ?? 0) + (line[at - 3 * inward] ?? 0)) / 3;
          step += (inside - outside) / 3;
          colour = Math.max(colour, inside - outside);
        }
        gain[s * offsets + o] = Math.min(0.3, Math.max(0, Math.max(step, colour * 0.8) - 0.03));
      }
    }
    // Camino suave que más borde recoge (programación dinámica).
    const total = new Float32Array(STATIONS * offsets);
    const from = new Int16Array(STATIONS * offsets);
    const maxMove = 3;
    for (let s = 0; s < STATIONS; s++) {
      for (let o = 0; o < offsets; o++) {
        const own = (gain[s * offsets + o] ?? 0) - Math.abs(o - reach) * 0.0006;
        if (s === 0) {
          total[o] = own;
          continue;
        }
        let best = -Infinity;
        let at = o;
        for (let m = -maxMove; m <= maxMove; m++) {
          const prev = o + m;
          if (prev < 0 || prev >= offsets) continue;
          const v = (total[(s - 1) * offsets + prev] ?? 0) - Math.abs(m) * 0.02;
          if (v > best) {
            best = v;
            at = prev;
          }
        }
        total[s * offsets + o] = best + own;
        from[s * offsets + o] = at;
      }
    }
    let o = 0;
    for (let k = 1; k < offsets; k++) {
      if ((total[(STATIONS - 1) * offsets + k] ?? 0) > (total[(STATIONS - 1) * offsets + o] ?? 0)) o = k;
    }
    const path = new Float32Array(STATIONS);
    let seen = 0;
    for (let s = STATIONS - 1; s >= 0; s--) {
      path[s] = (o - reach) * inward;
      if ((gain[s * offsets + o] ?? 0) > 0.02) seen++;
      o = from[s * offsets + o] ?? o;
    }
    // Sin borde a la vista (la foto acaba ahí, o papel sobre blanco) se
    // queda la recta.
    if (seen < STATIONS * 0.35) return new Float32Array(STATIONS);
    const span = vertical ? width - 2 * padX : height - 2 * padY;
    const smooth = new Float32Array(STATIONS);
    for (let s = 0; s < STATIONS; s++) {
      let sum = 0;
      let weight = 0;
      for (let k = -3; k <= 3; k++) {
        const at = Math.min(STATIONS - 1, Math.max(0, s + k));
        const w = 4 - Math.abs(k);
        sum += (path[at] ?? 0) * w;
        weight += w;
      }
      // Un pelo hacia dentro: el propio filo sale gris.
      smooth[s] = (sum / weight + inward * 2) / span;
    }
    return smooth;
  };

  return {
    left: trace("left"),
    right: trace("right"),
    top: trace("top"),
    bottom: trace("bottom"),
  };
}

function curveAt(curve: Float32Array, t: number): number {
  const at = Math.min(STATIONS - 1, Math.max(0, t * STATIONS - 0.5));
  const i = Math.floor(at);
  const next = Math.min(STATIONS - 1, i + 1);
  return (curve[i] ?? 0) * (1 - (at - i)) + (curve[next] ?? 0) * (at - i);
}

/** Punto del rectángulo (0..1) que corresponde a uno del recorte liso. */
export function bend(curves: EdgeCurves, u: number, v: number): [number, number] {
  return [
    u + (1 - u) * curveAt(curves.left, v) + u * curveAt(curves.right, v),
    v + (1 - v) * curveAt(curves.top, u) + v * curveAt(curves.bottom, u),
  ];
}
