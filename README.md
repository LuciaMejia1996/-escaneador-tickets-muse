# Escaneador de tickets

App para fotografiar un ticket de compra y convertirlo en un PDF escaneado,
recto y legible, con un nombre de archivo ordenado. Es un **espacio de Muse**
(una app construida con el asistente personal Muse): el código es el de la app
real, pero **no se ejecuta sola fuera de Muse** sin adaptarla, porque usa el
runtime de espacios de Muse (`@hatch/space-sdk`), su almacenamiento, su modelo
para leer los datos del ticket y sus conectores de nube.

Este repositorio contiene **solo el código**: no hay tickets, fotos, PDF ni
datos de ninguna persona.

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
- Subida manual a la nube, solo cuando el usuario pulsa: Google Drive
  (carpeta `TicketEscaneados/<año actual>`, creada si no existe), Dropbox o Box
  (carpeta elegida por el usuario). Microsoft OneDrive aparece anulado porque
  Muse no tiene conector de OneDrive.
- Descarga de todos los tickets en un ZIP, sincronización de los locales con
  la nube y borrado con confirmación.
- Interfaz en español, blanco y negro, responsive para móvil y PC, con
  accesibilidad WCAG 2.2 nivel AA (teclado completo, foco visible, contraste,
  lector de pantalla, zoom sin bloquear).

## Estructura

- `client/` — interfaz React + TypeScript. El escaneo (detección del papel,
  corrección de perspectiva y mejora) está en `client/src/scan.ts`; el QR
  tributario en `client/src/tax-qr.ts`; el nombre de archivo en
  `client/src/naming.ts`; el PDF en `client/src/pdf.ts`.
- `server/src/` — acciones del servidor: lectura de datos del ticket con el
  modelo, guardado, emparejamiento móvil→PC y subida a la nube
  (`privileged.ts` usa los conectores de Muse).
- `drizzle/` — migraciones de la base de datos (SQLite) del espacio.
- `space.json` — metadatos del espacio de Muse.

## Notas

- `@hatch/space-sdk` y las rutas `/opt/hatch/bin/...` de `server/src/privileged.ts`
  son del runtime y los conectores de Muse; fuera de Muse habría que
  sustituirlos por equivalentes propios.
- Sin licencia: el código se publica para verlo, sin permiso expreso de uso.
