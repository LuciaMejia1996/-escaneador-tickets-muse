# Escaneador de tickets

Aplicación web para fotografiar un ticket de compra y convertirlo en un PDF
escaneado, recto y legible, con un nombre de archivo ordenado. Funciona en
cualquier navegador, en el móvil y en el PC, y se puede instalar en la pantalla
de inicio.

Nació como un espacio de Muse; esta versión **no depende de Muse**: usa
Node.js, React y bibliotecas estándar, y se puede alojar en cualquier sitio.

## Ponerla en marcha

Hace falta [Node.js](https://nodejs.org) 22.12 o posterior.

```bash
npm ci
```

```bash
cp .env.example .env
```

```bash
npm run build
```

```bash
npm start
```

Abre <http://localhost:3000>. Sin más configuración ya escanea, lee los datos,
guarda, busca y descarga, pero **solo desde ese mismo equipo**.

### Usarla desde el móvil

Define `APP_PASSWORD` en `.env` y reinicia. Abre la app en el PC con su
dirección de red (por ejemplo `http://192.168.1.20:3000`, no `localhost`) y el
móvil, en la misma wifi, podrá entrar en esa dirección o escaneando el QR de
«Enviar foto al PC».

Por HTTP los navegadores no dejan que una web use la cámara en directo (escanear
el QR *desde dentro* de la app) ni instalarla del todo. Fotografiar tickets y
abrir el QR con la cámara del móvil sí funcionan. Para usarla por internet, ponla
siempre detrás de HTTPS y define `PUBLIC_URL`.

### Con Docker

```bash
docker build -t escaneador-tickets .
```

```bash
docker run -d -p 3000:3000 -v tickets:/data -e APP_PASSWORD=una-clave-larga escaneador-tickets
```

### En internet (Railway, Render u otro)

Sirve cualquier alojamiento que ejecute el `Dockerfile` **con disco persistente**:

1. Crea un servicio a partir de este repositorio.
2. Añade un disco (volumen) montado en `/data`. En Railway y Render la app no
   arranca sin él y lo usa siempre, diga lo que diga `DATA_DIR`: ahí se conservan
   los tickets y las conexiones con las nubes entre despliegues.
3. Define `APP_PASSWORD` con una contraseña larga y única.
4. Activa la dirección pública y vuelve a desplegar. En Railway y Render la app
   detecta sola su dirección HTTPS; en otros sitios, o con dominio propio,
   define `PUBLIC_URL`.

Usa una sola copia del servicio (sin réplicas): la base de datos es un fichero.
No sirven los alojamientos sin disco (GitHub Pages, Vercel, Netlify).

## Qué hace

- Fotografías el ticket (o lo eliges de la galería, o lo envías del móvil al PC
  con un QR temporal de un solo uso).
- La foto se recorta sola: detecta el papel, quita el fondo, corrige la
  perspectiva, endereza y aplica una mejora tipo «Mejorar» de CamScanner,
  dejando el ticket entero. Hay recorte interactivo con tiradores y detección
  automática manual para corregir a mano.
- Detecta NIF, empresa, tipo de documento, número, fecha, hora y total. Si el
  ticket lleva QR tributario (VeriFactu/AEAT, TicketBAI o equivalentes), lee
  esos datos exactos del QR con prioridad sobre la lectura del texto.
- Propone un nombre de PDF `empresa-nif-tipo-número-fecha-hora.pdf`, editable,
  y **no guarda nada hasta que el usuario confirma**.
- Los tickets guardados se separan en «Tickets guardados» (locales) y «Tickets
  en la nube» (ya subidos), con búsqueda por empresa, número o NIF y filtros de
  fecha y rango. Ambas listas se pueden replegar y se despliegan solas al
  buscar.
- **Los tickets locales son temporales**: se borran solos, con su PDF y su
  imagen, a las 12 horas de guardarlos. Cada uno muestra cuándo. Los ya subidos
  a una nube no caducan en la app.
- Subida manual a la nube, solo cuando el usuario pulsa: Google Drive
  (carpeta `TicketEscaneados`, creada si no existe) o Dropbox
  (carpeta elegida por el usuario).
- Al conectar una nube (o con «Leer tickets de la carpeta») aparecen en la app los
  tickets que ya estaban allí: en Drive, los de `TicketEscaneados` y sus
  subcarpetas; en Dropbox, los de la carpeta elegida que tengan nombre
  de ticket con su fecha. La foto y el PDF se traen al abrirlos; en
  Dropbox hace falta el permiso `files.content.read`.
- Al desconectar una nube, sus tickets dejan de verse en la app hasta que se
  vuelva a conectar. Los ficheros de la nube no se tocan.
- Descarga de todos los tickets en un ZIP, sincronización de los locales con
  la nube y borrado con confirmación.
- Interfaz en español, blanco y negro, responsive para móvil y PC, con
  accesibilidad WCAG 2.2 nivel AA (teclado completo, foco visible, contraste,
  lector de pantalla, zoom sin bloquear).

## Configuración

Todo va en variables de entorno; [`.env.example`](.env.example) las explica.

### Lectura de los datos

- **Por defecto**, [Tesseract.js](https://github.com/naptha/tesseract.js) en tu
  servidor: gratis, sin claves y sin enviar la foto a nadie. Con tickets
  arrugados, borrosos o con logotipos raros falla más, así que toca revisar.
- **Con `ANTHROPIC_API_KEY`**, la foto del ticket se envía a la API de Claude,
  que acierta más. Tiene un coste por ticket. Si falla, se usa Tesseract.

El QR tributario se lee siempre en el navegador y manda sobre ambas.

### Conectar las nubes

Cada nube pide registrar una vez una aplicación propia (gratis), copiar su
identificador y su secreto a `.env` y reiniciar. Después se conecta desde el
engranaje de la app. La URI de redirección es la dirección de tu app más:

| Nube | Dónde se crea | URI de redirección | Permisos |
|---|---|---|---|
| Google Drive | [console.cloud.google.com](https://console.cloud.google.com/apis/credentials): activa «Google Drive API» y crea un cliente OAuth de tipo «Aplicación web» | `/oauth/google_drive/callback` | `drive.file` |
| Dropbox | [dropbox.com/developers/apps](https://www.dropbox.com/developers/apps): «Scoped access», «Full Dropbox» | `/oauth/dropbox/callback` | `files.content.write`, `files.content.read`, `files.metadata.read` |

Google solo admite `http://` para `localhost`; para cualquier otra dirección
exige HTTPS. Mientras la aplicación de Google esté «en pruebas», la conexión
caduca a los 7 días: publícala para que dure.

Con `drive.file` la app solo ve lo que ella misma crea. Si ya tenías tickets en
una carpeta `TicketEscaneados` hecha a mano o desde Muse, pulsa «Dar permiso para
leerlos» en el engranaje: añade `drive.readonly`, que es de solo lectura.

## Datos y privacidad

Todo se guarda en `DATA_DIR` (`data/`): la base de datos, los PDF, las imágenes
y los permisos de las nubes. Haz copia de esa carpeta y no la compartas. Hay una
sola contraseña y una sola colección de tickets: no es una app multiusuario.

## Desarrollo

`npm run dev` arranca el servidor y Vite en <http://localhost:5173>.
`npm test` y `npm run typecheck` comprueban el código.

- `client/` — interfaz React + TypeScript + Tailwind, compilada con Vite. El
  escaneo (detección del papel, perspectiva y mejora) está en `src/scan.ts`; el
  QR tributario en `src/tax-qr.ts`; el nombre de archivo en `src/naming.ts`; el
  PDF en `src/pdf.ts`.
- `server/src/` — servidor Hono: `app.ts` (rutas y sesión), `actions.ts`
  (acciones), `reader.ts` y `ticket-text.ts` (lectura), `cloud.ts` (nubes),
  `cloud-import.ts` (lectura de sus carpetas), `expiry.ts` (caducidad de los tickets locales),
  `db.ts` y `blobs.ts` (almacenamiento).
- `drizzle/` — migraciones de la base de datos SQLite, aplicadas al arrancar.

| En Muse | Ahora |
|---|---|
| `@hatch/space-sdk` (acciones) | Hono + zod |
| Base de datos y blobs de Muse | SQLite (better-sqlite3) y ficheros |
| Modelo de Muse | Tesseract.js, o la API de Claude |
| Conectores de nube | API oficiales con OAuth 2.0 |
| Cuenta de Muse | Contraseña y cookie de sesión |
| Visor de PDF del SDK | PDF.js |
| Bun | Node.js, Vite y esbuild |

## Licencia

Consulta [LICENSE](LICENSE).
