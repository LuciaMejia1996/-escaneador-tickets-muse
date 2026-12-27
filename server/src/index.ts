import { serve } from "@hono/node-server";
import { sweepExpiredPhotoTransfers } from "./actions";
import { app } from "./app";
import { config, configError } from "./config";
import { sweepExpiredTickets } from "./expiry";

const error = configError();
if (error) {
  console.error(error);
  process.exit(1);
}

// Lo temporal se borra a su hora aunque nadie abra la app.
const sweep = () =>
  Promise.all([sweepExpiredTickets(), sweepExpiredPhotoTransfers()]).catch(
    (error) => console.error("No se ha podido borrar lo caducado:", error),
  );
void sweep();
setInterval(sweep, 60_000);

serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () => {
  console.log(
    `Escaneador de tickets en ${config.publicUrl || `http://localhost:${config.port}`}`,
  );
  console.log(
    config.anthropicApiKey
      ? `Lectura de tickets: Claude (${config.anthropicModel}), con Tesseract de reserva`
      : "Lectura de tickets: Tesseract en este servidor",
  );
  console.log(
    `Datos en ${config.dataDir}${config.persistent ? " (disco permanente)" : ""}`,
  );
  if (!config.password) {
    console.log(
      "Sin APP_PASSWORD: solo accesible desde este equipo. Defínela para usarla desde el móvil.",
    );
  }
});
