// Privileged host handlers for the manual cloud-upload buttons.
//
// Actions cannot read blob bytes back and cannot run host commands, so
// the client fetches the saved PDF and passes it (base64) to the upload
// action, which delegates here. These handlers talk to the user's cloud
// through the Muse connector CLIs (Google Drive, Dropbox, Box).
// Drive keeps its configured layout:
//
//   TicketEscaneados/<current year>/<empresa-tipo-número-fecha.pdf>
//
// Both Drive folders are searched by name first and created only if
// missing, so when the year changes the new year folder appears on the
// first upload of that year. Dropbox and Box have no preset folder:
// the PDF goes to the destination folder the user wrote for that cloud in
// the gear menu ('' = its root, each path segment created if missing,
// no year subfolder imposed). If a file with that name already sits in
// the destination folder, nothing is uploaded again; the existing
// file is reported back.
// Dropbox and Box are real connectors but may not be connected yet:
// then the handler reports «sin conectar» honestly and uploads nothing.
// This only ever runs when the user presses the button on a saved ticket.
// A status handler reports each connector's real connection state for
// the gear menu, so no card ever fakes being connected.

import { execFile } from "node:child_process";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import {
  definePrivilegedContracts,
  definePrivilegedHandlers,
  z,
} from "@hatch/space-sdk";

const execFileAsync = promisify(execFile);
const DRIVE_CLI = "/opt/hatch/bin/hatch_gws_cli";
const DROPBOX_CLI = "/opt/hatch/bin/dropbox";
const BOX_CLI = "/opt/hatch/bin/box-cli";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const ROOT_FOLDER_NAME = "TicketEscaneados";

export const privileged = definePrivilegedContracts({
  uploadTicketPdfToDrive: {
    request: z.object({
      filename: z.string().min(1).max(200),
      year: z.string().regex(/^\d{4}$/),
      pdfBase64: z.string().min(1),
    }),
    response: z.object({
      ok: z.boolean(),
      alreadyExisted: z.boolean(),
      driveFileId: z.string().nullable(),
      driveUrl: z.string().nullable(),
      folder: z.string(),
      error: z.string().nullable(),
    }),
    capabilities: [
      "google_drive.files.get",
      "google_drive.files.create.private",
      "google_drive.files.create.shared",
    ],
    timeoutMs: 180000,
  },
  uploadTicketPdfToDropbox: {
    request: z.object({
      filename: z.string().min(1).max(200),
      // the user's chosen destination folder; '' means the Dropbox root.
      folder: z.string().max(200),
      pdfBase64: z.string().min(1),
    }),
    response: z.object({
      ok: z.boolean(),
      alreadyExisted: z.boolean(),
      fileId: z.string().nullable(),
      url: z.string().nullable(),
      folder: z.string(),
      error: z.string().nullable(),
    }),
    capabilities: ["dropbox.content.read", "dropbox.content.manage"],
    timeoutMs: 180000,
  },
  uploadTicketPdfToBox: {
    request: z.object({
      filename: z.string().min(1).max(200),
      // the user's chosen destination folder; '' means the Box root.
      folder: z.string().max(200),
      pdfBase64: z.string().min(1),
    }),
    response: z.object({
      ok: z.boolean(),
      alreadyExisted: z.boolean(),
      fileId: z.string().nullable(),
      url: z.string().nullable(),
      folder: z.string(),
      error: z.string().nullable(),
    }),
    capabilities: ["box.content.read", "box.content.manage"],
    timeoutMs: 180000,
  },
  getCloudConnectionStatus: {
    request: z.object({}),
    response: z.object({
      googleDriveConnected: z.boolean(),
      dropboxConnected: z.boolean(),
      boxConnected: z.boolean(),
    }),
    capabilities: [
      "google_drive.files.get",
      "dropbox.content.read",
      "box.content.read",
    ],
    timeoutMs: 60000,
  },
});

interface DriveFile {
  id?: string;
  name?: string;
  mimeType?: string;
  webViewLink?: string;
  parents?: string[];
  createdTime?: string;
}

async function drive(args: string[]): Promise<Record<string, unknown>> {
  const { stdout } = await execFileAsync(DRIVE_CLI, ["drive", ...args], {
    timeout: 90000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const start = stdout.indexOf("{");
  if (start < 0) throw new Error("Drive no ha devuelto una respuesta válida.");
  return JSON.parse(stdout.slice(start)) as Record<string, unknown>;
}

function escapeQueryValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

async function findFolder(
  name: string,
  parentId: string | null,
): Promise<DriveFile | null> {
  const clauses = [
    `name = '${escapeQueryValue(name)}'`,
    `mimeType = '${FOLDER_MIME}'`,
    "trashed=false",
  ];
  if (parentId) clauses.push(`'${parentId}' in parents`);
  const result = await drive([
    "files",
    "list",
    "--params",
    JSON.stringify({
      q: clauses.join(" and "),
      pageSize: 10,
      orderBy: "createdTime",
      fields: "files(id,name,mimeType,parents,createdTime,webViewLink)",
    }),
  ]);
  const files = (result.files ?? []) as DriveFile[];
  return files.find((file) => file.id) ?? null;
}

async function createFolder(
  name: string,
  parentId: string,
): Promise<DriveFile> {
  const result = await drive([
    "files",
    "create",
    "--params",
    JSON.stringify({
      ignoreDefaultVisibility: true,
      fields: "id,name,mimeType,parents,webViewLink",
    }),
    "--json",
    JSON.stringify({
      name,
      mimeType: FOLDER_MIME,
      parents: [parentId],
    }),
  ]);
  const folder = result as DriveFile;
  if (!folder.id) throw new Error("Drive no ha creado la carpeta.");
  return folder;
}

async function ensureFolder(
  name: string,
  parentId: string | null,
): Promise<DriveFile> {
  const existing = await findFolder(name, parentId);
  if (existing) return existing;
  return createFolder(name, parentId ?? "root");
}

async function findFileInFolder(
  filename: string,
  folderId: string,
): Promise<DriveFile | null> {
  const result = await drive([
    "files",
    "list",
    "--params",
    JSON.stringify({
      q:
        `name = '${escapeQueryValue(filename)}' and '${folderId}' in parents ` +
        "and trashed=false",
      pageSize: 10,
      orderBy: "createdTime",
      fields: "files(id,name,mimeType,parents,createdTime,webViewLink)",
    }),
  ]);
  const files = (result.files ?? []) as DriveFile[];
  return (
    files.find((file) => file.id && file.mimeType !== FOLDER_MIME) ?? null
  );
}


// Writes the PDF to a temporary file the Drive connector can upload from:
// an absolute path inside home (the connector rejects paths outside it),
// in a spot this handler can actually write to. The artifact folder itself
// is read-only here, so it is never used. The caller deletes the file.
async function writeTempPdf(pdf: Buffer, filename: string): Promise<string> {
  const safeName = basename(filename).replace(/[^a-zA-Z0-9._-]+/g, "-");
  const uniqueName = `${process.pid}-${Date.now()}-${safeName}`;
  const candidateDirs = [
    join(homedir(), ".cache", "escaneador-de-tickets", "drive-upload"),
    join(homedir(), "workspace", ".escaneador-de-tickets-upload"),
    join(tmpdir(), "escaneador-de-tickets-upload"),
  ];
  let lastError: unknown = null;
  for (const dir of candidateDirs) {
    const path = join(dir, uniqueName);
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(path, pdf);
      return path;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("No se ha podido preparar el PDF para subirlo.");
}

// --- Dropbox / Box helpers -------------------------------------------------
//
// Both connectors are real but may be disconnected, and their MCP tool
// output shapes are only visible once connected, so parsing here is
// deliberately tolerant: JSON is unwrapped recursively (including JSON
// embedded in text fields) and file/folder entries are collected by
// name + id wherever they appear. Nothing here invents a connection or
// an upload: every failure returns an honest Spanish error.

interface CliResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

async function runCli(bin: string, args: string[]): Promise<CliResult> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      timeout: 90000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { ok: true, stdout, stderr };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? e.message ?? "",
    };
  }
}

function parseJsonLoose(text: string): unknown {
  const start = text.search(/[[{]/);
  if (start < 0) return null;
  try {
    return JSON.parse(text.slice(start)) as unknown;
  } catch {
    const end = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
    if (end <= start) return null;
    try {
      return JSON.parse(text.slice(start, end + 1)) as unknown;
    } catch {
      return null;
    }
  }
}

interface CloudEntry {
  id: string;
  name: string;
  type: string;
}

function collectEntries(value: unknown, out: CloudEntry[], depth = 0): void {
  if (depth > 12 || value === null || value === undefined) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      collectEntries(parseJsonLoose(trimmed), out, depth + 1);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectEntries(item, out, depth + 1);
    return;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const name = obj.name;
    const id = obj.id;
    if (
      typeof name === "string" &&
      (typeof id === "string" || typeof id === "number")
    ) {
      const rawType = obj.type ?? obj[".tag"];
      out.push({
        id: String(id),
        name,
        type: typeof rawType === "string" ? rawType.toLowerCase() : "",
      });
    }
    for (const item of Object.values(obj)) {
      collectEntries(item, out, depth + 1);
    }
  }
}

function entriesFrom(text: string): CloudEntry[] {
  const out: CloudEntry[] = [];
  collectEntries(parseJsonLoose(text), out);
  const seen = new Set<string>();
  return out.filter((entry) => {
    const key = `${entry.id}|${entry.name}|${entry.type}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function findEntry(
  entries: CloudEntry[],
  name: string,
  type?: string,
): CloudEntry | null {
  const wanted = name.toLowerCase();
  return (
    entries.find(
      (entry) =>
        entry.name.toLowerCase() === wanted &&
        (!type || entry.type === "" || entry.type === type),
    ) ?? null
  );
}

function looksLikeScopeProblem(text: string): boolean {
  return /scope|not_granted|additional .*access|read[- ]only|permission|forbidden|insufficient/i.test(
    text,
  );
}

async function dropboxConnected(): Promise<boolean> {
  const result = await runCli(DROPBOX_CLI, ["status"]);
  const parsed = parseJsonLoose(result.stdout) as Record<
    string,
    unknown
  > | null;
  return (
    parsed?.authenticated === true || parsed?.auth_status === "connected"
  );
}

async function boxConnected(): Promise<boolean> {
  const result = await runCli(BOX_CLI, ["status"]);
  const parsed = parseJsonLoose(result.stdout) as Record<
    string,
    unknown
  > | null;
  if (!parsed) return false;
  return (
    parsed.status === "connected" ||
    parsed.authenticated === true ||
    parsed.connected === true ||
    (parsed.connection_required === false && parsed.ok === true)
  );
}

async function driveConnected(): Promise<boolean> {
  try {
    const status = await drive(["status"]);
    return status.status === "connected";
  } catch {
    return false;
  }
}

// Dropbox tool names/schemas are only listed once connected, so the
// handler discovers them at runtime (`list-tools`) and only ever calls
// a tool that list actually offers, building arguments from its schema.
interface DropboxTool {
  name: string;
  props: string[];
}

function collectDropboxTools(
  value: unknown,
  out: DropboxTool[],
  depth = 0,
): void {
  if (depth > 12 || value === null || value === undefined) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      collectDropboxTools(parseJsonLoose(trimmed), out, depth + 1);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectDropboxTools(item, out, depth + 1);
    return;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const schema = (obj.inputSchema ?? obj.input_schema ?? obj.schema) as
      | Record<string, unknown>
      | undefined;
    if (typeof obj.name === "string" && schema && typeof schema === "object") {
      const properties = schema.properties as
        | Record<string, unknown>
        | undefined;
      out.push({
        name: obj.name,
        props: properties ? Object.keys(properties) : [],
      });
    }
    for (const item of Object.values(obj)) {
      collectDropboxTools(item, out, depth + 1);
    }
  }
}

async function dropboxTools(): Promise<DropboxTool[]> {
  const result = await runCli(DROPBOX_CLI, ["list-tools"]);
  if (!result.ok) return [];
  const out: DropboxTool[] = [];
  collectDropboxTools(parseJsonLoose(result.stdout), out);
  return out;
}

function pickTool(
  tools: DropboxTool[],
  test: (name: string) => boolean,
): DropboxTool | null {
  return tools.find((tool) => test(tool.name.toLowerCase())) ?? null;
}

function toolArgs(
  tool: DropboxTool,
  values: Record<string, string>,
  fallback: Record<string, string>,
): Record<string, string> {
  if (tool.props.length === 0) return fallback;
  const args: Record<string, string> = {};
  for (const prop of tool.props) {
    const value = values[prop];
    if (value !== undefined) args[prop] = value;
  }
  return Object.keys(args).length > 0 ? args : fallback;
}

async function callDropboxTool(
  tool: DropboxTool,
  args: Record<string, string>,
): Promise<CliResult> {
  return runCli(DROPBOX_CLI, [
    "call-tool",
    "--name",
    tool.name,
    "--arguments-json",
    JSON.stringify(args),
  ]);
}

async function callBoxTool(
  name: string,
  args: Record<string, string | number>,
): Promise<CliResult> {
  return runCli(BOX_CLI, [
    "call-tool",
    "--name",
    name,
    "--arguments-json",
    JSON.stringify(args),
  ]);
}

async function listBoxFolder(folderId: string): Promise<CloudEntry[] | null> {
  const result = await callBoxTool("list_folder_content_by_folder_id", {
    folder_id: folderId,
    limit: 200,
  });
  if (!result.ok) return null;
  return entriesFrom(result.stdout);
}

async function ensureBoxFolder(
  name: string,
  parentId: string,
): Promise<string | null> {
  const before = await listBoxFolder(parentId);
  const existing = before ? findEntry(before, name, "folder") : null;
  if (existing) return existing.id;
  const created = await callBoxTool("create_folder", {
    name,
    parent_folder_id: parentId,
  });
  if (created.ok) {
    const entry = findEntry(entriesFrom(created.stdout), name, "folder");
    if (entry) return entry.id;
  }
  // It may already exist (created meanwhile, or listing lagged): look again.
  const after = await listBoxFolder(parentId);
  return after ? (findEntry(after, name, "folder")?.id ?? null) : null;
}

// Segments of the user's chosen destination folder (already normalized by
// the action, but never trust a path blindly): [] means the root.
function folderSegments(folder: string): string[] {
  return folder
    .split(/[\\/]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment !== "" && segment !== "." && segment !== "..");
}

function validPdf(pdf: Buffer): boolean {
  return pdf.length > 0 && pdf.subarray(0, 4).toString("latin1") === "%PDF";
}

export const privilegedHandlers = definePrivilegedHandlers(privileged, {
  async uploadTicketPdfToDrive(args) {
    const folder = `${ROOT_FOLDER_NAME}/${args.year}`;
    const fail = (error: string) => ({
      ok: false,
      alreadyExisted: false,
      driveFileId: null,
      driveUrl: null,
      folder,
      error,
    });
    let tempPath: string | null = null;
    try {
      const status = await drive(["status"]);
      if (status.status !== "connected") {
        return fail(
          "Google Drive no está conectado. Conéctalo y vuelve a intentarlo.",
        );
      }

      const pdf = Buffer.from(args.pdfBase64, "base64");
      if (pdf.length === 0 || pdf.subarray(0, 4).toString("latin1") !== "%PDF") {
        return fail("El PDF del ticket no se ha podido leer para subirlo.");
      }

      const root = await ensureFolder(ROOT_FOLDER_NAME, null);
      const yearFolder = await ensureFolder(args.year, root.id ?? "root");
      const yearFolderId = yearFolder.id;
      if (!yearFolderId) throw new Error("Sin carpeta del año en Drive.");

      const existing = await findFileInFolder(args.filename, yearFolderId);
      if (existing?.id) {
        let driveUrl = existing.webViewLink ?? null;
        if (!driveUrl) {
          const got = (await drive([
            "files",
            "get",
            "--params",
            JSON.stringify({
              fileId: existing.id,
              fields: "id,name,parents,webViewLink",
            }),
          ])) as DriveFile;
          driveUrl = got.webViewLink ?? null;
        }
        return {
          ok: true,
          alreadyExisted: true,
          driveFileId: existing.id,
          driveUrl,
          folder,
          error: null,
        };
      }

      // The connector only uploads from an absolute path inside home, and
      // this handler's working directory (the artifact folder) is mounted
      // read-only — writing the temp PDF there failed with EROFS, which is
      // why the year folder was created but no PDF ever arrived. Write it
      // under home instead, trying a few writable spots in order.
      tempPath = await writeTempPdf(pdf, args.filename);

      const created = (await drive([
        "files",
        "create",
        "--params",
        JSON.stringify({
          ignoreDefaultVisibility: true,
          fields: "id,name,mimeType,parents,webViewLink",
        }),
        "--json",
        JSON.stringify({
          name: args.filename,
          mimeType: "application/pdf",
          parents: [yearFolderId],
        }),
        "--upload",
        tempPath,
        "--upload-content-type",
        "application/pdf",
      ])) as DriveFile;
      if (!created.id) throw new Error("Drive no ha confirmado la subida.");

      let driveUrl = created.webViewLink ?? null;
      if (!driveUrl) {
        const got = (await drive([
          "files",
          "get",
          "--params",
          JSON.stringify({
            fileId: created.id,
            fields: "id,name,parents,webViewLink",
          }),
        ])) as DriveFile;
        driveUrl = got.webViewLink ?? null;
      }
      return {
        ok: true,
        alreadyExisted: false,
        driveFileId: created.id,
        driveUrl,
        folder,
        error: null,
      };
    } catch {
      return fail(
        "No se ha podido subir a Drive. Inténtalo otra vez en un momento.",
      );
    } finally {
      if (tempPath) await unlink(tempPath).catch(() => undefined);
    }
  },

  async uploadTicketPdfToDropbox(args) {
    // the user's chosen destination folder; '' is the Dropbox root, whose
    // path is "" for listing and "/<filename>" for the file itself.
    const segments = folderSegments(args.folder);
    const folder = segments.join("/");
    const folderPath = folder ? `/${folder}` : "";
    const filePath = `${folderPath}/${args.filename}`;
    // Opens the file in the user's own Dropbox web (login required); no
    // shared link is created, so the ticket stays private.
    const url = `https://www.dropbox.com/home/${[...segments, args.filename]
      .map(encodeURIComponent)
      .join("/")}`;
    const fail = (error: string) => ({
      ok: false,
      alreadyExisted: false,
      fileId: null,
      url: null,
      folder,
      error,
    });
    let tempPath: string | null = null;
    try {
      if (!(await dropboxConnected())) {
        return fail(
          "Dropbox no está conectado todavía. Conéctalo en Muse y vuelve a intentarlo; tu ticket sigue guardado en la app.",
        );
      }
      const pdf = Buffer.from(args.pdfBase64, "base64");
      if (!validPdf(pdf)) {
        return fail("El PDF del ticket no se ha podido leer para subirlo.");
      }

      const tools = await dropboxTools();

      // Create the user's destination folder (each segment in turn) if
      // the connector offers a create-folder tool; failures here are
      // not fatal because the upload itself creates missing parents.
      // An empty folder means the root: nothing to create.
      const createFolderTool = pickTool(
        tools,
        (name) => name.includes("create") && name.includes("folder"),
      );
      if (createFolderTool) {
        let prefix = "";
        for (const segment of segments) {
          prefix = `${prefix}/${segment}`;
          await callDropboxTool(
            createFolderTool,
            toolArgs(
              createFolderTool,
              { path: prefix, folder_path: prefix },
              { path: prefix },
            ),
          );
        }
      }

      // Already there? Check with whichever read tool is offered, so
      // the same ticket is never uploaded twice. (`create-file`
      // replaces at the same path, so even a missed check cannot
      // duplicate the file.)
      const metadataTool = pickTool(tools, (name) =>
        name.includes("metadata"),
      );
      const listTool = pickTool(
        tools,
        (name) => name.includes("list") && name.includes("folder"),
      );
      const searchTool = pickTool(tools, (name) => name.includes("search"));
      let existingId: string | null = null;
      let alreadyExisted = false;
      if (metadataTool) {
        const result = await callDropboxTool(
          metadataTool,
          toolArgs(
            metadataTool,
            { path: filePath, file_path: filePath },
            { path: filePath },
          ),
        );
        if (result.ok && result.stdout.includes(args.filename)) {
          alreadyExisted = true;
          existingId =
            findEntry(entriesFrom(result.stdout), args.filename)?.id ??
            null;
        }
      }
      if (!alreadyExisted && listTool) {
        const result = await callDropboxTool(
          listTool,
          toolArgs(
            listTool,
            { path: folderPath, folder_path: folderPath },
            { path: folderPath },
          ),
        );
        if (result.ok) {
          const entry = findEntry(
            entriesFrom(result.stdout),
            args.filename,
            "file",
          );
          if (entry) {
            alreadyExisted = true;
            existingId = entry.id;
          }
        }
      }
      if (!alreadyExisted && searchTool) {
        const result = await callDropboxTool(
          searchTool,
          toolArgs(
            searchTool,
            { query: args.filename, path: folderPath },
            { query: args.filename },
          ),
        );
        if (result.ok && result.stdout.includes(filePath)) {
          alreadyExisted = true;
          existingId =
            findEntry(entriesFrom(result.stdout), args.filename)?.id ??
            null;
        }
      }
      if (alreadyExisted) {
        return {
          ok: true,
          alreadyExisted: true,
          fileId: existingId,
          url,
          folder,
          error: null,
        };
      }

      tempPath = await writeTempPdf(pdf, args.filename);
      const uploaded = await runCli(DROPBOX_CLI, [
        "create-file",
        "--path",
        filePath,
        "--input",
        tempPath,
      ]);
      if (!uploaded.ok) {
        const text = `${uploaded.stdout} ${uploaded.stderr}`;
        if (/not_connected|not connected|reconnect/i.test(text)) {
          return fail(
            "Dropbox no está conectado todavía. Conéctalo en Muse y vuelve a intentarlo; tu ticket sigue guardado en la app.",
          );
        }
        if (looksLikeScopeProblem(text)) {
          return fail(
            "Dropbox está conectado solo para leer. Concede acceso de escritura a Dropbox en Muse y vuelve a intentarlo; tu ticket sigue guardado en la app.",
          );
        }
        return fail(
          "No se ha podido subir a Dropbox. Inténtalo otra vez en un momento.",
        );
      }
      const fileId =
        findEntry(entriesFrom(uploaded.stdout), args.filename)?.id ?? null;
      return {
        ok: true,
        alreadyExisted: false,
        fileId,
        url,
        folder,
        error: null,
      };
    } catch {
      return fail(
        "No se ha podido subir a Dropbox. Inténtalo otra vez en un momento.",
      );
    } finally {
      if (tempPath) await unlink(tempPath).catch(() => undefined);
    }
  },

  async uploadTicketPdfToBox(args) {
    // the user's chosen destination folder; '' is the Box root (id "0").
    const segments = folderSegments(args.folder);
    const folder = segments.join("/");
    const fail = (error: string) => ({
      ok: false,
      alreadyExisted: false,
      fileId: null,
      url: null,
      folder,
      error,
    });
    let tempPath: string | null = null;
    try {
      if (!(await boxConnected())) {
        return fail(
          "Box no está conectado todavía. Conéctalo en Muse y vuelve a intentarlo; tu ticket sigue guardado en la app.",
        );
      }
      const pdf = Buffer.from(args.pdfBase64, "base64");
      if (!validPdf(pdf)) {
        return fail("El PDF del ticket no se ha podido leer para subirlo.");
      }

      // Walk/create the user's destination folder segment by segment from
      // the root; an empty folder uploads straight to the root.
      let destinationFolderId = "0";
      for (const segment of segments) {
        const nextId = await ensureBoxFolder(segment, destinationFolderId);
        if (!nextId) {
          return fail(
            `No se ha podido preparar la carpeta «${folder}» en Box. Si Box está conectado solo para leer, concede acceso de escritura en Muse y vuelve a intentarlo.`,
          );
        }
        destinationFolderId = nextId;
      }

      const inDestination = await listBoxFolder(destinationFolderId);
      const existing = inDestination
        ? findEntry(inDestination, args.filename, "file")
        : null;
      if (existing) {
        return {
          ok: true,
          alreadyExisted: true,
          fileId: existing.id,
          url: `https://app.box.com/file/${existing.id}`,
          folder,
          error: null,
        };
      }

      tempPath = await writeTempPdf(pdf, args.filename);
      const uploaded = await runCli(BOX_CLI, [
        "upload",
        "--input",
        tempPath,
        "--name",
        args.filename,
        "--parent-folder-id",
        destinationFolderId,
      ]);
      if (!uploaded.ok) {
        const text = `${uploaded.stdout} ${uploaded.stderr}`;
        if (/not_connected|not connected|reconnect|connection_required/i.test(text)) {
          return fail(
            "Box no está conectado todavía. Conéctalo en Muse y vuelve a intentarlo; tu ticket sigue guardado en la app.",
          );
        }
        if (looksLikeScopeProblem(text)) {
          return fail(
            "Box está conectado solo para leer. Concede acceso de escritura a Box en Muse y vuelve a intentarlo; tu ticket sigue guardado en la app.",
          );
        }
        return fail(
          "No se ha podido subir a Box. Inténtalo otra vez en un momento.",
        );
      }
      let fileId =
        findEntry(entriesFrom(uploaded.stdout), args.filename, "file")
          ?.id ?? null;
      if (!fileId) {
        const after = await listBoxFolder(destinationFolderId);
        fileId = after
          ? (findEntry(after, args.filename, "file")?.id ?? null)
          : null;
      }
      return {
        ok: true,
        alreadyExisted: false,
        fileId,
        url: fileId ? `https://app.box.com/file/${fileId}` : null,
        folder,
        error: null,
      };
    } catch {
      return fail(
        "No se ha podido subir a Box. Inténtalo otra vez en un momento.",
      );
    } finally {
      if (tempPath) await unlink(tempPath).catch(() => undefined);
    }
  },

  async getCloudConnectionStatus() {
    const [googleDriveConnected, dropbox, box] = await Promise.all([
      driveConnected(),
      dropboxConnected(),
      boxConnected(),
    ]);
    return {
      googleDriveConnected,
      dropboxConnected: dropbox,
      boxConnected: box,
    };
  },
});
