// Configuración por variables de entorno (ver .env.example).
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const env = (name: string) => process.env[name]?.trim() || "";
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

const password = env("APP_PASSWORD");
// Sin contraseña la app solo escucha en este mismo equipo: los tickets
// llevan datos personales y nunca deben quedar abiertos a la red.
const host = env("HOST") || (password ? "0.0.0.0" : "127.0.0.1");
// Railway y Render dicen su dirección HTTPS; PUBLIC_URL manda si se define
// (por ejemplo, con un dominio propio).
const railwayDomain = env("RAILWAY_PUBLIC_DOMAIN");
const publicUrl = (
  env("PUBLIC_URL") ||
  (railwayDomain && `https://${railwayDomain}`) ||
  env("RENDER_EXTERNAL_URL")
).replace(/\/+$/, "");
const dataDir = resolve(env("DATA_DIR") || "data");

export const config = {
  password,
  host,
  port: Number(env("PORT")) || 3000,
  publicUrl,
  dataDir,
  anthropicApiKey: env("ANTHROPIC_API_KEY"),
  anthropicModel: env("ANTHROPIC_MODEL") || "claude-opus-5-6",
  oauth: {
    google_drive: {
      clientId: env("GOOGLE_CLIENT_ID"),
      clientSecret: env("GOOGLE_CLIENT_SECRET"),
    },
    dropbox: {
      clientId: env("DROPBOX_CLIENT_ID"),
      clientSecret: env("DROPBOX_CLIENT_SECRET"),
    },
    microsoft_onedrive: {
      clientId: env("MICROSOFT_CLIENT_ID"),
      clientSecret: env("MICROSOFT_CLIENT_SECRET"),
    },
  },
};

export function configError(): string | null {
  if (!config.password && !LOOPBACK.has(config.host)) {
    return `HOST=${config.host} abre la app a la red: define APP_PASSWORD antes de arrancar.`;
  }
  return null;
}

mkdirSync(dataDir, { recursive: true, mode: 0o700 });
