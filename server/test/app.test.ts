import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { serve, type ServerType } from "@hono/node-server";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "tickets-test-"));
process.env.APP_PASSWORD = "secreta";
process.env.PUBLIC_URL = "https://tickets.example";
for (const name of ["GOOGLE", "DROPBOX", "MICROSOFT"]) {
  process.env[`${name}_CLIENT_ID`] = "id";
  process.env[`${name}_CLIENT_SECRET`] = "clave";
}

const realFetch = globalThis.fetch;
let server: ServerType;
let base = "";
let cookie = "";

before(async () => {
  const { app } = await import("../src/app");
  await new Promise<void>((resolve) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => {
      base = `http://127.0.0.1:${info.port}`;
      resolve();
    });
  });
  const login = await realFetch(`${base}/login`, {
    method: "POST",
    body: new URLSearchParams({ password: "secreta", next: "//malo.example" }),
    redirect: "manual",
  });
  assert.equal(login.headers.get("location"), "/");
  assert.match(login.headers.get("set-cookie")!, /HttpOnly.*Secure|Secure.*HttpOnly/i);
  cookie = login.headers.get("set-cookie")!.split(";")[0]!;
});
after(() => server.close());

// Las API de las nubes se simulan; `calls` guarda lo que se les pide.
type Fake = (url: string, init: RequestInit) => [number, unknown];
let calls: { url: string; init: RequestInit }[] = [];
let fake: Fake;
beforeEach(() => {
  calls = [];
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    const [status, body] = fake(String(input), init);
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
});

async function post(name: string, args: unknown, headers = {}) {
  const response = await realFetch(`${base}/api/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie, ...headers },
    body: JSON.stringify(args),
  });
  return { status: response.status, body: (await response.json()) as any };
}

const PDF = Buffer.from("%PDF-1.4 prueba").toString("base64");
let serial = 0;
async function newTicket(): Promise<number> {
  serial++;
  const { body } = await post("saveTicket", {
    filename: `Bar Ñoño ${serial}`,
    empresa: "Bar",
    tipo: "ticket",
    numero: `N-0000${serial}`,
    fecha: "2026-01-02",
    total: null,
    pdfBase64: PDF,
    imageBase64: PDF,
  });
  assert.equal(body.ok, true);
  return body.ticket.id;
}

async function connect(provider: string, token: unknown) {
  const start = await realFetch(`${base}/oauth/${provider}/start`, {
    headers: { cookie },
    redirect: "manual",
  });
  const target = new URL(start.headers.get("location")!);
  assert.equal(
    target.searchParams.get("redirect_uri"),
    `https://tickets.example/oauth/${provider}/callback`,
  );
  const stateCookie = start.headers.get("set-cookie")!.split(";")[0]!;
  const callback = `${base}/oauth/${provider}/callback?code=abc&state=`;
  const forged = await realFetch(`${callback}otro`, {
    headers: { cookie: `${cookie}; ${stateCookie}` },
  });
  assert.equal(forged.status, 400);
  assert.equal(calls.length, 0);
  fake = () => [200, token];
  const done = await realFetch(callback + target.searchParams.get("state"), {
    headers: { cookie: `${cookie}; ${stateCookie}` },
  });
  assert.equal(done.status, 200);
  calls = [];
}

test("sin sesión no se ve nada", async () => {
  const api = await post("listTickets", {}, { cookie: "" });
  assert.equal(api.status, 401);
  const forged = await post("listTickets", {}, { cookie: "sesion=99999999999999.abc" });
  assert.equal(forged.status, 401);
  const home = await realFetch(`${base}/?codigo=ABCD-EFGH`, { redirect: "manual" });
  assert.equal(home.headers.get("location"), "/login?next=%2F%3Fcodigo%3DABCD-EFGH");
});

test("rechaza lo que no es una acción JSON válida", async () => {
  assert.equal((await post("toString", {})).status, 404);
  assert.equal((await post("deleteTicket", { id: "x" })).status, 400);
  assert.equal(
    (await post("deleteLocalTickets", {}, { "Content-Type": "text/plain" })).status,
    415,
  );
});

test("guardar, avisar del duplicado, servir y borrar", async () => {
  const id = await newTicket();
  const { body } = await post("listTickets", {});
  const ticket = body.tickets.find((t: any) => t.id === id);
  assert.equal(ticket.filename, `Bar-Ñoño-${serial}.pdf`);
  const file = await realFetch(base + ticket.pdfUrl, { headers: { cookie } });
  assert.equal(file.headers.get("content-type"), "application/pdf");
  assert.equal(await file.text(), "%PDF-1.4 prueba");
  assert.equal((await realFetch(base + ticket.pdfUrl)).status, 401);
  for (const bad of ["../session.key", "..%2f..%2fsession.key", "tickets.db"]) {
    const response = await realFetch(`${base}/blobs/${bad}`, { headers: { cookie } });
    assert.notEqual(response.status, 200);
  }
  const again = await post("saveTicket", {
    filename: "otro", empresa: "", tipo: "", numero: `N-0000${serial}`,
    fecha: "", total: null, pdfBase64: PDF, imageBase64: PDF,
  });
  assert.equal(again.body.ok, false);
  await post("deleteTicket", { id });
  assert.equal((await realFetch(base + ticket.pdfUrl, { headers: { cookie } })).status, 404);
});

test("foto del móvil al PC, de un solo uso", async () => {
  const pc = (await post("createPhotoTransfer", {})).body;
  const keys = { transferId: pc.transferId, pcSecret: pc.pcSecret };
  assert.equal((await post("checkPhotoTransferCode", { code: pc.code })).body.ok, true);
  const photo = { code: pc.code, imageBase64: PDF, mimeType: "image/jpeg" };
  assert.equal((await post("uploadPhotoFromMobile", photo)).body.ok, true);
  assert.equal((await post("uploadPhotoFromMobile", photo)).body.ok, false);
  const claim = (await post("claimPhotoTransfer", keys)).body;
  assert.equal((await realFetch(base + claim.imageUrl, { headers: { cookie } })).status, 200);
  await post("finishPhotoTransfer", keys);
  assert.equal((await realFetch(base + claim.imageUrl, { headers: { cookie } })).status, 404);
});

test("los tickets locales caducan a las 12 horas; los de la nube no", async () => {
  const { db } = await import("../src/db");
  const { tickets } = await import("../src/schema");
  const { eq } = await import("drizzle-orm");
  const HOUR = 3_600_000;
  const age = (id: number, ms: number, extra = {}) =>
    db.update(tickets).set({ createdAt: new Date(Date.now() - ms), ...extra })
      .where(eq(tickets.id, id)).run();
  const list = async () => (await post("listTickets", {})).body.tickets as any[];

  const [vivo, caducado, subido, subiendo, atascado, fallido] = [
    await newTicket(), await newTicket(), await newTicket(),
    await newTicket(), await newTicket(), await newTicket(),
  ];
  const before = await list();
  const find = (rows: any[], id: number) => rows.find((t) => t.id === id);
  const fresh = find(before, vivo);
  assert.equal(Date.parse(fresh.expiresAt) - Date.parse(fresh.createdAt), 12 * HOUR);

  age(vivo, 12 * HOUR - 60_000);
  age(caducado, 12 * HOUR);
  age(subido, 100 * HOUR, { driveStatus: "subido" });
  age(subiendo, 13 * HOUR, { onedriveStatus: "subiendo", onedriveStartedAt: new Date() });
  age(atascado, 13 * HOUR, {
    onedriveStatus: "subiendo", onedriveStartedAt: new Date(Date.now() - HOUR),
  });
  age(fallido, 13 * HOUR, { droponedriveStatus: "error" });

  const after = await list();
  for (const id of [vivo, subido, subiendo]) assert.ok(find(after, id));
  for (const id of [caducado, atascado, fallido]) {
    assert.equal(find(after, id), undefined);
    for (const url of [find(before, id).pdfUrl, find(before, id).imageUrl]) {
      assert.equal((await realFetch(base + url, { headers: { cookie } })).status, 404);
    }
  }
  assert.equal(find(after, subido).expiresAt, null);
  const url = find(after, subido).pdfUrl;
  assert.equal((await realFetch(base + url, { headers: { cookie } })).status, 200);
});

test("nube sin conectar: avisa y no pierde el ticket", async () => {
  const id = await newTicket();
  const { body } = await post("uploadTicket", { id, provider: "microsoft_onedrive" });
  assert.equal(body.ok, false);
  assert.match(body.error, /no está conectado/);
  assert.equal(body.ticket.onedriveStatus, "error");
  assert.equal(calls.length, 0);
});

test("Drive: crea las carpetas, sube y no repite", async () => {
  await connect("google_drive", { access_token: "t", refresh_token: "r", expires_in: 3600 });
  const id = await newTicket();
  let folders = 0;
  fake = (url, init) => {
    if (url.includes("/upload/")) {
      return [200, { id: "f1", webViewLink: "https://drive.google.com/file/d/f1" }];
    }
    if (init.method === "POST") return [200, { id: `carpeta${++folders}` }];
    return [200, { files: [] }];
  };
  const { body } = await post("uploadTicket", { id, provider: "google_drive" });
  assert.equal(body.status, "subido");
  assert.equal(body.ticket.driveUrl, "https://drive.google.com/file/d/f1");
  assert.match(body.ticket.driveFolder, /^TicketEscaneados\/\d{4}$/);
  assert.equal(folders, 2);
  const upload = calls.find((call) => call.url.includes("/upload/"))!;
  const sent = (upload.init.body as Buffer).toString();
  assert.match(sent, /"parents":\["carpeta2"\]/);
  assert.match(sent, /%PDF-1.4 prueba/);
  calls = [];
  const again = await post("uploadTicket", { id, provider: "google_drive" });
  assert.equal(again.body.alreadyExisted, true);
  assert.equal(calls.length, 0);
});

test("Dropbox: refresca el token una vez y escapa los acentos", async () => {
  await connect("dropbox", { access_token: "viejo", refresh_token: "r", expires_in: 1 });
  await post("setCloudFolder", { provider: "dropbox", folder: "/Mis tickets//../2026/" });
  const id = await newTicket();
  fake = (url) => {
    if (url.endsWith("/oauth2/token")) return [200, { access_token: "nuevo", expires_in: 3600 }];
    if (url.endsWith("/get_metadata")) return [409, { error_summary: "path/not_found" }];
    return [200, { id: "id:1" }];
  };
  await Promise.all([post("getCloudSettings", {}), post("getCloudSettings", {})]);
  assert.equal(calls.filter((c) => c.url.endsWith("/oauth2/token")).length, 1);
  const { body } = await post("uploadTicket", { id, provider: "dropbox" });
  assert.equal(body.ticket.dropboxFolder, "Mis tickets/2026");
  assert.match(body.ticket.dropboxUrl, /^https:\/\/www\.dropbox\.com\/home\/Mis%20tickets\/2026\//);
  const headers = calls.at(-1)!.init.headers as Record<string, string>;
  assert.equal(headers.Authorization, "Bearer nuevo");
  assert.match(headers["Dropbox-API-Arg"]!, /^[\x20-\x7e]+$/);
  assert.equal(
    JSON.parse(headers["Dropbox-API-Arg"]!).path,
    `/Mis tickets/2026/Bar-Ñoño-${serial}.pdf`,
  );
});

test("OneDrive: renueva el token, sube a la carpeta y no pisa ni repite", async () => {
  const provider = "microsoft_onedrive";
  await connect(provider, { access_token: "viejo", refresh_token: "r1", expires_in: 1 });
  await post("setCloudFolder", { provider, folder: "Mis tickets/Año #1" });
  assert.equal((await post("setCloudProvider", { provider })).body.ok, true);
  const refreshes: string[] = [];
  let expires = 1;
  const token = (init: RequestInit): [number, unknown] => {
    refreshes.push((init.body as URLSearchParams).get("refresh_token")!);
    return [200, { access_token: "nuevo", refresh_token: `r${refreshes.length + 1}`, expires_in: expires }];
  };
  const webUrl = "https://onedrive.live.com?cid=1&id=2";
  fake = (url, init) => {
    if (url.includes("/oauth2/")) return token(init);
    return init.method === "PUT" ? [201, { id: "o1", webUrl }] : [404, {}];
  };
  const settings = (await post("getCloudSettings", {})).body;
  assert.equal(settings.microsoftOneDriveConnected, true);
  assert.equal(settings.provider, provider);
  expires = 3600;
  const id = await newTicket();
  const { body } = await post("uploadTicket", { id, provider });
  // Microsoft da un token de refresco nuevo cada vez: hay que usar el último.
  assert.deepEqual(refreshes, ["r1", "r2"]);
  assert.equal(body.status, "subido");
  assert.equal(body.alreadyExisted, false);
  assert.equal(body.ticket.onedriveUrl, webUrl);
  assert.equal(body.ticket.onedriveFolder, "Mis tickets/Año #1");
  assert.equal(body.ticket.expiresAt, null);
  const put = calls.at(-1)!;
  assert.equal(
    put.url,
    `https://graph.microsoft.com/v1.0/me/drive/root:/Mis%20tickets/A%C3%B1o%20%231/Bar-%C3%91o%C3%B1o-${serial}.pdf:/content?@microsoft.graph.conflictBehavior=fail`,
  );
  assert.equal((put.init.headers as Record<string, string>).Authorization, "Bearer nuevo");
  assert.equal(Buffer.from(put.init.body as Uint8Array).toString(), "%PDF-1.4 prueba");

  calls = [];
  fake = () => [200, { id: "o2", webUrl }];
  const exists = await post("uploadTicket", { id: await newTicket(), provider });
  assert.equal(exists.body.alreadyExisted, true);
  assert.ok(calls.every((call) => call.init.method !== "PUT"));

  let gets = 0;
  fake = (_url, init) =>
    init.method === "PUT" ? [409, {}] : ++gets === 1 ? [404, {}] : [200, { id: "o3", webUrl }];
  const race = await post("uploadTicket", { id: await newTicket(), provider });
  assert.equal(race.body.alreadyExisted, true);

  fake = () => [401, {}];
  const revoked = await post("uploadTicket", { id: await newTicket(), provider });
  assert.match(revoked.body.error, /Vuelve a conectarlo/);
  assert.equal((await post("getCloudSettings", {})).body.microsoftOneDriveConnected, false);
});

test("Box ya no existe", async () => {
  assert.equal((await post("setCloudProvider", { provider: "box" })).status, 400);
  const start = await realFetch(`${base}/oauth/box/start`, { headers: { cookie } });
  assert.equal(start.status, 404);
});

test("frena la fuerza bruta sin echar a quien ya entró", async () => {
  const attempt = async () =>
    (await realFetch(`${base}/login`, {
      method: "POST",
      body: new URLSearchParams({ password: "mala" }),
    })).status;
  for (let i = 0; i < 10; i++) assert.equal(await attempt(), 401);
  assert.equal(await attempt(), 429);
  assert.equal((await post("listTickets", {})).status, 200);
});
