// Google Drive, Dropbox y OneDrive con sus API públicas y OAuth 2.0.
//
// - Drive: TicketEscaneados/<año>/<fichero>, con las carpetas creadas si
//   faltan. El permiso pedido es drive.file: la app solo ve lo que crea.
// - Dropbox y OneDrive: la carpeta que el usuario haya escrito en el engranaje
//   ('' = la raíz), creada si falta.
//
// Un fichero con el mismo nombre en el destino nunca se duplica. Solo se
// sube cuando el usuario lo pide.
import { eq } from "drizzle-orm";
import { config } from "./config";
import { db } from "./db";
import * as schema from "./schema";

export const PROVIDERS = ["google_drive", "dropbox", "microsoft_onedrive"] as const;
export type Provider = (typeof PROVIDERS)[number];

export const PROVIDER_NAMES: Record<Provider, string> = {
  google_drive: "Google Drive",
  dropbox: "Dropbox",
  microsoft_onedrive: "Microsoft OneDrive",
};

const OAUTH: Record<
  Provider,
  { authorizeUrl: string; tokenUrl: string; params: Record<string, string> }
> = {
  google_drive: {
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    params: {
      scope: "https://www.googleapis.com/auth/drive.file",
      access_type: "offline",
      prompt: "consent",
    },
  },
  dropbox: {
    authorizeUrl: "https://www.dropbox.com/oauth2/authorize",
    tokenUrl: "https://api.dropboxapi.com/oauth2/token",
    params: {
      scope: "files.content.write files.metadata.read",
      token_access_type: "offline",
    },
  },
  // «consumers»: cuentas personales de Microsoft (Outlook, Hotmail…).
  microsoft_onedrive: {
    authorizeUrl:
      "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
    params: { scope: "Files.ReadWrite offline_access" },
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
): string {
  const { authorizeUrl: base, params } = OAUTH[provider];
  return `${base}?${new URLSearchParams({
    response_type: "code",
    client_id: config.oauth[provider].clientId,
    redirect_uri: redirectUri,
    state,
    ...params,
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
    // Microsoft cambia el token de refresco en cada uso; Google y Dropbox
    // no lo repiten al refrescar, así que se conserva el que había.
    ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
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

export async function disconnect(provider: Provider): Promise<void> {
  await db
    .delete(schema.cloudTokens)
    .where(eq(schema.cloudTokens.provider, provider));
}

// Un solo refresco a la vez por nube: Microsoft entrega un token de
// refresco nuevo cada vez y dos a la vez podrían guardar el antiguo.
const refreshing = new Map<Provider, Promise<string | null>>();

/** Token vigente, o null si esa nube no está conectada. */
async function accessToken(provider: Provider): Promise<string | null> {
  if (!isConfigured(provider)) return null;
  const pending = refreshing.get(provider);
  if (pending) return pending;
  const [row] = await db
    .select()
    .from(schema.cloudTokens)
    .where(eq(schema.cloudTokens.provider, provider));
  if (!row) return null;
  if (row.expiresAt.getTime() > Date.now() + 60_000) return row.accessToken;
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
      // 400/401: el usuario ha retirado el permiso o ha caducado.
      if (
        error instanceof HttpError &&
        (error.status === 400 || error.status === 401)
      ) {
        await disconnect(provider);
        return null;
      }
      throw error;
    })
    .finally(() => refreshing.delete(provider));
  refreshing.set(provider, refresh);
  return refresh;
}

export async function isConnected(provider: Provider): Promise<boolean> {
  return (await accessToken(provider).catch(() => null)) !== null;
}

// --- Subidas ---------------------------------------------------------------

type Uploaded = Pick<UploadResult, "alreadyExisted" | "fileId" | "url">;

async function uploadToDrive(
  token: string,
  segments: string[],
  filename: string,
  pdf: Buffer,
): Promise<Uploaded> {
  const FOLDER = "application/vnd.google-apps.folder";
  const headers = { Authorization: `Bearer ${token}` };
  interface DriveFile {
    id: string;
    webViewLink?: string;
  }
  const quote = (value: string) =>
    `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

  async function find(name: string, parent: string, folder: boolean) {
    const query = new URLSearchParams({
      q: `name = ${quote(name)} and ${quote(parent)} in parents and mimeType ${folder ? "=" : "!="} '${FOLDER}' and trashed = false`,
      orderBy: "createdTime",
      pageSize: "1",
      fields: "files(id,webViewLink)",
    });
    const { files } = await request<{ files: DriveFile[] }>(
      `https://www.googleapis.com/drive/v3/files?${query}`,
      { headers },
    );
    return files[0] ?? null;
  }

  let parent = "root";
  for (const name of segments) {
    const folder =
      (await find(name, parent, true)) ??
      (await request<DriveFile>("https://www.googleapis.com/drive/v3/files", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }),
      }));
    parent = folder.id;
  }

  const existing = await find(filename, parent, false);
  if (existing) {
    return {
      alreadyExisted: true,
      fileId: existing.id,
      url: existing.webViewLink ?? null,
    };
  }

  const boundary = `ticket-${crypto.randomUUID()}`;
  const metadata = JSON.stringify({
    name: filename,
    mimeType: "application/pdf",
    parents: [parent],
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

async function uploadToOneDrive(
  token: string,
  segments: string[],
  filename: string,
  pdf: Buffer,
): Promise<Uploaded> {
  interface DriveItem {
    id: string;
    webUrl?: string;
  }
  const headers = { Authorization: `Bearer ${token}` };
  const item = `https://graph.microsoft.com/v1.0/me/drive/root:/${[
    ...segments,
    filename,
  ]
    .map(encodeURIComponent)
    .join("/")}`;
  const find = async (): Promise<Uploaded | null> => {
    try {
      const found = await request<DriveItem>(item, { headers });
      return {
        alreadyExisted: true,
        fileId: found.id,
        url: found.webUrl ?? null,
      };
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return null;
      throw error;
    }
  };
  const existing = await find();
  if (existing) return existing;
  try {
    // OneDrive crea solo las carpetas que falten.
    const created = await request<DriveItem>(
      `${item}:/content?@microsoft.graph.conflictBehavior=fail`,
      {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/pdf" },
        body: new Uint8Array(pdf),
      },
    );
    return {
      alreadyExisted: false,
      fileId: created.id,
      url: created.webUrl ?? null,
    };
  } catch (error) {
    // 409: ha aparecido con ese nombre entre la consulta y la subida.
    const other =
      error instanceof HttpError && error.status === 409 ? await find() : null;
    if (!other) throw error;
    return other;
  }
}

const UPLOADERS = {
  google_drive: uploadToDrive,
  dropbox: uploadToDropbox,
  microsoft_onedrive: uploadToOneDrive,
};

export async function uploadPdf(
  provider: Provider,
  folder: string,
  filename: string,
  pdf: Buffer,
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
    const token = await accessToken(provider);
    if (!token) {
      return fail(
        `${name} no está conectado. Conéctalo en el engranaje y vuelve a intentarlo; tu ticket sigue guardado en la app.`,
      );
    }
    const segments = folder.split("/").filter(Boolean);
    const uploaded = await UPLOADERS[provider](token, segments, filename, pdf);
    return { ok: true, folder, error: null, ...uploaded };
  } catch (error) {
    console.error(
      `Subida a ${name} fallida:`,
      error instanceof HttpError
        ? `${error.message} ${JSON.stringify(error.body).slice(0, 500)}`
        : error,
    );
    if (error instanceof HttpError && error.status === 401) {
      await disconnect(provider);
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
