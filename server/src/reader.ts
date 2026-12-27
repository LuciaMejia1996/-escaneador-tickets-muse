// Lectura de los datos del ticket.
//
// Por defecto usa Tesseract.js en este mismo servidor: gratis, sin claves y
// sin que la foto salga de él. Si hay ANTHROPIC_API_KEY, la foto se envía a
// la API de Claude, que lee mucho mejor los tickets arrugados o borrosos; si
// esa lectura falla, se sigue con Tesseract.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { createWorker, PSM, type Worker } from "tesseract.js";
import { z } from "zod";
import { config } from "./config";
import { parseTicketText, type TicketData } from "./ticket-text";

const extraction = z.object({
  empresa: z
    .string()
    .nullable()
    .describe(
      "Nombre de la empresa o comercio emisor tal como aparece impreso, sin dirección ni CIF",
    ),
  nif: z
    .string()
    .nullable()
    .describe(
      "NIF o CIF del emisor tal como aparece impreso, por ejemplo B87654321: una letra y 8 dígitos, u 8 dígitos y una letra; sin espacios",
    ),
  tipo: z
    .string()
    .nullable()
    .describe(
      "Tipo de documento en minúsculas: factura, factura simplificada, ticket, recibo o albarán",
    ),
  numero: z
    .string()
    .nullable()
    .describe(
      "Número de factura o ticket exacto, sin espacios, conservando guiones y letras",
    ),
  fecha: z
    .string()
    .nullable()
    .describe("Fecha del documento en formato DD-MM-YYYY"),
  hora: z
    .string()
    .nullable()
    .describe(
      "Hora del documento en formato HH:MM de 24 horas, tal como aparece impresa junto a la fecha",
    ),
  total: z
    .string()
    .nullable()
    .describe("Importe total con su moneda, por ejemplo 7,18 €"),
});

const PROMPT =
  "Lee este ticket o factura en español y extrae sus datos. " +
  "La empresa es el comercio emisor del encabezado. " +
  "El NIF es el NIF/CIF del emisor impreso en el ticket (suele ir junto a la empresa o la dirección, a veces tras «NIF» o «CIF»): una letra y 8 dígitos, u 8 dígitos y una letra. No lo confundas con el número de factura ni con el teléfono. " +
  "Si el documento dice «factura simplificada», el tipo es factura simplificada; " +
  "si solo es un ticket de compra sin mención a factura, el tipo es ticket. " +
  "El número es el número de factura/ticket impreso (no el CIF, no el teléfono, no el código de barras). " +
  "La hora es la hora impresa junto a la fecha, en formato HH:MM de 24 horas. " +
  "Si un dato no se ve con claridad, devuelve null en ese campo. No inventes ningún dato.";

async function readWithClaude(
  imageBase64: string,
  mimeType: "image/jpeg" | "image/png",
): Promise<TicketData> {
  const client = new Anthropic({
    apiKey: config.anthropicApiKey,
    timeout: 90_000,
    maxRetries: 1,
  });
  const response = await client.beta.messages.parse({
    model: config.anthropicModel,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: betaZodOutputFormat(extraction) },
    messages: [
      {
        role: "user",
        content: [
          {
            type: "image",
            source: { type: "base64", media_type: mimeType, data: imageBase64 },
          },
          { type: "text", text: PROMPT },
        ],
      },
    ],
  });
  if (response.stop_reason !== "end_turn" || !response.parsed_output) {
    throw new Error(`Lectura sin resultado: ${response.stop_reason}`);
  }
  return response.parsed_output;
}

// El modelo de español viene en un paquete npm: no se descarga nada.
const languageDir = join(
  dirname(
    createRequire(import.meta.url).resolve("@tesseract.js-data/spa/package.json"),
  ),
  "4.0.0_best_int",
);

let workerPromise: Promise<Worker> | null = null;
function ocrWorker(): Promise<Worker> {
  workerPromise ??= (async () => {
    const worker = await createWorker("spa", 1, {
      langPath: languageDir,
      cacheMethod: "none",
    });
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SINGLE_COLUMN,
      preserve_interword_spaces: "1",
    });
    return worker;
  })().catch((error) => {
    workerPromise = null;
    throw error;
  });
  return workerPromise;
}

export async function readTicket(
  imageBase64: string,
  mimeType: "image/jpeg" | "image/png",
): Promise<TicketData> {
  if (config.anthropicApiKey) {
    try {
      return await readWithClaude(imageBase64, mimeType);
    } catch (error) {
      console.error(
        "La lectura con Claude ha fallado; sigo con Tesseract:",
        error instanceof Error ? error.message : error,
      );
    }
  }
  const worker = await ocrWorker();
  const { data } = await worker.recognize(Buffer.from(imageBase64, "base64"));
  return parseTicketText(data.text);
}
