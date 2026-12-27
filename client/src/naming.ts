// Filename pattern the user asked for:
//   empresa-nif-tipo-numero-DD-MM-YYYY-HH-MM.pdf
// e.g. grupo-dia-b87654321-factura-simplificada-1234567-00012345-26-12-2026-12-07.pdf
// The NIF goes right after the empresa, in lowercase like the rest;
// without a NIF the name keeps its previous shape, with no gap. The
// time after the date tells two tickets from the same day apart.
// Already-saved tickets are never renamed.

export function slugify(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Invoice numbers keep their hyphens and letters, lose spaces/symbols. */
export function slugifyNumero(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** DD-MM-YYYY (as printed / from OCR) -> ISO yyyy-mm-dd for <input type=date>. */
export function fechaToIso(fecha: string | null | undefined): string {
  if (!fecha) return "";
  const m = fecha.trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (!m) return "";
  const [, d = "", mo = "", y = ""] = m;
  const day = Number(d);
  const month = Number(mo);
  if (day < 1 || day > 31 || month < 1 || month > 12) return "";
  return `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** ISO yyyy-mm-dd -> DD-MM-YYYY for the filename. */
export function isoToFecha(iso: string): string {
  const m = iso.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  const [, y = "", mo = "", d = ""] = m;
  return `${d}-${mo}-${y}`;
}

/** "12:7" / "12.07" / "12h07" (as printed / from OCR) -> "12:07"; "" if invalid. */
export function normalizeHora(value: string | null | undefined): string {
  if (!value) return "";
  const m = value.trim().match(/^(\d{1,2})[:.hH](\d{2})(?::\d{2})?$/);
  if (!m) return "";
  const [, h = "", min = ""] = m;
  const hour = Number(h);
  const minute = Number(min);
  if (hour > 23 || minute > 59) return "";
  return `${String(hour).padStart(2, "0")}:${min}`;
}

export interface TicketFields {
  empresa: string;
  nif?: string;
  tipo: string;
  numero: string;
  fechaIso: string;
  hora: string;
}

export function buildFilename(fields: TicketFields): string {
  const parts = [
    slugify(fields.empresa),
    slugify(fields.nif ?? ""),
    slugify(fields.tipo),
    slugifyNumero(fields.numero),
    isoToFecha(fields.fechaIso),
    normalizeHora(fields.hora).replace(":", "-"),
  ].filter((p) => p.length > 0);
  return parts.length > 0 ? `${parts.join("-")}.pdf` : "ticket.pdf";
}

/** "GRUPO DIA" -> "Grupo Dia"; leaves mixed-case names untouched. */
export function tidyEmpresa(value: string): string {
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (trimmed !== trimmed.toUpperCase() || !/[A-ZÁÉÍÓÚÑ]/.test(trimmed)) {
    return trimmed;
  }
  return trimmed
    .toLowerCase()
    .replace(/(^|[\s-])([a-záéíóúñ])/g, (_, sep: string, ch: string) =>
      sep + ch.toUpperCase(),
    );
}

function levenshtein(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  let prev = Array.from({ length: cols }, (_, j) => j);
  for (let i = 1; i < rows; i++) {
    const curr = [i];
    for (let j = 1; j < cols; j++) {
      curr[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (curr[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = curr;
  }
  return prev[b.length] ?? 0;
}

/**
 * Finds a previously saved company whose slug is close but not identical —
 * e.g. "grupsupleo" vs the "grupsupeco" already on file.
 */
export function similarEmpresa(
  empresa: string,
  savedEmpresas: string[],
): string | null {
  const slug = slugify(empresa);
  if (slug.length < 5) return null;
  const compact = slug.replace(/-/g, "");
  for (const saved of savedEmpresas) {
    const savedSlug = slugify(saved);
    if (!savedSlug || savedSlug === slug) continue;
    // Compare against the full slug, each word, and word prefixes, so
    // "grupsupleo" is caught against a saved "Grupsupeco Maxor".
    const tokens = savedSlug.split("-").filter((t) => t.length >= 5);
    const variants = new Set<string>([
      savedSlug.replace(/-/g, ""),
      ...tokens,
    ]);
    let prefix = "";
    for (const token of savedSlug.split("-")) {
      prefix += token;
      if (prefix.length >= 5) variants.add(prefix);
    }
    for (const variant of variants) {
      if (variant === compact) continue;
      const distance = levenshtein(compact, variant);
      if (
        distance <= 2 &&
        distance / Math.max(compact.length, variant.length) <= 0.25
      ) {
        return saved;
      }
    }
  }
  return null;
}
