// Vuelve a mostrar en la app los tickets que ya están en la carpeta de la
// nube: al conectarla, al elegir su carpeta y cuando el usuario lo pide.
import { eq, or } from "drizzle-orm";
import { blobs } from "./blobs";
import {
  downloadPdf,
  linkedProviders,
  listPdfs,
  readsDropbox,
  safeFileUrl,
  COLUMN_PREFIX,
  type Provider,
} from "./cloud";
import { db } from "./db";
import * as schema from "./schema";

type TicketRow = typeof schema.tickets.$inferSelect;

const NIF = /^([a-z]\d{7}[a-z0-9]|\d{8}[a-z])$/;
const TIPOS =
  /(?:^|-)(factura-simplificada|factura-completa|factura|ticket|tique|recibo|albaran|presupuesto|abono|justificante)(?=-|$)/;

/** Datos que lleva el nombre «empresa-nif-tipo-número-DD-MM-AAAA-HH-MM.pdf». */
export function parseFilename(filename: string) {
  let rest = filename.replace(/\.pdf$/i, "").toLowerCase();
  let fecha = "";
  let hora = "";
  const date = rest.match(
    /-?(0[1-9]|[12]\d|3[01])-(0[1-9]|1[0-2])-(\d{4})(?:-([01]\d|2[0-3])-([0-5]\d))?$/,
  );
  if (date) {
    fecha = `${date[3]}-${date[2]}-${date[1]}`;
    if (date[4]) hora = `${date[4]}:${date[5]}`;
    rest = rest.slice(0, date.index);
  }
  let empresa = "";
  let nif = "";
  const words = rest.split("-").filter(Boolean);
  const at = words.findIndex((word) => NIF.test(word));
  if (at >= 0) {
    empresa = words.slice(0, at).join(" ");
    nif = words[at]!.toUpperCase();
    rest = words.slice(at + 1).join("-");
  } else {
    rest = words.join("-");
  }
  let tipo = "";
  let numero = rest;
  const known = rest.match(TIPOS);
  if (known) {
    empresa ||= rest.slice(0, known.index).replace(/-/g, " ");
    tipo = known[1]!.replace(/-/g, " ");
    numero = rest.slice(known.index! + known[0].length).replace(/^-/, "");
  } else if (!empresa) {
    const name = rest.match(/^[^\d]*(?=-|$)/)?.[0] ?? "";
    empresa = name.replace(/-/g, " ");
    numero = rest.slice(name.length).replace(/^-/, "");
  }
  return {
    empresa: empresa.replace(/(^| )\p{L}/gu, (start) => start.toUpperCase()),
    nif,
    tipo,
    numero: numero.toUpperCase(),
    fecha,
    hora,
    total: null as string | null,
  };
}

/** Añade a la lista lo que falte; devuelve cuántos tickets son nuevos. */
export async function importTickets(
  provider: Provider,
  folder: string,
): Promise<number> {
  const files = (await listPdfs(provider, folder)).filter(
    // En Drive la carpeta es solo para tickets. En Dropbox puede haber
    // otros PDF: solo valen los que tienen nombre de ticket, con su fecha.
    (file) => provider === "google_drive" || parseFilename(file.filename).fecha,
  );
  files.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const prefix = COLUMN_PREFIX[provider];
  // Sin esperas dentro: dos lecturas a la vez no pueden duplicar nada.
  return db.transaction((tx) => {
    const rows = tx.select().from(schema.tickets).all();
    let added = 0;
    for (const file of files) {
      const inCloud = {
        [`${prefix}Status`]: "subido",
        [`${prefix}FileId`]: file.fileId,
        [`${prefix}Url`]: safeFileUrl(provider, file.url),
        [`${prefix}Folder`]: file.folder || null,
        [`${prefix}Error`]: null,
        [`${prefix}UploadedAt`]: file.createdAt,
      };
      const name = file.filename.toLowerCase();
      const known =
        rows.find((row) => row[`${prefix}FileId`] === file.fileId) ??
        rows.find((row) => row.filename.toLowerCase() === name);
      if (known) {
        const status = known[`${prefix}Status`];
        if (status !== "subido" && status !== "subiendo") {
          tx.update(schema.tickets)
            .set(inCloud)
            .where(eq(schema.tickets.id, known.id))
            .run();
        }
        continue;
      }
      const stamp = crypto.randomUUID();
      rows.push(
        tx
          .insert(schema.tickets)
          .values({
            ...parseFilename(file.filename),
            ...file.fields,
            filename: file.filename,
            pdfBlobKey: `tickets/${stamp}.pdf`,
            imageBlobKey: `tickets/${stamp}.jpg`,
            createdAt: file.createdAt,
            ...inCloud,
          })
          .returning()
          .get(),
      );
      added++;
    }
    return added;
  });
}

/** La imagen del escaneo va dentro del PDF tal cual (client/src/pdf.ts). */
function jpegFromPdf(pdf: Buffer): Buffer | null {
  const head = pdf
    .subarray(0, 4096)
    .toString("latin1")
    .match(/\/DCTDecode \/Length (\d+) >>\nstream\n/);
  if (!head) return null;
  const start = head.index! + head[0].length;
  return pdf.subarray(start, start + Number(head[1]));
}

/** La nube de la que se puede traer el PDF de un ticket, si la hay. */
export function restoreSource(
  row: TicketRow,
  dropboxReadable: boolean,
): { provider: Provider; fileId: string } | null {
  if (row.driveStatus === "subido" && row.driveFileId) {
    return { provider: "google_drive", fileId: row.driveFileId };
  }
  if (dropboxReadable && row.dropboxStatus === "subido" && row.dropboxFileId) {
    return { provider: "dropbox", fileId: row.dropboxFileId };
  }
  return null;
}

const restoring = new Map<number, Promise<void>>();

/** Lee un fichero de un ticket; si falta aquí, lo trae de la nube. */
export async function readTicketBlob(key: string): Promise<Buffer | null> {
  const local = await blobs.read(key).catch(() => null);
  if (local) return local;
  const [row] = await db
    .select()
    .from(schema.tickets)
    .where(
      or(eq(schema.tickets.pdfBlobKey, key), eq(schema.tickets.imageBlobKey, key)),
    );
  if (!row) return null;
  const [linked, dropboxReadable] = await Promise.all([
    linkedProviders(),
    readsDropbox(),
  ]);
  const source = restoreSource(
    // Una nube quitada no sirve para traer nada.
    linked.has("google_drive") ? row : { ...row, driveStatus: "" },
    dropboxReadable,
  );
  if (!source) return null;
  // Con el PDF ya aquí, si falta la imagen es que no se pudo sacar de él.
  if (key === row.imageBlobKey && blobs.url(row.pdfBlobKey)) return null;
  let pending = restoring.get(row.id);
  if (!pending) {
    pending = (async () => {
      const pdf = await downloadPdf(source.provider, source.fileId);
      const jpeg = jpegFromPdf(pdf);
      if (jpeg) await blobs.put(row.imageBlobKey, jpeg);
      await blobs.put(row.pdfBlobKey, pdf);
    })().finally(() => restoring.delete(row.id));
    restoring.set(row.id, pending);
  }
  try {
    await pending;
  } catch (error) {
    console.error(`No se ha podido traer ${row.filename} de la nube:`, error);
    return null;
  }
  return blobs.read(key).catch(() => null);
}
