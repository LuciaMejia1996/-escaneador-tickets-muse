// Actions for the ticket scanner.
//
// Flow: the client photographs a ticket, enhances it scanner-style on a
// canvas, sends the enhanced JPEG to `analyzeTicket` (vision inference
// extracts empresa / tipo / número / fecha / hora / total), proposes a
// filename like `empresa-tipo-numero-DD-MM-YYYY-HH-MM.pdf` (the time
// tells two tickets from the same day apart), and only when the user confirms
// does `saveTicket` store the PDF + image blobs and the metadata row.
// Analyzing writes nothing.
//
// «Enviar foto al PC»: on wide screens the PC shows a QR with a
// short-lived pairing code; the phone (same account, this app) scans or
// types it and uploads one photo, which the PC claims into the normal
// review flow. The code is single-use and the photo is deleted once the
// PC acknowledges it; nothing becomes a ticket until «Guardar ticket».
//
// Cloud upload is separate and manual: only when the user presses
// «Subir a la nube» on a saved ticket and picks a destination in the
// menu it deploys (Google Drive, Dropbox, Box, or Microsoft OneDrive)
// does it run; that per-ticket choice never changes the gear
// configuration (chosen destination and Dropbox/Box folders). The
// client passes the PDF bytes (actions cannot read blobs back) and a privileged host handler
// (server/src/privileged.ts) uses that connector to file it: Drive
// keeps its configured TicketEscaneados/<current year>/, while
// Dropbox and Box have no preset folder — the PDF goes to the
// destination folder the user wrote for that cloud in the gear menu
// (empty = its root, created if missing, no year subfolder imposed).
// Folders are created if they do not exist and a file already there
// is never duplicated. The result state/link is stored on the ticket
// row. Nothing uploads on save. Dropbox/Box report their real
// connection state and, while disconnected, an honest red «sin
// conectar» error; OneDrive has no Muse connector yet and no preset
// folder.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { privileged } from "@space/privileged";
import { desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const MAX_IMAGE_BASE64 = 9_000_000; // ~6.7 MB of JPEG
const MAX_PDF_BASE64 = 14_000_000; // ~10 MB of PDF

const ticketShape = z.object({
  id: z.number(),
  filename: z.string(),
  empresa: z.string(),
  tipo: z.string(),
  numero: z.string(),
  fecha: z.string(),
  hora: z.string(),
  total: z.string().nullable(),
  // NIF del emisor y contenido del QR tributario (VeriFactu/TicketBAI)
  // cuando el ticket lo traía y se pudo leer; "" si no.
  nif: z.string(),
  qrContenido: z.string(),
  pdfUrl: z.string(),
  imageUrl: z.string(),
  createdAt: z.string(),
  // Drive state: "" | "subiendo" | "subido" | "error".
  driveStatus: z.string(),
  driveUrl: z.string().nullable(),
  driveFolder: z.string().nullable(),
  driveError: z.string().nullable(),
  driveUploadedAt: z.string().nullable(),
  // Microsoft OneDrive mirror of the Drive state ('' | "subido" | "error").
  onedriveStatus: z.string(),
  onedriveUrl: z.string().nullable(),
  onedriveFolder: z.string().nullable(),
  onedriveError: z.string().nullable(),
  onedriveUploadedAt: z.string().nullable(),
  // Dropbox / Box mirrors of the Drive state.
  dropboxStatus: z.string(),
  dropboxUrl: z.string().nullable(),
  dropboxFolder: z.string().nullable(),
  dropboxError: z.string().nullable(),
  dropboxUploadedAt: z.string().nullable(),
  boxStatus: z.string(),
  boxUrl: z.string().nullable(),
  boxFolder: z.string().nullable(),
  boxError: z.string().nullable(),
  boxUploadedAt: z.string().nullable(),
});

const cloudProviderShape = z.enum([
  "google_drive",
  "microsoft_onedrive",
  "dropbox",
  "box",
]);
type CloudProvider = z.infer<typeof cloudProviderShape>;

type TicketRow = typeof schema.tickets.$inferSelect;

// A missing blob must not take the whole list down with it: the row
// still shows (with no image/PDF link) instead of failing every ticket.
async function blobUrl(ctx: Ctx, key: string): Promise<string> {
  try {
    return await ctx.blobs.getUrl(key);
  } catch {
    return "";
  }
}

async function mapTicket(ctx: Ctx, row: TicketRow) {
  return {
    id: row.id,
    filename: row.filename,
    empresa: row.empresa,
    tipo: row.tipo,
    numero: row.numero,
    fecha: row.fecha,
    hora: row.hora,
    total: row.total,
    nif: row.nif,
    qrContenido: row.qrContenido,
    pdfUrl: await blobUrl(ctx, row.pdfBlobKey),
    imageUrl: await blobUrl(ctx, row.imageBlobKey),
    createdAt: row.createdAt.toISOString(),
    driveStatus: row.driveStatus,
    driveUrl: row.driveUrl,
    driveFolder: row.driveFolder,
    driveError: row.driveError,
    driveUploadedAt: row.driveUploadedAt?.toISOString() ?? null,
    onedriveStatus: row.onedriveStatus,
    onedriveUrl: row.onedriveUrl,
    onedriveFolder: row.onedriveFolder,
    onedriveError: row.onedriveError,
    onedriveUploadedAt: row.onedriveUploadedAt?.toISOString() ?? null,
    dropboxStatus: row.dropboxStatus,
    dropboxUrl: row.dropboxUrl,
    dropboxFolder: row.dropboxFolder,
    dropboxError: row.dropboxError,
    dropboxUploadedAt: row.dropboxUploadedAt?.toISOString() ?? null,
    boxStatus: row.boxStatus,
    boxUrl: row.boxUrl,
    boxFolder: row.boxFolder,
    boxError: row.boxError,
    boxUploadedAt: row.boxUploadedAt?.toISOString() ?? null,
  };
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function normalizeNumero(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

// A «subiendo» older than this with no result counts as stuck, so the user
// can retry; the Drive-side name check prevents a duplicate file.
const DRIVE_UPLOAD_STALE_MS = 10 * 60 * 1000;

function currentYearMadrid(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Madrid",
    year: "numeric",
  }).format(new Date());
}

// the user's chosen Dropbox/Box destination folder, tidied for use as a
// path: «/Documentos//Tickets/» → «Documentos/Tickets»; empty (or only
// slashes/dots) stays empty, which means that cloud's root. «..»
// segments are dropped so the folder can never point outside itself.
function normalizeFolder(value: string): string {
  return value
    .split(/[\\/]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment !== "" && segment !== "." && segment !== "..")
    .join("/")
    .slice(0, 200);
}

function cleanFilename(value: string): string {
  const base = value
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  const withExt = base.toLowerCase().endsWith(".pdf") ? base : `${base}.pdf`;
  return withExt.slice(0, 180);
}

// Shared Dropbox/Box upload: same state machine as Drive (subido →
// link, subiendo fresh → wait, otherwise mark subiendo, run the
// privileged connector handler, store the honest result). While the
// connector is disconnected the handler returns the «sin conectar»
// error and nothing is uploaded or lost.
async function uploadToDropboxOrBox(
  ctx: Ctx,
  provider: "dropbox" | "box",
  id: number,
  pdfBase64: string,
) {
  const name = provider === "dropbox" ? "Dropbox" : "Box";
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select()
    .from(schema.tickets)
    .where(eq(schema.tickets.id, id));
  if (!row) {
    return {
      ok: false,
      status: "error",
      alreadyExisted: false,
      error: "Ese ticket ya no existe.",
      ticket: null,
    };
  }
  const status = provider === "dropbox" ? row.dropboxStatus : row.boxStatus;
  const startedAt =
    (provider === "dropbox" ? row.dropboxStartedAt : row.boxStartedAt)
      ?.getTime() ?? 0;
  if (status === "subido") {
    return {
      ok: true,
      status: "subido",
      alreadyExisted: true,
      error: null,
      ticket: await mapTicket(ctx, row),
    };
  }
  if (status === "subiendo" && Date.now() - startedAt < DRIVE_UPLOAD_STALE_MS) {
    return {
      ok: true,
      status: "subiendo",
      alreadyExisted: false,
      error: null,
      ticket: await mapTicket(ctx, row),
    };
  }

  await db
    .update(schema.tickets)
    .set(
      provider === "dropbox"
        ? {
            dropboxStatus: "subiendo",
            dropboxError: null,
            dropboxStartedAt: new Date(),
          }
        : { boxStatus: "subiendo", boxError: null, boxStartedAt: new Date() },
    )
    .where(eq(schema.tickets.id, id));
  ctx.invalidateQueries();

  let result: {
    ok: boolean;
    alreadyExisted: boolean;
    fileId: string | null;
    url: string | null;
    folder: string;
    error: string | null;
  };
  try {
    // No preset folder for Dropbox/Box: the user's own destination folder
    // from the gear menu ('' = that cloud's root).
    const [settings] = await db.select().from(schema.cloudSettings);
    const folder = normalizeFolder(
      provider === "dropbox"
        ? (settings?.dropboxFolder ?? "")
        : (settings?.boxFolder ?? ""),
    );
    const args = { filename: row.filename, folder, pdfBase64 };
    result =
      provider === "dropbox"
        ? await ctx.executePrivileged(
            privileged.uploadTicketPdfToDropbox,
            args,
          )
        : await ctx.executePrivileged(privileged.uploadTicketPdfToBox, args);
  } catch {
    result = {
      ok: false,
      alreadyExisted: false,
      fileId: null,
      url: null,
      folder: "",
      error: `No se ha podido subir a ${name}. Inténtalo otra vez en un momento.`,
    };
  }

  // Only a real link on that cloud's own host is stored.
  const urlPattern =
    provider === "dropbox"
      ? /^https:\/\/(www\.)?dropbox\.com\//
      : /^https:\/\/app\.box\.com\//;
  const url = result.url && urlPattern.test(result.url) ? result.url : null;
  const successSet =
    provider === "dropbox"
      ? {
          dropboxStatus: "subido",
          dropboxFileId: result.fileId,
          dropboxUrl: url,
          dropboxFolder: result.folder || null,
          dropboxError: null,
          dropboxUploadedAt: new Date(),
        }
      : {
          boxStatus: "subido",
          boxFileId: result.fileId,
          boxUrl: url,
          boxFolder: result.folder || null,
          boxError: null,
          boxUploadedAt: new Date(),
        };
  const errorSet =
    provider === "dropbox"
      ? {
          dropboxStatus: "error",
          dropboxError:
            result.error ??
            `No se ha podido subir a ${name}. Inténtalo otra vez.`,
        }
      : {
          boxStatus: "error",
          boxError:
            result.error ??
            `No se ha podido subir a ${name}. Inténtalo otra vez.`,
        };
  const [updated] = await db
    .update(schema.tickets)
    .set(result.ok ? successSet : errorSet)
    .where(eq(schema.tickets.id, id))
    .returning();
  ctx.invalidateQueries();
  return {
    ok: result.ok,
    status: result.ok ? "subido" : "error",
    alreadyExisted: result.alreadyExisted,
    error: result.ok ? null : result.error,
    ticket: updated ? await mapTicket(ctx, updated) : null,
  };
}


// --- «Enviar foto al PC» pairing ---------------------------------
// The PC creates a pairing and shows its code as a QR; the phone (same
// Muse account, this same app) scans it or types the code and uploads
// one photo; the PC polls, claims the photo and acknowledges, which
// deletes the blob and the row. Codes are random, live a few minutes,
// accept exactly one upload, and only their hashes are stored. The
// received photo is not a ticket: it enters the PC's normal review flow
// and is saved only if the user presses «Guardar ticket».
const PHOTO_TRANSFER_TTL_MS = 10 * 60 * 1000;
// After the photo arrives the PC gets a little extra time to claim it,
// even if the pairing code itself has just expired.
const PHOTO_CLAIM_GRACE_MS = 2 * 60 * 1000;
const PAIRING_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function randomPairingCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const chars = [...bytes].map(
    (byte) => PAIRING_ALPHABET[byte % PAIRING_ALPHABET.length],
  );
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

function normalizePairingCode(value: string): string {
  const compact = value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return compact.length === 8
    ? `${compact.slice(0, 4)}-${compact.slice(4)}`
    : compact;
}

type PhotoTransferRow = typeof schema.photoTransfers.$inferSelect;

async function deletePhotoTransfer(ctx: Ctx, row: PhotoTransferRow) {
  const db = ctx.db<typeof schema>();
  await db
    .delete(schema.photoTransfers)
    .where(eq(schema.photoTransfers.id, row.id));
  if (row.imageBlobKey) {
    await ctx.blobs.delete(row.imageBlobKey).catch(() => undefined);
  }
}

// Expired pairings (and their photos) never linger: every pairing action
// sweeps them first. A received photo keeps its claim grace window.
async function sweepExpiredPhotoTransfers(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.photoTransfers);
  const now = Date.now();
  for (const row of rows) {
    const deadline =
      row.expiresAt.getTime() +
      (row.status === "esperando" ? 0 : PHOTO_CLAIM_GRACE_MS);
    if (now > deadline) await deletePhotoTransfer(ctx, row);
  }
}

async function findPhotoTransferForPc(
  ctx: Ctx,
  id: string,
  pcSecret: string,
): Promise<PhotoTransferRow | null> {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select()
    .from(schema.photoTransfers)
    .where(eq(schema.photoTransfers.id, id));
  if (!row) return null;
  if (row.pcSecretHash !== (await sha256Hex(pcSecret))) return null;
  return row;
}

export const Actions = {
  analyzeTicket: defineAction({
    description:
      "Lee la foto mejorada de un ticket y extrae empresa, NIF/CIF del emisor, tipo de documento, número, fecha, hora y total; no guarda nada.",
    request: z.object({
      imageBase64: z.string().min(1).max(MAX_IMAGE_BASE64),
      mimeType: z.string().max(40),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      empresa: z.string().nullable(),
      nif: z.string().nullable(),
      tipo: z.string().nullable(),
      numero: z.string().nullable(),
      fecha: z.string().nullable(),
      hora: z.string().nullable(),
      total: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const mimeType =
        args.mimeType === "image/png" ? "image/png" : "image/jpeg";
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
      try {
        const result = await ctx.inference.complete(
          "Lee este ticket o factura en español y extrae sus datos. " +
            "La empresa es el comercio emisor del encabezado. " +
            "El NIF es el NIF/CIF del emisor impreso en el ticket (suele ir junto a la empresa o la dirección, a veces tras «NIF» o «CIF»): una letra y 8 dígitos, u 8 dígitos y una letra. No lo confundas con el número de factura ni con el teléfono. " +
            "Si el documento dice «factura simplificada», el tipo es factura simplificada; " +
            "si solo es un ticket de compra sin mención a factura, el tipo es ticket. " +
            "El número es el número de factura/ticket impreso (no el CIF, no el teléfono, no el código de barras). " +
            "La hora es la hora impresa junto a la fecha, en formato HH:MM de 24 horas. " +
            "Si un dato no se ve con claridad, devuelve null en ese campo. No inventes ningún dato.",
          {
            schema: extraction,
            images: [
              {
                dataBase64: args.imageBase64,
                mimeType,
                filename: "ticket.jpg",
                caption: "Foto de un ticket mejorada tipo escáner",
              },
            ],
            timeout_secs: 90,
          },
        );
        return { ok: true, error: null, ...result };
      } catch {
        return {
          ok: false,
          error:
            "No he podido leer los datos automáticamente. Puedes escribirlos tú en los campos.",
          empresa: null,
          nif: null,
          tipo: null,
          numero: null,
          fecha: null,
          hora: null,
          total: null,
        };
      }
    },
  }),

  listTickets: defineAction({
    description:
      "Lista los tickets guardados, del más reciente al más antiguo, con enlaces al PDF y a la imagen escaneada.",
    request: z.object({}),
    response: z.object({ tickets: z.array(ticketShape) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.tickets)
        .orderBy(desc(schema.tickets.id));
      const tickets = await Promise.all(rows.map((row) => mapTicket(ctx, row)));
      return { tickets };
    },
  }),

  saveTicket: defineAction({
    description:
      "Guarda un ticket ya confirmado por the user: el PDF, la imagen escaneada y sus datos, incluido el NIF y el contenido del QR tributario si se leyó al escanear. Si el número o el nombre ya existen y no se fuerza, no guarda y avisa del duplicado.",
    request: z.object({
      filename: z.string().trim().min(1).max(200),
      empresa: z.string().trim().max(120),
      tipo: z.string().trim().max(60),
      numero: z.string().trim().max(80),
      fecha: z
        .string()
        .trim()
        .max(10)
        .regex(/^(\d{4}-\d{2}-\d{2})?$/, "Fecha no válida"),
      hora: z
        .string()
        .trim()
        .max(5)
        .regex(/^(([01]\d|2[0-3]):[0-5]\d)?$/, "Hora no válida")
        .default(""),
      total: z.string().trim().max(40).nullable(),
      // Datos del QR tributario leído al escanear (opcionales: un
      // ticket sin QR legible se guarda igual, con ambos vacíos).
      nif: z.string().trim().max(20).default(""),
      qrContenido: z.string().trim().max(2000).default(""),
      pdfBase64: z.string().min(1).max(MAX_PDF_BASE64),
      imageBase64: z.string().min(1).max(MAX_IMAGE_BASE64),
      force: z.boolean().default(false),
    }),
    response: z.object({
      ok: z.boolean(),
      duplicateFilename: z.string().nullable(),
      ticket: ticketShape.nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const filename = cleanFilename(args.filename);

      if (!args.force) {
        const existing = await db.select().from(schema.tickets);
        const numeroKey = normalizeNumero(args.numero);
        const duplicate = existing.find(
          (row) =>
            row.filename.toLowerCase() === filename.toLowerCase() ||
            (numeroKey.length >= 4 &&
              normalizeNumero(row.numero) === numeroKey),
        );
        if (duplicate) {
          return {
            ok: false,
            duplicateFilename: duplicate.filename,
            ticket: null,
          };
        }
      }

      const stamp = crypto.randomUUID();
      const pdfBlobKey = `tickets/${stamp}.pdf`;
      const imageBlobKey = `tickets/${stamp}.jpg`;
      await ctx.blobs.put(
        pdfBlobKey,
        decodeBase64(args.pdfBase64),
        { contentType: "application/pdf" },
      );
      await ctx.blobs.put(
        imageBlobKey,
        decodeBase64(args.imageBase64),
        { contentType: "image/jpeg" },
      );

      const [inserted] = await db
        .insert(schema.tickets)
        .values({
          filename,
          empresa: args.empresa,
          tipo: args.tipo,
          numero: args.numero,
          fecha: args.fecha,
          hora: args.hora,
          total: args.total && args.total.length > 0 ? args.total : null,
          nif: args.nif.toUpperCase(),
          qrContenido: args.qrContenido,
          pdfBlobKey,
          imageBlobKey,
        })
        .returning();
      if (!inserted) {
        throw new Error("No se ha podido guardar el ticket.");
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        duplicateFilename: null,
        ticket: await mapTicket(ctx, inserted),
      };
    },
  }),

  uploadTicketToDrive: defineAction({
    description:
      "Sube el PDF de un ticket guardado a Google Drive, a TicketEscaneados/<año actual>, creando las carpetas si no existen y sin duplicar si ya está; solo se ejecuta cuando the user elige Google Drive en el menú «Subir a la nube».",
    request: z.object({
      id: z.number().int().positive(),
      pdfBase64: z.string().min(1).max(MAX_PDF_BASE64),
    }),
    response: z.object({
      ok: z.boolean(),
      status: z.string(),
      alreadyExisted: z.boolean(),
      error: z.string().nullable(),
      ticket: ticketShape.nullable(),
    }),
    privileged: [privileged.uploadTicketPdfToDrive],
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.tickets)
        .where(eq(schema.tickets.id, args.id));
      if (!row) {
        return {
          ok: false,
          status: "error",
          alreadyExisted: false,
          error: "Ese ticket ya no existe.",
          ticket: null,
        };
      }
      if (row.driveStatus === "subido") {
        return {
          ok: true,
          status: "subido",
          alreadyExisted: true,
          error: null,
          ticket: await mapTicket(ctx, row),
        };
      }
      const startedAt = row.driveStartedAt?.getTime() ?? 0;
      if (
        row.driveStatus === "subiendo" &&
        Date.now() - startedAt < DRIVE_UPLOAD_STALE_MS
      ) {
        return {
          ok: true,
          status: "subiendo",
          alreadyExisted: false,
          error: null,
          ticket: await mapTicket(ctx, row),
        };
      }

      await db
        .update(schema.tickets)
        .set({
          driveStatus: "subiendo",
          driveError: null,
          driveStartedAt: new Date(),
        })
        .where(eq(schema.tickets.id, args.id));
      ctx.invalidateQueries();

      let result: Awaited<
        ReturnType<
          typeof ctx.executePrivileged<
            typeof privileged.uploadTicketPdfToDrive
          >
        >
      >;
      try {
        result = await ctx.executePrivileged(
          privileged.uploadTicketPdfToDrive,
          {
            filename: row.filename,
            year: currentYearMadrid(),
            pdfBase64: args.pdfBase64,
          },
        );
      } catch {
        result = {
          ok: false,
          alreadyExisted: false,
          driveFileId: null,
          driveUrl: null,
          folder: "",
          error:
            "No se ha podido subir a Drive. Inténtalo otra vez en un momento.",
        };
      }

      // Only a real Drive link is stored; anything else is dropped rather
      // than shown as if it were the file's address.
      const driveUrl =
        result.driveUrl &&
        /^https:\/\/(drive|docs)\.google\.com\//.test(result.driveUrl)
          ? result.driveUrl
          : null;
      const [updated] = await db
        .update(schema.tickets)
        .set(
          result.ok
            ? {
                driveStatus: "subido",
                driveFileId: result.driveFileId,
                driveUrl,
                driveFolder: result.folder || null,
                driveError: null,
                driveUploadedAt: new Date(),
              }
            : {
                driveStatus: "error",
                driveError:
                  result.error ??
                  "No se ha podido subir a Drive. Inténtalo otra vez.",
              },
        )
        .where(eq(schema.tickets.id, args.id))
        .returning();
      ctx.invalidateQueries();
      return {
        ok: result.ok,
        status: result.ok ? "subido" : "error",
        alreadyExisted: result.alreadyExisted,
        error: result.ok ? null : result.error,
        ticket: updated ? await mapTicket(ctx, updated) : null,
      };
    },
  }),

  getCloudSettings: defineAction({
    description:
      "Dice qué nube está elegida para subir los tickets (Google Drive por defecto, Dropbox, Box o Microsoft OneDrive), si cada una está conectada de verdad y qué carpeta de destino ha elegido the user para Dropbox y para Box (vacía = raíz).",
    request: z.object({}),
    response: z.object({
      provider: cloudProviderShape,
      googleDriveConnected: z.boolean(),
      microsoftOneDriveConnected: z.boolean(),
      dropboxConnected: z.boolean(),
      boxConnected: z.boolean(),
      dropboxFolder: z.string(),
      boxFolder: z.string(),
    }),
    privileged: [privileged.getCloudConnectionStatus],
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.cloudSettings);
      // Real connection state from each connector's own status check;
      // if that check itself fails, nothing is claimed as connected.
      // Muse has no OneDrive connector, so it always reports false.
      let status = {
        googleDriveConnected: false,
        dropboxConnected: false,
        boxConnected: false,
      };
      try {
        status = await ctx.executePrivileged(
          privileged.getCloudConnectionStatus,
          {},
        );
      } catch {
        // Keep the honest all-disconnected fallback above.
      }
      return {
        provider: (row?.provider ?? "google_drive") as CloudProvider,
        googleDriveConnected: status.googleDriveConnected,
        microsoftOneDriveConnected: false,
        dropboxConnected: status.dropboxConnected,
        boxConnected: status.boxConnected,
        dropboxFolder: row?.dropboxFolder ?? "",
        boxFolder: row?.boxFolder ?? "",
      };
    },
  }),

  setCloudProvider: defineAction({
    description:
      "Guarda qué nube se usará para subir los tickets: Google Drive, Dropbox o Box. Microsoft OneDrive está anulado y no se puede elegir hasta que Muse tenga su conector.",
    request: z.object({ provider: cloudProviderShape }),
    response: z.object({ ok: z.boolean(), provider: cloudProviderShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // OneDrive anulado (the user's request): visible in the app but
      // impossible to choose until the connector exists, so the
      // choice is refused here too and the previous one stands.
      if (args.provider === "microsoft_onedrive") {
        const [row] = await db.select().from(schema.cloudSettings);
        return {
          ok: false,
          provider: (row?.provider ?? "google_drive") as CloudProvider,
        };
      }
      await db
        .insert(schema.cloudSettings)
        .values({ id: 1, provider: args.provider })
        .onConflictDoUpdate({
          target: schema.cloudSettings.id,
          set: { provider: args.provider },
        });
      ctx.invalidateQueries();
      return { ok: true, provider: args.provider };
    },
  }),

  setCloudFolder: defineAction({
    description:
      "Guarda la carpeta de destino que the user ha elegido para Dropbox o para Box (por ejemplo «Mis tickets» o «Documentos/Tickets»); vacía significa la raíz de esa nube.",
    request: z.object({
      provider: z.enum(["dropbox", "box"]),
      folder: z.string().trim().max(200),
    }),
    response: z.object({
      ok: z.boolean(),
      provider: z.enum(["dropbox", "box"]),
      folder: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const folder = normalizeFolder(args.folder);
      const set =
        args.provider === "dropbox"
          ? { dropboxFolder: folder }
          : { boxFolder: folder };
      await db
        .insert(schema.cloudSettings)
        .values({ id: 1, ...set })
        .onConflictDoUpdate({ target: schema.cloudSettings.id, set });
      ctx.invalidateQueries();
      return { ok: true, provider: args.provider, folder };
    },
  }),

  uploadTicketToOneDrive: defineAction({
    description:
      "Intenta subir el PDF de un ticket guardado a Microsoft OneDrive (sin carpeta prefijada); como Muse aún no tiene conector de OneDrive, avisa de que no está conectado sin perder el ticket ni tocar las demás nubes.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      ok: z.boolean(),
      status: z.string(),
      error: z.string().nullable(),
      ticket: ticketShape.nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.tickets)
        .where(eq(schema.tickets.id, args.id));
      if (!row) {
        return {
          ok: false,
          status: "error",
          error: "Ese ticket ya no existe.",
          ticket: null,
        };
      }
      if (row.onedriveStatus === "subido") {
        return {
          ok: true,
          status: "subido",
          error: null,
          ticket: await mapTicket(ctx, row),
        };
      }
      // No OneDrive connector exists in Muse (only Outlook mail,
      // calendar and contacts), so no upload can happen. Say so plainly
      // and record it on the ticket; the ticket stays saved in the app
      // and its Drive state is untouched, so switching back to Google
      // Drive works exactly as before.
      const error =
        "Microsoft OneDrive no está conectado: Muse todavía no tiene conector de OneDrive, así que no se ha subido nada. Tu ticket sigue guardado en la app; elige Google Drive en el engranaje para subirlo ahora.";
      const [updated] = await db
        .update(schema.tickets)
        .set({ onedriveStatus: "error", onedriveError: error })
        .where(eq(schema.tickets.id, args.id))
        .returning();
      ctx.invalidateQueries();
      return {
        ok: false,
        status: "error",
        error,
        ticket: updated ? await mapTicket(ctx, updated) : null,
      };
    },
  }),

  uploadTicketToDropbox: defineAction({
    description:
      "Sube el PDF de un ticket guardado a Dropbox, a la carpeta de destino que the user haya elegido en el engranaje (vacía = raíz, creándola si no existe y sin duplicar si ya está); si Dropbox no está conectado, avisa en rojo sin perder el ticket. Solo se ejecuta cuando the user elige Dropbox en el menú «Subir a la nube».",
    request: z.object({
      id: z.number().int().positive(),
      pdfBase64: z.string().min(1).max(MAX_PDF_BASE64),
    }),
    response: z.object({
      ok: z.boolean(),
      status: z.string(),
      alreadyExisted: z.boolean(),
      error: z.string().nullable(),
      ticket: ticketShape.nullable(),
    }),
    privileged: [privileged.uploadTicketPdfToDropbox],
    async handler(ctx, args) {
      return uploadToDropboxOrBox(ctx, "dropbox", args.id, args.pdfBase64);
    },
  }),

  uploadTicketToBox: defineAction({
    description:
      "Sube el PDF de un ticket guardado a Box, a la carpeta de destino que the user haya elegido en el engranaje (vacía = raíz, creándola si no existe y sin duplicar si ya está); si Box no está conectado, avisa en rojo sin perder el ticket. Solo se ejecuta cuando the user elige Box en el menú «Subir a la nube».",
    request: z.object({
      id: z.number().int().positive(),
      pdfBase64: z.string().min(1).max(MAX_PDF_BASE64),
    }),
    response: z.object({
      ok: z.boolean(),
      status: z.string(),
      alreadyExisted: z.boolean(),
      error: z.string().nullable(),
      ticket: ticketShape.nullable(),
    }),
    privileged: [privileged.uploadTicketPdfToBox],
    async handler(ctx, args) {
      return uploadToDropboxOrBox(ctx, "box", args.id, args.pdfBase64);
    },
  }),

  deleteLocalTickets: defineAction({
    description:
      "Borra de la app todos los tickets guardados solo en local (los que aún no están subidos a ninguna nube), con su PDF e imagen; los tickets ya subidos a Drive, Dropbox o Box y sus archivos en la nube quedan intactos. Solo se ejecuta cuando the user lo confirma con «Aceptar» en «Configuración».",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      deletedCount: z.number(),
      skippedUploadingCount: z.number(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.tickets);
      // Local = not uploaded to any cloud yet (the «Tickets guardados»
      // category). A ticket mid-upload is left alone so the upload can
      // finish and land it in «Tickets en la nube» instead of deleting
      // it under the upload.
      const statuses = (row: TicketRow) => [
        row.driveStatus,
        row.dropboxStatus,
        row.boxStatus,
        row.onedriveStatus,
      ];
      const local = rows.filter(
        (row) => !statuses(row).includes("subido"),
      );
      const deletable = local.filter(
        (row) => !statuses(row).includes("subiendo"),
      );
      for (const row of deletable) {
        await db
          .delete(schema.tickets)
          .where(eq(schema.tickets.id, row.id));
        await ctx.blobs.delete(row.pdfBlobKey).catch(() => undefined);
        await ctx.blobs.delete(row.imageBlobKey).catch(() => undefined);
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        deletedCount: deletable.length,
        skippedUploadingCount: local.length - deletable.length,
      };
    },
  }),

  deleteTicket: defineAction({
    description: "Elimina un ticket guardado junto con su PDF y su imagen.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.tickets)
        .where(eq(schema.tickets.id, args.id));
      if (!row) return { ok: false };
      await db
        .delete(schema.tickets)
        .where(eq(schema.tickets.id, args.id));
      await ctx.blobs.delete(row.pdfBlobKey).catch(() => undefined);
      await ctx.blobs.delete(row.imageBlobKey).catch(() => undefined);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  createPhotoTransfer: defineAction({
    description:
      "Crea un emparejamiento temporal para que el móvil envíe la foto del ticket a este PC: devuelve el código que se muestra como QR y caduca en diez minutos.",
    request: z.object({}),
    response: z.object({
      transferId: z.string(),
      pcSecret: z.string(),
      code: z.string(),
      expiresAt: z.string(),
    }),
    async handler(ctx) {
      await sweepExpiredPhotoTransfers(ctx);
      const db = ctx.db<typeof schema>();
      const id = crypto.randomUUID();
      const pcSecret = crypto.randomUUID() + crypto.randomUUID();
      const code = randomPairingCode();
      const expiresAt = new Date(Date.now() + PHOTO_TRANSFER_TTL_MS);
      await db.insert(schema.photoTransfers).values({
        id,
        codeHash: await sha256Hex(code),
        pcSecretHash: await sha256Hex(pcSecret),
        status: "esperando",
        expiresAt,
      });
      return { transferId: id, pcSecret, code, expiresAt: expiresAt.toISOString() };
    },
  }),

  getPhotoTransfer: defineAction({
    description:
      "Dice si el móvil ya ha enviado la foto de este emparejamiento (esperando, recibida o caducada); lo usa el PC mientras espera.",
    request: z.object({
      transferId: z.string().min(1).max(80),
      pcSecret: z.string().min(1).max(120),
    }),
    response: z.object({
      status: z.enum(["esperando", "recibida", "entregada", "caducada"]),
      expiresAt: z.string().nullable(),
    }),
    async handler(ctx, args) {
      await sweepExpiredPhotoTransfers(ctx);
      const row = await findPhotoTransferForPc(ctx, args.transferId, args.pcSecret);
      if (!row) return { status: "caducada" as const, expiresAt: null };
      if (row.status === "esperando" && Date.now() > row.expiresAt.getTime()) {
        await deletePhotoTransfer(ctx, row);
        return { status: "caducada" as const, expiresAt: null };
      }
      return { status: row.status, expiresAt: row.expiresAt.toISOString() };
    },
  }),

  claimPhotoTransfer: defineAction({
    description:
      "Entrega al PC la foto enviada desde el móvil para seguir el flujo normal de recorte y datos; no guarda ningún ticket.",
    request: z.object({
      transferId: z.string().min(1).max(80),
      pcSecret: z.string().min(1).max(120),
    }),
    response: z.object({
      ok: z.boolean(),
      status: z.enum(["esperando", "recibida", "entregada", "caducada"]),
      imageUrl: z.string().nullable(),
    }),
    async handler(ctx, args) {
      await sweepExpiredPhotoTransfers(ctx);
      const row = await findPhotoTransferForPc(ctx, args.transferId, args.pcSecret);
      if (!row || !row.imageBlobKey || row.status === "esperando") {
        return {
          ok: false,
          status: row ? row.status : ("caducada" as const),
          imageUrl: null,
        };
      }
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.photoTransfers)
        .set({ status: "entregada" })
        .where(eq(schema.photoTransfers.id, row.id));
      return {
        ok: true,
        status: "entregada" as const,
        imageUrl: await blobUrl(ctx, row.imageBlobKey),
      };
    },
  }),

  finishPhotoTransfer: defineAction({
    description:
      "Cierra el emparejamiento con el móvil (foto ya recibida en el PC o cancelación) y borra la foto temporal y el código.",
    request: z.object({
      transferId: z.string().min(1).max(80),
      pcSecret: z.string().min(1).max(120),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const row = await findPhotoTransferForPc(ctx, args.transferId, args.pcSecret);
      if (row) await deletePhotoTransfer(ctx, row);
      return { ok: true };
    },
  }),

  checkPhotoTransferCode: defineAction({
    description:
      "Comprueba en el móvil que el código del QR del PC sigue vigente antes de hacer la foto.",
    request: z.object({ code: z.string().trim().min(4).max(20) }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      expiresAt: z.string().nullable(),
    }),
    async handler(ctx, args) {
      await sweepExpiredPhotoTransfers(ctx);
      const db = ctx.db<typeof schema>();
      const codeHash = await sha256Hex(normalizePairingCode(args.code));
      const [row] = await db
        .select()
        .from(schema.photoTransfers)
        .where(eq(schema.photoTransfers.codeHash, codeHash));
      if (!row || row.status !== "esperando" || Date.now() > row.expiresAt.getTime()) {
        return {
          ok: false,
          error:
            "Ese código ya no vale: puede haber caducado o haberse usado. Genera otro en el PC.",
          expiresAt: null,
        };
      }
      return { ok: true, error: null, expiresAt: row.expiresAt.toISOString() };
    },
  }),

  uploadPhotoFromMobile: defineAction({
    description:
      "Envía desde el móvil la foto del ticket al PC emparejado con ese código; el código se invalida tras este único uso y la foto no se guarda como ticket.",
    request: z.object({
      code: z.string().trim().min(4).max(20),
      imageBase64: z.string().min(1).max(MAX_IMAGE_BASE64),
      mimeType: z.string().max(40),
    }),
    response: z.object({ ok: z.boolean(), error: z.string().nullable() }),
    async handler(ctx, args) {
      await sweepExpiredPhotoTransfers(ctx);
      const db = ctx.db<typeof schema>();
      const codeHash = await sha256Hex(normalizePairingCode(args.code));
      const [row] = await db
        .select()
        .from(schema.photoTransfers)
        .where(eq(schema.photoTransfers.codeHash, codeHash));
      if (!row || row.status !== "esperando" || Date.now() > row.expiresAt.getTime()) {
        return {
          ok: false,
          error:
            "Ese código ya no vale: puede haber caducado o haberse usado. Genera otro en el PC y vuelve a intentarlo.",
        };
      }
      const imageBlobKey = `photo-transfers/${row.id}.jpg`;
      await ctx.blobs.put(imageBlobKey, decodeBase64(args.imageBase64), {
        contentType: "image/jpeg",
      });
      // Single use: from here the code accepts no further upload.
      await db
        .update(schema.photoTransfers)
        .set({ status: "recibida", imageBlobKey })
        .where(eq(schema.photoTransfers.id, row.id));
      ctx.invalidateQueries();
      return { ok: true, error: null };
    },
  }),
} satisfies ActionsModule;
