import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { serve, type ServerType } from "@hono/node-server";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "tickets-test-"));
process.env.APP_PASSWORD = "secreta";
process.env.PUBLIC_URL = "https://tickets.example";
for (const name of ["GOOGLE", "DROPBOX"]) {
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
  const { tickets, cloudTokens } = await import("../src/schema");
  const { eq } = await import("drizzle-orm");
  db.insert(cloudTokens)
    .values({ provider: "google_drive", accessToken: "t", expiresAt: new Date(Date.now() + 1e7) })
    .run();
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
  age(subiendo, 13 * HOUR, { dropboxStatus: "subiendo", dropboxStartedAt: new Date() });
  age(atascado, 13 * HOUR, {
    dropboxStatus: "subiendo", dropboxStartedAt: new Date(Date.now() - HOUR),
  });
  age(fallido, 13 * HOUR, { dropboxStatus: "error" });

  const after = await list();
  db.delete(cloudTokens).run();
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
  const { body } = await post("uploadTicket", { id, provider: "dropbox" });
  assert.equal(body.ok, false);
  assert.match(body.error, /no está conectado/);
  assert.equal(body.ticket.dropboxStatus, "error");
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
  assert.equal(body.ticket.driveFolder, "TicketEscaneados");
  assert.equal(folders, 1);
  const upload = calls.find((call) => call.url.includes("/upload/"))!;
  const sent = (upload.init.body as Buffer).toString();
  assert.match(sent, /"parents":\["carpeta1"\]/);
  assert.match(sent, /%PDF-1.4 prueba/);
  assert.match(sent, new RegExp(`"appProperties":{"empresa":"Bar","tipo":"ticket","numero":"N-0000${serial}","fecha":"2026-01-02"}`));
  calls = [];
  const again = await post("uploadTicket", { id, provider: "google_drive" });
  assert.equal(again.body.alreadyExisted, true);
  assert.equal(calls.length, 0);
});

test("Dropbox: refresca el token una vez y escapa los acentos", async () => {
  await post("setCloudFolder", { provider: "dropbox", folder: "/Mis tickets//../2026/" });
  await connect("dropbox", { access_token: "viejo", refresh_token: "r", expires_in: 1 });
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

test("lee los tickets que ya están en Drive y trae su PDF al abrirlo", async () => {
  const { buildPdfFromJpeg } = await import("../../client/src/pdf");
  const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  const pdf = buildPdfFromJpeg(jpeg, 10, 20, "x");
  const view = "https://drive.google.com/file/d/";
  const dia = "grupo-dia-b26823088-factura-simplificada-1387504-00076141-07-11-2026-09-29.pdf";
  const drive: Fake = (url) => {
    const q = new URL(url).searchParams.get("q") ?? "";
    if (q.startsWith("name = 'TicketEscaneados'")) return [200, { files: [{ id: "raiz", name: "TicketEscaneados" }] }];
    if (q.startsWith("mimeType = 'application/pdf'")) {
      return [200, { files: [
        { id: "d1", name: dia, createdTime: "2026-12-27T02:00:00Z" },
        { id: "d4", name: "movido.pdf", createdTime: "2026-12-26T02:00:00Z" },
      ] }];
    }
    if (q.includes("mimeType =")) return [200, { files: [{ id: "a26", name: "2026" }] }];
    if (q.startsWith("'raiz'")) return [200, { files: [] }];
    if (!url.includes("pageToken")) {
      return [200, { nextPageToken: "p2", files: [
        { id: "d1", name: dia, webViewLink: view + "d1", createdTime: "2026-12-27T02:00:00Z" },
      ] }];
    }
    return [200, { files: [
      { id: "d2", name: "renombrado.pdf", webViewLink: "https://malo.example", createdTime: "2026-12-26T02:00:00Z",
        appProperties: { empresa: "Día", total: "7,18 €", fecha: "2026-12-26" } },
      { id: "d3", name: "notas.txt", createdTime: "2026-12-26T02:00:00Z" },
    ] }];
  };
  fake = drive;
  const read = () => post("importCloudTickets", { provider: "google_drive" });
  // Dos lecturas a la vez no duplican nada.
  const [a, b] = await Promise.all([read(), read()]);
  assert.equal(a.body.imported + b.body.imported, 3);
  assert.deepEqual((await read()).body, { ok: true, imported: 0 });

  const { tickets } = (await post("listTickets", {})).body;
  const found = tickets.find((t: any) => t.filename === dia);
  assert.deepEqual(
    [found.empresa, found.nif, found.tipo, found.numero, found.fecha, found.hora],
    ["Grupo Dia", "B26823088", "factura simplificada", "1387504-00076141", "2026-11-07", "09:29"],
  );
  assert.equal(found.driveUrl, view + "d1");
  assert.equal(found.driveFolder, "TicketEscaneados/2026");
  assert.equal(found.expiresAt, null);
  const exact = tickets.find((t: any) => t.filename === "renombrado.pdf");
  assert.deepEqual([exact.empresa, exact.total, exact.driveUrl], ["Día", "7,18 €", null]);

  let downloads = 0;
  const simulated = globalThis.fetch;
  globalThis.fetch = (async (input: string) => {
    assert.match(String(input), /\/d1\?alt=media$/);
    downloads++;
    return new Response(pdf);
  }) as typeof fetch;
  const open = async (url: string) =>
    new Uint8Array(await (await realFetch(base + url, { headers: { cookie } })).arrayBuffer());
  const [image, file] = await Promise.all([open(found.imageUrl), open(found.pdfUrl)]);
  assert.deepEqual(image, jpeg);
  assert.deepEqual(file, pdf);
  await open(found.pdfUrl);
  assert.equal(downloads, 1);
  globalThis.fetch = simulated;
});

test("Drive: con permiso de lectura ve la carpeta de antes y sube a la que puede", async () => {
  assert.equal((await post("getCloudSettings", {})).body.googleDriveReadsAll, false);
  const start = await realFetch(`${base}/oauth/google_drive/start?leer=todo`, {
    headers: { cookie },
    redirect: "manual",
  });
  const scope = new URL(start.headers.get("location")!).searchParams.get("scope")!;
  assert.match(scope, /drive\.file .*drive\.readonly$/);
  await connect("google_drive", { access_token: "t", refresh_token: "r", expires_in: 3600, scope });
  assert.equal((await post("getCloudSettings", {})).body.googleDriveReadsAll, true);

  let forbidden = 0;
  fake = (url, init) => {
    if (url.includes("/upload/")) {
      if (String(init.body).includes('"parents":["muse"]')) {
        forbidden++;
        return [403, {}];
      }
      assert.match(String(init.body), /"parents":\["propia"\]/);
      return [200, { id: "f9" }];
    }
    const q = new URL(url).searchParams.get("q") ?? "";
    // Con este permiso nunca se busca fuera de la carpeta.
    assert.doesNotMatch(q, /^mimeType = 'application/);
    if (q.startsWith("name = 'TicketEscaneados'")) return [200, { files: [{ id: "muse" }, { id: "propia" }] }];
    if (q.startsWith("'muse'") && q.includes("!=")) {
      return [200, { files: [{ id: "m1", name: "super-ticket-7-01-02-2026.pdf", createdTime: "2026-02-01T10:00:00Z" }] }];
    }
    return [200, { files: [] }];
  };
  assert.deepEqual((await post("importCloudTickets", { provider: "google_drive" })).body, { ok: true, imported: 1 });
  const { body } = await post("uploadTicket", { id: await newTicket(), provider: "google_drive" });
  assert.equal(body.ok, true);
  assert.equal(forbidden, 1);
});

test("lee la carpeta de Dropbox sin tomar otros PDF por tickets", async () => {
  const entry = (id: string, name: string) => ({ ".tag": "file", id, name, server_modified: "2026-12-27T02:00:00Z" });
  fake = (url, init) => {
    const body = JSON.parse(String(init.body));
    if (url.endsWith("/list_folder")) {
      assert.equal(body.path, "/Tickets");
      return [200, { entries: [entry("id:a", "contrato.pdf"), { ".tag": "folder", id: "id:f", name: "x.pdf" }], cursor: "c", has_more: true }];
    }
    assert.equal(body.cursor, "c");
    return [200, { entries: [entry("id:b", "game-b81209751-factura-0115007460-14-02-2025-04-35.pdf")], cursor: "c", has_more: false }];
  };
  await post("setCloudFolder", { provider: "dropbox", folder: "Tickets" });
  const { tickets } = (await post("listTickets", {})).body;
  assert.equal(tickets.some((t: any) => t.filename === "contrato.pdf"), false);
  const game = tickets.find((t: any) => t.empresa === "Game");
  assert.deepEqual([game.numero, game.fecha, game.dropboxStatus, game.pdfUrl], ["0115007460", "2025-02-14", "subido", ""]);

  // Con el permiso de lectura, el mismo ticket ya ofrece su PDF y su foto.
  const { buildPdfFromJpeg } = await import("../../client/src/pdf");
  const jpeg = new Uint8Array([0xff, 0xd8, 9, 9, 0xff, 0xd9]);
  const pdf = buildPdfFromJpeg(jpeg, 10, 20, "x");
  assert.equal((await post("getCloudSettings", {})).body.dropboxReads, false);
  calls = [];
  await connect("dropbox", {
    access_token: "t", refresh_token: "r", expires_in: 3600,
    scope: "files.content.read files.content.write files.metadata.read",
  });
  assert.equal((await post("getCloudSettings", {})).body.dropboxReads, true);
  const readable = (await post("listTickets", {})).body.tickets.find((t: any) => t.id === game.id);
  const simulated = globalThis.fetch;
  globalThis.fetch = (async (input: string, init: RequestInit) => {
    assert.match(String(input), /\/2\/files\/download$/);
    assert.equal((init.headers as Record<string, string>)["Dropbox-API-Arg"], '{"path":"id:b"}');
    return new Response(pdf);
  }) as typeof fetch;
  for (const [url, expected] of [[readable.imageUrl, jpeg], [readable.pdfUrl, pdf]]) {
    const response = await realFetch(base + url, { headers: { cookie } });
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), expected);
  }
  globalThis.fetch = simulated;
  fake = () => [409, {}];
  assert.deepEqual((await post("importCloudTickets", { provider: "dropbox" })).body, { ok: true, imported: 0 });
  fake = () => [500, {}];
  assert.equal((await post("importCloudTickets", { provider: "dropbox" })).body.ok, false);
});

test("datos a partir del nombre del fichero", async () => {
  const { parseFilename } = await import("../src/cloud-import");
  const parts = (name: string) => {
    const p = parseFilename(name);
    return [p.empresa, p.nif, p.tipo, p.numero, p.fecha, p.hora].join("|");
  };
  assert.equal(parts("bar-pepe-ticket-a-12-01-02-2026.pdf"), "Bar Pepe||ticket|A-12|2026-02-01|");
  assert.equal(parts("bar-pepe-123.pdf"), "Bar Pepe|||123||");
  assert.equal(parts("Bar-Ñoño-7.pdf"), "Bar Ñoño|||7||");
  assert.equal(parts("ticket.pdf"), "||ticket|||");
  assert.equal(parts("b26823088-45-31-12-2026-23-59.pdf"), "|B26823088||45|2026-12-31|23:59");
});

test("Dropbox: permiso retirado, avisa y se desconecta", async () => {
  // Un fallo pasajero o una clave mal puesta no olvidan la conexión.
  for (const answer of [[503, {}], [401, { error: "invalid_client" }]] as const) {
    fake = (url) => (url.endsWith("/oauth2/token") ? [answer[0], answer[1]] : [401, {}]);
    const retry = await post("uploadTicket", { id: await newTicket(), provider: "dropbox" });
    assert.equal(retry.body.ok, false);
    assert.equal((await post("getCloudSettings", {})).body.dropboxConnected, true);
  }
  // Si solo caducó el token, se renueva y la subida sigue.
  fake = (url, init) => {
    if (url.endsWith("/oauth2/token")) return [200, { access_token: "otro", expires_in: 3600 }];
    if ((init.headers as Record<string, string>).Authorization !== "Bearer otro") return [401, {}];
    return url.endsWith("/get_metadata") ? [409, {}] : [200, { id: "id:9" }];
  };
  const renewed = await post("uploadTicket", { id: await newTicket(), provider: "dropbox" });
  assert.equal(renewed.body.ok, true);
  fake = (url) =>
    url.endsWith("/oauth2/token") ? [400, { error: "invalid_grant" }] : [401, {}];
  const { body } = await post("uploadTicket", { id: await newTicket(), provider: "dropbox" });
  assert.match(body.error, /Vuelve a conectarlo/);
  assert.equal((await post("getCloudSettings", {})).body.dropboxConnected, false);
  // Caducar no es quitarla: sus tickets siguen a la vista.
  const { tickets } = (await post("listTickets", {})).body;
  assert.ok(tickets.some((t: any) => t.id === renewed.body.ticket.id));
});

test("al quitar una nube se ocultan sus tickets y al volver a ponerla reaparecen", async () => {
  const list = async () => (await post("listTickets", {})).body.tickets as any[];
  await connect("dropbox", { access_token: "t", refresh_token: "r", expires_in: 3600 });
  fake = (url) => {
    if (url.endsWith("/get_metadata")) return [409, {}];
    if (url.includes("googleapis") && !url.includes("/upload/")) return [200, { files: [{ id: "propia" }] }];
    return [200, { id: `x${calls.length}`, webViewLink: "https://drive.google.com/file/d/x" }];
  };
  const ids: Record<string, number> = { local: await newTicket() };
  for (const [key, providers] of [["drive", ["google_drive"]], ["dropbox", ["dropbox"]], ["dos", ["google_drive", "dropbox"]]] as const) {
    ids[key] = await newTicket();
    for (const provider of providers) {
      assert.equal((await post("uploadTicket", { id: ids[key], provider })).body.ok, true);
    }
  }
  const visible = async () => {
    const shown = new Set((await list()).map((t) => t.id));
    return Object.keys(ids).filter((key) => shown.has(ids[key]));
  };
  const before = await list();
  assert.deepEqual(await visible(), ["local", "drive", "dropbox", "dos"]);

  await post("disconnectCloud", { provider: "dropbox" });
  assert.deepEqual(await visible(), ["local", "drive", "dos"]);
  const both = (await list()).find((t) => t.id === ids.dos);
  assert.deepEqual([both.driveStatus, both.dropboxStatus, both.dropboxUrl], ["subido", "", null]);
  await post("disconnectCloud", { provider: "google_drive" });
  assert.deepEqual(await visible(), ["local"]);

  for (const provider of ["google_drive", "dropbox"]) {
    calls = [];
    await connect(provider, { access_token: "t", refresh_token: "r", expires_in: 3600 });
  }
  assert.deepEqual(await list(), before);
});

test("Box y OneDrive ya no existen", async () => {
  for (const provider of ["box", "microsoft_onedrive"]) {
    assert.equal((await post("setCloudProvider", { provider })).status, 400);
    const start = await realFetch(`${base}/oauth/${provider}/start`, { headers: { cookie } });
    assert.equal(start.status, 404);
  }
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
