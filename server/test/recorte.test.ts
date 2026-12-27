import assert from "node:assert/strict";
import { test } from "node:test";
import { detectDocumentCorners, flattenTicket } from "../../client/src/scan";
import { compareCrop, makeScene, type Background, type Light } from "./ticket-scenes";

const CASES: [Background, Light, number][] = [
  ["mesa-oscura", "sombra", 102],
  ["madera", "calida", 107],
  ["mesa-gris", "normal", 113],
  ["marmol", "normal", 117],
  ["tela", "sombra", 122],
  ["teclado", "degradado", 128],
  ["mesa-blanca", "normal", 4241],
  ["mesa-blanca", "calida", 4243],
];

for (const [background, light, seed] of CASES) {
  test(`recorta el ticket: ${background}, luz ${light}`, () => {
    const { image, corners } = makeScene(background, light, seed);
    const { iou, cut } = compareCrop(detectDocumentCorners(image), corners);
    assert.ok(iou > 0.93, `coincidencia ${iou.toFixed(3)}`);
    assert.ok(cut < 0.04, `ticket perdido ${cut.toFixed(3)}`);
  });
}

test("sigue el borde curvo sin dejar fondo a los lados", () => {
  const width = 600;
  const height = 900;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sway = 12 * Math.sin(y / 140);
    for (let x = 0; x < width; x++) {
      const paper = x > 150 + sway && x < 450 + sway && y > 60 && y < 840;
      data.set(paper ? [230, 230, 228, 255] : [40, 60, 120, 255], (y * width + x) * 4);
    }
  }
  const flat = flattenTicket({ data, width, height }, [
    { x: 0.25, y: 60 / 900 },
    { x: 0.75, y: 60 / 900 },
    { x: 0.75, y: 840 / 900 },
    { x: 0.25, y: 840 / 900 },
  ]);
  assert.ok(flat);
  let table = 0;
  for (let i = 0; i < flat.data.length; i += 4) if ((flat.data[i] ?? 0) < 135) table++;
  assert.ok(table / (flat.data.length / 4) < 0.004, `fondo visible: ${table} píxeles`);
});
