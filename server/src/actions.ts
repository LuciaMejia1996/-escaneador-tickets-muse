// Actions for the ticket scanner.
//
// Flow: the client photographs a ticket, enhances it scanner-style on a
// canvas, sends the enhanced JPEG to `analyzeTicket` (reader.ts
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
// menu it deploys does it run; that per-ticket choice never changes the
// gear configuration. cloud.ts files the PDF: Drive keeps its configured
// TicketEscaneados/<current year>/, while Dropbox and Box use the
// destination folder the user wrote in the gear menu (empty = its root).
// The result state/link is stored on the ticket row.

import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction } from "./action";
import { blobs } from "./blobs";
import {
  PROVIDERS,
  disconnect,
  isConnected,
  uploadPdf,
  type Provider,
} from "./cloud";
import { config } from "./config";
import { db } from "./db";
import { sweepExpiredTickets, ticketExpiresAt, uploadInFlight } from "./expiry";
import { LIMITS } from "./limits";
import { readTicket } from "./reader";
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
  // Cuándo se borrará solo; null si ya está en la nube.
  expiresAt: z.string().nullable(),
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

function mapTicket(row: TicketRow) {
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
    pdfUrl: blobs.url(row.pdfBlobKey),
    imageUrl: blobs.url(row.imageBlobKey),
    createdAt: row.createdAt.toISOString(),
    expiresAt: ticketExpiresAt(row)?.toISOString() ?? null,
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

function normalizeNumero(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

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

const COLUMN_PREFIX = {
  google_drive: "drive",
  dropbox: "dropbox",
  box: "box",
} as const satisfies Record<Provider, string>;

// Only a real link on that cloud's own host is stored.
const FILE_URL: Record<Provider, RegExp> = {
  google_drive: /^https:\/\/(drive|docs)\.google\.com\//,
  dropbox: /^https:\/\/(www\.)?dropbox\.com\//,
  box: /^https:\/\/app\.box\.com\//,
};

async function destinationFolder(provider: Provider): Promise<string> {
  if (provider === "google_drive") {
    return `TicketEscaneados/${currentYearMadrid()}`;
  }
  const [settings] = await db.select().from(schema.cloudSettings);
  return normalizeFolder(
    (provider === "dropbox" ? settings?.dropboxFolder : settings?.boxFolder) ??
      "",
  );
}

// --- «Enviar foto al PC» pairing ---------------------------------
// The PC creates a pairing and shows its code as a QR; the phone (same
// session, this same app) scans it or types the code and uploads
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

async function deletePhotoTransfer(row: PhotoTransferRow) {
  await db
    .delete(schema.photoTransfers)
    .where(eq(schema.photoTransfers.id, row.id));
  if (row.imageBlobKey) {
    await blobs.delete(row.imageBlobKey).catch(() => undefined);
  }
}

// Expired pairings (and their photos) never linger: every pairing action
// sweeps them first. A received photo keeps its claim grace window.
export async function sweepExpiredPhotoTransfers() {
  const rows = await db.select().from(schema.photoTransfers);
  const now = Date.now();
  for (const row of rows) {
    const deadline =
      row.expiresAt.getTime() +
      (row.status === "esperando" ? 0 : PHOTO_CLAIM_GRACE_MS);
    if (now > deadline) await deletePhotoTransfer(row);
  }
}

async function findPhotoTransferForPc(
  id: string,
  pcSecret: string,
): Promise<PhotoTransferRow | null> {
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
    async handler(args) {
      const mimeType =
        args.mimeType === "image/png" ? "image/png" : "image/jpeg";
      try {
        const result = await readTicket(args.imageBase64, mimeType);
        return { ok: true, error: null, ...result };
      } catch (error) {
        console.error("No se ha podido leer el ticket:", error);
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
    async handler() {
      await sweepExpiredTickets();
      const rows = await db
        .select()
        .from(schema.tickets)
        .orderBy(desc(schema.tickets.id));
      return { tickets: rows.map(mapTicket) };
    },
  }),

  saveTicket: defineAction({
    description:
      "Guarda un ticket ya confirmado por the user: el PDF, la imagen escaneada y sus datos, incluido el NIF y el contenido del QR tributario si se leyó al escanear. Si el número o el nombre ya existen y no se fuerza, no guarda y avisa del duplicado.",
    request: z.object({
      filename: z.string().trim().min(1).max(LIMITS.filename),
      empresa: z.string().trim().max(LIMITS.empresa),
      tipo: z.string().trim().max(LIMITS.tipo),
      numero: z.string().trim().max(LIMITS.numero),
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
      total: z.string().trim().max(LIMITS.total).nullable(),
      // Datos del QR tributario leído al escanear (opcionales: un
      // ticket sin QR legible se guarda igual, con ambos vacíos).
      nif: z.string().trim().max(LIMITS.nif).default(""),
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
    async handler(args) {
      await sweepExpiredTickets();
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
      await blobs.put(pdfBlobKey, Buffer.from(args.pdfBase64, "base64"));
      await blobs.put(imageBlobKey, Buffer.from(args.imageBase64, "base64"));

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
      return {
        ok: true,
        duplicateFilename: null,
        ticket: mapTicket(inserted),
      };
    },
  }),

  uploadTicket: defineAction({
    description:
      "Sube el PDF de un ticket guardado a la nube elegida en el menú «Subir a la nube», creando la carpeta si no existe y sin duplicar si ya está; si esa nube no está conectada, avisa sin perder el ticket.",
    request: z.object({
      id: z.number().int().positive(),
      provider: z.enum(PROVIDERS),
    }),
    response: z.object({
      ok: z.boolean(),
      status: z.string(),
      alreadyExisted: z.boolean(),
      error: z.string().nullable(),
      ticket: ticketShape.nullable(),
    }),
    async handler({ id, provider }) {
      await sweepExpiredTickets();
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
      const prefix = COLUMN_PREFIX[provider];
      const status = row[`${prefix}Status`];
      // Una subida atascada se puede reintentar; la comprobación del
      // nombre en la nube evita duplicar el fichero.
      const inFlight = uploadInFlight(status, row[`${prefix}StartedAt`]);
      if (status === "subido" || inFlight) {
        return {
          ok: true,
          status,
          alreadyExisted: status === "subido",
          error: null,
          ticket: mapTicket(row),
        };
      }

      await db
        .update(schema.tickets)
        .set({
          [`${prefix}Status`]: "subiendo",
          [`${prefix}Error`]: null,
          [`${prefix}StartedAt`]: new Date(),
        })
        .where(eq(schema.tickets.id, id));

      const pdf = await blobs.read(row.pdfBlobKey).catch(() => null);
      const result = pdf
        ? await uploadPdf(
            provider,
            await destinationFolder(provider),
            row.filename,
            pdf,
          )
        : {
            ok: false,
            alreadyExisted: false,
            fileId: null,
            url: null,
            folder: "",
            error: "El PDF del ticket no se ha podido leer para subirlo.",
          };

      const [updated] = await db
        .update(schema.tickets)
        .set(
          result.ok
            ? {
                [`${prefix}Status`]: "subido",
                [`${prefix}FileId`]: result.fileId,
                [`${prefix}Url`]:
                  result.url && FILE_URL[provider].test(result.url)
                    ? result.url
                    : null,
                [`${prefix}Folder`]: result.folder || null,
                [`${prefix}Error`]: null,
                [`${prefix}UploadedAt`]: new Date(),
              }
            : {
                [`${prefix}Status`]: "error",
                [`${prefix}Error`]: result.error,
              },
        )
        .where(eq(schema.tickets.id, id))
        .returning();
      return {
        ok: result.ok,
        status: result.ok ? "subido" : "error",
        alreadyExisted: result.alreadyExisted,
        error: result.error,
        ticket: updated ? mapTicket(updated) : null,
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
      passwordProtected: z.boolean(),
    }),
    async handler() {
      const [row] = await db.select().from(schema.cloudSettings);
      const [googleDrive, dropbox, box] = await Promise.all(
        PROVIDERS.map(isConnected),
      );
      return {
        provider: (row?.provider ?? "google_drive") as CloudProvider,
        googleDriveConnected: googleDrive ?? false,
        microsoftOneDriveConnected: false,
        dropboxConnected: dropbox ?? false,
        boxConnected: box ?? false,
        dropboxFolder: row?.dropboxFolder ?? "",
        boxFolder: row?.boxFolder ?? "",
        passwordProtected: Boolean(config.password),
      };
    },
  }),

  setCloudProvider: defineAction({
    description:
      "Guarda qué nube se usará para subir los tickets: Google Drive, Dropbox o Box. Microsoft OneDrive está anulado y no se puede elegir.",
    request: z.object({ provider: cloudProviderShape }),
    response: z.object({ ok: z.boolean(), provider: cloudProviderShape }),
    async handler(args) {
      // OneDrive anulado (the user's request): visible in the app but
      // impossible to choose until its connection is implemented, so the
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
    async handler(args) {
      const folder = normalizeFolder(args.folder);
      const set =
        args.provider === "dropbox"
          ? { dropboxFolder: folder }
          : { boxFolder: folder };
      await db
        .insert(schema.cloudSettings)
        .values({ id: 1, ...set })
        .onConflictDoUpdate({ target: schema.cloudSettings.id, set });
      return { ok: true, provider: args.provider, folder };
    },
  }),

  disconnectCloud: defineAction({
    description:
      "Olvida la conexión con una nube; los tickets ya subidos no se tocan.",
    request: z.object({ provider: z.enum(PROVIDERS) }),
    response: z.object({ ok: z.boolean() }),
    async handler({ provider }) {
      await disconnect(provider);
      return { ok: true };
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
    async handler() {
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
        await blobs.delete(row.pdfBlobKey).catch(() => undefined);
        await blobs.delete(row.imageBlobKey).catch(() => undefined);
      }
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
    async handler(args) {
      const [row] = await db
        .select()
        .from(schema.tickets)
        .where(eq(schema.tickets.id, args.id));
      if (!row) return { ok: false };
      await db
        .delete(schema.tickets)
        .where(eq(schema.tickets.id, args.id));
      await blobs.delete(row.pdfBlobKey).catch(() => undefined);
      await blobs.delete(row.imageBlobKey).catch(() => undefined);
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
    async handler() {
      await sweepExpiredPhotoTransfers();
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
    async handler(args) {
      await sweepExpiredPhotoTransfers();
      const row = await findPhotoTransferForPc(args.transferId, args.pcSecret);
      if (!row) return { status: "caducada" as const, expiresAt: null };
      if (row.status === "esperando" && Date.now() > row.expiresAt.getTime()) {
        await deletePhotoTransfer(row);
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
    async handler(args) {
      await sweepExpiredPhotoTransfers();
      const row = await findPhotoTransferForPc(args.transferId, args.pcSecret);
      if (!row || !row.imageBlobKey || row.status === "esperando") {
        return {
          ok: false,
          status: row ? row.status : ("caducada" as const),
          imageUrl: null,
        };
      }
      await db
        .update(schema.photoTransfers)
        .set({ status: "entregada" })
        .where(eq(schema.photoTransfers.id, row.id));
      return {
        ok: true,
        status: "entregada" as const,
        imageUrl: blobs.url(row.imageBlobKey),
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
    async handler(args) {
      const row = await findPhotoTransferForPc(args.transferId, args.pcSecret);
      if (row) await deletePhotoTransfer(row);
      return { ok: true };
    },
  }),

  checkPhotoTransferCode: defineAction({
    description:
      "Comprueba en el móvil que el código del QR del PC sigue vigente antes de hacer la foto.",
    request: z.object({ code: z.string().trim().min(4).max(LIMITS.codigo) }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      expiresAt: z.string().nullable(),
    }),
    async handler(args) {
      await sweepExpiredPhotoTransfers();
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
      code: z.string().trim().min(4).max(LIMITS.codigo),
      imageBase64: z.string().min(1).max(MAX_IMAGE_BASE64),
      mimeType: z.string().max(40),
    }),
    response: z.object({ ok: z.boolean(), error: z.string().nullable() }),
    async handler(args) {
      await sweepExpiredPhotoTransfers();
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
      await blobs.put(imageBlobKey, Buffer.from(args.imageBase64, "base64"));
      // Single use: from here the code accepts no further upload.
      await db
        .update(schema.photoTransfers)
        .set({ status: "recibida", imageBlobKey })
        .where(eq(schema.photoTransfers.id, row.id));
      return { ok: true, error: null };
    },
  }),
};
