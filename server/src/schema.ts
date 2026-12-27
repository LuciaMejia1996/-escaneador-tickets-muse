// Drizzle schema for the ticket scanner.
//
// One row per ticket the user explicitly confirmed saving. The PDF and the
// scanner-enhanced image live in blob storage; only their keys are kept here.

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const tickets = sqliteTable("tickets", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  filename: text("filename").notNull(),
  empresa: text("empresa").notNull().default(""),
  tipo: text("tipo").notNull().default(""),
  numero: text("numero").notNull().default(""),
  // Document date printed on the ticket, ISO yyyy-mm-dd; empty when unknown.
  fecha: text("fecha").notNull().default(""),
  // Time printed on the ticket, HH:MM (24h); empty when unknown. Part of
  // the filename after the date so two tickets from the same day differ.
  hora: text("hora").notNull().default(""),
  total: text("total"),
  // NIF/CIF del emisor leído del QR tributario del ticket (VeriFactu /
  // TicketBAI) cuando lo trae; editable en la revisión antes de
  // guardar. qrContenido es el contenido completo de ese QR, tal cual
  // se leyó, como respaldo de los datos exactos que aportó. Ambos
  // quedan '' en tickets sin QR tributario legible.
  nif: text("nif").notNull().default(""),
  qrContenido: text("qr_contenido").notNull().default(""),
  pdfBlobKey: text("pdf_blob_key").notNull(),
  imageBlobKey: text("image_blob_key").notNull(),
  // Google Drive upload state, only ever set when the user chooses Drive
  // in «Subir a la nube»: '' | 'subiendo' | 'subido' | 'error'.
  // driveFolder is like "TicketEscaneados/2026" (year at upload time).
  driveStatus: text("drive_status").notNull().default(""),
  driveFileId: text("drive_file_id"),
  driveUrl: text("drive_url"),
  driveFolder: text("drive_folder"),
  driveError: text("drive_error"),
  driveStartedAt: integer("drive_started_at", { mode: "timestamp_ms" }),
  driveUploadedAt: integer("drive_uploaded_at", { mode: "timestamp_ms" }),
  // Microsoft OneDrive state, mirroring Drive's. The OneDrive
  // connection is not implemented, so this stays ''; the columns exist
  // so the option is ready the day it is.
  onedriveStatus: text("onedrive_status").notNull().default(""),
  onedriveFileId: text("onedrive_file_id"),
  onedriveUrl: text("onedrive_url"),
  onedriveFolder: text("onedrive_folder"),
  onedriveError: text("onedrive_error"),
  onedriveUploadedAt: integer("onedrive_uploaded_at", {
    mode: "timestamp_ms",
  }),
  // Dropbox state, mirroring Drive's ('' | 'subiendo' | 'subido' |
  // 'error'). Until the user connects
  // it, uploads record the honest «sin conectar» error. When connected,
  // the PDF goes to the destination folder the user chose for Dropbox
  // (cloud_settings.dropbox_folder; empty = root).
  dropboxStatus: text("dropbox_status").notNull().default(""),
  dropboxFileId: text("dropbox_file_id"),
  dropboxUrl: text("dropbox_url"),
  dropboxFolder: text("dropbox_folder"),
  dropboxError: text("dropbox_error"),
  dropboxStartedAt: integer("dropbox_started_at", { mode: "timestamp_ms" }),
  dropboxUploadedAt: integer("dropbox_uploaded_at", {
    mode: "timestamp_ms",
  }),
  // Box state, same shape; destination is the user's chosen Box folder
  // (cloud_settings.box_folder; empty = root).
  boxStatus: text("box_status").notNull().default(""),
  boxFileId: text("box_file_id"),
  boxUrl: text("box_url"),
  boxFolder: text("box_folder"),
  boxError: text("box_error"),
  boxStartedAt: integer("box_started_at", { mode: "timestamp_ms" }),
  boxUploadedAt: integer("box_uploaded_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Where uploads go, chosen by the user in the gear menu («Configuración de
// la nube»). One row (id 1). Google Drive is the configured default,
// filing into TicketEscaneados/<año>; Dropbox and Box have
// NO preset folder — the user writes her own destination
// folder for each (dropboxFolder/boxFolder, '' = the root, created if
// missing, no year subfolder imposed); Microsoft OneDrive
// cannot be chosen until its connection is implemented.
export const cloudSettings = sqliteTable("cloud_settings", {
  id: integer("id").primaryKey(),
  provider: text("provider", {
    enum: ["google_drive", "microsoft_onedrive", "dropbox", "box"],
  })
    .notNull()
    .default("google_drive"),
  // User-chosen destination folders, e.g. "Mis tickets" or
  // "Documentos/Tickets"; empty means the cloud's root.
  dropboxFolder: text("dropbox_folder").notNull().default(""),
  boxFolder: text("box_folder").notNull().default(""),
});

// «Enviar foto al PC» pairing (PC shows a QR, the phone sends the
// photo). One short-lived row per pairing: only hashes of the pairing
// code and of the PC session secret are stored. Status moves
// esperando → recibida → entregada; the code accepts exactly one upload,
// expires after a few minutes, and the photo blob is deleted once the PC
// acknowledges receipt (or when the pairing expires). The received photo
// is NOT a saved ticket: it only enters the normal review flow on the PC,
// and nothing is saved until the user presses «Guardar ticket».
export const photoTransfers = sqliteTable("photo_transfers", {
  id: text("id").primaryKey(),
  codeHash: text("code_hash").notNull(),
  pcSecretHash: text("pc_secret_hash").notNull(),
  status: text("status", {
    enum: ["esperando", "recibida", "entregada"],
  })
    .notNull()
    .default("esperando"),
  imageBlobKey: text("image_blob_key"),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Tokens OAuth de cada nube conectada desde el engranaje. Dan acceso a la
// nube del usuario: DATA_DIR debe tratarse como información privada.
export const cloudTokens = sqliteTable("cloud_tokens", {
  provider: text("provider", {
    enum: ["google_drive", "dropbox", "box"],
  }).primaryKey(),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token"),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
});
