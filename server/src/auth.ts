// Acceso con una única contraseña (APP_PASSWORD) y una cookie firmada.
// Cambiar la contraseña invalida todas las sesiones.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config";

export const SESSION_COOKIE = "sesion";
export const SESSION_SECONDS = 60 * 60 * 24 * 90;

const secretPath = join(config.dataDir, "session.key");
if (!existsSync(secretPath)) {
  writeFileSync(secretPath, randomBytes(32).toString("hex"), { mode: 0o600 });
}
const secret = readFileSync(secretPath, "utf8");

const hmac = (value: string) =>
  createHmac("sha256", secret).update(value).digest("hex");
const sign = (expires: string) => hmac(`sesion:${expires}:${config.password}`);
const equal = (a: string, b: string) =>
  timingSafeEqual(Buffer.from(hmac(a)), Buffer.from(hmac(b)));

export function createSession(): string {
  const expires = String(Date.now() + SESSION_SECONDS * 1000);
  return `${expires}.${sign(expires)}`;
}

export function isValidSession(token: string | undefined): boolean {
  if (!config.password) return true;
  const [expires, signature] = token?.split(".") ?? [];
  if (!expires || !signature) return false;
  return equal(signature, sign(expires)) && Number(expires) > Date.now();
}

// Freno a la fuerza bruta: 10 fallos por dirección cada 15 minutos.
const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;
const failures = new Map<string, { count: number; until: number }>();

export function checkPassword(
  attempt: string,
  address: string,
): "ok" | "mal" | "bloqueado" {
  const now = Date.now();
  for (const [key, entry] of failures) {
    if (entry.until < now) failures.delete(key);
  }
  const entry = failures.get(address) ?? { count: 0, until: now + WINDOW_MS };
  if (entry.count >= MAX_FAILURES) return "bloqueado";
  if (equal(attempt, config.password)) {
    failures.delete(address);
    return "ok";
  }
  entry.count++;
  failures.set(address, entry);
  return "mal";
}
