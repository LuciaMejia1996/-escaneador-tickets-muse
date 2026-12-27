// Google Drive y Dropbox con sus API públicas y OAuth 2.0.
//
// - Drive: TicketEscaneados/<fichero>, con la carpeta creada si falta. El
//   permiso pedido es drive.file: la app solo ve lo que crea. Si el usuario
//   quiere, añade drive.readonly para leer también los tickets de antes.
// - Dropbox: la carpeta que el usuario haya escrito en el engranaje
//   ('' = la raíz), creada si falta.
//
// Un fichero con el mismo nombre en el destino nunca se duplica. Solo se
// sube cuando el usuario lo pide.
import { eq } from "drizzle-orm";
import { config } from "./config";
import { db } from "./db";
import * as schema from "./schema";

export const PROVIDERS = ["google_drive", "dropbox"] as const;
export type Provider = (typeof PROVIDERS)[number];

export const PROVIDER_NAMES: Record<Provider, string> = {
  google_drive: "Google Drive",
  dropbox: "Dropbox",
};

export const COLUMN_PREFIX = {
  google_drive: "drive",
  dropbox: "dropbox",
} as const satisfies Record<Provider, string>;

// Only a real link on that cloud's own host is stored.
const FILE_URL: Record<Provider, RegExp> = {
  google_drive: /^https:\/\/(drive|docs)\.google\.com\//,
  dropbox: /^https:\/\/(www\.)?dropbox\.com\//,
};
export const safeFileUrl = (provider: Provider, url: string | null) =>
  url && FILE_URL[provider].test(url) ? url : null;

/** Datos del ticket que se guardan también en Drive, junto al PDF. */
const FIELDS = ["empresa", "nif", "tipo", "numero", "fecha", "hora", "total"] as const;
export type CloudFields = Partial<Record<(typeof FIELDS)[number], string>>;

const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const DRIVE_READ_SCOPE = "https://www.googleapis.com/auth/drive.readonly";

const OAUTH: Record<
  Provider,
  { authorizeUrl: string; tokenUrl: string; params: Record<string, string> }
> = {
  google_drive: {
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    params: {
      scope: DRIVE_SCOPE,
      access_type: "offline",
      prompt: "consent",
    },
  },
  dropbox: {
    authorizeUrl: "https://www.dropbox.com/oauth2/authorize",
    tokenUrl: "https://api.dropboxapi.com/oauth2/token",
    params: {
      // Sin `scope`, Dropbox pide los permisos marcados en su consola: así
      // «files.content.read» es opcional y su falta no impide conectar.
      token_access_type: "offline",
    },
  },
};

export interface UploadResult {
  ok: boolean;
  alreadyExisted: boolean;
  fileId: string | null;
  url: string | null;
  folder: string;
  error: string | null;
}

const TIMEOUT_MS = 90_000;

class HttpError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown) {
    super(`HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

async function request<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Algunos errores llegan como texto plano.
  }
  if (!response.ok) throw new HttpError(response.status, body);
  return body as T;
}

// --- OAuth -----------------------------------------------------------------

export function isConfigured(provider: Provider): boolean {
  const { clientId, clientSecret } = config.oauth[provider];
  return Boolean(clientId && clientSecret);
}

export function authorizeUrl(
  provider: Provider,
  redirectUri: string,
  state: string,
  readAll = false,
): string {
  const { authorizeUrl: base, params } = OAUTH[provider];
  return `${base}?${new URLSearchParams({
    response_type: "code",
    client_id: config.oauth[provider].clientId,
    redirect_uri: redirectUri,
    state,
    ...params,
    ...(readAll && provider === "google_drive"
      ? { scope: `${DRIVE_SCOPE} ${DRIVE_READ_SCOPE}` }
      : {}),
  })}`;
}

async function requestToken(
  provider: Provider,
  params: Record<string, string>,
): Promise<string> {
  const { clientId, clientSecret } = config.oauth[provider];
  const token = await request<{
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  }>(OAUTH[provider].tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      ...params,
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });
  const values = {
    accessToken: token.access_token,
    expiresAt: new Date(Date.now() + (token.expires_in ?? 3600) * 1000),
    // Al refrescar no se repite el token de refresco: se conserva el que
    // había.
    ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
    ...(token.scope ? { scope: token.scope } : {}),
  };
  await db
    .insert(schema.cloudTokens)
    .values({ provider, ...values })
    .onConflictDoUpdate({ target: schema.cloudTokens.provider, set: values });
  return token.access_token;
}

export async function connect(
  provider: Provider,
  code: string,
  redirectUri: string,
): Promise<void> {
  await requestToken(provider, {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
  });
}

/** El usuario quita la nube: sus tickets dejan de verse en la app. */
export async function disconnect(provider: Provider): Promise<void> {
  await db
    .delete(schema.cloudTokens)
    .where(eq(schema.cloudTokens.provider, provider));
}

/** La nube ya no acepta el permiso: hay que reconectar, pero el usuario no
 *  la ha quitado, así que sus tickets siguen a la vista. */
async function expire(provider: Provider): Promise<void> {
  await db
    .update(schema.cloudTokens)
    .set({ accessToken: "", refreshToken: null, expiresAt: new Date(0) })
    .where(eq(schema.cloudTokens.provider, provider));
}

/** Las nubes que el usuario tiene puestas, aunque haya que reconectarlas. */
export async function linkedProviders(): Promise<Set<Provider>> {
  const rows = await db
    .select({ provider: schema.cloudTokens.provider })
    .from(schema.cloudTokens);
  return new Set(rows.map((row) => row.provider));
}

// Un solo refresco a la vez por nube.
const refreshing = new Map<Provider, Promise<string | null>>();

/** Token vigente, o null si esa nube no está conectada. */
async function accessToken(
  provider: Provider,
  renew = false,
): Promise<string | null> {
  if (!isConfigured(provider)) return null;
  const pending = refreshing.get(provider);
  if (pending) return pending;
  const [row] = await db
    .select()
    .from(schema.cloudTokens)
    .where(eq(schema.cloudTokens.provider, provider));
  if (!row) return null;
  if (!renew && row.expiresAt.getTime() > Date.now() + 60_000) {
    return row.accessToken;
  }
  const refreshToken = row.refreshToken;
  if (!refreshToken) return null;
  // Otra petición puede haber empezado el refresco durante la consulta.
  const started = refreshing.get(provider);
  if (started) return started;
  const refresh = requestToken(provider, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  })
    .catch(async (error) => {
      // Solo se olvida la conexión si la nube dice que el permiso ya no
      // vale. Un corte de red o una clave mal puesta no la borran.
      if (
        error instanceof HttpError &&
        (error.body as { error?: unknown } | null)?.error === "invalid_grant"
      ) {
        await expire(provider);
        return null;
      }
      throw error;
    })
    .finally(() => refreshing.delete(provider));
  refreshing.set(provider, refresh);
  return refresh;
}

/** Conectada mientras haya permiso, aunque la nube no responda ahora. */
export async function isConnected(provider: Provider): Promise<boolean> {
  return (await accessToken(provider).catch(() => "")) !== null;
}

const DROPBOX_READ_SCOPE = "files.content.read";

async function hasScope(provider: Provider, scope: string): Promise<boolean> {
  const [row] = await db
    .select()
    .from(schema.cloudTokens)
    .where(eq(schema.cloudTokens.provider, provider));
  return row?.scope?.split(" ").includes(scope) ?? false;
}

/** ¿Puede leer también los PDF de Drive que no subió esta app? */
export const readsAllDrive = () => hasScope("google_drive", DRIVE_READ_SCOPE);

/** ¿Puede traer de Dropbox el PDF de un ticket? */
export const readsDropbox = () => hasScope("dropbox", DROPBOX_READ_SCOPE);

class NotConnected extends Error {}
/** La nube ha retirado el permiso: hay que volver a conectarla. */
class Revoked extends Error {}

/** Hace una petición con el token; si lo rechazan, lo renueva y repite. */
async function withToken<T>(
  provider: Provider,
  run: (token: string) => Promise<T>,
): Promise<T> {
  const token = await accessToken(provider);
  if (!token) throw new NotConnected();
  try {
    return await run(token);
  } catch (error) {
    if (!(error instanceof HttpError && error.status === 401)) throw error;
    const renewed = await accessToken(provider, true);
    if (!renewed) {
      await expire(provider);
      throw new Revoked();
    }
    return run(renewed);
  }
}

// --- Subidas ---------------------------------------------------------------

type Uploaded = Pick<UploadResult, "alreadyExisted" | "fileId" | "url">;

const DRIVE_FILES = "https://www.googleapis.com/drive/v3/files";
const DRIVE_FOLDER = "application/vnd.google-apps.folder";
export const DRIVE_ROOT = "TicketEscaneados";
const driveQuote = (value: string) =>
  `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

// Puede haber varias con ese nombre: la que creó la app y otra de antes.
const DRIVE_ROOT_QUERY = `name = '${DRIVE_ROOT}' and mimeType = '${DRIVE_FOLDER}' and 'me' in owners`;

async function uploadToDrive(
  token: string,
  _segments: string[],
  filename: string,
  pdf: Buffer,
  fields: CloudFields,
): Promise<Uploaded> {
  const headers = { Authorization: `Bearer ${token}` };
  interface DriveFile {
    id: string;
    webViewLink?: string;
  }
  async function find(q: string): Promise<DriveFile[]> {
    const query = new URLSearchParams({
      q: `${q} and trashed = false`,
      orderBy: "createdTime",
      fields: "files(id,webViewLink)",
    });
    const { files } = await request<{ files: DriveFile[] }>(
      `${DRIVE_FILES}?${query}`,
      { headers },
    );
    return files;
  }

  const folders = await find(DRIVE_ROOT_QUERY);
  for (const { id } of folders) {
    const [existing] = await find(
      `name = ${driveQuote(filename)} and ${driveQuote(id)} in parents and mimeType != '${DRIVE_FOLDER}'`,
    );
    if (existing) {
      return {
        alreadyExisted: true,
        fileId: existing.id,
        url: existing.webViewLink ?? null,
      };
    }
  }

  const uploadTo = async (parent: string): Promise<Uploaded> => {
    const boundary = `ticket-${crypto.randomUUID()}`;
    const metadata = JSON.stringify({
      name: filename,
      mimeType: "application/pdf",
      parents: [parent],
      // Drive admite 124 bytes por propiedad, contando su nombre.
      appProperties: Object.fromEntries(
        Object.entries(fields).filter(
          ([key, value]) => value && Buffer.byteLength(key + value) <= 124,
        ),
      ),
    });
    const created = await request<DriveFile>(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink",
      {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": `multipart/related; boundary=${boundary}`,
        },
        body: Buffer.concat([
          Buffer.from(
            `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
              `--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`,
          ),
          pdf,
          Buffer.from(`\r\n--${boundary}--`),
        ]),
      },
    );
    return {
      alreadyExisted: false,
      fileId: created.id,
      url: created.webViewLink ?? null,
    };
  };

  for (const { id } of folders) {
    try {
      return await uploadTo(id);
    } catch (error) {
      // En una carpeta que no creó la app, Google puede dejar leer pero no
      // escribir: se prueba la siguiente o se crea una propia.
      if (
        !(error instanceof HttpError) ||
        (error.status !== 403 && error.status !== 404)
      ) {
        throw error;
      }
    }
  }
  const folder = await request<DriveFile>(DRIVE_FILES, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ name: DRIVE_ROOT, mimeType: DRIVE_FOLDER }),
  });
  return uploadTo(folder.id);
}

async function uploadToDropbox(
  token: string,
  segments: string[],
  filename: string,
  pdf: Buffer,
): Promise<Uploaded> {
  const path = `/${[...segments, filename].join("/")}`;
  // Abre el fichero en el Dropbox del usuario; no crea enlaces públicos.
  const url = `https://www.dropbox.com/home/${[...segments, filename]
    .map(encodeURIComponent)
    .join("/")}`;
  const headers = { Authorization: `Bearer ${token}` };
  try {
    const existing = await request<{ id: string }>(
      "https://api.dropboxapi.com/2/files/get_metadata",
      {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
      },
    );
    return { alreadyExisted: true, fileId: existing.id, url };
  } catch (error) {
    // 409 = no existe todavía: se sube.
    if (!(error instanceof HttpError && error.status === 409)) throw error;
  }
  // Las cabeceras HTTP son ASCII: los acentos van como \uXXXX.
  const args = JSON.stringify({ path, mode: "add", autorename: false }).replace(
    /[\u007f-\uffff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  // Dropbox crea solo las carpetas que falten.
  const created = await request<{ id: string }>(
    "https://content.dropboxapi.com/2/files/upload",
    {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/octet-stream",
        "Dropbox-API-Arg": args,
      },
      body: new Uint8Array(pdf),
    },
  );
  return { alreadyExisted: false, fileId: created.id, url };
}

const UPLOADERS = {
  google_drive: uploadToDrive,
  dropbox: uploadToDropbox,
};

export async function uploadPdf(
  provider: Provider,
  folder: string,
  filename: string,
  pdf: Buffer,
  fields: CloudFields,
): Promise<UploadResult> {
  const name = PROVIDER_NAMES[provider];
  const fail = (error: string): UploadResult => ({
    ok: false,
    alreadyExisted: false,
    fileId: null,
    url: null,
    folder,
    error,
  });
  try {
    const segments = folder.split("/").filter(Boolean);
    const uploaded = await withToken(provider, (token) =>
      UPLOADERS[provider](token, segments, filename, pdf, fields),
    );
    return { ok: true, folder, error: null, ...uploaded };
  } catch (error) {
    if (error instanceof NotConnected) {
      return fail(
        `${name} no está conectado. Conéctalo en el engranaje y vuelve a intentarlo; tu ticket sigue guardado en la app.`,
      );
    }
    console.error(
      `Subida a ${name} fallida:`,
      error instanceof HttpError
        ? `${error.message} ${JSON.stringify(error.body).slice(0, 500)}`
        : error,
    );
    if (error instanceof Revoked) {
      return fail(
        `${name} ha retirado el permiso. Vuelve a conectarlo en el engranaje; tu ticket sigue guardado en la app.`,
      );
    }
    if (error instanceof HttpError && error.status === 403) {
      return fail(
        `${name} no da permiso para escribir ahí. Revisa los permisos de la conexión; tu ticket sigue guardado en la app.`,
      );
    }
    return fail(
      `No se ha podido subir a ${name}. Inténtalo otra vez en un momento.`,
    );
  }
}

// --- Lectura ---------------------------------------------------------------

export interface CloudFile {
  fileId: string;
  filename: string;
  url: string | null;
  folder: string;
  createdAt: Date;
  fields: CloudFields;
}

const isPdf = (name: string) => /\.pdf$/i.test(name);

/** Los PDF de TicketEscaneados y de sus subcarpetas (antes, una por año). */
async function listDrive(token: string): Promise<CloudFile[]> {
  interface DriveFile {
    id: string;
    name: string;
    webViewLink?: string;
    createdTime: string;
    appProperties?: Record<string, string>;
  }
  async function list(q: string): Promise<DriveFile[]> {
    const found: DriveFile[] = [];
    let pageToken = "";
    do {
      const query = new URLSearchParams({
        q: `${q} and trashed = false`,
        pageSize: "1000",
        fields:
          "nextPageToken,files(id,name,webViewLink,createdTime,appProperties)",
        ...(pageToken ? { pageToken } : {}),
      });
      const page = await request<{ files: DriveFile[]; nextPageToken?: string }>(
        `${DRIVE_FILES}?${query}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      found.push(...page.files);
      pageToken = page.nextPageToken ?? "";
    } while (pageToken);
    return found;
  }
  const inside = (id: string, folders: boolean) =>
    list(
      `${driveQuote(id)} in parents and mimeType ${folders ? "=" : "!="} '${DRIVE_FOLDER}'`,
    );

  const folders: { id: string; path: string }[] = [];
  const roots = await list(DRIVE_ROOT_QUERY);
  for (const root of roots) {
    folders.push({ id: root.id, path: DRIVE_ROOT });
    for (const year of await inside(root.id, true)) {
      folders.push({ id: year.id, path: `${DRIVE_ROOT}/${year.name}` });
    }
  }
  const files: CloudFile[] = [];
  const seen = new Set<string>();
  const add = (found: DriveFile[], path: string) => {
    for (const file of found) {
      if (!isPdf(file.name) || seen.has(file.id)) continue;
      seen.add(file.id);
      files.push({
        fileId: file.id,
        filename: file.name,
        url: file.webViewLink ?? null,
        folder: path,
        createdAt: new Date(file.createdTime),
        fields: Object.fromEntries(
          FIELDS.flatMap((key) => {
            const value = file.appProperties?.[key];
            return value ? [[key, value]] : [];
          }),
        ),
      });
    }
  };
  for (const { id, path } of folders) add(await inside(id, false), path);
  // Sin el permiso de lectura solo se ve lo que subió la app: sus PDF valen
  // aunque el usuario los haya movido a una carpeta que la app no ve.
  if (!(await readsAllDrive())) {
    add(await list("mimeType = 'application/pdf' and 'me' in owners"), "");
  }
  return files;
}

/** Los PDF de la carpeta elegida en Dropbox, sin entrar en subcarpetas. */
async function listDropbox(token: string, folder: string): Promise<CloudFile[]> {
  interface Page {
    entries: {
      ".tag": string;
      id: string;
      name: string;
      server_modified: string;
    }[];
    cursor: string;
    has_more: boolean;
  }
  const call = (path: string, body: object) =>
    request<Page>(`https://api.dropboxapi.com/2/files/${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const segments = folder.split("/").filter(Boolean);
  const files: CloudFile[] = [];
  let page: Page;
  try {
    page = await call("list_folder", {
      path: segments.length > 0 ? `/${segments.join("/")}` : "",
    });
  } catch (error) {
    // 409: la carpeta todavía no existe; se creará con la primera subida.
    if (error instanceof HttpError && error.status === 409) return [];
    throw error;
  }
  for (;;) {
    for (const entry of page.entries) {
      if (entry[".tag"] !== "file" || !isPdf(entry.name)) continue;
      files.push({
        fileId: entry.id,
        filename: entry.name,
        url: `https://www.dropbox.com/home/${[...segments, entry.name]
          .map(encodeURIComponent)
          .join("/")}`,
        folder: segments.join("/"),
        createdAt: new Date(entry.server_modified),
        fields: {},
      });
    }
    if (!page.has_more) return files;
    page = await call("list_folder/continue", { cursor: page.cursor });
  }
}

export const listPdfs = (provider: Provider, folder: string) =>
  withToken(provider, (token) =>
    provider === "google_drive" ? listDrive(token) : listDropbox(token, folder),
  );

/** Baja de la nube el PDF de un ticket. */
export const downloadPdf = (provider: Provider, fileId: string) =>
  withToken(provider, async (token) => {
    const headers = { Authorization: `Bearer ${token}` };
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const response =
      provider === "google_drive"
        ? await fetch(
            `${DRIVE_FILES}/${encodeURIComponent(fileId)}?alt=media`,
            { headers, signal },
          )
        : await fetch("https://content.dropboxapi.com/2/files/download", {
            method: "POST",
            headers: {
              ...headers,
              "Dropbox-API-Arg": JSON.stringify({ path: fileId }),
            },
            signal,
          });
    if (!response.ok) throw new HttpError(response.status, null);
    return Buffer.from(await response.arrayBuffer());
  });
