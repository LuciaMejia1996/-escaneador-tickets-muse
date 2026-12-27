// PDF e imágenes como ficheros normales en DATA_DIR/blobs. La clave es
// la ruta relativa («tickets/<uuid>.pdf») y se sirven en /blobs/<clave>,
// siempre detrás de la sesión.
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { config } from "./config";

const KEY = /^(tickets|photo-transfers)\/[0-9a-f-]{36}\.(pdf|jpg)$/;

function pathFor(key: string): string {
  if (!KEY.test(key)) throw new Error("Clave de fichero no válida");
  return join(config.dataDir, "blobs", key);
}

export const blobs = {
  async put(key: string, data: Uint8Array): Promise<void> {
    const path = pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  },
  read: async (key: string) => readFile(pathFor(key)),
  delete: async (key: string) => rm(pathFor(key), { force: true }),
  // Un fichero perdido no debe tumbar la lista: queda sin enlace.
  url: (key: string) => (existsSync(pathFor(key)) ? `/blobs/${key}` : ""),
  contentType: (key: string) =>
    key.endsWith(".pdf") ? "application/pdf" : "image/jpeg",
  isKey: (key: string) => KEY.test(key),
};
