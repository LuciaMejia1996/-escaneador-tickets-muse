import { serve } from "@hono/node-server";
import { app } from "./app";
import { config, configError } from "./config";

const error = configError();
if (error) {
  console.error(error);
  process.exit(1);
}

serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () => {
  console.log(
    `Escaneador de tickets en ${config.publicUrl || `http://localhost:${config.port}`}`,
  );
  console.log(
    config.anthropicApiKey
      ? `Lectura de tickets: Claude (${config.anthropicModel}), con Tesseract de reserva`
      : "Lectura de tickets: Tesseract en este servidor",
  );
  if (!config.password) {
    console.log(
      "Sin APP_PASSWORD: solo accesible desde este equipo. Defínela para usarla desde el móvil.",
    );
  }
});
