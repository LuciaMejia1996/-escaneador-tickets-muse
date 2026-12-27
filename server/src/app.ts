// Rutas HTTP de la app.
import { randomBytes } from "node:crypto";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { html } from "hono/html";
import { secureHeaders } from "hono/secure-headers";
import type { z } from "zod";
import type { Action } from "./action";
import { Actions, destinationFolder } from "./actions";
import { importTickets, readTicketBlob } from "./cloud-import";
import {
  SESSION_COOKIE,
  SESSION_SECONDS,
  checkPassword,
  createSession,
  isValidSession,
} from "./auth";
import { blobs } from "./blobs";
import {
  PROVIDERS,
  PROVIDER_NAMES,
  authorizeUrl,
  connect,
  isConfigured,
  type Provider,
} from "./cloud";
import { config } from "./config";

const STATE_COOKIE = "oauth_estado";
const PUBLIC_PATHS = new Set([
  "/login",
  "/healthz",
  "/manifest.webmanifest",
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
]);

export const app = new Hono();

app.use(
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      imgSrc: ["'self'", "blob:", "data:"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      workerSrc: ["'self'", "blob:"],
      objectSrc: ["'none'"],
      baseUri: ["'none'"],
      frameAncestors: ["'none'"],
    },
    // Las respuestas pueden servirse por HTTP en la red de casa; quien
    // ponga HTTPS delante decide si quiere HSTS.
    strictTransportSecurity: false,
  }),
);

const origin = (c: Context) => config.publicUrl || new URL(c.req.url).origin;
const secureCookies = (c: Context) => origin(c).startsWith("https:");

function page(title: string, body: unknown) {
  return html`<!doctype html>
    <html lang="es">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="theme-color" content="#0a0a0a" />
        <link rel="icon" href="/icon.svg" type="image/svg+xml" />
        <link rel="manifest" href="/manifest.webmanifest" />
        <title>${title} · Escaneador de tickets</title>
        <style>
          :root { color-scheme: dark; }
          * { box-sizing: border-box; }
          body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 1rem;
            background: #0a0a0a; color: #fff; font: 1rem/1.5 system-ui, sans-serif; }
          main { width: 100%; max-width: 26rem; padding: 1.75rem; border: 1px solid #7d7d7d;
            border-radius: 1.75rem; background: #171717; }
          h1 { margin: 0 0 .75rem; font-size: 1.6rem; line-height: 1.2; }
          code, li a { overflow-wrap: anywhere; }
          li { margin: .5rem 0; }
          li a { color: inherit; }
          label { display: block; margin: 1rem 0 .25rem; font-weight: 600; }
          input, button, a.boton { width: 100%; min-height: 3.25rem; padding: 0 1rem; font: inherit; }
          input { border: 1px solid #7d7d7d; border-radius: 1rem; background: #0a0a0a; color: #fff; }
          button, a.boton { display: flex; align-items: center; justify-content: center; margin-top: 1rem;
            border: 0; border-radius: 2rem; background: #fff; color: #000; font-weight: 700;
            text-decoration: none; cursor: pointer; }
          .error { padding: .75rem 1rem; border-radius: 1rem; background: #b91c1c; font-weight: 600; }
          :focus-visible { outline: 3px solid #fff; outline-offset: 2px; }
        </style>
      </head>
      <body>
        <main>${body}</main>
      </body>
    </html>`;
}

// --- Sesión ----------------------------------------------------------------

/** Solo rutas de esta misma app: nunca redirige a otra web. */
function safeNext(value: unknown): string {
  return typeof value === "string" && /^\/(?![/\\])[^\\\s]*$/.test(value)
    ? value
    : "/";
}

function loginPage(next: string, error = "") {
  return page(
    "Entrar",
    html`<h1>Escaneador de tickets</h1>
      ${error ? html`<p class="error" role="alert">${error}</p>` : ""}
      <form method="post" action="/login">
        <input type="hidden" name="next" value="${next}" />
        <label for="password">Contraseña</label>
        <input
          id="password"
          name="password"
          type="password"
          autocomplete="current-password"
          required
          autofocus
        />
        <button>Entrar</button>
      </form>`,
  );
}

app.get("/healthz", (c) => c.text("ok"));

app.get("/login", (c) => {
  const next = safeNext(c.req.query("next"));
  return isValidSession(getCookie(c, SESSION_COOKIE))
    ? c.redirect(next)
    : c.html(loginPage(next));
});

app.post("/login", bodyLimit({ maxSize: 10_000 }), async (c) => {
  const form = await c.req.parseBody();
  const next = safeNext(form.next);
  const address = getConnInfo(c).remote.address ?? "";
  const result = checkPassword(String(form.password ?? ""), address);
  if (result !== "ok") {
    return result === "bloqueado"
      ? c.html(
          loginPage(next, "Demasiados intentos. Espera 15 minutos y prueba otra vez."),
          429,
        )
      : c.html(loginPage(next, "Contraseña incorrecta."), 401);
  }
  setCookie(c, SESSION_COOKIE, createSession(), {
    httpOnly: true,
    sameSite: "Lax",
    secure: secureCookies(c),
    path: "/",
    maxAge: SESSION_SECONDS,
  });
  return c.redirect(next, 303);
});

app.post("/logout", (c) => {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.redirect("/login", 303);
});

app.use(async (c, next) => {
  if (
    PUBLIC_PATHS.has(c.req.path) ||
    isValidSession(getCookie(c, SESSION_COOKIE))
  ) {
    return next();
  }
  if (c.req.path.startsWith("/api/") || c.req.path.startsWith("/blobs/")) {
    return c.json({ error: "Sesión caducada" }, 401);
  }
  const url = new URL(c.req.url);
  return c.redirect(
    `/login?next=${encodeURIComponent(url.pathname + url.search)}`,
  );
});

// --- Acciones y ficheros ---------------------------------------------------

app.post("/api/:name", bodyLimit({ maxSize: 32 * 1024 * 1024 }), async (c) => {
  const name = c.req.param("name");
  if (!Object.hasOwn(Actions, name)) {
    return c.json({ error: "Acción desconocida" }, 404);
  }
  // Exigir JSON impide que otra web lance acciones con un formulario.
  if (!c.req.header("content-type")?.startsWith("application/json")) {
    return c.json({ error: "Se esperaba JSON" }, 415);
  }
  const action = Actions[name as keyof typeof Actions] as unknown as Action<
    z.ZodType,
    z.ZodType
  >;
  const body: unknown = await c.req.json().catch(() => undefined);
  const args = action.request.safeParse(body);
  if (!args.success) {
    return c.json(
      { error: args.error.issues[0]?.message ?? "Datos no válidos" },
      400,
    );
  }
  return c.json((await action.handler(args.data)) as object);
});

app.get("/blobs/*", async (c) => {
  const key = c.req.path.slice("/blobs/".length);
  if (!blobs.isKey(key)) return c.notFound();
  const data = await readTicketBlob(key);
  if (!data) return c.notFound();
  return c.body(new Uint8Array(data), 200, {
    "Content-Type": blobs.contentType(key),
    "Cache-Control": "private, max-age=3600",
  });
});

// --- Conexión con las nubes (OAuth 2.0) ------------------------------------

const asProvider = (value: string): Provider | null =>
  PROVIDERS.find((provider) => provider === value) ?? null;
const redirectUri = (c: Context, provider: Provider) =>
  `${origin(c)}/oauth/${provider}/callback`;

/** Dónde y cómo se crean las claves de cada nube. */
const SETUP: Record<
  Provider,
  { prefix: string; url: string; steps: string[] }
> = {
  google_drive: {
    prefix: "GOOGLE",
    url: "https://console.cloud.google.com/apis/credentials",
    steps: [
      "Activa «Google Drive API» y crea un cliente OAuth de tipo «Aplicación web».",
      "Publica la aplicación: en pruebas, la conexión caduca a los 7 días.",
    ],
  },
  dropbox: {
    prefix: "DROPBOX",
    url: "https://www.dropbox.com/developers/apps",
    steps: [
      "Crea una aplicación «Scoped access» con acceso «Full Dropbox».",
      "En los permisos, marca files.metadata.read, files.content.read y files.content.write y pulsa «Submit».",
    ],
  },
};

app.get("/oauth/:provider/start", (c) => {
  const provider = asProvider(c.req.param("provider"));
  if (!provider) return c.notFound();
  const name = PROVIDER_NAMES[provider];
  if (!isConfigured(provider)) {
    const { prefix, url, steps } = SETUP[provider];
    return c.html(
      page(
        `Conectar ${name}`,
        html`<h1>Falta configurar ${name}</h1>
          <p>Solo hay que hacerlo una vez:</p>
          <ol>
            <li>Entra en <a href="${url}" target="_blank" rel="noreferrer">${url}</a>.</li>
            ${steps.map((step) => html`<li>${step}</li>`)}
            <li>
              Añade esta URI de redirección:
              <code>${redirectUri(c, provider)}</code>
            </li>
            <li>
              Guarda las dos claves en las variables del servidor
              <code>${prefix}_CLIENT_ID</code> y
              <code>${prefix}_CLIENT_SECRET</code>, y vuelve a desplegar.
            </li>
          </ol>
          <a class="boton" href="/">Volver a la app</a>`,
      ),
    );
  }
  const state = randomBytes(24).toString("hex");
  setCookie(c, STATE_COOKIE, `${provider}.${state}`, {
    httpOnly: true,
    sameSite: "Lax",
    secure: secureCookies(c),
    path: "/oauth",
    maxAge: 600,
  });
  return c.redirect(
    authorizeUrl(
      provider,
      redirectUri(c, provider),
      state,
      // Lo pide el usuario en el engranaje: leer los tickets de antes.
      c.req.query("leer") === "todo",
    ),
  );
});

app.get("/oauth/:provider/callback", async (c) => {
  const provider = asProvider(c.req.param("provider"));
  if (!provider) return c.notFound();
  const name = PROVIDER_NAMES[provider];
  const expected = getCookie(c, STATE_COOKIE);
  deleteCookie(c, STATE_COOKIE, { path: "/oauth" });
  const state = c.req.query("state");
  const code = c.req.query("code");
  const failed = (reason: string) =>
    c.html(
      page(
        `Conectar ${name}`,
        html`<h1>No se ha conectado ${name}</h1>
          <p class="error" role="alert">${reason}</p>
          <a class="boton" href="/oauth/${provider}/start">Intentarlo otra vez</a>`,
      ),
      400,
    );
  if (!state || expected !== `${provider}.${state}`) {
    return failed("La solicitud ha caducado o no salió de esta app.");
  }
  if (!code) return failed("No se ha dado el permiso.");
  try {
    await connect(provider, code, redirectUri(c, provider));
  } catch (error) {
    console.error(`Conexión con ${name} fallida:`, error);
    return failed(
      `${name} no ha aceptado la conexión. Revisa las claves y la URI de redirección.`,
    );
  }
  // La conexión ya está hecha: si falla la lectura, se puede repetir luego.
  const imported = await destinationFolder(provider)
    .then((folder) => importTickets(provider, folder))
    .catch((error) => {
      console.error(`No se ha podido leer la carpeta de ${name}:`, error);
      return 0;
    });
  return c.html(
    page(
      `Conectar ${name}`,
      html`<h1>${name} conectado</h1>
        ${
          imported > 0
            ? html`<p>
                ${imported === 1
                  ? "He añadido a la app 1 ticket que ya estaba en tu carpeta."
                  : `He añadido a la app ${imported} tickets que ya estaban en tu carpeta.`}
              </p>`
            : ""
        }
        <p>Ya puedes cerrar esta pestaña y volver al escaneador.</p>
        <a class="boton" href="/">Abrir la app aquí</a>`,
    ),
  );
});

// --- Interfaz compilada ----------------------------------------------------

// La página se comprueba siempre: sin esto Safari puede seguir enseñando
// una versión anterior después de publicar otra.
app.use(async (c, next) => {
  await next();
  if (c.res.headers.get("Content-Type")?.startsWith("text/html")) {
    c.header("Cache-Control", "no-cache");
  }
});
app.use(serveStatic({ root: "dist/client" }));

app.onError((error, c) => {
  if ("getResponse" in error) return error.getResponse();
  console.error(error);
  return c.json({ error: "Error interno" }, 500);
});
