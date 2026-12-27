// SQLite en un fichero de DATA_DIR; las migraciones se aplican al arrancar.
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { config } from "./config";
import * as schema from "./schema";

const sqlite = new Database(join(config.dataDir, "tickets.db"));
sqlite.pragma("journal_mode = WAL");
// Cada cambio llega al disco antes de darse por hecho: una caída del
// servidor no pierde ni tickets ni conexiones con las nubes.
sqlite.pragma("synchronous = FULL");

export const db = drizzle(sqlite, { schema });
migrate(db, { migrationsFolder: "drizzle" });
