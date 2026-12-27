// QR tributario impreso en el ticket (VeriFactu de la AEAT, TicketBAI
// y formatos equivalentes): al escanear se busca también ese QR y sus
// datos —NIF del emisor, número/serie de factura, fecha e importe
// total— rellenan o corrigen «Datos detectados» con prioridad sobre la
// lectura de la foto, porque son datos exactos, no una interpretación
// de la imagen. Si el QR no se puede leer o no es tributario (el QR del
// club de la tienda, por ejemplo), se sigue con la lectura normal sin
// ningún error.
//
// El QR de un ticket puede ser pequeño, así que se busca en la foto
// completa y en la imagen recortada/mejorada, a varias escalas y por
// zonas (mitad inferior, mitad superior, esquinas inferiores), con el
// lector nativo del navegador cuando existe (BarcodeDetector, que
// además ve varios QR a la vez) y jsQR como respaldo. La búsqueda se
// detiene en cuanto aparece un QR tributario válido y tiene un límite
// de tiempo para no retrasar la lectura de datos cuando no hay QR.

import jsQR from "jsqr";

export interface TaxQrData {
  /** "VeriFactu", "TicketBAI" o "QR tributario" si no se reconoce el sistema. */
  sistema: string;
  /** NIF/CIF del emisor, normalizado; "" si el QR no lo trae válido. */
  nif: string;
  /** Número/serie de factura exacto; "" si no viene. */
  numero: string;
  /** Fecha del documento en ISO yyyy-mm-dd; "" si no viene. */
  fechaIso: string;
  /** Importe total como se muestra en la app, p. ej. "15,63 €"; "" si no viene. */
  total: string;
  /** Contenido completo del QR, tal cual se ha leído. */
  contenido: string;
}

// --- Normalización de cada dato -------------------------------------------

/** NIF/CIF español (o NIF-IVA europeo) normalizado; "" si no encaja. */
export function normalizeNif(raw: string): string {
  const value = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (
    /^[A-Z]\d{7}[0-9A-Z]$/.test(value) || // CIF / NIF de empresa
    /^\d{8}[A-Z]$/.test(value) || // DNI
    /^[XYZ]\d{7}[A-Z]$/.test(value) || // NIE
    /^[A-Z]{2}[A-Z0-9]{8,12}$/.test(value) // NIF-IVA de otro país UE
  ) {
    return value;
  }
  return "";
}

/** Fecha del QR (DD-MM-YYYY, YYYY-MM-DD, DDMMYYYY, DDMMYY…) -> ISO; "" si no vale. */
export function parseQrFecha(raw: string): string {
  const value = raw.trim();
  let day = 0;
  let month = 0;
  let year = 0;
  let m = value.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) {
    day = Number(m[1]);
    month = Number(m[2]);
    year = Number(m[3]);
  } else if ((m = value.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) {
    year = Number(m[1]);
    month = Number(m[2]);
    day = Number(m[3]);
  } else if ((m = value.match(/^(\d{2})(\d{2})(\d{4})$/))) {
    day = Number(m[1]);
    month = Number(m[2]);
    year = Number(m[3]);
  } else if ((m = value.match(/^(\d{2})(\d{2})(\d{2})$/))) {
    // TicketBAI guarda la fecha como DDMMYY dentro de su identificador.
    day = Number(m[1]);
    month = Number(m[2]);
    year = 2000 + Number(m[3]);
  } else {
    return "";
  }
  if (year < 1990 || year > 2099 || month < 1 || month > 12 || day < 1) {
    return "";
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return "";
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** Importe del QR ("15.63", "15,63", "1.234,56") -> "15,63 €"; "" si no vale. */
export function formatQrImporte(raw: string): string {
  let value = raw.trim().replace(/[€\s]/g, "");
  if (!/^-?[\d.,]+$/.test(value)) return "";
  const negative = value.startsWith("-");
  value = value.replace(/^-/, "");
  let normalized: string;
  if (value.includes(",") && value.includes(".")) {
    // El último separador es el decimal: "1.234,56" o "1,234.56".
    normalized =
      value.lastIndexOf(",") > value.lastIndexOf(".")
        ? value.replace(/\./g, "").replace(",", ".")
        : value.replace(/,/g, "");
  } else if (value.includes(",")) {
    normalized = value.replace(",", ".");
  } else if ((value.match(/\./g) ?? []).length > 1) {
    normalized = value.replace(/\./g, "");
  } else {
    normalized = value;
  }
  const amount = Number(normalized);
  if (!Number.isFinite(amount)) return "";
  const [intPart = "0", decPart = ""] = Math.abs(amount)
    .toFixed(2)
    .split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative && amount !== 0 ? "-" : ""}${grouped},${decPart} €`;
}

// --- Interpretación del contenido del QR ----------------------------------

const TAX_HOST_MARKERS = [
  "agenciatributaria",
  "aeat",
  "verifactu",
  "ticketbai",
  "batuz",
  "hacienda",
  "tribut",
  "gipuzkoa",
  "bizkaia",
  "araba",
  "navarra",
];

function collectParams(text: string): {
  params: Map<string, string>;
  markerText: string;
} {
  const params = new Map<string, string>();
  let markerText = text.toLowerCase();
  const addAll = (search: URLSearchParams) => {
    search.forEach((value, key) => {
      const cleanKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (cleanKey && !params.has(cleanKey)) params.set(cleanKey, value);
    });
  };
  const trimmed = text.trim();
  const urlText = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^www\./i.test(trimmed)
      ? `https://${trimmed}`
      : null;
  if (urlText) {
    try {
      const url = new URL(urlText);
      markerText = `${url.hostname}${url.pathname}`.toLowerCase();
      addAll(url.searchParams);
      // Algunos cotejos llevan los datos tras la almohadilla.
      const hash = url.hash.replace(/^#/, "");
      if (hash.includes("=")) {
        addAll(new URLSearchParams(hash.replace(/^\?/, "")));
      }
      return { params, markerText };
    } catch {
      // Sigue como texto suelto.
    }
  }
  // Cadena de parámetros sin URL completa: "nif=…&numserie=…&fecha=…".
  const queryAt = trimmed.indexOf("?");
  const query = queryAt >= 0 ? trimmed.slice(queryAt + 1) : trimmed;
  if (query.includes("=")) addAll(new URLSearchParams(query));
  return { params, markerText };
}

function firstParam(
  params: Map<string, string>,
  keys: string[],
): string {
  for (const key of keys) {
    const value = params.get(key)?.trim();
    if (value) return value;
  }
  return "";
}

/**
 * Interpreta el contenido de un QR como QR tributario. Devuelve null si
 * no lo es (QR del club, enlace cualquiera…) o si no trae datos
 * suficientes para fiarse de él como corrección exacta.
 */
export function parseTaxQr(payload: string): TaxQrData | null {
  const contenido = payload.trim();
  if (!contenido) return null;
  const { params, markerText } = collectParams(contenido);
  const lower = contenido.toLowerCase();

  // TicketBAI: id=TBAI-<NIF>-<DDMMYY>-<huella>, s=serie, nf=número, i=importe.
  const tbaiId = firstParam(params, ["id"]).match(
    /^TBAI-([A-Za-z0-9]+)-(\d{6})-/i,
  );
  const isTicketBai =
    Boolean(tbaiId) ||
    markerText.includes("ticketbai") ||
    markerText.includes("batuz") ||
    lower.includes("ticketbai");
  const isVeriFactu =
    markerText.includes("agenciatributaria") ||
    markerText.includes("aeat") ||
    markerText.includes("verifactu") ||
    markerText.includes("tike-cont") ||
    markerText.includes("validarqr") ||
    lower.includes("verifactu");
  const strongMarker =
    isTicketBai ||
    isVeriFactu ||
    TAX_HOST_MARKERS.some((marker) => markerText.includes(marker));

  let nif = normalizeNif(
    firstParam(params, ["nif", "cif", "nifemisor", "emisor", "vatnumber", "vat"]),
  );
  let numero = firstParam(params, [
    "numserie",
    "numfactura",
    "numerofactura",
    "nfactura",
    "numero",
    "factura",
    "num",
    ...(isTicketBai ? ["nf"] : []),
  ]);
  const serie = firstParam(params, [
    "serie",
    ...(isTicketBai ? ["s"] : []),
  ]);
  if (serie && numero && !numero.startsWith(serie)) {
    numero = `${serie}-${numero}`;
  } else if (serie && !numero) {
    numero = serie;
  }
  let fechaIso = parseQrFecha(
    firstParam(params, [
      "fecha",
      "fechaexpedicion",
      "fechaemision",
      "fexpedicion",
      "date",
    ]),
  );
  let total = formatQrImporte(
    firstParam(params, [
      "importe",
      "importetotal",
      "total",
      "amount",
      ...(isTicketBai ? ["i"] : []),
    ]),
  );

  if (tbaiId) {
    if (!nif) nif = normalizeNif(tbaiId[1] ?? "");
    if (!fechaIso) fechaIso = parseQrFecha(tbaiId[2] ?? "");
  }

  // Formato texto suelto (sin URL ni parámetros): solo si se nombra el
  // sistema o aparecen las etiquetas tributarias juntas.
  if (params.size === 0 && (strongMarker || /\bnif\b/i.test(contenido))) {
    if (!nif) {
      const m = contenido.match(/\bnif[:\s]*([A-Za-z0-9]{9})\b/i);
      if (m) nif = normalizeNif(m[1] ?? "");
    }
    if (!numero) {
      const m = contenido.match(
        /(?:numserie|n[úu]mero(?:\s+de\s+factura)?|factura)[:\s#]*([A-Za-z0-9][A-Za-z0-9\-/]*)/i,
      );
      if (m) numero = (m[1] ?? "").trim();
    }
    if (!fechaIso) {
      const m = contenido.match(/\b(\d{1,2}[-/]\d{1,2}[-/]\d{4})\b/);
      if (m) fechaIso = parseQrFecha(m[1] ?? "");
    }
    if (!total) {
      const m = contenido.match(/(?:importe|total)[:\s]*(-?[\d.,]+)/i);
      if (m) total = formatQrImporte(m[1] ?? "");
    }
  }

  numero = numero.replace(/\s+/g, "").slice(0, 80);
  const fields = [nif, numero, fechaIso, total].filter(Boolean).length;
  // Sin marca tributaria clara solo vale el patrón VeriFactu completo:
  // NIF válido + número + fecha o importe, con los nombres de parámetro
  // propios del cotejo. Así un QR cualquiera no corrige los datos.
  const paramMarker =
    Boolean(nif) &&
    params.has("numserie") &&
    Boolean(fechaIso || total);
  if (!strongMarker && !paramMarker) return null;
  if (fields < 2 || (!numero && !fechaIso)) return null;

  return {
    sistema: isTicketBai
      ? "TicketBAI"
      : isVeriFactu || paramMarker
        ? "VeriFactu"
        : "QR tributario",
    nif,
    numero,
    fechaIso,
    total,
    contenido: contenido.slice(0, 2000),
  };
}

/**
 * Dirección oficial de cotejo que trae el QR de VeriFactu; "" si no es de la
 * Agencia Tributaria. Un QR puede llevar a cualquier sitio, así que solo se
 * enlaza su dominio, por https y en la página de validación.
 */
export function officialCheckUrl(qr: string): string {
  let url: URL;
  try {
    url = new URL(qr.trim());
  } catch {
    return "";
  }
  const official = /(^|\.)agenciatributaria\.(gob\.)?es$/.test(url.hostname);
  if (!official || url.port || url.username || url.password) return "";
  if (!/\/ValidarQR(NoVerifactu)?$/i.test(url.pathname)) return "";
  url.protocol = "https:";
  return url.protocol === "https:" ? url.href : "";
}

// --- Búsqueda del QR en las imágenes --------------------------------------

export interface QrPixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Decodifica un QR de unos píxeles y lo interpreta como tributario. */
export function findTaxQrInPixels(pixels: QrPixels): TaxQrData | null {
  if (pixels.width < 40 || pixels.height < 40) return null;
  const found = jsQR(pixels.data, pixels.width, pixels.height, {
    inversionAttempts: "attemptBoth",
  });
  return found ? parseTaxQr(found.data) : null;
}

interface BarcodeDetectorLike {
  detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]>;
}

function createBarcodeDetector(): BarcodeDetectorLike | null {
  if (typeof window === "undefined") return null;
  const ctor = (
    window as unknown as {
      BarcodeDetector?: new (options: {
        formats: string[];
      }) => BarcodeDetectorLike;
    }
  ).BarcodeDetector;
  if (!ctor) return null;
  try {
    return new ctor({ formats: ["qr_code"] });
  } catch {
    return null;
  }
}

interface Region {
  x: number; // fracciones 0..1 de la imagen
  y: number;
  w: number;
  h: number;
}

const FULL: Region = { x: 0, y: 0, w: 1, h: 1 };
const BOTTOM: Region = { x: 0, y: 0.4, w: 1, h: 0.6 };
const TOP: Region = { x: 0, y: 0, w: 1, h: 0.6 };
const BOTTOM_LEFT: Region = { x: 0, y: 0.4, w: 0.62, h: 0.6 };
const BOTTOM_RIGHT: Region = { x: 0.38, y: 0.4, w: 0.62, h: 0.6 };

const MAX_RENDITION_PIXELS = 3_000_000;
const SEARCH_BUDGET_MS = 7000;

function renderRegion(
  source: HTMLCanvasElement,
  region: Region,
  targetWidth: number,
): HTMLCanvasElement | null {
  const sx = Math.round(region.x * source.width);
  const sy = Math.round(region.y * source.height);
  const sw = Math.max(1, Math.round(region.w * source.width));
  const sh = Math.max(1, Math.round(region.h * source.height));
  let scale = targetWidth / sw;
  // Ni rendiciones enormes (lentas) ni ampliaciones absurdas.
  scale = Math.min(scale, 3, Math.sqrt(MAX_RENDITION_PIXELS / (sw * sh)));
  const width = Math.max(1, Math.round(sw * scale));
  const height = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(source, sx, sy, sw, sh, 0, 0, width, height);
  return canvas;
}

/** Blanco y negro puro por umbral de Otsu: a veces el QR solo sale así. */
function binarize(canvas: HTMLCanvasElement): void {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return;
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const { data } = image;
  const hist = new Uint32Array(256);
  const gray = new Uint8Array(canvas.width * canvas.height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const value = Math.round(
      0.299 * (data[i] ?? 0) +
        0.587 * (data[i + 1] ?? 0) +
        0.114 * (data[i + 2] ?? 0),
    );
    gray[p] = value;
    hist[value] = (hist[value] ?? 0) + 1;
  }
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * (hist[i] ?? 0);
  let sumBackground = 0;
  let weightBackground = 0;
  let bestVariance = -1;
  let threshold = 128;
  for (let i = 0; i < 256; i++) {
    weightBackground += hist[i] ?? 0;
    if (weightBackground === 0) continue;
    const weightForeground = total - weightBackground;
    if (weightForeground === 0) break;
    sumBackground += i * (hist[i] ?? 0);
    const meanBackground = sumBackground / weightBackground;
    const meanForeground = (sum - sumBackground) / weightForeground;
    const variance =
      weightBackground *
      weightForeground *
      (meanBackground - meanForeground) ** 2;
    if (variance > bestVariance) {
      bestVariance = variance;
      threshold = i;
    }
  }
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const value = (gray[p] ?? 0) > threshold ? 255 : 0;
    data[i] = value;
    data[i + 1] = value;
    data[i + 2] = value;
    data[i + 3] = 255;
  }
  context.putImageData(image, 0, 0);
}

function canvasPixels(canvas: HTMLCanvasElement): QrPixels | null {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  return { data: image.data, width: image.width, height: image.height };
}

interface Attempt {
  sourceIndex: number;
  region: Region;
  targetWidth: number;
  binarized: boolean;
}

/**
 * Busca el QR tributario en las imágenes dadas (la mejorada/recortada
 * primero, la foto completa después), a varias escalas y por zonas.
 * Devuelve null si no aparece: la lectura normal sigue sin error.
 */
export async function findTaxQr(
  sources: HTMLCanvasElement[],
): Promise<TaxQrData | null> {
  const usable = sources.filter((c) => c.width >= 40 && c.height >= 40);
  if (usable.length === 0) return null;
  const startedAt = Date.now();
  const detector = createBarcodeDetector();

  const tryDetector = async (
    canvas: HTMLCanvasElement,
  ): Promise<TaxQrData | null> => {
    if (!detector) return null;
    try {
      const found = await detector.detect(canvas);
      for (const item of found) {
        const parsed = parseTaxQr(item.rawValue);
        if (parsed) return parsed;
      }
    } catch {
      // El lector nativo ha fallado en esta imagen; queda jsQR.
    }
    return null;
  };

  // Primero el lector nativo sobre cada imagen tal cual: ve todos los
  // QR a la vez, así que un QR del club no tapa al tributario.
  for (const source of usable) {
    const parsed = await tryDetector(source);
    if (parsed) return parsed;
  }

  // Intentos de más a menos probable. Las imágenes llegan en orden:
  // mejorada/recortada, recorte sin mejorar y foto completa. Primero
  // la mejorada entera y su mitad inferior ampliada (donde suele ir el
  // QR, y así un QR del club en la parte alta no lo tapa), después la
  // foto completa por si el recorte lo dejó fuera, la mitad superior,
  // las esquinas inferiores, y por último blanco y negro y una escala
  // reducida. Sin QR tributario la búsqueda se corta por presupuesto
  // de tiempo para no retrasar la lectura de datos.
  const attempts: Attempt[] = [];
  const addAttempt = (
    sourceIndex: number,
    region: Region,
    targetWidth: number,
    binarized = false,
  ) => {
    if (usable[sourceIndex]) {
      attempts.push({ sourceIndex, region, targetWidth, binarized });
    }
  };
  const regionWidth = (source: HTMLCanvasElement | undefined) =>
    source ? Math.min(1800, Math.max(1000, source.width * 1.6)) : 1400;
  const [enhanced, cropped, original] = usable;
  addAttempt(0, FULL, enhanced?.width ?? 1400);
  addAttempt(0, BOTTOM, regionWidth(enhanced));
  addAttempt(2, FULL, original?.width ?? 1400);
  addAttempt(2, BOTTOM, regionWidth(original));
  addAttempt(1, BOTTOM, regionWidth(cropped));
  addAttempt(0, TOP, regionWidth(enhanced));
  addAttempt(2, TOP, regionWidth(original));
  addAttempt(0, BOTTOM_LEFT, 1300);
  addAttempt(0, BOTTOM_RIGHT, 1300);
  addAttempt(0, BOTTOM, regionWidth(enhanced), true);
  addAttempt(2, BOTTOM, regionWidth(original), true);
  addAttempt(0, FULL, 1200);

  const seen = new Set<string>();
  for (const attempt of attempts) {
    if (Date.now() - startedAt > SEARCH_BUDGET_MS) break;
    const source = usable[attempt.sourceIndex];
    if (!source) continue;
    const key = [
      attempt.sourceIndex,
      attempt.region.x,
      attempt.region.y,
      attempt.region.w,
      attempt.region.h,
      attempt.targetWidth,
      attempt.binarized ? "bw" : "color",
    ].join(":");
    if (seen.has(key)) continue;
    seen.add(key);
    const canvas = renderRegion(source, attempt.region, attempt.targetWidth);
    if (!canvas) continue;
    if (attempt.binarized) binarize(canvas);
    const fromDetector = await tryDetector(canvas);
    if (fromDetector) return fromDetector;
    // Con lector nativo, jsQR solo aporta en blanco y negro; sin él
    // (iPhone, por ejemplo) jsQR hace todo el trabajo.
    if (!detector || attempt.binarized) {
      const pixels = canvasPixels(canvas);
      const parsed = pixels ? findTaxQrInPixels(pixels) : null;
      if (parsed) return parsed;
    }
    // Cede el hilo entre intentos para no congelar la pantalla.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return null;
}
