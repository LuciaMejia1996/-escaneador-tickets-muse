// Saca los datos del ticket del texto que devuelve el OCR. Regla de la
// app: ante la duda, null; nunca se inventa un dato.

export interface TicketData {
  empresa: string | null;
  nif: string | null;
  tipo: string | null;
  numero: string | null;
  fecha: string | null; // DD-MM-YYYY
  hora: string | null; // HH:MM
  total: string | null;
}

const DNI_LETTERS = "TRWAGMYFPDXBNJZSQVHLCKE";

/** Comprueba la letra o dígito de control de un NIF, NIE o CIF. */
export function isValidNif(nif: string): boolean {
  const person = nif.match(/^([XYZ]?)(\d{7,8})([A-Z])$/);
  if (person) {
    const [, prefix = "", digits = "", letter] = person;
    if (prefix.length + digits.length !== 8) return false;
    const number = Number(`${prefix ? "XYZ".indexOf(prefix) : ""}${digits}`);
    return DNI_LETTERS[number % 23] === letter;
  }
  const company = nif.match(/^[A-HJNP-SUVW](\d{7})([0-9A-J])$/);
  if (!company) return false;
  const [, digits = "", control = ""] = company;
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    const digit = Number(digits[i]);
    const value = i % 2 === 0 ? digit * 2 : digit;
    sum += value > 9 ? value - 9 : value;
  }
  const expected = (10 - (sum % 10)) % 10;
  return control === String(expected) || control === "JABCDEFGHI"[expected];
}

function findNif(lines: string[]): string | null {
  const pattern =
    /(?<![A-Z0-9])(?:[A-HJNP-SUVW][-. ]?\d{7}[-. ]?[0-9A-J]|[XYZ][-. ]?\d{7}[-. ]?[A-Z]|\d{8}[-. ]?[A-Z])(?![A-Z0-9])/g;
  let unlabelled: string | null = null;
  for (const line of lines) {
    const upper = line.toUpperCase();
    // El del cliente no es el del emisor.
    if (/CLIENTE|TITULAR/.test(upper)) continue;
    // «ESB12345674»: prefijo intracomunitario.
    const clean = upper
      .replace(/\b([NC])\.?\s?I\.?\s?F\.?(?=[^A-Z]|$)/g, "$1IF ")
      .replace(/\bES[- ]?(?=[A-Z0-9]\d{7})/g, "");
    for (const match of clean.matchAll(pattern)) {
      const nif = match[0].replace(/[-. ]/g, "");
      if (!isValidNif(nif)) continue;
      if (/[NC]IF/.test(clean)) return nif;
      unlabelled ??= nif;
    }
  }
  return unlabelled;
}

function findTipo(text: string): string | null {
  const t = text.toLowerCase();
  if (/factura\s+simplificada|fra\.?\s+simplificada/.test(t)) {
    return "factura simplificada";
  }
  if (/albar[aá]n/.test(t)) return "albarán";
  if (/\bfactura\b/.test(t)) return "factura";
  if (/\brecibo\b/.test(t)) return "recibo";
  if (/\bti(?:c?k|que)(?:et)?\b/.test(t)) return "ticket";
  return null;
}

function findNumero(lines: string[]): string | null {
  const label =
    /(?:factura(?:\s+simplificada)?|fra\.?(?:\s+simplificada)?|f\.?\s?simplificada|tic?ket|tique|recibo|albar[aá]n|documento|n[uú]m(?:ero)?\.?|n[º°]|^n[eoa9*.]{0,2}\s*(?=:))/i; // «Ne:», «N9:»: así lee el OCR «Nº:»
  const numberAfter =
    /^[\s:.#]*(?:(?:n[uú]m(?:ero)?|n[º°o])[\s:.º°]*)?(?:(?:de\s+)?(?:factura|tic?ket|documento|op(?:eraci[oó]n)?)[\s:.]*)?([A-Z0-9]+(?:[-/][A-Z0-9]+)*)/i;
  for (const [i, line] of lines.entries()) {
    if (/tel[eé]?f|\bC\.?P\b|tarjeta|cliente/i.test(line)) continue;
    const found = line.match(label);
    if (!found || found.index === undefined) continue;
    const rest = line.slice(found.index + found[0].length);
    // A veces el número va solo en la línea siguiente.
    const candidates = [rest];
    if (!/[A-Z0-9]/i.test(rest)) candidates.push(lines[i + 1] ?? "");
    for (const candidate of candidates) {
      const value = candidate.match(numberAfter)?.[1];
      if (
        value &&
        value.length >= 3 &&
        /\d/.test(value) &&
        !/^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}$/.test(value) &&
        !isValidNif(value.toUpperCase())
      ) {
        return value;
      }
    }
  }
  return null;
}

function parseFecha(line: string): string | null {
  const iso = line.match(/(?<!\d)(20\d{2})[-/.](\d{2})[-/.](\d{2})(?!\d)/);
  const local = line.match(
    /(?<!\d)(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2}|\d{2})(?!\d)/,
  );
  const [y, m, d] = iso
    ? [iso[1], iso[2], iso[3]]
    : local
      ? [local[3], local[2], local[1]]
      : [];
  if (!y || !m || !d) return null;
  const year = Number(y.length === 2 ? `20${y}` : y);
  const date = new Date(Date.UTC(year, Number(m) - 1, Number(d)));
  if (
    date.getUTCMonth() !== Number(m) - 1 ||
    date.getUTCDate() !== Number(d) ||
    date.getTime() > Date.now() + 2 * 24 * 3600 * 1000
  ) {
    return null;
  }
  return `${d.padStart(2, "0")}-${m.padStart(2, "0")}-${year}`;
}

function findFechaHora(lines: string[]) {
  const horaIn = (line: string) => {
    const m = line.match(/(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?![\d:])/);
    return m ? `${m[1]!.padStart(2, "0")}:${m[2]}` : null;
  };
  const index = lines.findIndex((line) => parseFecha(line));
  const fecha = index >= 0 ? parseFecha(lines[index]!) : null;
  // La hora de compra va junto a la fecha; las de otras líneas (horario
  // de la tienda) solo valen si la línea dice «hora».
  const near = index >= 0 ? lines.slice(index, index + 2) : [];
  const labelled = lines.filter((line) => /\bhora\b/i.test(line));
  const hora = [...near, ...labelled].map(horaIn).find(Boolean) ?? null;
  return { fecha, hora };
}

function findTotal(lines: string[]): string | null {
  const amounts = (line: string) =>
    [...line.matchAll(/(?<![\d.,])(\d{1,3}(?:\.\d{3})+|\d+)\s?[.,]\s?(\d{2})(?![\d%])/g)].map(
      (m) => `${m[1]!.replace(/\./g, "")},${m[2]} €`,
    );
  let fallback: string | null = null;
  for (const [i, line] of lines.entries()) {
    const label = /\b(total|importe)\b/i.exec(line);
    if (!label) continue;
    if (/sub\s?-?total|iva|base|art[ií]culos|ahorro|descuento|dto|puntos/i.test(line)) {
      continue;
    }
    const value =
      amounts(line).at(-1) ??
      // Total en letra grande: el importe puede quedar en la línea de abajo.
      (/^[\s\d.,€]*$/.test(lines[i + 1] ?? "")
        ? amounts(lines[i + 1] ?? "").at(-1)
        : undefined);
    if (!value) continue;
    if (/total/i.test(label[0])) return value;
    fallback ??= value;
  }
  return fallback;
}

function findEmpresa(lines: string[]): string | null {
  const notCompany =
    /factura|tic?ket|recibo|albar[aá]n|\b[nc]\.?i\.?f\b|tel[eé]?f|tfno|www|http|@|fecha|hora|bienvenid|gracias|\b\d{5}\b|\d{2}[-/]\d{2}[-/]\d{2}|^\s*(?:c\/|calle|avda?|avenida|plaza|pza|paseo|ctra|carretera|pol[ií]gono)(?=[\s.,/]|$)/i;
  for (const line of lines.slice(0, 8)) {
    const clean = line
      .replace(/^[^\p{L}\d]+|[^\p{L}\d.)]+$/gu, "")
      .replace(/\s+/g, " ");
    const letters = clean.match(/\p{L}/gu)?.length ?? 0;
    // Descarta el ruido del logotipo («~~ |= a»).
    if (letters < 3 || letters < clean.length * 0.6) continue;
    if (!/\p{L}{3}/u.test(clean) || notCompany.test(clean)) continue;
    return clean.slice(0, 120);
  }
  return null;
}

export function parseTicketText(text: string): TicketData {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return {
    empresa: findEmpresa(lines),
    nif: findNif(lines),
    tipo: findTipo(text),
    numero: findNumero(lines),
    ...findFechaHora(lines),
    total: findTotal(lines),
  };
}
