// Los tickets que solo están en la app son temporales: se borran a las 12
// horas de guardarlos. Los que ya están en alguna nube no caducan.
import { eq, lte } from "drizzle-orm";
import { blobs } from "./blobs";
import { db } from "./db";
import * as schema from "./schema";

type TicketRow = typeof schema.tickets.$inferSelect;

const TICKET_TTL_MS = 12 * 60 * 60 * 1000;

// Una subida en curso más antigua que esto sin resultado se da por
// atascada: se puede reintentar y deja de proteger al ticket.
const UPLOAD_STALE_MS = 10 * 60 * 1000;

export const uploadInFlight = (status: string, startedAt: Date | null) =>
  status === "subiendo" &&
  Date.now() - (startedAt?.getTime() ?? 0) < UPLOAD_STALE_MS;

const inCloud = (row: TicketRow) =>
  [row.driveStatus, row.dropboxStatus, row.boxStatus, row.onedriveStatus]
    .includes("subido");

const uploading = (row: TicketRow) =>
  uploadInFlight(row.driveStatus, row.driveStartedAt) ||
  uploadInFlight(row.dropboxStatus, row.dropboxStartedAt) ||
  uploadInFlight(row.boxStatus, row.boxStartedAt);

export const ticketExpiresAt = (row: TicketRow): Date | null =>
  inCloud(row) ? null : new Date(row.createdAt.getTime() + TICKET_TTL_MS);

export async function sweepExpiredTickets(): Promise<void> {
  // Consulta y borrado van seguidos, sin esperas: ninguna subida puede
  // empezar entre medias.
  const expired = db
    .select()
    .from(schema.tickets)
    .where(lte(schema.tickets.createdAt, new Date(Date.now() - TICKET_TTL_MS)))
    .all()
    .filter((row) => !inCloud(row) && !uploading(row));
  for (const row of expired) {
    db.delete(schema.tickets).where(eq(schema.tickets.id, row.id)).run();
  }
  for (const key of expired.flatMap((r) => [r.pdfBlobKey, r.imageBlobKey])) {
    await blobs
      .delete(key)
      .catch((error) => console.error(`No se ha podido borrar ${key}:`, error));
  }
}
