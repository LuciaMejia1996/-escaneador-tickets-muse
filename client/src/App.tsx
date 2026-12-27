import {
  type ComponentProps,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LIMITS } from "../../server/src/limits";
import { api, type ApiResponse } from "./api";
import { bytesToBase64 } from "./base64";
import {
  FRAME_CORNERS,
  applyManualCrop,
  clamp01,
  moveCropHandle,
  autoScanCrop,
  canvasToJpeg,
  detectTicketCorners,
  loadPhoto,
  renderScan,
  type AutoCropStatus,
  type Point,
} from "./scan";
import {
  buildFilename,
  fechaToIso,
  isoToFecha,
  normalizeHora,
  similarEmpresa,
  slugifyNumero,
  tidyEmpresa,
} from "./naming";
import { buildPdfFromJpeg } from "./pdf";
import { PdfViewer } from "./pdf-viewer";
import { buildZip } from "./zip";
import { MobileSendToPc, PcQrCard, pairingCodeFromUrl } from "./photo-transfer";
import { PhotoPickButton } from "./photo-pick";
import { StatusBanner, type BannerTone } from "./banner";
import { useFocusTrap } from "./modal-focus";
import { findTaxQr, normalizeNif, officialCheckUrl, type TaxQrData } from "./tax-qr";

type Ticket = ApiResponse<"listTickets">["tickets"][number];
type View = "inicio" | "revision" | "guardado" | "enviar";

interface Fields {
  empresa: string;
  tipo: string;
  numero: string;
  fechaIso: string;
  hora: string;
  total: string;
  // NIF del emisor: se rellena solo desde el QR tributario del ticket
  // (VeriFactu/TicketBAI) cuando se puede leer, y queda editable.
  nif: string;
}

const EMPTY_FIELDS: Fields = {
  empresa: "",
  tipo: "",
  numero: "",
  fechaIso: "",
  hora: "",
  total: "",
  nif: "",
};

function Icon({ d, size = 22 }: { d: string[]; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {d.map((path, i) => (
        <path key={i} d={path} />
      ))}
    </svg>
  );
}

const ICONS = {
  camera: [
    "M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z",
    "M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  ],
  image: [
    "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z",
    "M3 16l5-5 4 4 3-3 6 6",
    "M8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z",
  ],
  scan: [
    "M3 7V5a2 2 0 0 1 2-2h2",
    "M17 3h2a2 2 0 0 1 2 2v2",
    "M21 17v2a2 2 0 0 1-2 2h-2",
    "M7 21H5a2 2 0 0 1-2-2v-2",
    "M3 12h18",
  ],
  crop: [
    "M6 2v14a2 2 0 0 0 2 2h14",
    "M18 22V8a2 2 0 0 0-2-2H2",
  ],
  expand: [
    "M8 3H5a2 2 0 0 0-2 2v3",
    "M21 8V5a2 2 0 0 0-2-2h-3",
    "M3 16v3a2 2 0 0 0 2 2h3",
    "M16 21h3a2 2 0 0 0 2-2v-3",
  ],
  arrowRight: ["M4 12h16", "M14 6l6 6-6 6"],
  download: ["M12 3v12", "M6 11l6 6 6-6", "M4 21h16"],
  cloudUpload: [
    "M4 14.9A7 7 0 1 1 15.7 8h1.8a4.5 4.5 0 0 1 2.5 8.2",
    "M12 12v9",
    "M8 16l4-4 4 4",
  ],
  eye: ["M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z", "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"],
  trash: ["M4 7h16", "M9 7V4h6v3", "M6 7l1 13h10l1-13", "M10 11v6", "M14 11v6"],
  search: ["M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z", "M21 21l-4.3-4.3"],
  check: ["M4 12.5l5 5L20 6.5"],
  x: ["M5 5l14 14", "M19 5L5 19"],
  refresh: ["M21 12a9 9 0 1 1-3-6.7", "M21 3v6h-6"],
  alert: ["M12 3 2 21h20L12 3z", "M12 10v5", "M12 18h.01"],
  file: ["M6 2h8l4 4v16H6z", "M14 2v4h4"],
  gear: [
    "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z",
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  ],
  folder: ["M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],
  chevronDown: ["M5 9l7 7 7-7"],
  chevronLeft: ["M15 5l-7 7 7 7"],
  chevronRight: ["M9 5l7 7-7 7"],
  phone: [
    "M7 2h10a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z",
    "M11 18h2",
  ],
};

type CloudProvider = "google_drive" | "dropbox";
// Nubes cuya carpeta de destino escribe el usuario ('' = la raíz).
type FolderProvider = Exclude<CloudProvider, "google_drive">;
type CloudFolders = Record<FolderProvider, string>;
// Resultado de «Leer tickets de la carpeta», en la tarjeta de su nube.
interface ImportMessage {
  provider: CloudProvider;
  tone: "success" | "error";
  message: string;
}

// Destination metadata. Only Drive has a preset folder
// (TicketEscaneados, as the user asked); Dropbox
// has none — the user writes her own destination folder for
// it in the gear menu (empty = root), but only once that connector
// is connected: while it is not, its card shows no folder at all and
// offers «Conectar …» instead, which starts that cloud's OAuth sign-in
// in a new tab (server/src/app.ts).
const CLOUD_META: Record<
  CloudProvider,
  {
    shortName: string;
    fullName: string;
    hasFolder: boolean;
    connectUrl: string;
  }
> = {
  google_drive: {
    shortName: "Drive",
    fullName: "Google Drive",
    hasFolder: true,
    connectUrl: "/oauth/google_drive/start",
  },
  dropbox: {
    shortName: "Dropbox",
    fullName: "Dropbox",
    hasFolder: false,
    connectUrl: "/oauth/dropbox/start",
  },
};
const CLOUD_PROVIDERS: CloudProvider[] = [
  "google_drive",
  "dropbox",
];

function cloudState(ticket: Ticket, provider: CloudProvider) {
  switch (provider) {
    case "google_drive":
      return {
        status: ticket.driveStatus,
        url: ticket.driveUrl,
        error: ticket.driveError,
        uploadedAt: ticket.driveUploadedAt,
      };
    case "dropbox":
      return {
        status: ticket.dropboxStatus,
        url: ticket.dropboxUrl,
        error: ticket.dropboxError,
        uploadedAt: ticket.dropboxUploadedAt,
      };
  }
}

// «Se borra el lunes a las 03:20», para los tickets aún sin subir.
function expiryText(expiresAt: string): string {
  const date = new Date(expiresAt);
  const day = date.toLocaleDateString("es-ES", { weekday: "long" });
  const time = date.toLocaleTimeString("es-ES", {
    hour: "2-digit",
    minute: "2-digit",
  });
  return `Se borra el ${day} a las ${time}`;
}

// Search text without accents or case, so «dia» also finds «Día»
// in either list («Tickets guardados» and «Tickets en la nube» are
// filtered from the same result, below).
function normalizeSearchText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

// In the cloud = uploaded to any destination; switching destination
// never moves a ticket back to local.
function ticketInCloud(ticket: Ticket): boolean {
  return CLOUD_PROVIDERS.some(
    (provider) => cloudState(ticket, provider).status === "subido",
  );
}

// One shared style for the three preview tools («Ver foto original»,
// «Volver a leer datos», «Recorte interactivo»): the user asked for them to
// look identical, as one uniform group — same size, shape and weight.
const TOOL_BUTTON_CLASS =
  "flex min-h-12 w-full items-center justify-center gap-2 rounded-full border-2 border-[var(--accent)] bg-[var(--surface)] px-5 text-base font-bold text-[var(--accent-strong)] aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

// Every sign uses the shared banner (see banner.tsx): green when the
// task has gone well, red when there is a problem, yellow only for
// warnings such as an already-saved ticket — always with its little
// cross to close it.
const AlertBanner = StatusBanner;

/**
 * Campo de fecha u hora. El borde va en la caja y no en el campo: Safari
 * en iPhone y iPad no respeta el ancho del campo y se salía de su sitio.
 */
function DateInput({ className = "", ...props }: ComponentProps<"input">) {
  return (
    <div
      className={`caja-fecha box-border w-full min-w-0 overflow-hidden border border-[var(--border)] bg-[var(--surface)] ${className}`}
    >
      <input
        {...props}
        className="m-0 block min-h-[calc(2.75rem-2px)] w-full max-w-full min-w-0 border-0 bg-transparent p-0 text-base [color-scheme:dark]"
      />
    </div>
  );
}

/** Abre el cotejo de la Agencia Tributaria con los datos del QR del ticket. */
function OfficialCheck({
  qr,
  name,
  className,
}: {
  qr: string;
  name?: string;
  className: string;
}) {
  const url = officialCheckUrl(qr);
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Comprobar en Hacienda${name ? ` ${name}` : ""} (se abre en otra pestaña)`}
      className={className}
    >
      Comprobar en Hacienda ↗
    </a>
  );
}

// Where an upload to each destination lands, in words for the menu:
// Drive keeps its preset TicketEscaneados; Dropbox
// uses the destination folder the user wrote in the gear menu (root when empty).
function cloudDestinationHint(
  provider: CloudProvider,
  folders: CloudFolders,
): string {
  switch (provider) {
    case "google_drive":
      return "TicketEscaneados";
    case "dropbox":
      return folders.dropbox
        ? `Carpeta: ${folders.dropbox}`
        : "Raíz de Dropbox";
  }
}

// The cloud button sits right above «Descargar» on every saved ticket
// (the user's request) and always says «Subir a la nube»: pressing it
// deploys a menu with the available destinations (Google Drive,
// and Dropbox), each with its real state
// (conectado / sin conectar). Choosing a connected destination uploads
// this ticket there with that destination's configuration; choosing one
// that is not connected warns in red without losing the ticket. The
// menu choice is per ticket and never changes the gear configuration
// (the gear's chosen destination is only marked «Elegido» in the menu).
// Uploads only ever run on her choice. A ticket already in a cloud
// keeps its «En Drive»/«En Dropbox» link as it was, and a
// failed upload keeps «Reintentar subida», which reopens the menu so
// she can retry the same destination or pick another.
//
// Responsive on phones: the menu is a bottom sheet with large,
// legible options (the card column is too narrow for an inline
// dropdown), it closes on tapping outside, on Escape or on choosing.
// Signs follow the user's colours: a finished upload shows a green sign
// (and the «En Drive» link turns green), a failed one shows ONE red
// error sign; yellow stays for the already-saved warning.
function CloudUpload({
  ticket,
  gearProvider,
  connected,
  folders,
  startingProvider,
  localError,
  successMessage,
  onDismissSuccess,
  big = false,
  onUpload,
}: {
  ticket: Ticket;
  // Destination chosen in the gear menu; marked «Elegido» in the menu
  // but never overwritten by a menu choice.
  gearProvider: CloudProvider;
  connected: Record<CloudProvider, boolean>;
  // the user's chosen folder for Dropbox ('' = root).
  folders: CloudFolders;
  startingProvider: CloudProvider | null;
  localError: { provider: CloudProvider; message: string } | null;
  // Green sign for the upload that has just finished well, held by the
  // parent so it survives the ticket moving to «Tickets en la nube».
  successMessage: string | null;
  onDismissSuccess: () => void;
  big?: boolean;
  onUpload: (ticket: Ticket, provider: CloudProvider) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuTitleId = useId();
  const menuRef = useRef<HTMLDivElement | null>(null);
  // The red error sign can be closed with its cross; «Reintentar subida»
  // stays, and starting a new attempt brings the sign back if it fails
  // again (even with the same message).
  const [dismissedError, setDismissedError] = useState<string | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [menuOpen]);

  // «big» is the «¡Guardado!» screen: tall and wide on phones, back to
  // a normal button size on PC so it is not a giant pill.
  const sizeClass = big
    ? "min-h-14 px-6 py-2 text-lg min-[700px]:min-h-12 min-[700px]:text-base"
    : "min-h-12 px-3 py-2 text-base";
  const pillBase = `flex w-full min-w-0 items-center justify-center gap-2 rounded-full text-center leading-snug font-bold ${sizeClass}`;
  const pillClass = `${pillBase} bg-[var(--accent)] text-[var(--on-accent)]`;
  // Already uploaded: the link itself is green, like the success sign.
  const successPillClass = `${pillBase} bg-[var(--success-bg)] text-[var(--success)]`;

  const uploadingProvider =
    startingProvider ??
    CLOUD_PROVIDERS.find(
      (provider) => cloudState(ticket, provider).status === "subiendo",
    ) ??
    null;
  const uploading = uploadingProvider !== null;
  // Modal keyboard behaviour: focus in on open, Tab trapped inside,
  // Escape closes, focus back to «Subir a la nube» on close.
  useFocusTrap(menuRef, {
    active: menuOpen && !uploading,
    onEscape: () => setMenuOpen(false),
  });
  useEffect(() => {
    if (uploading) setDismissedError(null);
  }, [uploading]);

  // Already in a cloud (whichever destination the menu chose last time):
  // the button stays as its link there, «En Drive»/«En
  // Dropbox», one line, normal size like «Descargar» (the user's request).
  // The most recent upload wins; the gear destination breaks ties.
  const uploadedProvider =
    CLOUD_PROVIDERS.filter(
      (provider) => cloudState(ticket, provider).status === "subido",
    ).sort((a, b) => {
      const aTime = cloudState(ticket, a).uploadedAt
        ? Date.parse(cloudState(ticket, a).uploadedAt as string)
        : 0;
      const bTime = cloudState(ticket, b).uploadedAt
        ? Date.parse(cloudState(ticket, b).uploadedAt as string)
        : 0;
      if (bTime !== aTime) return bTime - aTime;
      if (a === gearProvider) return -1;
      if (b === gearProvider) return 1;
      return 0;
    })[0] ?? null;
  if (uploadedProvider) {
    const { shortName, fullName } = CLOUD_META[uploadedProvider];
    const cloudUrl = cloudState(ticket, uploadedProvider).url;
    return (
      <div className="min-w-0">
        <a
          href={cloudUrl ?? ticket.pdfUrl}
          target="_blank"
          rel="noreferrer"
          aria-label={`En ${shortName}: ver ${ticket.filename} en ${fullName} (se abre en una pestaña nueva)`}
          className={successPillClass}
        >
          <span className="shrink-0">
            <Icon d={ICONS.check} size={20} />
          </span>
          <span className="whitespace-nowrap">En {shortName}</span>
        </a>
        {successMessage && (
          <AlertBanner
            tone="success"
            className="mt-2 text-sm font-semibold"
            onClose={onDismissSuccess}
          >
            {successMessage}
          </AlertBanner>
        )}
      </div>
    );
  }

  // Exactly one error message: the local one from the choice that just
  // failed, otherwise the stored one (the gear destination's first).
  const storedErrorProvider =
    (cloudState(ticket, gearProvider).status === "error"
      ? gearProvider
      : CLOUD_PROVIDERS.find(
          (provider) => cloudState(ticket, provider).status === "error",
        )) ?? null;
  const errorMessage = uploading
    ? ""
    : (localError?.message ??
      (storedErrorProvider
        ? (cloudState(ticket, storedErrorProvider).error ??
          `No se ha podido subir a ${CLOUD_META[storedErrorProvider].shortName}. Inténtalo otra vez.`)
        : ""));
  const retrying = errorMessage.length > 0;

  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-disabled={uploading || undefined}
        aria-haspopup="dialog"
        aria-expanded={menuOpen}
        aria-busy={uploading || undefined}
        aria-label={
          uploading
            ? undefined
            : retrying
              ? `Reintentar subida: ${ticket.filename}, elegir destino`
              : `Subir a la nube: ${ticket.filename}, elegir destino`
        }
        className={`${pillClass} aria-disabled:cursor-not-allowed aria-disabled:opacity-70`}
        onClick={() => {
          if (!uploading) setMenuOpen(true);
        }}
      >
        <span className="shrink-0">
          <Icon d={ICONS.cloudUpload} size={20} />
        </span>
        <span className="min-w-0">
          {uploadingProvider
            ? `Subiendo a ${CLOUD_META[uploadingProvider].shortName}…`
            : retrying
              ? "Reintentar subida"
              : "Subir a la nube"}
        </span>
        {!uploading && (
          <span className="shrink-0">
            <Icon d={ICONS.chevronDown} size={18} />
          </span>
        )}
      </button>
      {uploadingProvider && (
        <p role="status" className="mt-1.5 text-center text-sm text-[var(--dim)]">
          {uploadingProvider === "google_drive"
            ? "Subiendo a Drive, a TicketEscaneados… Puede tardar un poco; quedará marcado aquí aunque salgas de la app."
            : `Subiendo a ${CLOUD_META[uploadingProvider].shortName}, a ${
                folders[uploadingProvider]
                  ? `«${folders[uploadingProvider]}»`
                  : "la raíz"
              }… Puede tardar un poco; quedará marcado aquí aunque salgas de la app.`}
        </p>
      )}
      {errorMessage && dismissedError !== errorMessage && (
        <AlertBanner
          tone="error"
          className="mt-2 text-sm font-semibold"
          onClose={() => setDismissedError(errorMessage)}
        >
          {errorMessage}
        </AlertBanner>
      )}
      {successMessage && !uploading && (
        <AlertBanner
          tone="success"
          className="mt-2 text-sm font-semibold"
          onClose={onDismissSuccess}
        >
          {successMessage}
        </AlertBanner>
      )}

      {menuOpen && !uploading && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/85 p-3 pb-safe sm:items-center sm:p-4"
          onClick={() => setMenuOpen(false)}
        >
          <div
            ref={menuRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={menuTitleId}
            tabIndex={-1}
            className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-[28px] border border-[var(--border)] bg-black p-5 text-white shadow-2xl sm:p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 id={menuTitleId} className="text-2xl font-bold">
                  {retrying ? "Reintentar subida" : "Subir a la nube"}
                </h2>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  Elige dónde quieres guardar este ticket. No cambia la
                  configuración del engranaje.
                </p>
                <p className="mt-1 font-mono text-xs break-all text-[var(--dim)]">
                  {ticket.filename}
                </p>
              </div>
              <button
                type="button"
                autoFocus
                aria-label="Cerrar el menú de subida a la nube"
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--surface-soft)] text-white"
                onClick={() => setMenuOpen(false)}
              >
                <Icon d={ICONS.x} />
              </button>
            </div>

            <div className="mt-5 flex flex-col gap-3">
              {CLOUD_PROVIDERS.map((provider) => {
                const meta = CLOUD_META[provider];
                const isConnected = connected[provider];
                const hint = cloudDestinationHint(provider, folders);
                const failedBefore =
                  cloudState(ticket, provider).status === "error" ||
                  localError?.provider === provider;
                return (
                  <button
                    key={provider}
                    type="button"
                    className="flex min-h-16 w-full min-w-0 items-center gap-3 rounded-3xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-left text-white"
                    onClick={() => {
                      setMenuOpen(false);
                      onUpload(ticket, provider);
                    }}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-lg font-bold">
                          {meta.fullName}
                        </span>
                        {provider === gearProvider && (
                          <span className="flex items-center gap-1 rounded-full border border-[var(--accent)] px-2 py-0.5 text-xs font-bold">
                            <Icon d={ICONS.check} size={12} /> Elegido
                          </span>
                        )}
                      </span>
                      {hint && (
                        <span className="mt-0.5 block text-sm break-words text-[var(--dim)]">
                          {hint}
                        </span>
                      )}
                      {failedBefore && (
                        <span className="mt-0.5 block text-sm font-semibold text-[#ff9d9d]">
                          La subida anterior a {meta.shortName} falló.
                        </span>
                      )}
                    </span>
                    {isConnected ? (
                      <span className="shrink-0 rounded-full bg-[var(--success-bg)] px-2.5 py-0.5 text-xs font-bold text-[var(--success)]">
                        Conectado
                      </span>
                    ) : (
                      <span className="shrink-0 rounded-full bg-[var(--error-bg)] px-2.5 py-0.5 text-xs font-bold text-[var(--error)]">
                        Sin conectar
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              className="mt-5 min-h-12 w-full rounded-full border-2 border-[var(--border)] bg-[var(--surface)] px-4 font-bold text-white"
              onClick={() => setMenuOpen(false)}
            >
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// Gear menu («Configuración»): where uploads go. Google Drive
// is configured exactly as the user has it and is the default destination
// (TicketEscaneados). Dropbox has no preset
// folder and no conditional text: the user decides where her tickets go
// with an editable «Carpeta de destino» field on each card (empty by
// default = that cloud's root, created if missing, no year subfolder
// imposed), saved in the configuration; each card shows its real
// connection state. A connector that is not connected shows no folder at all — neither
// «Carpeta de destino»/«Guardar carpeta» nor Drive's preset folder —
// and pressing it takes the user to that cloud's permission
// page in a new tab («Conectar Dropbox», «Conectar
// Google Drive»); it cannot be chosen as destination until it is
// connected. On returning, the connection state is re-checked (when
// the panel opens, when the window regains focus or becomes visible
// again, and with the «Comprobar si ya está conectado» button), so a
// freshly connected card turns «Conectado» and only then shows its
// folder and its «Usar …» button.
// Choosing a connected destination saves the choice;
// trying to upload to one that is not connected warns in red without
// losing the ticket or touching the others. At the end of the panel, in order:
// the blue «Descargar todos los tickets (ZIP)», «Sincronizar local
// con la nube» and «Borrar todo» (only the local tickets, after its
// confirmation window).

// Same tidying the server applies, so «/Mis tickets/» and «Mis tickets»
// read as the same saved folder.
function normalizeFolderInput(value: string): string {
  return value
    .split(/[\\/]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment !== "" && segment !== "." && segment !== "..")
    .join("/");
}

function DestinationFolderField({
  provider,
  name,
  placeholder,
  value,
  saving,
  onSave,
}: {
  provider: FolderProvider;
  name: string;
  placeholder: string;
  value: string;
  saving: boolean;
  onSave: (provider: FolderProvider, folder: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [justSaved, setJustSaved] = useState(false);
  const dirty = normalizeFolderInput(draft) !== value;
  const inputId = `carpeta-destino-${provider}`;
  return (
    <div className="mt-3">
      <label htmlFor={inputId} className="text-sm font-bold">
        Carpeta de destino
      </label>
      <input
        id={inputId}
        type="text"
        value={draft}
        maxLength={200}
        autoComplete="off"
        placeholder={placeholder}
        aria-describedby={`${inputId}-ayuda`}
        className="mt-1.5 box-border w-full max-w-full min-w-0 rounded-2xl border border-[var(--border)] bg-black px-4 py-3 text-base text-white"
        onChange={(e) => {
          setDraft(e.target.value);
          setJustSaved(false);
        }}
      />
      <p id={`${inputId}-ayuda`} className="mt-1.5 text-sm text-[var(--dim)]">
        Carpeta de destino en {name}. Déjalo vacío para guardar en la
        raíz de {name}.
      </p>
      <button
        type="button"
        // aria-disabled instead of disabled: after saving, the button
        // turns inactive but keeps the focus instead of dropping it.
        aria-disabled={!dirty || saving || undefined}
        aria-busy={saving || undefined}
        className="mt-2 flex min-h-12 w-full items-center justify-center gap-2 rounded-full border-2 border-[var(--accent)] bg-[var(--surface)] px-4 font-bold text-[var(--accent-strong)] aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
        onClick={() => {
          if (!dirty || saving) return;
          onSave(provider, normalizeFolderInput(draft));
          setJustSaved(true);
        }}
      >
        {saving ? "Guardando…" : "Guardar carpeta"}
        <span className="sr-only"> de destino de {name}</span>
      </button>
      {justSaved && !dirty && !saving && (
        <AlertBanner
          tone="success"
          className="mt-2 text-sm font-semibold"
          onClose={() => setJustSaved(false)}
        >
          Carpeta guardada correctamente.
        </AlertBanner>
      )}
    </div>
  );
}

function CloudSettingsPanel({
  provider,
  connected,
  connectionsLoading,
  refreshingConnections,
  onRefreshConnections,
  onDisconnect,
  disconnecting,
  importing,
  importMessage,
  onImport,
  onDismissImportMessage,
  passwordProtected,
  driveReadsAll,
  dropboxReads,
  folders,
  saving,
  savingFolder,
  saveError,
  totalTicketCount,
  localTicketCount,
  uploadingTicketCount,
  zipBusy,
  zipProgress,
  zipMessage,
  syncOpen,
  deleteAllOpen,
  onDownloadZip,
  onDismissZipMessage,
  onOpenSync,
  deletingLocal,
  deleteLocalMessage,
  onDismissDeleteLocalMessage,
  onChoose,
  onSaveFolder,
  onRequestDeleteAllLocal,
  onClose,
}: {
  provider: CloudProvider;
  connected: Record<CloudProvider, boolean>;
  // True only until the first connection check answers: cards then
  // say «Comprobando…» instead of claiming «Sin conectar».
  connectionsLoading: boolean;
  refreshingConnections: boolean;
  onRefreshConnections: () => void;
  onDisconnect: (provider: CloudProvider) => void;
  disconnecting: boolean;
  importing: CloudProvider | null;
  importMessage: ImportMessage | null;
  onImport: (provider: CloudProvider) => void;
  onDismissImportMessage: () => void;
  passwordProtected: boolean;
  driveReadsAll: boolean;
  dropboxReads: boolean;
  folders: CloudFolders;
  saving: boolean;
  savingFolder: FolderProvider | null;
  saveError: string;
  // Every ticket in the app, local and cloud: what the blue ZIP holds.
  totalTicketCount: number;
  // Tickets still only local («Tickets guardados», not in any cloud and
  // not mid-upload): what «Borrar todo» would delete.
  localTicketCount: number;
  uploadingTicketCount: number;
  zipBusy: boolean;
  zipProgress: { done: number; total: number } | null;
  zipMessage: { tone: "success" | "error"; message: string } | null;
  syncOpen: boolean;
  deleteAllOpen: boolean;
  onDownloadZip: () => void;
  onDismissZipMessage: () => void;
  onOpenSync: () => void;
  deletingLocal: boolean;
  deleteLocalMessage: string;
  onDismissDeleteLocalMessage: () => void;
  onChoose: (provider: CloudProvider) => void;
  onSaveFolder: (provider: FolderProvider, folder: string) => void;
  onRequestDeleteAllLocal: () => void;
  onClose: () => void;
}) {
  // Both red signs in the panel close with their cross; a different
  // destination or a fresh save error shows its sign again.
  const [dismissedNotConnected, setDismissedNotConnected] =
    useState<CloudProvider | null>(null);
  const [dismissedSaveError, setDismissedSaveError] = useState<string | null>(
    null,
  );
  const panelRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(panelRef, { onEscape: onClose });
  useEffect(() => {
    if (!saveError) setDismissedSaveError(null);
  }, [saveError]);
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);
  // Re-check the real connection state when the panel opens and
  // whenever the user comes back to it (focus / visible again after the
  // connector's connection page in its new tab), so a connector she
  // has just connected shows «Conectado» with its folder without
  // reloading the app. The callback is kept in a ref so this runs
  // once per opening, not on every render.
  const refreshConnectionsRef = useRef(onRefreshConnections);
  refreshConnectionsRef.current = onRefreshConnections;
  useEffect(() => {
    refreshConnectionsRef.current();
    function onFocus() {
      refreshConnectionsRef.current();
    }
    function onVisibilityChange() {
      if (document.visibilityState === "visible") {
        refreshConnectionsRef.current();
      }
    }
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const options: {
    id: CloudProvider;
    name: string;
    connected: boolean;
    description: string | null;
    folderField: { placeholder: string } | null;
  }[] = [
    {
      id: "google_drive",
      name: "Google Drive",
      connected: connected.google_drive,
      description:
        "Al elegir Google Drive en «Subir a la nube», el PDF va a esta carpeta; se crea si no existe.",
      folderField: null,
    },
    {
      id: "dropbox",
      name: "Dropbox",
      connected: connected.dropbox,
      // No preset folder and no conditional text: the user decides where
      // her tickets go with the «Carpeta de destino» field below.
      description: null,
      folderField: { placeholder: "Mis tickets" },
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/85 p-3 pb-safe sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="nube-titulo"
        tabIndex={-1}
        className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-[28px] border border-[var(--border)] bg-black p-5 text-white shadow-2xl sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="nube-titulo" className="text-2xl font-bold">
              Configuración
            </h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              Destino elegido y carpetas. Al subir un ticket puedes
              elegir otro destino en «Subir a la nube» sin cambiar esta
              configuración.
            </p>
          </div>
          <button
            type="button"
            autoFocus
            aria-label="Cerrar la configuración"
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--surface-soft)] text-white"
            onClick={onClose}
          >
            <Icon d={ICONS.x} />
          </button>
        </div>

        <p role="status" className="sr-only">
          {connectionsLoading
            ? "Comprobando qué nubes están conectadas…"
            : `Destino actual: ${CLOUD_META[provider].fullName}. Conectadas: ${
                options
                  .filter((option) => option.connected)
                  .map((option) => option.name)
                  .join(", ") || "ninguna"
              }.`}
        </p>
        <div className="mt-4 flex flex-col gap-3">
          {options.map((option) => {
            const selected = provider === option.id;
            // A real connector that is not connected yet: no folder
            // on its card, and pressing it goes to its permission
            // page instead of choosing it as destination.
            const connectUrl = CLOUD_META[option.id].connectUrl;
            const notConnected = !connectionsLoading && !option.connected;
            return (
              <section
                key={option.id}
                aria-label={option.name}
                className={`rounded-3xl bg-[var(--surface)] p-4 ${
                  selected
                    ? "border-2 border-[var(--accent)]"
                    : "border border-[var(--border)]"
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-lg font-bold">{option.name}</h3>
                  {option.connected ? (
                    <span className="rounded-full bg-[var(--success-bg)] px-2.5 py-0.5 text-xs font-bold text-[var(--success)]">
                      Conectado
                    </span>
                  ) : connectionsLoading ? (
                    <span className="rounded-full bg-[var(--surface-soft)] px-2.5 py-0.5 text-xs font-bold text-[var(--dim)]">
                      Comprobando…
                    </span>
                  ) : (
                    <span className="rounded-full bg-[var(--error-bg)] px-2.5 py-0.5 text-xs font-bold text-[var(--error)]">
                      Sin conectar
                    </span>
                  )}
                  {selected && (
                    <span className="ml-auto flex items-center gap-1 text-sm font-bold">
                      <Icon d={ICONS.check} size={16} /> Elegido
                    </span>
                  )}
                </div>
                {/* The folder only appears once the connector is
                    connected: Drive's preset folder and description,
                    and Dropbox's «Carpeta de destino» field with
                    its «Guardar carpeta» button. */}
                {option.connected && CLOUD_META[option.id].hasFolder && (
                  <p className="mt-2 flex items-center gap-2 font-mono text-sm break-all text-[var(--dim)]">
                    <span className="shrink-0">
                      <Icon d={ICONS.folder} size={18} />
                    </span>
                    TicketEscaneados
                  </p>
                )}
                {option.connected && option.description && (
                  <p className="mt-2 text-sm text-[var(--dim)]">
                    {option.description}
                  </p>
                )}
                {option.connected &&
                  option.folderField &&
                  option.id !== "google_drive" && (
                    <DestinationFolderField
                      provider={option.id}
                      name={option.name}
                      placeholder={option.folderField.placeholder}
                      value={folders[option.id]}
                      saving={savingFolder === option.id}
                      onSave={onSaveFolder}
                    />
                  )}
                {notConnected ? (
                  <>
                    <p className="mt-2 text-sm text-[var(--dim)]">
                      Todavía no está conectado. Pulsa «Conectar{" "}
                      {option.name}» para darle permiso con tu cuenta; al
                      volver se comprobará aquí y entonces aparecerá
                      su carpeta y podrás usarlo como destino.
                    </p>
                    <a
                      href={connectUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-3 flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-4 font-bold text-[var(--on-accent)]"
                    >
                      Conectar {option.name}
                      <span className="sr-only">
                        {" "}
                        (se abre en una pestaña nueva)
                      </span>
                    </a>
                    <button
                      type="button"
                      aria-disabled={refreshingConnections || undefined}
                      aria-busy={refreshingConnections || undefined}
                      className="mt-2 flex min-h-12 w-full items-center justify-center gap-2 rounded-full border-2 border-[var(--border)] bg-[var(--surface)] px-4 font-bold text-white aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                      onClick={() => {
                        if (!refreshingConnections) {
                          onRefreshConnections();
                        }
                      }}
                    >
                      <Icon d={ICONS.refresh} size={18} />
                      {refreshingConnections
                        ? "Comprobando…"
                        : "Comprobar si ya está conectado"}
                      <span className="sr-only"> ({option.name})</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    aria-disabled={
                      selected ||
                      saving ||
                      connectionsLoading ||
                      undefined
                    }
                    aria-pressed={selected}
                    aria-busy={saving || undefined}
                    className={
                      selected || connectionsLoading
                        ? "mt-3 flex min-h-12 w-full cursor-not-allowed items-center justify-center gap-2 rounded-full bg-[var(--surface-soft)] px-4 font-bold text-[var(--dim)]"
                        : "mt-3 flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-4 font-bold text-[var(--on-accent)] aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                    }
                    onClick={() => {
                      if (
                        selected ||
                        saving ||
                        connectionsLoading
                      ) {
                        return;
                      }
                      onChoose(option.id);
                    }}
                  >
                    {connectionsLoading ? (
                      "Comprobando conexión…"
                    ) : selected ? (
                      <>
                        <Icon d={ICONS.check} size={18} /> Destino actual
                      </>
                    ) : (
                      `Usar ${option.name}`
                    )}
                  </button>
                )}
                {option.connected && (
                  <button
                    type="button"
                    aria-disabled={importing !== null || undefined}
                    aria-busy={importing === option.id || undefined}
                    className="mt-2 flex min-h-12 w-full items-center justify-center gap-2 rounded-full border-2 border-[var(--border)] bg-[var(--surface)] px-4 font-bold text-white aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                    onClick={() => {
                      if (importing === null) onImport(option.id);
                    }}
                  >
                    <Icon d={ICONS.refresh} size={18} />
                    {importing === option.id
                      ? "Leyendo la carpeta…"
                      : "Leer tickets de la carpeta"}
                    <span className="sr-only"> de {option.name}</span>
                  </button>
                )}
                {importMessage?.provider === option.id && (
                  <AlertBanner
                    tone={importMessage.tone}
                    className="mt-2 text-sm font-semibold"
                    onClose={onDismissImportMessage}
                  >
                    {importMessage.message}
                  </AlertBanner>
                )}
                {option.id === "dropbox" && option.connected && !dropboxReads && (
                  <div className="mt-3 rounded-2xl bg-[var(--surface-soft)] p-3 text-sm text-[var(--dim)]">
                    <p>
                      Para ver la foto y el PDF de los tickets leídos de
                      Dropbox falta un permiso de lectura:
                    </p>
                    <ol className="mt-2 list-decimal space-y-1 pl-5">
                      <li>
                        Abre tu aplicación en{" "}
                        <a
                          href="https://www.dropbox.com/developers/apps"
                          target="_blank"
                          rel="noreferrer"
                          className="font-semibold text-white underline"
                        >
                          la consola de Dropbox
                        </a>
                        .
                      </li>
                      <li>
                        En «Permissions», marca{" "}
                        <span className="font-mono text-white">
                          files.content.read
                        </span>{" "}
                        y pulsa «Submit».
                      </li>
                      <li>Vuelve aquí y da el permiso.</li>
                    </ol>
                    <a
                      href={connectUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-3 flex min-h-12 w-full items-center justify-center rounded-full border-2 border-[var(--border)] px-4 text-center font-bold text-white"
                    >
                      Dar permiso para ver los PDF
                      <span className="sr-only">
                        {" "}
                        (se abre en una pestaña nueva)
                      </span>
                    </a>
                  </div>
                )}
                {option.id === "google_drive" &&
                  option.connected &&
                  !driveReadsAll && (
                    <div className="mt-3 rounded-2xl bg-[var(--surface-soft)] p-3 text-sm">
                      <p className="text-[var(--dim)]">
                        ¿Faltan tickets? Google solo deja ver a la app los PDF
                        que subió ella. Para leer los que ya tenías en
                        TicketEscaneados hace falta un permiso de solo lectura;
                        Google lo da para todo tu Drive, pero la app solo lee
                        esa carpeta.
                      </p>
                      <a
                        href={`${connectUrl}?leer=todo`}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-2 flex min-h-12 w-full items-center justify-center rounded-full border-2 border-[var(--border)] px-4 text-center font-bold text-white"
                      >
                        Dar permiso para leerlos
                        <span className="sr-only">
                          {" "}
                          (se abre en una pestaña nueva)
                        </span>
                      </a>
                    </div>
                  )}
                {option.connected && (
                  <>
                    <button
                      type="button"
                      aria-disabled={disconnecting || undefined}
                      className="mt-2 w-full rounded-full px-4 text-sm font-semibold text-[var(--dim)] underline"
                      onClick={() => {
                        if (!disconnecting) onDisconnect(option.id);
                      }}
                    >
                      Desconectar {option.name}
                    </button>
                    <p className="mt-1 text-center text-sm text-[var(--dim)]">
                      Sus tickets se quitan de la app, no de {option.name}.
                    </p>
                  </>
                )}
              </section>
            );
          })}
        </div>

        {!connectionsLoading &&
          !connected[provider] &&
          dismissedNotConnected !== provider && (
            <AlertBanner
              tone="error"
              className="mt-4 text-sm font-semibold"
              onClose={() => setDismissedNotConnected(provider)}
            >
              {`${CLOUD_META[provider].fullName} está elegido pero no está conectado, así que las subidas no podrán hacerse hasta que lo conectes con el botón «Conectar ${CLOUD_META[provider].fullName}» de su tarjeta. Tus tickets seguirán en la app hasta que caduquen, a las 12 horas, y los que ya están en la nube no se tocan.`}
            </AlertBanner>
          )}
        {saveError && dismissedSaveError !== saveError && (
          <AlertBanner
            tone="error"
            className="mt-4 text-sm font-semibold"
            onClose={() => setDismissedSaveError(saveError)}
          >
            {saveError}
          </AlertBanner>
        )}
        <button
          type="button"
          className="mt-5 min-h-12 w-full rounded-full border-2 border-[var(--border)] bg-[var(--surface)] px-4 font-bold text-white"
          onClick={onClose}
        >
          Cerrar
        </button>

        {/* Al final del panel, en este orden (pedido de the user): el
            botón azul para descargar todos los tickets en un ZIP,
            debajo «Sincronizar local con la nube» y por último
            «Borrar todo», que nunca borra al pulsar: abre la ventana
            de confirmación con «Aceptar» o «Cancelar» y solo afecta
            a los tickets aún sin subir; los de «Tickets en la nube»
            quedan intactos. */}
        <div className="mt-6 border-t border-[var(--border)] pt-5">
          {zipMessage && (
            <AlertBanner
              tone={zipMessage.tone}
              className="mb-3 font-semibold"
              onClose={onDismissZipMessage}
            >
              {zipMessage.message}
            </AlertBanner>
          )}
          <button
            type="button"
            aria-disabled={
              totalTicketCount === 0 || zipBusy || deletingLocal || undefined
            }
            aria-busy={zipBusy || undefined}
            className="flex min-h-14 w-full items-center justify-center gap-2 rounded-full bg-[var(--download-bg)] px-4 text-lg font-bold text-[var(--on-download)] aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
            onClick={() => {
              if (totalTicketCount === 0 || zipBusy || deletingLocal) {
                return;
              }
              onDownloadZip();
            }}
          >
            <Icon d={ICONS.download} size={20} />
            {zipBusy
              ? zipProgress
                ? `Preparando el ZIP… ${zipProgress.done} de ${zipProgress.total}`
                : "Preparando el ZIP…"
              : "Descargar todos los tickets (ZIP)"}
          </button>
          <p className="mt-2 text-center text-sm text-[var(--dim)]">
            {totalTicketCount > 0
              ? totalTicketCount === 1
                ? "Un comprimido ZIP con el PDF del ticket de la app, esté en local o en la nube."
                : `Un comprimido ZIP con los PDF de los ${totalTicketCount} tickets de la app, locales y de la nube.`
              : "Todavía no hay tickets que descargar."}
          </p>
          {zipBusy && (
            <p role="status" className="sr-only">
              {zipProgress
                ? `Preparando el ZIP: ${zipProgress.done} de ${zipProgress.total} tickets.`
                : "Preparando el ZIP…"}
            </p>
          )}

          <button
            type="button"
            aria-disabled={zipBusy || deletingLocal || undefined}
            aria-haspopup="dialog"
            aria-expanded={syncOpen}
            className="mt-4 flex min-h-14 w-full items-center justify-center gap-2 rounded-full border-2 border-[var(--accent)] bg-[var(--surface)] px-4 text-lg font-bold text-[var(--accent-strong)] aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
            onClick={() => {
              if (zipBusy || deletingLocal) return;
              onOpenSync();
            }}
          >
            <Icon d={ICONS.refresh} size={20} />
            Sincronizar local con la nube
          </button>
          <p className="mt-2 text-center text-sm text-[var(--dim)]">
            Sube de una vez, a la nube que elijas, los tickets que aún
            están solo en local.
          </p>

          {deleteLocalMessage && (
            <AlertBanner
              tone="success"
              className="mt-4 mb-3 font-semibold"
              onClose={onDismissDeleteLocalMessage}
            >
              {deleteLocalMessage}
            </AlertBanner>
          )}
          <button
            type="button"
            aria-disabled={
              localTicketCount === 0 || deletingLocal || zipBusy || undefined
            }
            aria-busy={deletingLocal || undefined}
            aria-haspopup="dialog"
            aria-expanded={deleteAllOpen}
            className="mt-4 flex min-h-14 w-full items-center justify-center gap-2 rounded-full bg-[var(--error-bg)] px-4 text-lg font-bold text-[var(--error)] aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
            onClick={() => {
              if (localTicketCount === 0 || deletingLocal || zipBusy) {
                return;
              }
              onRequestDeleteAllLocal();
            }}
          >
            <Icon d={ICONS.trash} size={20} />
            {deletingLocal ? "Borrando…" : "Borrar todo"}
          </button>
          <p className="mt-2 text-center text-sm text-[var(--dim)]">
            {localTicketCount > 0
              ? localTicketCount === 1
                ? "Borra el ticket guardado solo en esta app. Los que ya están en la nube no se tocan."
                : `Borra los ${localTicketCount} tickets guardados solo en esta app. Los que ya están en la nube no se tocan.`
              : "No hay tickets locales que borrar."}
            {uploadingTicketCount > 0 &&
              ` ${uploadingTicketCount} ${
                uploadingTicketCount === 1
                  ? "ticket se está subiendo"
                  : "tickets se están subiendo"
              } ahora y no se ${
                uploadingTicketCount === 1 ? "borrará" : "borrarán"
              }.`}
          </p>
          {passwordProtected && (
            <form method="post" action="/logout" className="mt-5">
              <button className="min-h-12 w-full rounded-full border-2 border-[var(--border)] bg-[var(--surface)] px-4 font-bold text-white">
                Cerrar sesión
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

// «Sincronizar local con la nube» (Configuración, debajo del botón
// azul del ZIP y encima de «Borrar todo»): an overlaid window whose
// options depend on which connectors are connected at that moment —
// each cloud only appears if it is connected (the connection state is
// re-checked when the window opens). Choosing a destination uploads every ticket
// still only local to it, one by one with progress; the ones already
// in a cloud are not touched and a file already at the destination
// is never duplicated. The result shows as a green sign when all has
// gone well and red when something has failed, saying how many were
// uploaded and how many were already there. While it runs the window
// cannot be closed, so the progress is never lost sight of.
function SyncCloudMenu({
  gearProvider,
  connected,
  folders,
  localTicketCount,
  cloudTicketCount,
  checking,
  checkFailed,
  progress,
  result,
  onChoose,
  onClose,
}: {
  gearProvider: CloudProvider;
  connected: Record<CloudProvider, boolean>;
  folders: CloudFolders;
  // Tickets still only local (what would be uploaded) and tickets
  // already in a cloud (left untouched), search aside.
  localTicketCount: number;
  cloudTicketCount: number;
  checking: boolean;
  checkFailed: boolean;
  progress: {
    provider: CloudProvider;
    done: number;
    total: number;
    currentName: string;
  } | null;
  result: { tone: BannerTone; message: string } | null;
  onChoose: (provider: CloudProvider) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const syncing = progress !== null;
  const [dismissedCheckFailed, setDismissedCheckFailed] = useState(false);
  const [dismissedNoneConnected, setDismissedNoneConnected] =
    useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // Escape closes only when not syncing, so the progress is never
  // lost sight of; Tab stays inside either way.
  useFocusTrap(menuRef, {
    onEscape: () => {
      if (!syncing) onClose();
    },
  });
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  const available = CLOUD_PROVIDERS.filter((provider) => connected[provider]);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/85 p-3 pb-safe sm:items-center sm:p-4"
      onClick={() => {
        if (!syncing) onClose();
      }}
    >
      <div
        ref={menuRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-[28px] border border-[var(--border)] bg-black p-5 text-white shadow-2xl sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-2xl font-bold">
              Sincronizar local con la nube
            </h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              {localTicketCount > 0
                ? `${
                    localTicketCount === 1
                      ? "Se subirá el ticket que aún está solo en local"
                      : `Se subirán los ${localTicketCount} tickets que aún están solo en local`
                  }, a la nube que elijas y con su carpeta configurada.${
                    cloudTicketCount === 1
                      ? " El que ya está en la nube no se toca."
                      : cloudTicketCount > 1
                        ? ` Los ${cloudTicketCount} que ya están en la nube no se tocan.`
                        : ""
                  }`
                : cloudTicketCount === 1
                  ? "No hay tickets locales que subir: el único ticket ya está en la nube."
                  : cloudTicketCount > 1
                    ? `No hay tickets locales que subir: los ${cloudTicketCount} ya están en la nube.`
                    : "Todavía no hay tickets que sincronizar."}
            </p>
          </div>
          <button
            type="button"
            autoFocus
            aria-disabled={syncing || undefined}
            aria-label="Cerrar la sincronización con la nube"
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--surface-soft)] text-white aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
            onClick={() => {
              if (!syncing) onClose();
            }}
          >
            <Icon d={ICONS.x} />
          </button>
        </div>

        {syncing ? (
          <div className="mt-5">
            <p role="status" className="text-base font-bold">
              Subiendo a {CLOUD_META[progress.provider].fullName}…{" "}
              {progress.done} de {progress.total}
            </p>
            {progress.currentName && (
              <p className="mt-1 font-mono text-xs break-all text-[var(--dim)]">
                {progress.currentName}
              </p>
            )}
            <div
              role="progressbar"
              aria-label={`Progreso de la sincronización con ${CLOUD_META[progress.provider].fullName}`}
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.done}
              aria-valuetext={`${progress.done} de ${progress.total} tickets`}
              className="mt-3 h-3 overflow-hidden rounded-full bg-[var(--surface-soft)]"
            >
              <div
                className="h-full rounded-full bg-[var(--success-bg)] transition-[width] duration-300"
                style={{
                  width: `${
                    progress.total > 0
                      ? Math.round((progress.done / progress.total) * 100)
                      : 0
                  }%`,
                }}
              />
            </div>
            <p className="mt-3 text-sm text-[var(--dim)]">
              No cierres esta ventana hasta que termine; cada ticket
              subido pasará a «Tickets en la nube».
            </p>
          </div>
        ) : result ? (
          <div className="mt-5">
            <AlertBanner
              tone={result.tone}
              className="font-semibold"
              onClose={onClose}
            >
              {result.message}
            </AlertBanner>
            <button
              type="button"
              autoFocus
              className="mt-5 min-h-12 w-full rounded-full bg-[var(--accent)] px-4 font-bold text-[var(--on-accent)]"
              onClick={onClose}
            >
              Cerrar
            </button>
          </div>
        ) : (
          <>
            {checking ? (
              <p role="status" className="mt-5 text-base font-semibold">
                Comprobando qué nubes están conectadas…
              </p>
            ) : (
              <>
                {checkFailed && !dismissedCheckFailed && (
                  <AlertBanner
                    tone="error"
                    className="mt-4 text-sm font-semibold"
                    onClose={() => setDismissedCheckFailed(true)}
                  >
                    No se ha podido comprobar ahora qué nubes están
                    conectadas; se muestran las últimas conocidas.
                  </AlertBanner>
                )}
                {available.length === 0 && !dismissedNoneConnected && (
                  <AlertBanner
                    tone="warning"
                    className="mt-4 font-semibold"
                    onClose={() => setDismissedNoneConnected(true)}
                  >
                    Ahora mismo no hay ninguna nube conectada, así que
                    no se puede sincronizar. Conecta Google Drive
                    o Dropbox en Configuración y vuelve a intentarlo; tus
                    tickets seguirán en la app hasta que caduquen, a las 12
                    horas.
                  </AlertBanner>
                )}
                <div className="mt-5 flex flex-col gap-3">
                  {available.map((provider) => {
                    const meta = CLOUD_META[provider];
                    const hint = cloudDestinationHint(provider, folders);
                    return (
                      <button
                        key={provider}
                        type="button"
                        className="flex min-h-16 w-full min-w-0 items-center gap-3 rounded-3xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-left text-white"
                        onClick={() => onChoose(provider)}
                      >
                        <span className="sr-only">
                          Sincronizar con{" "}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="text-lg font-bold">
                              {meta.fullName}
                            </span>
                            {provider === gearProvider && (
                              <span className="flex items-center gap-1 rounded-full border border-[var(--accent)] px-2 py-0.5 text-xs font-bold">
                                <Icon d={ICONS.check} size={12} /> Elegido
                              </span>
                            )}
                          </span>
                          {hint && (
                            <span className="mt-0.5 block text-sm break-words text-[var(--dim)]">
                              {hint}
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 rounded-full bg-[var(--success-bg)] px-2.5 py-0.5 text-xs font-bold text-[var(--success)]">
                          Conectado
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
            <button
              type="button"
              className="mt-5 min-h-12 w-full rounded-full border-2 border-[var(--border)] bg-[var(--surface)] px-4 font-bold text-white"
              onClick={onClose}
            >
              Cancelar
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// One saved-ticket card, shared by the two categories («Tickets
// guardados» for the ones still only local and «Tickets en la nube» for
// the ones already in a cloud), so both look and behave the same. The hora
// shows next to the fecha when the ticket has one.
function TicketCard({
  ticket,
  gearProvider,
  connected,
  folders,
  startingProvider,
  localError,
  successMessage,
  onDismissSuccess,
  onUpload,
  onView,
  onDelete,
}: {
  ticket: Ticket;
  gearProvider: CloudProvider;
  connected: Record<CloudProvider, boolean>;
  folders: CloudFolders;
  startingProvider: CloudProvider | null;
  localError: { provider: CloudProvider; message: string } | null;
  successMessage: string | null;
  onDismissSuccess: () => void;
  onUpload: (ticket: Ticket, provider: CloudProvider) => void;
  onView: (ticket: Ticket) => void;
  onDelete: (id: number) => void;
}) {
  // De un PDF que no hizo esta app no se puede sacar la imagen.
  const [imageMissing, setImageMissing] = useState(false);
  return (
    <li className="flex min-w-0 snap-start gap-4 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4">
      {ticket.imageUrl && !imageMissing ? (
        <img
          src={ticket.imageUrl}
          onError={() => setImageMissing(true)}
          alt={`Escaneo de ${ticket.empresa || ticket.filename}`}
          className="h-24 w-16 shrink-0 rounded-xl border border-[var(--border)] object-cover object-top min-[420px]:h-28 min-[420px]:w-20"
          loading="lazy"
        />
      ) : (
        <div
          aria-hidden="true"
          className="flex h-24 w-16 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-soft)] text-[var(--dim)] min-[420px]:h-28 min-[420px]:w-20"
        >
          <Icon d={ICONS.file} size={28} />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-lg font-bold break-words">
          {ticket.empresa || "Sin empresa"}
        </p>
        <p className="text-sm text-[var(--dim)]">
          {[
            ticket.tipo,
            ticket.numero && `n.º ${ticket.numero}`,
            ticket.fecha &&
              isoToFecha(ticket.fecha) +
                (ticket.hora ? ` ${ticket.hora}` : ""),
            ticket.total,
            ticket.nif && `NIF ${ticket.nif}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <p className="mt-1 font-mono text-xs break-all text-[var(--dim)]">
          {ticket.filename}
        </p>
        {ticket.expiresAt && (
          <p className="mt-1 text-sm font-semibold">
            {expiryText(ticket.expiresAt)}
          </p>
        )}
        {/* El botón de la nube justo encima de «Descargar», como pidió
            the user; ambos a todo el ancho para que en el móvil no se
            aprieten ni se partan. */}
        <div className="mt-3 flex flex-col gap-2">
          <CloudUpload
            ticket={ticket}
            gearProvider={gearProvider}
            connected={connected}
            folders={folders}
            startingProvider={startingProvider}
            localError={localError}
            successMessage={successMessage}
            onDismissSuccess={onDismissSuccess}
            onUpload={onUpload}
          />
          {/* Sin permiso de lectura en Dropbox no hay PDF que ofrecer aquí. */}
          {ticket.pdfUrl && (
            <a
              href={ticket.pdfUrl}
              download={ticket.filename}
              className="flex min-h-12 w-full min-w-0 items-center justify-center gap-2 rounded-full border-2 border-[var(--accent)] bg-[var(--surface)] px-3 py-2 text-center leading-snug font-bold text-[var(--accent-strong)]"
              aria-label={`Descargar ${ticket.filename}`}
            >
              <Icon d={ICONS.download} size={18} /> Descargar
            </a>
          )}
          <OfficialCheck
            qr={ticket.qrContenido}
            name={ticket.filename}
            className="flex min-h-12 w-full min-w-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface-soft)] px-3 py-2 text-center leading-snug font-semibold"
          />
          {/* «Ver PDF» y «Eliminar» en una sola línea cada uno, con la
              misma altura y el mismo ancho (basis-0 + flex-1) y el
              texto sin partir: sin nowrap, «Ver PDF» se partía en dos
              líneas en el móvil y salía como un óvalo alto descolocado
              junto a «Eliminar». */}
          <div className="flex flex-col items-stretch gap-2 min-[420px]:flex-row">
            {ticket.pdfUrl && (
              <button
                type="button"
                aria-haspopup="dialog"
                aria-label={`Ver PDF de ${ticket.filename}`}
                className="flex min-h-12 min-w-0 flex-1 basis-0 items-center justify-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-soft)] px-2 py-2 text-center leading-none font-semibold whitespace-nowrap text-[var(--accent-strong)]"
                onClick={() => onView(ticket)}
              >
                <span className="shrink-0">
                  <Icon d={ICONS.eye} size={18} />
                </span>
                <span className="whitespace-nowrap">Ver PDF</span>
              </button>
            )}
            <button
              type="button"
              aria-haspopup="dialog"
              aria-label={`Eliminar ${ticket.filename}`}
              className="flex min-h-12 min-w-0 flex-1 basis-0 items-center justify-center gap-1.5 rounded-full border border-[var(--border)] px-2 py-2 text-center leading-none font-semibold whitespace-nowrap text-[var(--danger)]"
              onClick={() => onDelete(ticket.id)}
            >
              <span className="shrink-0">
                <Icon d={ICONS.trash} size={18} />
              </span>
              <span className="whitespace-nowrap">Eliminar</span>
            </button>
          </div>
        </div>
      </div>
    </li>
  );
}

// One category list («Tickets guardados» / «Tickets en la nube»).
// On PC it keeps the user's earlier layout: two tickets side by side and
// the rest scroll inside the list instead of lengthening the page.
// The cap is measured from the real cards (their height varies with
// filename wrapping and cloud banners), so exactly two fit whatever
// they contain, and it re-measures on resize and when a card grows or
// shrinks. On phone and tablet there is no internal scroll at all:
// one whole card at a time in a pager — big «Anterior»/«Siguiente»
// arrows, a «1 de 6» counter, and swiping the card sideways with a
// finger moves to the next or previous ticket. Searching or
// filtering (resetKey changes) sends the pager back to the first
// result, and the counter always counts the filtered list.
function TicketList({
  list,
  emptyText,
  name,
  headingId,
  isDesktop,
  resetKey,
  gearProvider,
  connected,
  folders,
  startingTicketId,
  startingProvider,
  cloudLocalError,
  cloudSuccess,
  onDismissSuccess,
  onUpload,
  onView,
  onDelete,
}: {
  list: Ticket[];
  emptyText: string;
  // Category name («Tickets guardados» / «Tickets en la nube»), for
  // the region and pager labels.
  name: string;
  // Id of the visible <h2> naming this list, so the region is
  // labelled by the heading itself.
  headingId: string;
  isDesktop: boolean;
  // Search/filter signature: when it changes, the phone/tablet pager
  // returns to the first result.
  resetKey: string;
  gearProvider: CloudProvider;
  connected: Record<CloudProvider, boolean>;
  folders: CloudFolders;
  startingTicketId: number | null;
  startingProvider: CloudProvider | null;
  cloudLocalError: {
    id: number;
    provider: CloudProvider;
    message: string;
  } | null;
  cloudSuccess: { id: number; message: string } | null;
  onDismissSuccess: () => void;
  onUpload: (ticket: Ticket, provider: CloudProvider) => void;
  onView: (ticket: Ticket) => void;
  onDelete: (id: number) => void;
}) {
  const listRef = useRef<HTMLUListElement | null>(null);
  const hintId = useId();
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);
  // Phone/tablet pager: which ticket shows, and which way the last
  // move went (for the slide-in). Deleting or uploading the shown
  // ticket keeps the position — the next one slides into its place —
  // because the index is only clamped to the list, never reset,
  // except when the search/filters change.
  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState<1 | -1>(1);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const scrollable = isDesktop && list.length > 2;
  const listKey = list.map((ticket) => ticket.id).join(",");
  const safeIndex = Math.min(index, Math.max(list.length - 1, 0));

  useEffect(() => {
    setIndex(0);
    setDirection(1);
  }, [resetKey]);

  const goTo = (next: number) => {
    const clamped = Math.min(Math.max(next, 0), list.length - 1);
    if (clamped === safeIndex) return;
    setDirection(clamped > safeIndex ? 1 : -1);
    setIndex(clamped);
  };

  useLayoutEffect(() => {
    if (!scrollable) {
      setMaxHeight(undefined);
      return;
    }
    const ul = listRef.current;
    if (!ul) return;
    const measure = () => {
      const items = Array.from(ul.children) as HTMLElement[];
      if (items.length <= 2) return;
      const columns =
        getComputedStyle(ul)
          .gridTemplateColumns.split(" ")
          .filter(Boolean).length || 1;
      // Two tickets side by side in the PC grid: one visible row.
      const visibleRows = Math.ceil(2 / columns);
      let height = 0;
      for (let row = 0; row < visibleRows; row++) {
        const rowItems = items.slice(row * columns, (row + 1) * columns);
        height += Math.max(...rowItems.map((item) => item.offsetHeight));
      }
      height += 16 * (visibleRows - 1); // the grid's gap-4 between rows
      setMaxHeight((previous) => (previous === height ? previous : height));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(ul);
    for (const item of Array.from(ul.children)) observer.observe(item);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [scrollable, listKey]);

  if (list.length === 0) {
    return (
      <p className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 text-[var(--dim)]">
        {emptyText}
      </p>
    );
  }

  const renderCard = (ticket: Ticket) => (
    <TicketCard
      key={ticket.id}
      ticket={ticket}
      gearProvider={gearProvider}
      connected={connected}
      folders={folders}
      startingProvider={
        startingTicketId === ticket.id ? startingProvider : null
      }
      localError={cloudLocalError?.id === ticket.id ? cloudLocalError : null}
      successMessage={
        cloudSuccess?.id === ticket.id ? cloudSuccess.message : null
      }
      onDismissSuccess={onDismissSuccess}
      onUpload={onUpload}
      onView={onView}
      onDelete={onDelete}
    />
  );

  // Phone and tablet: one whole ticket at a time, no internal scroll.
  // Swipe the card sideways (touch-action pan-y keeps vertical page
  // scrolling native while horizontal moves reach us), or use the
  // big arrows; the counter says where she is in the filtered list.
  if (!isDesktop) {
    const current = list[safeIndex];
    if (!current) return null;
    const pagerButtonClass =
      "flex min-h-14 min-w-32 flex-1 basis-0 items-center justify-center gap-1 rounded-full border-2 border-[var(--accent)] bg-[var(--surface)] px-3 text-lg font-bold whitespace-nowrap text-[var(--accent-strong)] aria-disabled:cursor-not-allowed aria-disabled:border-[var(--border)] aria-disabled:text-[var(--dim)] aria-disabled:opacity-70";
    return (
      <div
        role="region"
        aria-labelledby={headingId}
        aria-describedby={list.length > 1 ? hintId : undefined}
        className="mt-4"
        onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
          // Arrow keys page through the tickets from anywhere in the
          // card (but never while typing in a field).
          if (
            (event.target as HTMLElement).closest(
              "input, select, textarea",
            )
          ) {
            return;
          }
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            goTo(safeIndex - 1);
          } else if (event.key === "ArrowRight") {
            event.preventDefault();
            goTo(safeIndex + 1);
          }
        }}
      >
        <div
          className="overflow-hidden [touch-action:pan-y]"
          onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
            // Swipes starting on a button or link belong to that
            // control, not to the pager.
            if (
              (event.target as HTMLElement).closest(
                "button, a, input, select, textarea, summary",
              )
            ) {
              swipeStart.current = null;
              return;
            }
            swipeStart.current = { x: event.clientX, y: event.clientY };
          }}
          onPointerUp={(event: ReactPointerEvent<HTMLDivElement>) => {
            const start = swipeStart.current;
            swipeStart.current = null;
            if (!start) return;
            const dx = event.clientX - start.x;
            const dy = event.clientY - start.y;
            if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.5) {
              return;
            }
            goTo(safeIndex + (dx < 0 ? 1 : -1));
          }}
          onPointerCancel={() => {
            swipeStart.current = null;
          }}
        >
          <ul
            key={current.id}
            className={
              direction === 1 ? "ticket-slide-next" : "ticket-slide-prev"
            }
          >
            {renderCard(current)}
          </ul>
        </div>
        {list.length > 1 && (
          <>
            {/* At 320px (or 200% zoom) the counter takes its own
                line above the arrows instead of squeezing them. */}
            <div className="mt-3 flex flex-wrap items-stretch gap-3">
              <button
                type="button"
                aria-disabled={safeIndex === 0 || undefined}
                onClick={() => goTo(safeIndex - 1)}
                className={pagerButtonClass}
              >
                <span className="shrink-0">
                  <Icon d={ICONS.chevronLeft} size={26} />
                </span>
                Anterior
                <span className="sr-only">
                  {" "}
                  de {name.toLowerCase()}
                </span>
              </button>
              <p
                role="status"
                className="order-first flex w-full items-center justify-center text-lg font-bold tabular-nums min-[560px]:order-none min-[560px]:w-auto min-[560px]:min-w-20"
              >
                <span className="sr-only">Factura </span>
                {safeIndex + 1} de {list.length}
              </p>
              <button
                type="button"
                aria-disabled={
                  safeIndex === list.length - 1 || undefined
                }
                onClick={() => goTo(safeIndex + 1)}
                className={pagerButtonClass}
              >
                Siguiente
                <span className="sr-only">
                  {" "}
                  de {name.toLowerCase()}
                </span>
                <span className="shrink-0">
                  <Icon d={ICONS.chevronRight} size={26} />
                </span>
              </button>
            </div>
            <p
              id={hintId}
              className="mt-2 text-center text-sm text-[var(--dim)]"
            >
              Desliza la tarjeta con el dedo o usa Anterior y
              Siguiente; con teclado, las flechas izquierda y derecha.
            </p>
          </>
        )}
      </div>
    );
  }

  // PC: two side by side, the rest with internal scroll, as before.
  return (
    <div
      role="region"
      aria-labelledby={headingId}
      aria-describedby={scrollable ? hintId : undefined}
      tabIndex={scrollable ? 0 : undefined}
      className={
        scrollable
          ? "ticket-scroll mt-4 snap-y snap-proximity overflow-y-auto overscroll-contain pr-1"
          : "mt-4"
      }
      style={scrollable ? { maxHeight } : undefined}
    >
      {scrollable && (
        <p id={hintId} className="sr-only">
          Se ven dos tickets y el resto se recorre con desplazamiento
          dentro de la lista; con teclado, tabula hasta la lista y usa
          las flechas arriba y abajo.
        </p>
      )}
      <ul
        ref={listRef}
        className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-[repeat(2,minmax(0,1fr))]"
      >
        {list.map(renderCard)}
      </ul>
    </div>
  );
}

// Heading of one ticket category («Tickets guardados (n)» /
// «Tickets en la nube (n)») with the fold/unfold button the user asked
// for right next to the count: pressing it folds that section's
// tickets away or unfolds them again, and the chevron points up
// while unfolded and down while folded (same as «Filtros de
// búsqueda»). A real button with its state announced
// (aria-expanded/aria-controls) and a 36px touch target (the user
// found 48px too big; 36px still clears the WCAG 2.2 AA minimum
// target size of 24px), so it works the same with finger, mouse
// and keyboard.
function TicketSectionHeading({
  id,
  title,
  countLabel,
  panelId,
  open,
  onToggle,
  className,
}: {
  id: string;
  title: string;
  countLabel: string;
  panelId: string;
  open: boolean;
  onToggle: () => void;
  className: string;
}) {
  const action = open ? "Replegar" : "Desplegar";
  return (
    <div className={`flex items-center gap-3 ${className}`}>
      <h2 id={id} className="min-w-0 text-2xl font-bold">
        {title}
        <span className="ml-2 text-lg font-semibold text-[var(--dim)]">
          {countLabel}
        </span>
      </h2>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`${action} ${title.toLowerCase()}`}
        title={`${action} ${title.toLowerCase()}`}
        onClick={onToggle}
        className="flex h-9 min-h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
      >
        <span
          className={`inline-flex transition-transform ${open ? "rotate-180" : ""}`}
        >
          <Icon d={ICONS.chevronDown} size={18} />
        </span>
      </button>
    </div>
  );
}

// PC or phone for the main action: wide screens (Tailwind's lg,
// 1024px and up) count as PC, where «Fotografiar ticket» does not
// appear at all and the main action is «Enviar foto al PC» (pressing
// it generates/shows the QR to scan from the phone); narrower screens
// count as phone, where the main action is «Fotografiar ticket» and
// «Enviar foto al PC» (the QR-scanning access) sits below «Elegir de
// la galería». «Elegir de la galería» stays on both. Only the matching option is
// rendered at all — the other one is not merely hidden — and resizing
// across the breakpoint swaps them.
function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(min-width: 1024px)").matches,
  );
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return isDesktop;
}

export function App() {
  const isDesktop = useIsDesktop();
  const queryClient = useQueryClient();
  const ticketsQuery = useQuery({
    queryKey: ["tickets"],
    queryFn: () => api.listTickets({}),
    // While a cloud upload is in flight, keep checking so «Subiendo…»
    // turns into «En Drive/Dropbox» (or the error) without reloading.
    refetchInterval: (query) =>
      query.state.data?.tickets.some((t) =>
        CLOUD_PROVIDERS.some(
          (provider) => cloudState(t, provider).status === "subiendo",
        ),
      )
        ? 4000
        : // Los tickets locales caducan: que desaparezcan también de aquí.
          query.state.data?.tickets.some((t) => t.expiresAt)
          ? 60_000
          : false,
  });
  const tickets = useMemo(
    () => ticketsQuery.data?.tickets ?? [],
    [ticketsQuery.data],
  );

  // Chosen cloud destination (gear menu). Google Drive is the configured
  // default; the choice is saved on the server so it sticks.
  const cloudQuery = useQuery({
    queryKey: ["cloud-settings"],
    queryFn: () => api.getCloudSettings({}),
  });
  const cloudProvider: CloudProvider =
    cloudQuery.data?.provider ?? "google_drive";
  // Real connection state per destination, from each connector's own
  // status check on the server; nothing is claimed connected early.
  const cloudConnected: Record<CloudProvider, boolean> = {
    google_drive: cloudQuery.data?.googleDriveConnected ?? false,
    dropbox: cloudQuery.data?.dropboxConnected ?? false,
  };
  // the user's chosen destination folder for Dropbox ('' = root).
  const cloudFolders = {
    dropbox: cloudQuery.data?.dropboxFolder ?? "",
  };
  const [showCloudSettings, setShowCloudSettings] = useState(false);
  const [cloudSettingsError, setCloudSettingsError] = useState("");

  // «/?codigo=XXXX-XXXX»: el móvil ha abierto el QR del PC con su cámara.
  const [pairingCode, setPairingCode] = useState(pairingCodeFromUrl);
  const [view, setView] = useState<View>(pairingCode ? "enviar" : "inicio");
  useEffect(() => {
    if (pairingCode) history.replaceState(null, "", location.pathname);
  }, [pairingCode]);
  const firstViewRef = useRef(true);
  useEffect(() => {
    if (firstViewRef.current) {
      firstViewRef.current = false;
      return;
    }
    document
      .querySelector<HTMLElement>("[data-view-heading]")
      ?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [view]);
  // The QR-scanning screen is phone-only: on PC it is not available
  // at all, so widening to a PC width leaves it for home, where the
  // main action «Enviar foto al PC» shows the QR instead.
  useEffect(() => {
    if (isDesktop && view === "enviar") setView("inicio");
  }, [isDesktop, view]);
  // sourceRef: the auto-cropped, straightened ticket everything works on.
  // originalRef: the full photo as taken, shown first and on demand.
  const sourceRef = useRef<HTMLCanvasElement | null>(null);
  const originalRef = useRef<HTMLCanvasElement | null>(null);
  const autoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoCropStatusRef = useRef<AutoCropStatus>("sin-recorte");
  const [autoPhase, setAutoPhase] = useState(false);
  const [autoCropStatus, setAutoCropStatus] =
    useState<AutoCropStatus>("sin-recorte");
  const [hasPhoto, setHasPhoto] = useState(false);
  // Corners the automatic crop detected (normalised 0..1): the interactive
  // crop frame starts from them, and applying a manual crop replaces them.
  const cornersRef = useRef<Point[]>(FRAME_CORNERS);
  const [cropEditor, setCropEditor] = useState<{
    photoUrl: string;
    aspect: number;
    corners: Point[];
  } | null>(null);
  const [showOriginal, setShowOriginal] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewVersion, setPreviewVersion] = useState(0);
  const [fields, setFields] = useState<Fields>(EMPTY_FIELDS);
  const [filenameOverride, setFilenameOverride] = useState<string | null>(null);
  const [filenameError, setFilenameError] = useState("");
  const [analyzeState, setAnalyzeState] = useState<
    "idle" | "loading" | "done" | "error"
  >("idle");
  const [analyzeMessage, setAnalyzeMessage] = useState("");
  // QR tributario leído en esta foto (VeriFactu/TicketBAI): sus datos
  // exactos mandan sobre la lectura de la foto y se guardan con el
  // ticket. El aviso verde se puede cerrar con su ×; cerrar solo lo
  // esconde, los datos quedan en los campos.
  const [taxQr, setTaxQr] = useState<TaxQrData | null>(null);
  const taxQrRef = useRef<TaxQrData | null>(null);
  const [dismissedTaxQr, setDismissedTaxQr] = useState<string | null>(null);
  const fieldsRef = useRef<Fields>(EMPTY_FIELDS);
  useEffect(() => {
    fieldsRef.current = fields;
  }, [fields]);
  // Top sign: green when a task has gone well (the photo arrived from
  // the phone), red when there is a problem (the file is not a photo,
  // saving failed…).
  const [notice, setNotice] = useState<{
    tone: Extract<BannerTone, "success" | "error">;
    message: string;
  } | null>(null);
  const [duplicateName, setDuplicateName] = useState<string | null>(null);
  // Which yellow warning signs the user has closed with their cross, keyed
  // by their content: closing hides the sign only (the duplicate check
  // and «Guardar igualmente» stay), and changed data shows it again.
  const [dismissedSimilar, setDismissedSimilar] = useState<string | null>(
    null,
  );
  const [dismissedMissing, setDismissedMissing] = useState<string | null>(
    null,
  );
  const [dismissedDuplicate, setDismissedDuplicate] = useState<
    string | null
  >(null);
  const [savedTicket, setSavedTicket] = useState<Ticket | null>(null);
  const [search, setSearch] = useState("");
  // Date filters next to the text search: one exact date, or a
  // from–to range. They are mutually exclusive (using one clears the
  // other) so they never contradict each other; both combine with
  // the text search and filter the local and cloud lists alike.
  const [searchDate, setSearchDate] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  // On phone and tablet the date fields start hidden behind the
  // «Filtros de búsqueda» button below the search bar; pressing it
  // unfolds them downwards (and pressing again folds them away).
  // On PC they always sit in the row next to the bar, as before.
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Each ticket category folds/unfolds with the button next to its
  // title («Tickets guardados» and «Tickets en la nube» separately).
  // Both start unfolded, as until now. Searching or applying a date
  // filter unfolds both at once (expandBothTicketSections, called
  // from the search and date fields) so the results are always in
  // view, even if a section was folded; clearing the filters leaves
  // them as they are.
  const [localSectionOpen, setLocalSectionOpen] = useState(true);
  const [cloudSectionOpen, setCloudSectionOpen] = useState(true);
  const expandBothTicketSections = () => {
    setLocalSectionOpen(true);
    setCloudSectionOpen(true);
  };
  const [viewerTicket, setViewerTicket] = useState<Ticket | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [confirmDeleteAllLocal, setConfirmDeleteAllLocal] = useState(false);
  const [deleteLocalMessage, setDeleteLocalMessage] = useState("");
  // «Descargar todos los tickets (ZIP)» (botón azul de Configuración):
  // progress while the PDFs are gathered and the green/red sign after.
  const [zipBusy, setZipBusy] = useState(false);
  const [zipProgress, setZipProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [zipMessage, setZipMessage] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);
  // «Sincronizar local con la nube»: the overlaid menu, the fresh
  // connection check when it opens, the upload progress and the
  // green/red result sign.
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncChecking, setSyncChecking] = useState(false);
  const [syncCheckFailed, setSyncCheckFailed] = useState(false);
  const [syncProgress, setSyncProgress] = useState<{
    provider: CloudProvider;
    done: number;
    total: number;
    currentName: string;
  } | null>(null);
  const [syncResult, setSyncResult] = useState<{
    tone: BannerTone;
    message: string;
  } | null>(null);
  const syncingRef = useRef(false);
  const [cloudLocalError, setCloudLocalError] = useState<{
    id: number;
    provider: CloudProvider;
    message: string;
  } | null>(null);
  // Green sign for the cloud upload that has just finished well; kept
  // here so it stays with the ticket as it moves to «Tickets en la
  // nube» (or on the just-saved screen) until the user closes it.
  const [cloudSuccess, setCloudSuccess] = useState<{
    id: number;
    message: string;
  } | null>(null);
  // The green «guardado» sign on the just-saved screen, once closed.
  const [dismissedSavedId, setDismissedSavedId] = useState<number | null>(
    null,
  );

  const proposedFilename = buildFilename(fields);
  const filename = filenameOverride ?? proposedFilename;

  const similar = useMemo(
    () =>
      similarEmpresa(
        fields.empresa,
        tickets.map((t) => t.empresa),
      ),
    [fields.empresa, tickets],
  );

  const duplicateSaved = useMemo(() => {
    const numeroKey = slugifyNumero(fields.numero).replace(/-/g, "");
    return (
      tickets.find(
        (t) =>
          t.filename.toLowerCase() === filename.trim().toLowerCase() ||
          (numeroKey.length >= 4 &&
            slugifyNumero(t.numero).replace(/-/g, "") === numeroKey),
      ) ?? null
    );
  }, [tickets, filename, fields.numero]);

  const missing = [
    !fields.empresa.trim() && "la empresa",
    !fields.tipo.trim() && "el tipo",
    !fields.numero.trim() && "el número",
    !fields.fechaIso && "la fecha",
    !normalizeHora(fields.hora) && "la hora",
  ].filter(Boolean) as string[];

  const similarKey = similar ? `${similar}|${fields.empresa.trim()}` : null;
  const missingKey = missing.join(", ");
  const duplicateKey =
    duplicateSaved || duplicateName
      ? `${duplicateSaved?.filename ?? duplicateName}|${fields.numero}|${filename}`
      : null;
  useEffect(() => {
    if (!similar && dismissedSimilar !== null) setDismissedSimilar(null);
    if (missing.length === 0 && dismissedMissing !== null)
      setDismissedMissing(null);
  }, [similar, missing.length, dismissedSimilar, dismissedMissing]);

  // --- Preview rendering (debounced for sliders) ---
  useEffect(() => {
    if (!hasPhoto || view !== "revision") return;
    const source = sourceRef.current;
    if (!source) return;
    let cancelled = false;
    let url: string | null = null;
    const timer = setTimeout(() => {
      let canvas: HTMLCanvasElement;
      if (showOriginal) {
        const original = originalRef.current ?? source;
        canvas = document.createElement("canvas");
        const scale = Math.min(
          1,
          1000 / Math.max(original.width, original.height),
        );
        canvas.width = Math.max(1, Math.round(original.width * scale));
        canvas.height = Math.max(1, Math.round(original.height * scale));
        canvas
          .getContext("2d")
          ?.drawImage(original, 0, 0, canvas.width, canvas.height);
      } else {
        canvas = renderScan(source, 1000);
      }
      canvas.toBlob(
        (blob) => {
          if (cancelled || !blob) return;
          url = URL.createObjectURL(blob);
          setPreviewUrl((old) => {
            if (old) URL.revokeObjectURL(old);
            return url;
          });
        },
        "image/jpeg",
        0.85,
      );
    }, 90);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [hasPhoto, showOriginal, view, previewVersion]);

  // --- Analyze: lectura de la foto + QR tributario ---
  // En paralelo a la lectura de empresa/tipo/número/fecha/hora se busca
  // el QR tributario impreso en el ticket (VeriFactu/TicketBAI) en la
  // imagen mejorada, en el recorte y en la foto completa, a varias
  // escalas. Si aparece, sus datos exactos (NIF, número, fecha,
  // importe) corrigen los de la lectura; si no se puede leer o no es
  // tributario, se sigue como hasta ahora, sin error.
  const analyze = useMutation({
    mutationFn: async () => {
      const source = sourceRef.current;
      if (!source) throw new Error("Sin foto");
      // Full height for the reader: on a long ticket every pixel of text
      // height helps empresa/número/fecha come out right.
      const canvas = renderScan(source, 2200);
      const { base64 } = await canvasToJpeg(canvas, 0.85);
      const original = originalRef.current;
      const qrPromise = findTaxQr([
        canvas,
        source,
        ...(original && original !== source ? [original] : []),
      ]).catch(() => null);
      const ocrPromise = api
        .analyzeTicket({ imageBase64: base64, mimeType: "image/jpeg" })
        .catch(() => ({
          ok: false,
          error:
            "No he podido leer los datos automáticamente. Puedes escribirlos tú en los campos.",
          empresa: null,
          nif: null,
          tipo: null,
          numero: null,
          fecha: null,
          hora: null,
          total: null,
        }));
      const [result, qr] = await Promise.all([ocrPromise, qrPromise]);
      return { result, qr };
    },
    onMutate: () => {
      setAnalyzeState("loading");
      setAnalyzeMessage("");
    },
    onSuccess: ({ result, qr }) => {
      // Si esta vez el QR no ha salido pero ya se había leído en esta
      // misma foto (recorte manual, «Volver a leer datos»), sus datos
      // exactos siguen mandando sobre la nueva lectura.
      const effectiveQr = qr ?? taxQrRef.current;
      if (qr) {
        taxQrRef.current = qr;
        setTaxQr(qr);
        setDismissedTaxQr(null);
      }
      // NIF: primero el del QR tributario; si no hay QR legible, el
      // leído del texto del ticket, solo si encaja en el formato
      // español (letra + 8 dígitos, etc.). Un NIF con formato dudoso
      // no se rellena: mejor vacío y editable que inventado.
      const ocrNif = result.ok ? normalizeNif(result.nif ?? "") : "";
      const nextNif = effectiveQr?.nif || ocrNif;
      // El nombre propuesto se actualiza con el NIF/número/fecha
      // detectados (el NIF va tras la empresa en el nombre).
      if (
        (nextNif && nextNif !== fieldsRef.current.nif) ||
        (effectiveQr?.numero &&
          effectiveQr.numero !== fieldsRef.current.numero) ||
        (effectiveQr?.fechaIso &&
          effectiveQr.fechaIso !== fieldsRef.current.fechaIso)
      ) {
        setFilenameOverride(null);
      }
      const ocrFound = Boolean(
        result.ok &&
          (result.empresa ||
            ocrNif ||
            result.tipo ||
            result.numero ||
            result.fecha ||
            result.hora),
      );
      setFields((old) => {
        const base: Fields = result.ok
          ? {
              empresa: result.empresa
                ? tidyEmpresa(result.empresa)
                : old.empresa,
              tipo: result.tipo ? result.tipo.toLowerCase() : old.tipo,
              numero: result.numero ?? old.numero,
              fechaIso: fechaToIso(result.fecha) || old.fechaIso,
              hora: normalizeHora(result.hora) || old.hora,
              total: result.total ?? old.total,
              nif: ocrNif || old.nif,
            }
          : old;
        if (!effectiveQr) return base;
        return {
          ...base,
          numero: effectiveQr.numero || base.numero,
          fechaIso: effectiveQr.fechaIso || base.fechaIso,
          total: effectiveQr.total || base.total,
          nif: effectiveQr.nif || base.nif,
        };
      });
      const found = ocrFound || Boolean(effectiveQr);
      if (!result.ok && !effectiveQr) {
        setAnalyzeState("error");
        setAnalyzeMessage(result.error ?? "No he podido leer los datos.");
        return;
      }
      setAnalyzeState(found ? "done" : "error");
      const cropNote =
        autoCropStatusRef.current === "sin-recorte"
          ? " No he encontrado los bordes del ticket para recortarlo solo; si hace falta, ajústalos con «Recorte interactivo»."
          : "";
      setAnalyzeMessage(
        (found
          ? "Datos detectados. Revísalos y corrige lo que haga falta antes de guardar."
          : "No he detectado datos en la foto. Escríbelos tú en los campos.") +
          cropNote,
      );
    },
    onError: () => {
      setAnalyzeState("error");
      setAnalyzeMessage(
        "No he podido leer los datos automáticamente. Puedes escribirlos tú en los campos.",
      );
    },
  });

  async function handleFile(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setNotice({
        tone: "error",
        message: "Ese archivo no es una foto. Elige una imagen del ticket.",
      });
      return;
    }
    setNotice(null);
    try {
      const canvas = await loadPhoto(file);
      if (autoTimerRef.current) clearTimeout(autoTimerRef.current);
      // First the photo exactly as taken, full frame with its background…
      originalRef.current = canvas;
      sourceRef.current = canvas;
      setShowOriginal(true);
      setAutoPhase(true);
      setAnalyzeState("loading");
      setAnalyzeMessage("");
      setFields(EMPTY_FIELDS);
      taxQrRef.current = null;
      setTaxQr(null);
      setDismissedTaxQr(null);
      setFilenameOverride(null);
      setFilenameError("");
      setDuplicateName(null);
      setDismissedSimilar(null);
      setDismissedMissing(null);
      setDismissedDuplicate(null);
      setHasPhoto(true);
      setView("revision");
      // …then, on its own, the ticket is cropped tight to its edges,
      // straightened and shown in scan mode. No button to activate: this
      // always happens right after the photo.
      autoTimerRef.current = setTimeout(() => {
        autoTimerRef.current = null;
        const { canvas: scanned, status, corners } = autoScanCrop(canvas);
        sourceRef.current = scanned;
        cornersRef.current = corners;
        setPreviewVersion((v) => v + 1);
        autoCropStatusRef.current = status;
        setAutoCropStatus(status);
        setAutoPhase(false);
        setShowOriginal(false);
        analyze.mutate();
      }, 800);
    } catch {
      setNotice({
        tone: "error",
        message:
          "No he podido abrir esa foto. Prueba con otra imagen del ticket.",
      });
    }
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    void handleFile(event.dataTransfer.files?.[0]);
  }

  function discard() {
    if (autoTimerRef.current) clearTimeout(autoTimerRef.current);
    autoTimerRef.current = null;
    sourceRef.current = null;
    originalRef.current = null;
    setAutoPhase(false);
    setCropEditor(null);
    setHasPhoto(false);
    setFields(EMPTY_FIELDS);
    taxQrRef.current = null;
    setTaxQr(null);
    setDismissedTaxQr(null);
    setFilenameOverride(null);
    setDuplicateName(null);
    setDismissedSimilar(null);
    setDismissedMissing(null);
    setDismissedDuplicate(null);
    setAnalyzeState("idle");
    setView("inicio");
  }

  // --- Interactive crop (optional correction, CamScanner-style) ---
  function openCropEditor() {
    const original = originalRef.current;
    if (!original) return;
    const scale = Math.min(1, 1200 / Math.max(original.width, original.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(original.width * scale));
    canvas.height = Math.max(1, Math.round(original.height * scale));
    canvas
      .getContext("2d")
      ?.drawImage(original, 0, 0, canvas.width, canvas.height);
    setCropEditor({
      photoUrl: canvas.toDataURL("image/jpeg", 0.85),
      aspect: original.width / original.height,
      corners: cornersRef.current.map((point) => ({ ...point })),
    });
  }

  // «Detección automática» in the crop editor: detect on the full photo
  // again (not on wherever the points are now) and return corners with
  // a hair of margin, or null so the editor keeps the frame and warns.
  function detectCropCorners(): Point[] | null {
    const original = originalRef.current;
    if (!original) return null;
    return detectTicketCorners(original);
  }

  function applyCropEditor(corners: Point[]) {
    const original = originalRef.current;
    if (!original) return;
    const cropped = applyManualCrop(original, corners);
    if (!cropped) {
      setNotice({
        tone: "error",
        message:
          "Ese recorte no vale: deja el marco sobre el ticket e inténtalo otra vez.",
      });
      return;
    }
    sourceRef.current = cropped;
    cornersRef.current = corners;
    autoCropStatusRef.current = "recortado";
    setAutoCropStatus("recortado");
    setShowOriginal(false);
    setCropEditor(null);
    setPreviewVersion((v) => v + 1);
    setFilenameOverride(null);
    setDuplicateName(null);
    analyze.mutate();
  }

  // --- Save ---
  const save = useMutation({
    mutationFn: async (force: boolean) => {
      const source = sourceRef.current;
      if (!source) throw new Error("Sin foto");
      const canvas = renderScan(source, 2400);
      const { bytes, base64 } = await canvasToJpeg(canvas, 0.9);
      const pdf = buildPdfFromJpeg(bytes, canvas.width, canvas.height, filename);
      return api.saveTicket({
        filename: filename.trim(),
        empresa: fields.empresa.trim(),
        tipo: fields.tipo.trim(),
        numero: fields.numero.trim(),
        fecha: fields.fechaIso,
        hora: normalizeHora(fields.hora),
        total: fields.total.trim() ? fields.total.trim() : null,
        nif: fields.nif.trim().toUpperCase(),
        qrContenido: taxQr?.contenido ?? "",
        pdfBase64: bytesToBase64(pdf),
        imageBase64: base64,
        force,
      });
    },
    onSuccess: (result) => {
      if (!result.ok) {
        setDuplicateName(result.duplicateFilename);
        setDismissedDuplicate(null);
        return;
      }
      setDuplicateName(null);
      setDismissedSavedId(null);
      setSavedTicket(result.ticket);
      setView("guardado");
      void queryClient.invalidateQueries({ queryKey: ["tickets"] });
    },
    onError: () => {
      setNotice({
        tone: "error",
        message: "No se ha podido guardar. Inténtalo otra vez.",
      });
    },
  });

  function trySave() {
    if (!filename.trim()) {
      setFilenameError("El nombre no puede quedar vacío.");
      // Llevar el foco al campo con el error, que queda descrito por
      // el cartel rojo (identificación y sugerencia de error).
      document.getElementById("nombre-pdf")?.focus();
      return;
    }
    setFilenameError("");
    setNotice(null);
    save.mutate(Boolean(duplicateSaved || duplicateName));
  }

  // Cloud upload: only on the user's choice in the «Subir a la nube» menu,
  // never automatic on save, to the destination she picks there (the
  // gear configuration is left untouched). The server uploads the saved
  // PDF and stores the result on the ticket; the list also polls while a
  // ticket is «subiendo» in case she leaves and comes back mid-upload.
  // One ticket to one destination, shared by the per-ticket «Subir a
  // la nube» menu and by «Sincronizar local con la nube» (which runs
  // it for every local ticket, one after another).
  async function uploadTicketPdf(ticket: Ticket, provider: CloudProvider) {
    return api.uploadTicket({ id: ticket.id, provider });
  }

  const cloudUpload = useMutation({
    mutationFn: async ({
      ticket,
      provider,
    }: {
      ticket: Ticket;
      provider: CloudProvider;
    }) => uploadTicketPdf(ticket, provider),
    onMutate: ({ ticket }) => {
      setCloudLocalError(null);
      setCloudSuccess((old) => (old?.id === ticket.id ? null : old));
    },
    onSuccess: (result, { ticket, provider }) => {
      if (!result.ok) {
        setCloudSuccess((old) => (old?.id === ticket.id ? null : old));
        setCloudLocalError({
          id: ticket.id,
          provider,
          message:
            result.error ??
            `No se ha podido subir a ${CLOUD_META[provider].shortName}. Inténtalo otra vez.`,
        });
      } else {
        // Green sign: the upload has gone well.
        setCloudSuccess({
          id: ticket.id,
          message: `Subido a ${CLOUD_META[provider].fullName} correctamente.`,
        });
      }
      void queryClient.invalidateQueries({ queryKey: ["tickets"] });
    },
    onError: (_error, { ticket, provider }) => {
      setCloudSuccess((old) => (old?.id === ticket.id ? null : old));
      setCloudLocalError({
        id: ticket.id,
        provider,
        message: `No se ha podido subir a ${CLOUD_META[provider].shortName}. Inténtalo otra vez.`,
      });
      void queryClient.invalidateQueries({ queryKey: ["tickets"] });
    },
  });

  function handleCloudUpload(ticket: Ticket, provider: CloudProvider) {
    cloudUpload.mutate({ ticket, provider });
  }

  // «Descargar todos los tickets (ZIP)» (botón azul de
  // Configuración): gathers the PDF of every ticket in the app —
  // local and cloud alike, search aside — with its own filename, and
  // downloads them as one ZIP. A ticket whose PDF cannot be read is
  // left out and said in red; the rest still download.
  async function downloadAllTicketsZip() {
    if (zipBusy || tickets.length === 0) return;
    setZipMessage(null);
    setZipBusy(true);
    setZipProgress({ done: 0, total: tickets.length });
    const entries: { name: string; data: Uint8Array }[] = [];
    let failed = 0;
    for (const ticket of tickets) {
      try {
        if (!ticket.pdfUrl) throw new Error("El PDF solo está en la nube");
        const response = await fetch(ticket.pdfUrl);
        if (!response.ok) throw new Error("No se ha podido leer el PDF");
        entries.push({
          name: ticket.filename,
          data: new Uint8Array(await response.arrayBuffer()),
        });
      } catch {
        failed++;
      }
      setZipProgress({
        done: entries.length + failed,
        total: tickets.length,
      });
    }
    setZipBusy(false);
    setZipProgress(null);
    if (entries.length === 0) {
      setZipMessage({
        tone: "error",
        message:
          "No se ha podido preparar el ZIP: no se ha podido leer ningún PDF. Inténtalo otra vez.",
      });
      return;
    }
    const now = new Date();
    const stamp = `${String(now.getDate()).padStart(2, "0")}-${String(
      now.getMonth() + 1,
    ).padStart(2, "0")}-${now.getFullYear()}`;
    const url = URL.createObjectURL(buildZip(entries, now));
    const link = document.createElement("a");
    link.href = url;
    link.download = `tickets-${stamp}.zip`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setZipMessage(
      failed > 0
        ? {
            tone: "error",
            message: `Se ha descargado el ZIP con ${entries.length} de ${tickets.length} tickets; ${failed} ${
              failed === 1
                ? "no se ha podido leer y ha quedado fuera"
                : "no se han podido leer y han quedado fuera"
            }.`,
          }
        : {
            tone: "success",
            message:
              entries.length === 1
                ? "ZIP descargado con el ticket de la app."
                : `ZIP descargado con los ${entries.length} tickets de la app, locales y de la nube.`,
          },
    );
  }

  // «Sincronizar local con la nube»: opening the menu re-checks which
  // connectors are connected at that moment, so the options it shows
  // are the real ones; choosing a destination uploads every ticket
  // still only local there (its configured folder, no duplicates),
  // one by one with progress, and each one moves to «Tickets en la
  // nube». Tickets already in a cloud are not touched, and one
  // mid-upload is left to finish. The result sign is green when all
  // has gone well, red when something has failed, and says how many
  // were uploaded and how many were already there.
  async function openSyncMenu() {
    setSyncResult(null);
    setSyncCheckFailed(false);
    setSyncOpen(true);
    setSyncChecking(true);
    try {
      const refreshed = await cloudQuery.refetch();
      if (refreshed.isError) setSyncCheckFailed(true);
    } catch {
      setSyncCheckFailed(true);
    } finally {
      setSyncChecking(false);
    }
  }

  async function runSync(provider: CloudProvider) {
    if (syncingRef.current) return;
    syncingRef.current = true;
    const local = tickets.filter((t) => !ticketInCloud(t));
    const alreadyInCloud = tickets.length - local.length;
    const uploadingNow = local.filter((t) =>
      CLOUD_PROVIDERS.some(
        (p) => cloudState(t, p).status === "subiendo",
      ),
    );
    const pending = local.filter((t) => !uploadingNow.includes(t));
    const meta = CLOUD_META[provider];
    let uploaded = 0;
    let alreadyThere = 0;
    let failed = 0;
    let firstError = "";
    setSyncResult(null);
    setSyncProgress({
      provider,
      done: 0,
      total: pending.length,
      currentName: "",
    });
    for (const [index, ticket] of pending.entries()) {
      setSyncProgress({
        provider,
        done: index,
        total: pending.length,
        currentName: ticket.filename,
      });
      try {
        const result = await uploadTicketPdf(ticket, provider);
        if (result.ok && result.status === "subido") {
          if (result.alreadyExisted) alreadyThere++;
          else uploaded++;
        } else if (result.ok) {
          // «subiendo»: another upload of this ticket is in flight.
          uploadingNow.push(ticket);
        } else {
          failed++;
          if (!firstError && result.error) firstError = result.error;
        }
      } catch {
        failed++;
        if (!firstError) {
          firstError = `No se ha podido subir a ${meta.shortName}. Inténtalo otra vez.`;
        }
      }
      void queryClient.invalidateQueries({ queryKey: ["tickets"] });
    }
    setSyncProgress(null);
    syncingRef.current = false;
    void queryClient.invalidateQueries({ queryKey: ["tickets"] });

    const parts: string[] = [];
    if (uploaded > 0) {
      parts.push(
        uploaded === 1
          ? `se ha subido 1 ticket a ${meta.fullName}`
          : `se han subido ${uploaded} tickets a ${meta.fullName}`,
      );
    }
    if (alreadyThere > 0) {
      parts.push(
        alreadyThere === 1
          ? `1 ya estaba en ${meta.shortName} y no se ha duplicado`
          : `${alreadyThere} ya estaban en ${meta.shortName} y no se han duplicado`,
      );
    }
    if (alreadyInCloud > 0) {
      parts.push(
        alreadyInCloud === 1
          ? "1 ya estaba en la nube"
          : `${alreadyInCloud} ya estaban en la nube`,
      );
    }
    if (uploadingNow.length > 0) {
      parts.push(
        uploadingNow.length === 1
          ? "1 se está subiendo ahora y terminará solo"
          : `${uploadingNow.length} se están subiendo ahora y terminarán solos`,
      );
    }
    if (failed > 0) {
      parts.push(
        (failed === 1
          ? "1 no se ha podido subir y sigue en local"
          : `${failed} no se han podido subir y siguen en local`) +
          (firstError ? ` (${firstError})` : ""),
      );
    }
    const joined =
      parts.length <= 1
        ? (parts[0] ?? "")
        : `${parts.slice(0, -1).join(", ")} y ${parts[parts.length - 1]}`;
    const message =
      parts.length === 0
        ? "Todavía no hay tickets que sincronizar."
        : local.length === 0
          ? `No había tickets locales que subir: ${joined}.`
          : `Sincronización con ${meta.fullName} terminada: ${joined}.`;
    setSyncResult({
      tone:
        failed > 0
          ? "error"
          : uploadingNow.length > 0
            ? "warning"
            : "success",
      message,
    });
  }

  const setCloudProvider = useMutation({
    mutationFn: (provider: CloudProvider) =>
      api.setCloudProvider({ provider }),
    onMutate: () => setCloudSettingsError(""),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["cloud-settings"] });
    },
    onError: () => {
      setCloudSettingsError(
        "No se ha podido guardar la elección. Inténtalo otra vez.",
      );
    },
  });

  const disconnectCloud = useMutation({
    mutationFn: (provider: CloudProvider) =>
      api.disconnectCloud({ provider }),
    onMutate: () => setCloudSettingsError(""),
    onSuccess: () => {
      // Los tickets de esa nube dejan de verse hasta que vuelva a conectarla.
      void queryClient.invalidateQueries({ queryKey: ["tickets"] });
      return queryClient.invalidateQueries({ queryKey: ["cloud-settings"] });
    },
    onError: () => {
      setCloudSettingsError("No se ha podido desconectar. Inténtalo otra vez.");
    },
  });

  const [importMessage, setImportMessage] = useState<ImportMessage | null>(
    null,
  );
  const importTickets = useMutation({
    mutationFn: (provider: CloudProvider) =>
      api.importCloudTickets({ provider }),
    onMutate: () => setImportMessage(null),
    onSuccess: ({ ok, imported }, provider) => {
      setImportMessage({
        provider,
        tone: ok ? "success" : "error",
        message: !ok
          ? "No se ha podido leer la carpeta. Inténtalo otra vez en un momento."
          : imported === 0
            ? "No hay tickets nuevos en la carpeta."
            : imported === 1
              ? "Se ha añadido 1 ticket de la carpeta."
              : `Se han añadido ${imported} tickets de la carpeta.`,
      });
      void queryClient.invalidateQueries({ queryKey: ["tickets"] });
      void queryClient.invalidateQueries({ queryKey: ["cloud-settings"] });
    },
    onError: (_error, provider) =>
      setImportMessage({
        provider,
        tone: "error",
        message:
          "No se ha podido leer la carpeta. Inténtalo otra vez en un momento.",
      }),
  });

  const setCloudFolder = useMutation({
    mutationFn: (args: { provider: FolderProvider; folder: string }) =>
      api.setCloudFolder(args),
    onMutate: () => setCloudSettingsError(""),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["tickets"] });
      void queryClient.invalidateQueries({ queryKey: ["cloud-settings"] });
    },
    onError: () => {
      setCloudSettingsError(
        "No se ha podido guardar la carpeta. Inténtalo otra vez.",
      );
    },
  });

  const remove = useMutation({
    mutationFn: (id: number) => api.deleteTicket({ id }),
    onSuccess: () => {
      setConfirmDeleteId(null);
      void queryClient.invalidateQueries({ queryKey: ["tickets"] });
    },
    // The failure is shown inside the confirmation window itself, so the user
    // can retry or cancel without losing sight of what she was deleting.
    onError: () => undefined,
  });

  // Deleting is confirmed in a floating window over a black veil (the user's
  // request), never inside the ticket card where the buttons got squeezed.
  const ticketToDelete =
    tickets.find((t) => t.id === confirmDeleteId) ?? null;

  function openDeleteConfirmation(id: number) {
    remove.reset();
    setConfirmDeleteId(id);
  }

  function closeDeleteConfirmation() {
    if (remove.isPending) return;
    remove.reset();
    setConfirmDeleteId(null);
  }

  // «Borrar todo» (end of «Configuración»): pressing the button
  // only opens the confirmation window; the local tickets (still not in
  // any cloud) are deleted solely on «Aceptar», and the ones already in
  // a cloud — row and cloud file alike — are never touched.
  const removeLocal = useMutation({
    mutationFn: () => api.deleteLocalTickets({}),
    onSuccess: (result) => {
      setConfirmDeleteAllLocal(false);
      setDeleteLocalMessage(
        result.deletedCount > 0
          ? `Se ${
              result.deletedCount === 1
                ? "ha borrado 1 ticket local"
                : `han borrado ${result.deletedCount} tickets locales`
            }. Los de la nube siguen intactos.`
          : "No había tickets locales que borrar.",
      );
      void queryClient.invalidateQueries({ queryKey: ["tickets"] });
    },
    // Shown inside the confirmation window, like the single delete.
    onError: () => undefined,
  });

  function openDeleteAllLocalConfirmation() {
    removeLocal.reset();
    setDeleteLocalMessage("");
    setConfirmDeleteAllLocal(true);
  }

  function closeDeleteAllLocalConfirmation() {
    if (removeLocal.isPending) return;
    removeLocal.reset();
    setConfirmDeleteAllLocal(false);
  }

  // Modal keyboard behaviour for the two confirmation windows and
  // the PDF viewer: focus in (Cancelar in the confirmations, the
  // least destructive choice), Tab trapped, Escape closes (never
  // mid-deletion), focus back to the button that opened them.
  const deleteAllRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(deleteAllRef, {
    active: confirmDeleteAllLocal,
    onEscape: closeDeleteAllLocalConfirmation,
  });
  const deleteRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(deleteRef, {
    active: confirmDeleteId !== null,
    onEscape: closeDeleteConfirmation,
  });
  const viewerRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(viewerRef, {
    active: viewerTicket !== null,
    onEscape: () => setViewerTicket(null),
  });
  useEffect(() => {
    if (confirmDeleteId === null && !confirmDeleteAllLocal) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [confirmDeleteId, confirmDeleteAllLocal]);

  // The just-saved screen follows the live row, so a cloud upload started
  // there shows «Subiendo…» → «En Drive/Dropbox» without leaving the screen.
  const savedTicketLive = savedTicket
    ? (tickets.find((t) => t.id === savedTicket.id) ?? savedTicket)
    : null;

  // Combinable filters over both lists: text (empresa, número, NIF —
  // the date no longer goes in the text bar, it has its own fields)
  // plus an exact date or a from–to range on the ticket's date.
  // ISO dates compare correctly as strings.
  const filtered = tickets.filter((t) => {
    const q = normalizeSearchText(search.trim());
    if (q) {
      const haystack = normalizeSearchText(
        [t.empresa, t.tipo, t.numero, t.nif].join(" "),
      );
      // Also match ignoring separators, so «1234567 00054321» finds
      // the número «1234567-00054321» (and a NIF typed with spaces).
      const qCompact = q.replace(/[^a-z0-9]/g, "");
      const haystackCompact = haystack.replace(/[^a-z0-9]/g, "");
      if (
        !haystack.includes(q) &&
        !(qCompact && haystackCompact.includes(qCompact))
      ) {
        return false;
      }
    }
    if (searchDate) return t.fecha === searchDate;
    if (dateFrom && (!t.fecha || t.fecha < dateFrom)) return false;
    if (dateTo && (!t.fecha || t.fecha > dateTo)) return false;
    return true;
  });

  // Picking an exact date clears the range and vice versa, so the two
  // never fight. A range end dragged past the other end pulls it
  // along instead of leaving an impossible range.
  const handleSearchDate = (value: string) => {
    setSearchDate(value);
    if (value) {
      setDateFrom("");
      setDateTo("");
      expandBothTicketSections();
    }
  };
  const handleDateFrom = (value: string) => {
    setDateFrom(value);
    if (value) {
      setSearchDate("");
      if (dateTo && value > dateTo) setDateTo(value);
      expandBothTicketSections();
    }
  };
  const handleDateTo = (value: string) => {
    setDateTo(value);
    if (value) {
      setSearchDate("");
      if (dateFrom && value < dateFrom) setDateFrom(value);
      expandBothTicketSections();
    }
  };
  const clearFilters = () => {
    setSearch("");
    setSearchDate("");
    setDateFrom("");
    setDateTo("");
  };

  // Two categories (the user's request): tickets still only saved locally
  // on top, and below «Tickets en la nube» with the ones already
  // uploaded to any destination (Drive or
  // Dropbox). Uploading one moves it from the first to the
  // second; one still uploading or with a failed upload stays local
  // until it is really in a cloud. Switching destination never moves
  // a ticket back. The search filters both.
  const localTickets = filtered.filter((t) => !ticketInCloud(t));
  const cloudTickets = filtered.filter(ticketInCloud);
  const searching =
    search.trim().length > 0 || Boolean(searchDate || dateFrom || dateTo);
  // A date filter is on: the «Filtros de búsqueda» button says so
  // («Fecha activa») even while the panel is folded on phone/tablet,
  // so it never looks like no filter is applied.
  const dateFilterActive = Boolean(searchDate || dateFrom || dateTo);
  // What the empty lists say was searched for, naming every active
  // filter («dia» y fecha 26-12-2026, desde…, hasta…).
  const filterDescription = [
    search.trim() && `«${search.trim()}»`,
    searchDate && `fecha ${isoToFecha(searchDate)}`,
    dateFrom && `desde el ${isoToFecha(dateFrom)}`,
    dateTo && `hasta el ${isoToFecha(dateTo)}`,
  ]
    .filter(Boolean)
    .join(" y ");

  // For «Borrar todo»: every local ticket, search aside. One
  // mid-upload is not deletable yet, so the count matches what the
  // server will really delete.
  const allLocalTickets = tickets.filter((t) => !ticketInCloud(t));
  const allCloudTickets = tickets.filter(ticketInCloud);
  const uploadingLocalCount = allLocalTickets.filter((t) =>
    CLOUD_PROVIDERS.some(
      (provider) => cloudState(t, provider).status === "subiendo",
    ),
  ).length;
  const deletableLocalCount = allLocalTickets.length - uploadingLocalCount;

  // Shared card wiring for both category lists; each list adds its own
  // tickets, empty text and name. On PC both keep two side by side
  // with internal scroll; on phone/tablet both page one by one, and
  // any search/filter change (resetKey) returns them to the first
  // result.
  const ticketListShared = {
    isDesktop,
    resetKey: `${search}|${searchDate}|${dateFrom}|${dateTo}`,
    gearProvider: cloudProvider,
    connected: cloudConnected,
    folders: cloudFolders,
    startingTicketId: cloudUpload.isPending
      ? (cloudUpload.variables?.ticket.id ?? null)
      : null,
    startingProvider: cloudUpload.isPending
      ? (cloudUpload.variables?.provider ?? null)
      : null,
    cloudLocalError,
    cloudSuccess,
    onDismissSuccess: () => setCloudSuccess(null),
    onUpload: handleCloudUpload,
    onView: setViewerTicket,
    onDelete: openDeleteConfirmation,
  };

  return (
    <div className="min-h-screen overflow-x-clip bg-[var(--bg)] text-[var(--text)]">
      {/* Tapa la zona de la muesca o la barra de estado al desplazar. */}
      <div
        aria-hidden="true"
        className="fixed inset-x-0 top-0 z-40 h-[env(safe-area-inset-top)] bg-[var(--bg)]"
      />
      <a
        href="#contenido"
        className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-[80] focus:rounded-full focus:bg-[var(--accent)] focus:px-5 focus:py-3 focus:font-bold focus:text-[var(--on-accent)]"
      >
        Saltar al contenido
      </a>
      <main
        id="contenido"
        tabIndex={-1}
        className="mx-auto w-full max-w-[1100px] min-w-0 px-4 pb-10 sm:px-6"
      >
        {/* Gear in the corner: opens «Configuración» to choose
            Google Drive or Dropbox as destination. */}
        <div className="flex justify-end pt-3">
          <button
            type="button"
            aria-label="Configuración"
            aria-haspopup="dialog"
            aria-expanded={showCloudSettings}
            className="flex h-12 w-12 items-center justify-center rounded-full border-2 border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
            onClick={() => {
              setDeleteLocalMessage("");
              setZipMessage(null);
              setShowCloudSettings(true);
            }}
          >
            <Icon d={ICONS.gear} size={26} />
          </button>
        </div>
        {/* Floating sign over the page (the user's request): «Foto
            recibida desde tu móvil» in green, or a problem in red,
            appears overlaid at the top with its × instead of pushing
            the content down. */}
        {notice && (
          <div className="fixed inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-[70] mx-auto max-w-xl sm:inset-x-6">
            <AlertBanner
              tone={notice.tone}
              className="text-base font-semibold shadow-2xl"
              onClose={() => setNotice(null)}
            >
              {notice.message}
            </AlertBanner>
          </div>
        )}

        {view === "inicio" && (
          <>
            <section
              className="mt-2 rounded-[28px] border border-[var(--border)] bg-[var(--surface-soft)] px-5 py-6 text-center sm:py-8"
              onDragOver={(e) => e.preventDefault()}
              onDrop={onDrop}
            >
              <div className="mx-auto mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)] sm:mb-4 sm:h-20 sm:w-20">
                <Icon d={ICONS.scan} size={40} />
              </div>
              <h1
                data-view-heading
                tabIndex={-1}
                className="text-3xl font-bold"
              >
                Escanea un ticket
              </h1>
              <p className="mx-auto mt-2 max-w-md text-base text-[var(--dim)]">
                {isDesktop
                  ? "Envía la foto desde tu móvil escaneando el código QR, o elige una de la galería: "
                  : "Hazle una foto: "}
                primero la verás completa y enseguida recorto
                el ticket por sus bordes, lo enderezo y lo mejoro solo, tipo
                escáner: papel blanco, sin sombras y texto nítido.
                Después detecto empresa, NIF, tipo, número, fecha y hora —y
                los datos del QR tributario si el ticket lo trae—, y te propongo
                el nombre del PDF. Solo se guarda si tú me lo confirmas.
              </p>
              <p className="mt-3 font-mono text-[13px] break-all text-[var(--dim)] sm:text-sm">
                empresa-nif-tipo-número-fecha-hora.pdf
              </p>
              <div className="mx-auto mt-5 flex max-w-md flex-col gap-3 sm:mt-6">
                {/* Main action by device: on the phone
                    «Fotografiar ticket», then «Elegir de la galería»,
                    then «Enviar foto al PC» (the QR-scanning access);
                    on PC «Fotografiar ticket» does not appear at all
                    and the main action is «Enviar foto al PC», which
                    generates/shows the QR to scan from the phone.
                    «Elegir de la galería» stays on both. */}
                {isDesktop ? (
                  <PcQrCard
                    onPhoto={(file) => {
                      void handleFile(file);
                      setNotice({
                        tone: "success",
                        message: "Foto recibida desde tu móvil.",
                      });
                    }}
                  />
                ) : (
                  <PhotoPickButton
                    ariaLabel="Fotografiar ticket"
                    captureCamera
                    onFile={(file) => void handleFile(file)}
                    className="bg-[var(--accent)] text-[var(--on-accent)]"
                  >
                    <Icon d={ICONS.camera} />
                    Fotografiar ticket
                  </PhotoPickButton>
                )}
                <PhotoPickButton
                  ariaLabel="Elegir de la galería"
                  onFile={(file) => void handleFile(file)}
                  className="border-2 border-[var(--accent)] bg-[var(--surface)] text-[var(--accent-strong)]"
                >
                  <Icon d={ICONS.image} />
                  Elegir de la galería
                </PhotoPickButton>
                {!isDesktop && (
                  <button
                    type="button"
                    className="flex min-h-14 cursor-pointer items-center justify-center gap-2 rounded-full border-2 border-[var(--accent)] bg-[var(--surface)] px-6 text-lg font-bold text-[var(--accent-strong)]"
                    onClick={() => setView("enviar")}
                  >
                    <Icon d={ICONS.phone} />
                    Enviar foto al PC
                  </button>
                )}
              </div>
              <ol className="mx-auto mt-7 grid max-w-lg grid-cols-1 gap-2.5 text-center text-sm text-[var(--dim)] min-[520px]:grid-cols-3 min-[520px]:gap-3">
                <li className="flex flex-wrap items-baseline justify-center gap-x-2 min-[520px]:flex-col min-[520px]:items-center min-[520px]:gap-x-0">
                  <strong className="text-base whitespace-nowrap text-[var(--text)]">1. Foto</strong>
                  <span>completa del ticket</span>
                </li>
                <li className="flex flex-wrap items-baseline justify-center gap-x-2 min-[520px]:flex-col min-[520px]:items-center min-[520px]:gap-x-0">
                  <strong className="text-base whitespace-nowrap text-[var(--text)]">2. Se recorta solo</strong>
                  <span>y revisas el nombre</span>
                </li>
                <li className="flex flex-wrap items-baseline justify-center gap-x-2 min-[520px]:flex-col min-[520px]:items-center min-[520px]:gap-x-0">
                  <strong className="text-base whitespace-nowrap text-[var(--text)]">3. Guardas</strong>
                  <span>solo si quieres</span>
                </li>
              </ol>
            </section>

            <section aria-label="Buscar, tickets guardados y tickets en la nube" className="mt-10">
              {ticketsQuery.isPending ? (
                <p role="status" className="mt-4 text-[var(--dim)]">
                  Cargando tus tickets…
                </p>
              ) : ticketsQuery.isError ? (
                <div
                  role="alert"
                  className="mt-4 rounded-2xl bg-[var(--error-bg)] p-5 font-semibold text-[var(--error)]"
                >
                  <p>No he podido cargar los tickets guardados.</p>
                  <button
                    type="button"
                    className="mt-3 rounded-full bg-[var(--accent)] px-5 font-bold text-[var(--on-accent)]"
                    onClick={() => void ticketsQuery.refetch()}
                  >
                    Reintentar
                  </button>
                </div>
              ) : (
                <>
                  {tickets.length > 0 && (
                    <>
                      <h2 id="buscar-tickets-titulo" className="text-2xl font-bold">
                        Buscar tickets
                      </h2>
                      <p className="mt-1 text-sm text-[var(--dim)]">
                        La búsqueda y los filtros de fecha se aplican a la
                        vez a «Tickets guardados» y a «Tickets en la nube».
                      </p>
                      {/* Text search plus its own date fields: an exact
                          «Fecha» and a «Rango de fechas» (desde–hasta),
                          above both lists because it filters both. On
                          PC, one ordered row as always. On phone and
                          tablet only the search bar shows at first;
                          below it, «Filtros de búsqueda» unfolds the
                          date fields (and «Limpiar filtros») downwards,
                          and only then can she search by date. Pressing
                          it again folds them away; while a date filter
                          is on, the button carries a «Fecha activa»
                          pill. */}
                      <div className="mt-4 grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_10.5rem_minmax(19rem,22rem)_auto] lg:items-end">
                        <div className="min-w-0">
                          <label
                            htmlFor="buscar-tickets"
                            className="mb-1.5 block text-sm font-semibold"
                          >
                            Buscar
                          </label>
                          <div className="relative">
                            <span className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-[var(--dim)]">
                              <Icon d={ICONS.search} size={20} />
                            </span>
                            <input
                              id="buscar-tickets"
                              type="search"
                              autoComplete="off"
                              aria-describedby="buscar-ayuda"
                              placeholder="Buscar por empresa, número o NIF…"
                              value={search}
                              onChange={(e) => {
                                setSearch(e.target.value);
                                // Searching unfolds both categories
                                // so the results show even if one
                                // was folded away.
                                if (e.target.value.trim()) {
                                  expandBothTicketSections();
                                }
                              }}
                              className="box-border min-h-12 w-full max-w-full min-w-0 rounded-full border border-[var(--border)] bg-[var(--surface)] py-2 pr-4 pl-12 text-base"
                            />
                            <p id="buscar-ayuda" className="sr-only">
                              Busca a la vez en tickets guardados y en
                              tickets en la nube, por empresa, número o
                              NIF. Al buscar o filtrar por fecha, ambas
                              secciones se despliegan para mostrar los
                              resultados.
                            </p>
                          </div>
                        </div>
                        {/* Phone/tablet only: unfolds the date filters
                            below. On PC it does not appear and the fields
                            stay in the row. */}
                        <button
                          type="button"
                          aria-expanded={filtersOpen}
                          aria-controls="filtros-de-busqueda"
                          aria-label={
                            dateFilterActive
                              ? "Filtros de búsqueda, con un filtro de fecha activo"
                              : "Filtros de búsqueda"
                          }
                          onClick={() => setFiltersOpen((open) => !open)}
                          className="flex min-h-12 w-full items-center justify-center gap-2 rounded-full border-2 border-[var(--border)] bg-[var(--surface)] px-4 py-2 font-bold lg:hidden"
                        >
                          Filtros de búsqueda
                          {dateFilterActive && (
                            <span className="rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-xs font-bold text-[var(--on-accent)]">
                              Fecha activa
                            </span>
                          )}
                          <span
                            className={`inline-flex transition-transform ${filtersOpen ? "rotate-180" : ""}`}
                          >
                            <Icon d={ICONS.chevronDown} size={18} />
                          </span>
                        </button>
                        {/* The date panel: folded away on phone/tablet
                            until the button opens it; on PC `contents`
                            lets its fields join the row directly. */}
                        <div
                          id="filtros-de-busqueda"
                          className={
                            filtersOpen
                              ? "filters-panel grid min-w-0 gap-3 lg:contents"
                              : "hidden lg:contents"
                          }
                        >
                        <div className="min-w-0">
                          <label
                            htmlFor="buscar-fecha"
                            className="mb-1.5 block text-sm font-semibold"
                          >
                            Fecha
                          </label>
                          <DateInput
                            id="buscar-fecha"
                            type="date"
                            value={searchDate}
                            onChange={(e) => handleSearchDate(e.target.value)}
                            className="rounded-full px-4"
                          />
                        </div>
                        <fieldset className="min-w-0">
                          <legend className="mb-1.5 text-sm font-semibold">
                            Rango de fechas
                          </legend>
                          <div className="grid min-w-0 grid-cols-1 gap-2 min-[420px]:grid-cols-2">
                            <div className="min-w-0">
                              <label
                                htmlFor="buscar-desde"
                                className="mb-1 block text-xs font-semibold text-[var(--dim)]"
                              >
                                Desde
                              </label>
                              <DateInput
                                id="buscar-desde"
                                type="date"
                                value={dateFrom}
                                onChange={(e) =>
                                  handleDateFrom(e.target.value)
                                }
                                className="rounded-full px-3"
                              />
                            </div>
                            <div className="min-w-0">
                              <label
                                htmlFor="buscar-hasta"
                                className="mb-1 block text-xs font-semibold text-[var(--dim)]"
                              >
                                Hasta
                              </label>
                              <DateInput
                                id="buscar-hasta"
                                type="date"
                                value={dateTo}
                                onChange={(e) => handleDateTo(e.target.value)}
                                className="rounded-full px-3"
                              />
                            </div>
                          </div>
                        </fieldset>
                        <button
                          type="button"
                          aria-disabled={!searching || undefined}
                          onClick={() => {
                            if (searching) clearFilters();
                          }}
                          className="flex min-h-12 w-full items-center justify-center gap-2 rounded-full border-2 border-[var(--border)] bg-[var(--surface)] px-4 py-2 font-bold whitespace-nowrap aria-disabled:cursor-not-allowed aria-disabled:opacity-60 lg:w-auto"
                        >
                          <Icon d={ICONS.x} size={18} />
                          Limpiar filtros
                        </button>
                        </div>
                      </div>
                      {searching && (
                        <p aria-live="polite" className="mt-3 text-sm font-semibold">
                          Resultados para {filterDescription}:{" "}
                          {localTickets.length}{" "}
                          {localTickets.length === 1 ? "ticket" : "tickets"} en
                          «Tickets guardados» y {cloudTickets.length}{" "}
                          {cloudTickets.length === 1 ? "ticket" : "tickets"} en
                          «Tickets en la nube».
                        </p>
                      )}
                    </>
                  )}
                  <TicketSectionHeading
                    id="guardados"
                    title="Tickets guardados"
                    countLabel={
                      searching
                        ? `(${localTickets.length} de ${allLocalTickets.length})`
                        : `(${localTickets.length})`
                    }
                    panelId="panel-tickets-guardados"
                    open={localSectionOpen}
                    onToggle={() => setLocalSectionOpen((open) => !open)}
                    className="mt-8"
                  />
                  {/* Folded with the button next to the title: the
                      panel stays mounted (the pager keeps its place)
                      but hidden, so its tickets leave the page and
                      the accessibility tree until unfolded again —
                      or until a search/filter unfolds both. */}
                  <div
                    id="panel-tickets-guardados"
                    hidden={!localSectionOpen}
                  >
                    <p className="mt-1 text-sm text-[var(--dim)]">
                      Guardados en la app, todavía sin subir a la nube. Se borran
                      solos a las 12 horas: descárgalos o súbelos antes.
                    </p>
                    <TicketList
                      {...ticketListShared}
                      list={localTickets}
                      name="Tickets guardados"
                      headingId="guardados"
                      emptyText={
                        searching
                          ? `Ningún ticket guardado coincide con ${filterDescription}.`
                          : tickets.length === 0
                            ? "Todavía no has guardado ningún ticket. Cuando escanees el primero y confirmes su nombre, aparecerá aquí con su PDF listo para descargar o subir a la nube."
                            : "No queda ningún ticket solo en local: están todos en la nube."
                      }
                    />
                  </div>

                  <TicketSectionHeading
                    id="en-la-nube"
                    title="Tickets en la nube"
                    countLabel={
                      searching
                        ? `(${cloudTickets.length} de ${allCloudTickets.length})`
                        : `(${cloudTickets.length})`
                    }
                    panelId="panel-tickets-en-la-nube"
                    open={cloudSectionOpen}
                    onToggle={() => setCloudSectionOpen((open) => !open)}
                    className="mt-10"
                  />
                  <div
                    id="panel-tickets-en-la-nube"
                    hidden={!cloudSectionOpen}
                  >
                    <p className="mt-1 text-sm text-[var(--dim)]">
                      Ya subidos a la nube. En el engranaje tienes elegido{" "}
                      {CLOUD_META[cloudProvider].fullName}
                      {cloudConnected[cloudProvider]
                        ? ""
                        : " (sin conectar todavía)"}
                      ; en cada ticket, «Subir a la nube» deja elegir otro
                      destino.
                    </p>
                    <TicketList
                      {...ticketListShared}
                      list={cloudTickets}
                      name="Tickets en la nube"
                      headingId="en-la-nube"
                      emptyText={
                        searching
                          ? `Ningún ticket en la nube coincide con ${filterDescription}.`
                          : "Todavía no hay tickets en la nube. Pulsa «Subir a la nube» en un ticket guardado y elige un destino conectado; pasará a esta categoría."
                      }
                    />
                  </div>
                </>
              )}
            </section>
          </>
        )}

        {view === "enviar" && !isDesktop && (
          <MobileSendToPc
            initialCode={pairingCode}
            onBack={() => {
              setPairingCode(null);
              setView("inicio");
            }}
          />
        )}

        {/* En PC la foto va en una columna más estrecha que los datos
            (2fr frente a 3fr): el ticket es alto y estrecho, y con
            columnas iguales quedaba un panel grande vacío a los lados
            de la imagen mientras los campos se apretaban. */}
        {view === "revision" && (
          <div className="mt-4 grid min-w-0 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start lg:gap-8">
            <h1 data-view-heading tabIndex={-1} className="sr-only">
              Revisar el ticket escaneado
            </h1>
            <section aria-labelledby="vista-previa-titulo" className="min-w-0">
              <h2 id="vista-previa-titulo" className="sr-only">
                Vista previa del escaneo
              </h2>
              <div className="relative overflow-hidden rounded-[24px] border border-[var(--border)] bg-[var(--surface)] lg:border-0 lg:bg-transparent">
                {previewUrl ? (
                  <img
                    src={previewUrl}
                    alt={
                      showOriginal
                        ? "Foto original del ticket"
                        : "Ticket mejorado tipo escáner"
                    }
                    className="mx-auto block h-auto max-h-[80vh] w-auto max-w-full object-contain lg:rounded-[24px] lg:border lg:border-[var(--border)]"
                  />
                ) : (
                  <p className="p-10 text-center text-[var(--dim)]">
                    Preparando el escaneo…
                  </p>
                )}
                {analyzeState === "loading" && (
                  <div
                    aria-hidden="true"
                    className="scanline pointer-events-none absolute right-3 left-3 h-1 rounded-full bg-[var(--accent)] opacity-80"
                  />
                )}
              </div>
              {analyzeState === "error" && analyzeMessage && !autoPhase ? (
                <AlertBanner
                  tone={
                    analyzeMessage.startsWith("No he detectado")
                      ? "warning"
                      : "error"
                  }
                  className="mt-3 text-base"
                  onClose={() => setAnalyzeMessage("")}
                >
                  {analyzeMessage}
                </AlertBanner>
              ) : analyzeState === "done" && analyzeMessage && !autoPhase ? (
                <AlertBanner
                  tone="success"
                  className="mt-3 text-base font-semibold"
                  onClose={() => setAnalyzeMessage("")}
                >
                  {analyzeMessage}
                </AlertBanner>
              ) : (
                <p role="status" className="mt-3 text-base">
                  {autoPhase
                    ? "Foto recibida. Detectando los bordes del ticket para recortarlo y enderezarlo…"
                    : analyzeState === "loading"
                      ? autoCropStatus === "recortado"
                        ? "Ticket recortado, enderezado y mejorado. Leyendo empresa, NIF, tipo, número, fecha, hora y el QR tributario…"
                        : "Ticket mejorado. Leyendo empresa, NIF, tipo, número, fecha, hora y el QR tributario…"
                      : analyzeMessage}
                </p>
              )}
              <div className="mt-4 flex flex-col gap-2.5">
                <button
                  type="button"
                  aria-pressed={showOriginal}
                  aria-disabled={autoPhase || undefined}
                  className={TOOL_BUTTON_CLASS}
                  onClick={() => {
                    if (!autoPhase) setShowOriginal((v) => !v);
                  }}
                >
                  <Icon d={showOriginal ? ICONS.scan : ICONS.eye} size={20} />
                  {showOriginal ? "Ver escaneo" : "Ver foto original"}
                </button>
                <button
                  type="button"
                  className={TOOL_BUTTON_CLASS}
                  aria-disabled={analyzeState === "loading" || undefined}
                  aria-busy={analyzeState === "loading" || undefined}
                  onClick={() => {
                    if (analyzeState !== "loading") analyze.mutate();
                  }}
                >
                  <Icon d={ICONS.refresh} size={20} />
                  {analyzeState === "loading"
                    ? "Leyendo datos…"
                    : "Volver a leer datos"}
                </button>
                {/* Justo debajo de «Volver a leer datos». */}
                {taxQr && (
                  <OfficialCheck
                    qr={taxQr.contenido}
                    className={TOOL_BUTTON_CLASS}
                  />
                )}
                <button
                  type="button"
                  aria-disabled={autoPhase || undefined}
                  aria-haspopup="dialog"
                  aria-expanded={cropEditor !== null}
                  className={TOOL_BUTTON_CLASS}
                  onClick={() => {
                    if (!autoPhase) openCropEditor();
                  }}
                >
                  <Icon d={ICONS.crop} size={20} /> Recorte interactivo
                </button>
              </div>
              <p className="mt-2 text-sm text-[var(--dim)]">
                El recorte interactivo es solo si el automático no ha quedado
                bien: arrastra las esquinas y los lados del marco sobre la
                foto, como en CamScanner.
              </p>
            </section>

            <section aria-labelledby="datos-titulo" className="mt-8 min-w-0 lg:mt-0">
              <h2 id="datos-titulo" className="text-2xl font-bold">Datos detectados</h2>
              {taxQr && dismissedTaxQr !== taxQr.contenido && (
                <AlertBanner
                  tone="success"
                  className="mt-3 text-base"
                  onClose={() => setDismissedTaxQr(taxQr.contenido)}
                >
                  <span className="font-semibold">
                    Datos leídos del QR tributario ({taxQr.sistema}):
                  </span>{" "}
                  {[
                    taxQr.nif && `NIF ${taxQr.nif}`,
                    taxQr.numero && `n.º ${taxQr.numero}`,
                    taxQr.fechaIso && isoToFecha(taxQr.fechaIso),
                    taxQr.total,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  . Son datos exactos y tienen prioridad sobre la lectura
                  de la foto; puedes corregirlos en los campos.
                </AlertBanner>
              )}
              {/* Rejilla de datos sin huecos (the user, en PC): NIF a todo
                  el ancho encima de Empresa, Empresa a todo el ancho,
                  Tipo de documento a todo el ancho y después dos filas
                  equilibradas de dos campos, Fecha | Hora y Número |
                  Total. Antes Fecha y Hora se apilaban en la columna
                  derecha y quedaba un espacio en blanco grande bajo
                  «Tipo de documento». En el móvil los campos se apilan
                  en el mismo orden de siempre. Los textos de ayuda que
                  descuadraban las filas se acortan u ocultan desde sm,
                  y las etiquetas llevan el hueco debajo para que los
                  campos de una fila queden alineados aunque una
                  etiqueta ocupe dos líneas. */}
              <div className="mt-4 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-[repeat(2,minmax(0,1fr))]">
                <div className="flex min-w-0 flex-col sm:col-span-2">
                  <label htmlFor="nif" className="mb-1 font-semibold">
                    NIF
                  </label>
                  <input
                    id="nif"
                    maxLength={LIMITS.nif}
                    value={fields.nif}
                    onChange={(e) => {
                      setFields((f) => ({
                        ...f,
                        nif: e.target.value.toUpperCase(),
                      }));
                      // Al editar el NIF a mano, el nombre del PDF se
                      // actualiza con él (va tras la empresa).
                      setFilenameOverride(null);
                    }}
                    placeholder="Ej.: B87654321"
                    aria-describedby="nif-ayuda"
                    autoCapitalize="characters"
                    className="mt-auto box-border w-full max-w-full min-w-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 font-mono text-base"
                  />
                  <p id="nif-ayuda" className="mt-1 text-sm text-[var(--dim)]">
                    Se lee del QR tributario si el ticket lo trae; si no,
                    del texto del ticket.
                    <span className="sm:hidden">
                      {" "}
                      Sale en el nombre del PDF tras la empresa.
                    </span>
                  </p>
                </div>
                <div className="flex min-w-0 flex-col sm:col-span-2">
                  <label htmlFor="empresa" className="mb-1 font-semibold">
                    Empresa
                  </label>
                  <input
                    id="empresa"
                    maxLength={LIMITS.empresa}
                    value={fields.empresa}
                    onChange={(e) =>
                      setFields((f) => ({ ...f, empresa: e.target.value }))
                    }
                    placeholder="Ej.: Grupo Dia"
                    className="mt-auto box-border w-full max-w-full min-w-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 text-base"
                  />
                  {similar && dismissedSimilar !== similarKey && (
                    <AlertBanner
                      tone="warning"
                      className="mt-2"
                      onClose={() => setDismissedSimilar(similarKey)}
                    >
                      Ojo: ya tienes guardada «{similar}». ¿Seguro que esta
                      empresa se escribe «{fields.empresa.trim()}»?
                    </AlertBanner>
                  )}
                </div>
                <div className="flex min-w-0 flex-col sm:col-span-2">
                  <label htmlFor="tipo" className="mb-1 font-semibold">
                    Tipo de documento
                  </label>
                  <input
                    id="tipo"
                    maxLength={LIMITS.tipo}
                    list="tipos"
                    value={fields.tipo}
                    onChange={(e) =>
                      setFields((f) => ({ ...f, tipo: e.target.value }))
                    }
                    placeholder="factura simplificada"
                    className="mt-auto box-border w-full max-w-full min-w-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 text-base"
                  />
                  <datalist id="tipos">
                    <option value="factura" />
                    <option value="factura simplificada" />
                    <option value="ticket" />
                    <option value="recibo" />
                    <option value="albarán" />
                  </datalist>
                </div>
                <div className="ipad-fila-entera flex min-w-0 flex-col">
                  <label htmlFor="fecha" className="mb-1 font-semibold">
                    Fecha
                  </label>
                  <DateInput
                    id="fecha"
                    type="date"
                    value={fields.fechaIso}
                    onChange={(e) =>
                      setFields((f) => ({
                        ...f,
                        fechaIso: e.target.value,
                      }))
                    }
                    className="mt-auto rounded-2xl px-4"
                  />
                </div>
                {/* Hora junto a Fecha, en la misma fila: entra en el
                    nombre tras la fecha para distinguir dos tickets del
                    mismo día. Se detecta con el resto de datos y queda
                    editable; vacía si no se detecta, para que the user la
                    rellene y el nombre propuesto se actualice al
                    escribir. */}
                <div className="ipad-fila-entera flex min-w-0 flex-col">
                  <label htmlFor="hora" className="mb-1 font-semibold">
                    Hora
                  </label>
                  <DateInput
                    id="hora"
                    type="time"
                    value={fields.hora}
                    onChange={(e) =>
                      setFields((f) => ({ ...f, hora: e.target.value }))
                    }
                    className="mt-auto rounded-2xl px-4"
                  />
                  <p className="mt-1 text-sm text-[var(--dim)] sm:hidden">
                    Sale en el nombre tras la fecha, por si hay dos tickets
                    del mismo día.
                  </p>
                </div>
                <div className="flex min-w-0 flex-col">
                  <label htmlFor="numero" className="mb-1 font-semibold">
                    Número de factura/ticket
                  </label>
                  <input
                    id="numero"
                    maxLength={LIMITS.numero}
                    value={fields.numero}
                    onChange={(e) =>
                      setFields((f) => ({ ...f, numero: e.target.value }))
                    }
                    placeholder="Ej.: 1234567-00012345"
                    className="mt-auto box-border w-full max-w-full min-w-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 font-mono text-base"
                  />
                </div>
                <div className="flex min-w-0 flex-col">
                  <label htmlFor="total" className="mb-1 font-semibold">
                    Total (opcional)
                  </label>
                  <input
                    id="total"
                    maxLength={LIMITS.total}
                    value={fields.total}
                    onChange={(e) =>
                      setFields((f) => ({ ...f, total: e.target.value }))
                    }
                    placeholder="Ej.: 7,18 €"
                    inputMode="decimal"
                    className="mt-auto box-border w-full max-w-full min-w-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 text-base"
                  />
                </div>
              </div>
              <div className="mt-6 min-w-0 rounded-[24px] border border-[var(--border)] bg-[var(--surface-soft)] p-5">
                <label htmlFor="nombre-pdf" className="font-bold">
                  Nombre que le pondría al PDF
                </label>
                <input
                  id="nombre-pdf"
                  maxLength={LIMITS.filename}
                  value={filename}
                  onChange={(e) => {
                    setFilenameOverride(e.target.value);
                    setFilenameError("");
                  }}
                  aria-required="true"
                  aria-invalid={filenameError ? true : undefined}
                  aria-describedby={
                    filenameError
                      ? "nombre-ayuda nombre-error"
                      : "nombre-ayuda"
                  }
                  className="mt-2 box-border w-full max-w-full min-w-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 font-mono text-base break-all"
                />
                <p id="nombre-ayuda" className="mt-2 text-sm text-[var(--dim)]">
                  Sigue tu patrón empresa-nif-tipo-número-fecha-hora, para
                  distinguir dos tickets del mismo día. Sin NIF queda como
                  hasta ahora. Puedes cambiarlo a mano si quieres.
                </p>
                {filenameError && (
                  <AlertBanner
                    tone="error"
                    id="nombre-error"
                    className="mt-2 font-semibold"
                    onClose={() => setFilenameError("")}
                  >
                    {filenameError}
                  </AlertBanner>
                )}
                {filenameOverride !== null &&
                  filenameOverride !== proposedFilename && (
                    <button
                      type="button"
                      className="mt-2 rounded-full border border-[var(--accent)] bg-[var(--surface)] px-4 font-semibold text-[var(--accent-strong)]"
                      onClick={() => setFilenameOverride(null)}
                    >
                      Volver al nombre propuesto
                    </button>
                  )}
                {missing.length > 0 &&
                  analyzeState !== "loading" &&
                  dismissedMissing !== missingKey && (
                    <AlertBanner
                      tone="warning"
                      className="mt-3"
                      onClose={() => setDismissedMissing(missingKey)}
                    >
                      Falta {missing.join(", ")}: el nombre quedará
                      incompleto si guardas así.
                    </AlertBanner>
                  )}
                {(duplicateSaved || duplicateName) &&
                  dismissedDuplicate !== duplicateKey && (
                    <AlertBanner
                      tone="warning"
                      className="mt-3 font-semibold"
                      onClose={() => setDismissedDuplicate(duplicateKey)}
                    >
                      Ya tienes guardado «
                      <span className="break-all">
                        {duplicateSaved?.filename ?? duplicateName}
                      </span>
                      » con este número o nombre. Si guardas, quedará
                      duplicado.
                    </AlertBanner>
                  )}
              </div>

              <div className="sticky bottom-0 mt-6 w-full min-w-0 border-t border-[var(--border)] bg-[var(--bg)]/95 pb-safe backdrop-blur">
                {/* Stacked full-width and big on phones. On PC the pair
                    sits side by side at a normal size: «Guardar ticket»
                    capped at ~320px next to «Descartar», never a giant
                    full-column pill. */}
                <div className="flex min-w-0 flex-col gap-2.5 py-3 min-[520px]:flex-row min-[520px]:gap-3">
                  <button
                    type="button"
                    className="min-h-14 w-full min-w-0 flex-1 rounded-full bg-[var(--accent)] px-4 py-2 text-center text-lg leading-snug font-bold text-[var(--on-accent)] disabled:opacity-60 lg:min-h-12 lg:max-w-[320px] lg:flex-none lg:px-8 lg:text-base"
                    disabled={save.isPending || analyzeState === "loading"}
                    aria-busy={save.isPending || undefined}
                    onClick={trySave}
                  >
                    {save.isPending
                      ? "Guardando…"
                      : duplicateSaved || duplicateName
                        ? "Guardar igualmente"
                        : "Guardar ticket"}
                  </button>
                  <button
                    type="button"
                    className="min-h-14 w-full min-w-0 rounded-full border-2 border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-center text-lg leading-snug font-bold min-[520px]:w-auto min-[520px]:shrink-0 lg:min-h-12 lg:px-6 lg:text-base"
                    disabled={save.isPending}
                    onClick={discard}
                  >
                    Descartar
                  </button>
                </div>
              </div>
              <p className="mt-2 text-sm text-[var(--dim)]">
                Nada se guarda hasta que pulses «Guardar ticket».
              </p>
            </section>
          </div>
        )}

        {view === "guardado" && savedTicketLive && (
          /* Phone: one centred column, as the user likes it. PC
             (≥700px): two columns — the ticket scan large on the
             left, check + name + normal-size buttons on the right —
             instead of a narrow column with giant full-width pills. */
          <section
            aria-labelledby="guardado-titulo"
            className="mx-auto mt-8 max-w-xl rounded-[28px] border border-[var(--border)] bg-[var(--surface)] p-6 text-center min-[700px]:grid min-[700px]:max-w-4xl min-[700px]:grid-cols-[minmax(0,1fr)_minmax(300px,380px)] min-[700px]:gap-x-10 min-[700px]:p-8 min-[700px]:text-left"
          >
            {dismissedSavedId !== savedTicketLive.id && (
              <AlertBanner
                tone="success"
                className="mb-5 text-left text-base font-semibold min-[700px]:col-span-2 min-[700px]:row-start-1"
                onClose={() => setDismissedSavedId(savedTicketLive.id)}
              >
                Ticket guardado correctamente.
              </AlertBanner>
            )}
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[var(--success-bg)] text-[var(--success)] min-[700px]:col-start-2 min-[700px]:row-start-2 min-[700px]:mx-0">
              <Icon d={ICONS.check} size={34} />
            </div>
            <h1
              id="guardado-titulo"
              data-view-heading
              tabIndex={-1}
              className="mt-4 text-2xl font-bold min-[700px]:col-start-2 min-[700px]:row-start-3"
            >
              ¡Guardado!
            </h1>
            <p className="mt-2 font-mono text-base break-all min-[700px]:col-start-2 min-[700px]:row-start-4">
              {savedTicketLive.filename}
              {savedTicketLive.expiresAt && (
                <span className="mt-2 block font-sans font-semibold break-normal">
                  {expiryText(savedTicketLive.expiresAt)}. Descárgalo o súbelo a
                  la nube antes.
                </span>
              )}
            </p>
            <img
              src={savedTicketLive.imageUrl}
              alt={`Escaneo guardado de ${savedTicketLive.empresa || savedTicketLive.filename}`}
              className="mx-auto mt-5 max-h-72 rounded-2xl border border-[var(--border)] object-contain min-[700px]:col-start-1 min-[700px]:row-span-4 min-[700px]:row-start-2 min-[700px]:mt-0 min-[700px]:max-h-[72dvh] min-[700px]:max-w-full min-[700px]:justify-self-center min-[700px]:self-center"
            />
            <div className="mt-6 flex flex-col gap-3 min-[700px]:col-start-2 min-[700px]:row-start-5">
              <CloudUpload
                ticket={savedTicketLive}
                gearProvider={cloudProvider}
                connected={cloudConnected}
                folders={cloudFolders}
                big
                startingProvider={
                  cloudUpload.isPending &&
                  cloudUpload.variables?.ticket.id === savedTicketLive.id
                    ? cloudUpload.variables.provider
                    : null
                }
                localError={
                  cloudLocalError?.id === savedTicketLive.id
                    ? cloudLocalError
                    : null
                }
                successMessage={
                  cloudSuccess?.id === savedTicketLive.id
                    ? cloudSuccess.message
                    : null
                }
                onDismissSuccess={() => setCloudSuccess(null)}
                onUpload={handleCloudUpload}
              />
              <a
                href={savedTicketLive.pdfUrl}
                download={savedTicketLive.filename}
                aria-label={`Descargar el PDF ${savedTicketLive.filename}`}
                className="flex min-h-14 items-center justify-center gap-2 rounded-full border-2 border-[var(--accent)] px-6 text-lg font-bold text-[var(--accent-strong)] min-[700px]:min-h-12 min-[700px]:text-base"
              >
                <Icon d={ICONS.download} /> Descargar el PDF
              </a>
              <button
                type="button"
                aria-haspopup="dialog"
                aria-label={`Ver el PDF ${savedTicketLive.filename}`}
                className="flex min-h-14 items-center justify-center gap-2 rounded-full border-2 border-[var(--accent)] px-6 text-lg font-bold text-[var(--accent-strong)] min-[700px]:min-h-12 min-[700px]:text-base"
                onClick={() => setViewerTicket(savedTicketLive)}
              >
                <Icon d={ICONS.eye} /> Ver el PDF
              </button>
              <button
                type="button"
                className="min-h-14 rounded-full bg-[var(--surface-soft)] px-6 text-lg font-bold text-[var(--accent-strong)] min-[700px]:min-h-12 min-[700px]:text-base"
                onClick={discard}
              >
                Escanear otro ticket
              </button>
            </div>
          </section>
        )}
      </main>

      {showCloudSettings && (
        <CloudSettingsPanel
          provider={cloudProvider}
          connected={cloudConnected}
          connectionsLoading={cloudQuery.isPending}
          refreshingConnections={cloudQuery.isFetching}
          onRefreshConnections={() => {
            void cloudQuery.refetch();
            // Al conectar una nube, el servidor añade sus tickets.
            void ticketsQuery.refetch();
          }}
          onDisconnect={(provider) => disconnectCloud.mutate(provider)}
          disconnecting={disconnectCloud.isPending}
          importing={
            importTickets.isPending ? importTickets.variables : null
          }
          importMessage={importMessage}
          onImport={(provider) => importTickets.mutate(provider)}
          onDismissImportMessage={() => setImportMessage(null)}
          passwordProtected={cloudQuery.data?.passwordProtected ?? false}
          driveReadsAll={cloudQuery.data?.googleDriveReadsAll ?? false}
          dropboxReads={cloudQuery.data?.dropboxReads ?? false}
          folders={cloudFolders}
          saving={setCloudProvider.isPending}
          savingFolder={
            setCloudFolder.isPending
              ? (setCloudFolder.variables?.provider ?? null)
              : null
          }
          saveError={cloudSettingsError}
          totalTicketCount={tickets.length}
          localTicketCount={deletableLocalCount}
          uploadingTicketCount={uploadingLocalCount}
          zipBusy={zipBusy}
          zipProgress={zipProgress}
          zipMessage={zipMessage}
          syncOpen={syncOpen}
          deleteAllOpen={confirmDeleteAllLocal}
          onDownloadZip={() => void downloadAllTicketsZip()}
          onDismissZipMessage={() => setZipMessage(null)}
          onOpenSync={() => void openSyncMenu()}
          deletingLocal={removeLocal.isPending}
          deleteLocalMessage={deleteLocalMessage}
          onDismissDeleteLocalMessage={() => setDeleteLocalMessage("")}
          onChoose={(provider) => setCloudProvider.mutate(provider)}
          onSaveFolder={(provider, folder) =>
            setCloudFolder.mutate({ provider, folder })
          }
          onRequestDeleteAllLocal={openDeleteAllLocalConfirmation}
          onClose={() => {
            // While the «Borrar todo» confirmation or the sync menu
            // is open, Escape belongs to it, not to the panel behind.
            if (!confirmDeleteAllLocal && !syncOpen) {
              setShowCloudSettings(false);
            }
          }}
        />
      )}

      {syncOpen && (
        <SyncCloudMenu
          gearProvider={cloudProvider}
          connected={cloudConnected}
          folders={cloudFolders}
          localTicketCount={allLocalTickets.length}
          cloudTicketCount={tickets.length - allLocalTickets.length}
          checking={syncChecking}
          checkFailed={syncCheckFailed}
          progress={syncProgress}
          result={syncResult}
          onChoose={(provider) => void runSync(provider)}
          onClose={() => {
            if (!syncProgress) setSyncOpen(false);
          }}
        />
      )}

      {confirmDeleteAllLocal && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 p-4 pb-safe"
          onClick={closeDeleteAllLocalConfirmation}
        >
          <div
            ref={deleteAllRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="borrar-local-titulo"
            aria-describedby="borrar-local-descripcion"
            tabIndex={-1}
            className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-[28px] border border-[var(--border)] bg-black p-6 text-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[var(--error-bg)] text-[var(--error)]">
              <Icon d={ICONS.trash} size={28} />
            </div>
            <h2
              id="borrar-local-titulo"
              className="mt-4 text-center text-2xl font-bold"
            >
              ¿Está segura de borrar todo?
            </h2>
            <p
              id="borrar-local-descripcion"
              className="mt-2 text-center text-base text-[var(--dim)]"
            >
              Se {deletableLocalCount === 1 ? "borrará" : "borrarán"}{" "}
              {deletableLocalCount}{" "}
              {deletableLocalCount === 1
                ? "ticket guardado"
                : "tickets guardados"}{" "}
              solo en esta app, con su PDF e imagen. No se{" "}
              {deletableLocalCount === 1 ? "podrá" : "podrán"} recuperar.
              Los tickets ya subidos a la nube no se tocan: seguirán en
              Drive o Dropbox y en «Tickets en la nube».
              {uploadingLocalCount > 0 &&
                ` ${uploadingLocalCount} ${
                  uploadingLocalCount === 1
                    ? "ticket se está subiendo"
                    : "tickets se están subiendo"
                } ahora y no se ${
                  uploadingLocalCount === 1 ? "borrará" : "borrarán"
                }.`}
            </p>
            {removeLocal.isError && (
              <AlertBanner
                tone="error"
                className="mt-4 font-semibold"
                onClose={() => removeLocal.reset()}
              >
                No se ha podido borrar lo local. Inténtalo otra vez.
              </AlertBanner>
            )}
            <div className="mt-6 flex gap-3">
              <button
                type="button"
                className="min-h-14 min-w-0 flex-1 rounded-full bg-[var(--error-bg)] px-4 text-lg font-bold whitespace-nowrap text-[var(--error)] disabled:opacity-60"
                disabled={removeLocal.isPending}
                aria-busy={removeLocal.isPending || undefined}
                onClick={() => removeLocal.mutate()}
              >
                {removeLocal.isPending ? "Borrando…" : "Aceptar"}
              </button>
              <button
                type="button"
                autoFocus
                className="min-h-14 min-w-0 flex-1 rounded-full border-2 border-[var(--border)] bg-[var(--surface)] px-4 text-lg font-bold whitespace-nowrap text-white disabled:opacity-60"
                disabled={removeLocal.isPending}
                onClick={closeDeleteAllLocalConfirmation}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {cropEditor && (
        <CropEditor
          photoUrl={cropEditor.photoUrl}
          aspect={cropEditor.aspect}
          initialCorners={cropEditor.corners}
          onCancel={() => setCropEditor(null)}
          onDetect={detectCropCorners}
          onApply={applyCropEditor}
        />
      )}

      {ticketToDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 pb-safe"
          onClick={closeDeleteConfirmation}
        >
          <div
            ref={deleteRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="eliminar-titulo"
            aria-describedby="eliminar-descripcion"
            tabIndex={-1}
            className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-[28px] border border-[var(--border)] bg-black p-6 text-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[var(--warning-bg)] text-[var(--warning)]">
              <Icon d={ICONS.trash} size={28} />
            </div>
            <h2
              id="eliminar-titulo"
              className="mt-4 text-center text-2xl font-bold"
            >
              ¿Está seguro de querer eliminar?
            </h2>
            <p
              id="eliminar-descripcion"
              className="mt-2 text-center text-base text-[var(--dim)]"
            >
              Se eliminará «
              <span className="break-all">{ticketToDelete.filename}</span>» y
              su PDF. No se podrá recuperar.
              {ticketInCloud(ticketToDelete) &&
                " La copia que ya está en la nube no se elimina."}
            </p>
            {remove.isError && (
              <AlertBanner
                tone="error"
                className="mt-4 font-semibold"
                onClose={() => remove.reset()}
              >
                No se ha podido eliminar el ticket. Inténtalo otra vez.
              </AlertBanner>
            )}
            <div className="mt-6 flex gap-3">
              <button
                type="button"
                className="min-h-14 min-w-0 flex-1 rounded-full bg-[var(--accent)] px-4 text-lg font-bold whitespace-nowrap text-[var(--on-accent)] disabled:opacity-60"
                disabled={remove.isPending}
                aria-busy={remove.isPending || undefined}
                onClick={() => remove.mutate(ticketToDelete.id)}
              >
                {remove.isPending ? "Eliminando…" : "Aceptar"}
              </button>
              <button
                type="button"
                autoFocus
                className="min-h-14 min-w-0 flex-1 rounded-full border-2 border-[var(--border)] bg-[var(--surface)] px-4 text-lg font-bold whitespace-nowrap text-white disabled:opacity-60"
                disabled={remove.isPending}
                onClick={closeDeleteConfirmation}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {viewerTicket && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black/70 p-3 pb-safe"
          onClick={() => setViewerTicket(null)}
        >
          <div
            ref={viewerRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="visor-pdf-titulo"
            tabIndex={-1}
            className="mx-auto flex max-h-full w-full max-w-3xl flex-1 flex-col rounded-[24px] bg-[var(--surface)] p-4 text-[var(--text)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <h2
                id="visor-pdf-titulo"
                className="min-w-0 font-mono text-sm font-normal break-all"
              >
                <span className="sr-only">PDF </span>
                {viewerTicket.filename}
              </h2>
              <button
                type="button"
                autoFocus
                aria-label="Cerrar el PDF"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface-soft)] text-[var(--accent-strong)]"
                onClick={() => setViewerTicket(null)}
              >
                <Icon d={ICONS.x} />
              </button>
            </div>
            <div className="mt-3 min-h-0 flex-1 overflow-auto">
              <PdfViewer
                src={viewerTicket.pdfUrl}
                ariaLabel={`Vista del PDF ${viewerTicket.filename}`}
              />
            </div>
            <a
              href={viewerTicket.pdfUrl}
              download={viewerTicket.filename}
              aria-label={`Descargar el PDF ${viewerTicket.filename}`}
              className="mt-3 flex min-h-12 items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-6 font-bold text-[var(--on-accent)]"
            >
              <Icon d={ICONS.download} size={20} /> Descargar el PDF
            </a>
          </div>
        </div>
      )}
    </div>
  );
}


// ---------------------------------------------------------------------------
// Interactive crop, CamScanner-"Recortar" style. On the phone (where
// the user says it already works well): full screen, the whole photo fitted
// between header and bottom bar (measured, never scrolled), 48px touch
// handles that are never clipped at the edges, a magnifier loupe while
// dragging, and Cancelar/Todo/Siguiente always within thumb reach above
// the safe area. On PC it is responsive too: a portrait photo (the usual
// ticket) gets the full window height, with title, help text and the
// three buttons in a side rail instead of eating height above and below
// a small photo lost in black; a landscape photo keeps the full width
// with a compact one-row header. Either way the frame and handles stay
// glued to the photo at any size, because they are positioned in % of
// the measured frame. Starts from the automatically detected corners;
// «Todo» resets to the full frame, «Siguiente» applies, cancelling keeps
// the previous result untouched. Arrow keys nudge too.
// ---------------------------------------------------------------------------

const CORNER_LABELS = [
  "Esquina superior izquierda del recorte",
  "Esquina superior derecha del recorte",
  "Esquina inferior derecha del recorte",
  "Esquina inferior izquierda del recorte",
];
const EDGE_LABELS = [
  "Lado superior del recorte",
  "Lado derecho del recorte",
  "Lado inferior del recorte",
  "Lado izquierdo del recorte",
];

function CropEditor({
  photoUrl,
  aspect,
  initialCorners,
  onCancel,
  onDetect,
  onApply,
}: {
  photoUrl: string;
  aspect: number;
  initialCorners: Point[];
  onCancel: () => void;
  /** Re-detect the ticket on the full photo; corners with a hair of
   * margin, or null when detection fails (frame stays as it is). */
  onDetect: () => Point[] | null;
  onApply: (corners: Point[]) => void;
}) {
  const [corners, setCorners] = useState<Point[]>(() =>
    initialCorners.map((p) => ({ x: clamp01(p.x), y: clamp01(p.y) })),
  );
  // «Detección automática»: while it runs the button says so; afterwards a
  // brief sign (green when the points landed on the ticket, red when it
  // could not detect) that the user can close with its ×. Moving a point by
  // hand clears it, since it no longer describes the frame.
  const [detecting, setDetecting] = useState(false);
  const [detectNotice, setDetectNotice] = useState<{
    tone: "ok" | "error";
    message: string;
  } | null>(null);
  // Screen-reader feedback while moving a handle with the keyboard:
  // which handle and where it sits, announced politely.
  const [handleAnnouncement, setHandleAnnouncement] = useState("");
  const editorRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(editorRef, { onEscape: onCancel });

  function runDetection() {
    if (detecting) return;
    setDetecting(true);
    setDetectNotice(null);
    // Let the «Detectando…» state paint before the (synchronous, up to a
    // second or so) detection blocks the main thread.
    requestAnimationFrame(() => {
      setTimeout(() => {
        let found: Point[] | null = null;
        try {
          found = onDetect();
        } catch {
          found = null;
        }
        setDetecting(false);
        if (found && found.length === 4) {
          setCorners(
            found.map((p) => ({ x: clamp01(p.x), y: clamp01(p.y) })),
          );
          setDetectNotice({
            tone: "ok",
            message:
              "Puntos colocados sobre los bordes del ticket. Ajústalos si hace falta.",
          });
        } else {
          setDetectNotice({
            tone: "error",
            message:
              "No he podido detectar el ticket en esta foto. Mueve los puntos a mano.",
          });
        }
      }, 30);
    });
  }
  // Which handle the finger is on and where, for the magnifier loupe: the
  // corner under the fingertip stays visible, enlarged, above the finger.
  const [active, setActive] = useState<{
    kind: "corner" | "edge";
    index: number;
    point: Point;
  } | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    kind: "corner" | "edge";
    index: number;
    startCorners: Point[];
    start: Point;
  } | null>(null);
  // Pixel size of the photo on screen, fitted to the space between the
  // header and the bottom bar. Measured (not guessed from 100dvh) so the
  // whole photo is always visible without scrolling, in portrait and
  // landscape and on small screens, with room around it for the handles.
  const [frameSize, setFrameSize] = useState<{ w: number; h: number }>({
    w: 0,
    h: 0,
  });

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const fit = () => {
      const rect = stage.getBoundingClientRect();
      // Reserve half a handle (24px) plus a breath on every side so a
      // corner handle at the very edge of the photo is never cut off.
      const availW = Math.max(80, rect.width - 56);
      const availH = Math.max(80, rect.height - 56);
      let w = availW;
      let h = w / aspect;
      if (h > availH) {
        h = availH;
        w = h * aspect;
      }
      setFrameSize({ w: Math.floor(w), h: Math.floor(h) });
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [aspect]);

  useEffect(() => {
    // The page behind must not scroll or bounce while dragging handles.
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  function toNormalized(event: ReactPointerEvent): Point | null {
    const frame = frameRef.current;
    if (!frame) return null;
    const rect = frame.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return {
      x: (event.clientX - rect.left) / rect.width,
      y: (event.clientY - rect.top) / rect.height,
    };
  }

  function movedCorners(
    kind: "corner" | "edge",
    index: number,
    from: Point[],
    delta: Point,
  ): Point[] | null {
    return moveCropHandle(from, kind, index, delta, aspect);
  }

  function startDrag(
    kind: "corner" | "edge",
    index: number,
    event: ReactPointerEvent<HTMLButtonElement>,
  ) {
    const point = toNormalized(event);
    if (!point) return;
    event.preventDefault();
    setDetectNotice(null);
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      kind,
      index,
      startCorners: corners.map((p) => ({ ...p })),
      start: point,
    };
    setActive({ kind, index, point });
  }

  function dragMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const point = toNormalized(event);
    if (!point) return;
    const next = movedCorners(drag.kind, drag.index, drag.startCorners, {
      x: point.x - drag.start.x,
      y: point.y - drag.start.y,
    });
    if (next) {
      setCorners(next);
      // The loupe follows the handle itself, not the raw fingertip, so it
      // shows exactly the corner/edge being placed.
      const handlePoint =
        drag.kind === "corner"
          ? (next[drag.index] as Point)
          : {
              x:
                ((next[drag.index] as Point).x +
                  (next[(drag.index + 1) % 4] as Point).x) /
                2,
              y:
                ((next[drag.index] as Point).y +
                  (next[(drag.index + 1) % 4] as Point).y) /
                2,
            };
      setActive({ kind: drag.kind, index: drag.index, point: handlePoint });
    }
  }

  function endDrag() {
    dragRef.current = null;
    setActive(null);
  }

  function nudge(
    kind: "corner" | "edge",
    index: number,
    event: ReactKeyboardEvent<HTMLButtonElement>,
  ) {
    const step = event.shiftKey ? 0.002 : 0.01;
    const delta =
      event.key === "ArrowLeft"
        ? { x: -step, y: 0 }
        : event.key === "ArrowRight"
          ? { x: step, y: 0 }
          : event.key === "ArrowUp"
            ? { x: 0, y: -step }
            : event.key === "ArrowDown"
              ? { x: 0, y: step }
              : null;
    if (!delta) return;
    event.preventDefault();
    const next = movedCorners(kind, index, corners, delta);
    if (next) {
      setCorners(next);
      setDetectNotice(null);
      const point =
        kind === "corner"
          ? (next[index] as Point)
          : {
              x:
                ((next[index] as Point).x +
                  (next[(index + 1) % 4] as Point).x) /
                2,
              y:
                ((next[index] as Point).y +
                  (next[(index + 1) % 4] as Point).y) /
                2,
            };
      const label =
        kind === "corner" ? CORNER_LABELS[index] : EDGE_LABELS[index];
      setHandleAnnouncement(
        `${label}: ${Math.round(point.x * 100)} % desde la izquierda, ${Math.round(point.y * 100)} % desde arriba.`,
      );
    }
  }

  const polygon = corners.map((p) => `${p.x * 100},${p.y * 100}`).join(" ");
  const shadePath = `M0,0 H100 V100 H0 Z M${corners
    .map((p) => `${p.x * 100},${p.y * 100}`)
    .join(" L")} Z`;

  // Magnifier loupe geometry (only while a handle is being dragged).
  const LOUPE = 116;
  const ZOOM = 2.4;
  const loupe =
    active && frameSize.w > 0
      ? (() => {
          const cx = active.point.x * frameSize.w;
          const cy = active.point.y * frameSize.h;
          const left =
            frameSize.w > LOUPE + 8
              ? Math.min(Math.max(cx, LOUPE / 2 + 4), frameSize.w - LOUPE / 2 - 4)
              : frameSize.w / 2;
          // Above the finger, unless the handle is near the top: then below.
          const top = cy > LOUPE + 56 ? cy - LOUPE - 44 : cy + 44;
          return { cx, cy, left, top };
        })()
      : null;

  const handleClass =
    "absolute z-10 flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 touch-none items-center justify-center rounded-full cursor-grab active:cursor-grabbing [-webkit-touch-callout:none]";

  // PC layout by photo shape (lg and up only; the phone layout below is
  // untouched): portrait photos are height-limited, so the chrome moves
  // to a side rail and the photo takes the whole window height;
  // landscape photos are width-limited, so the chrome stays top/bottom
  // but compact, leaving the photo the full width.
  const portrait = aspect < 1.05;

  return (
    <div
      ref={editorRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="recorte-titulo"
      tabIndex={-1}
      className={`fixed inset-0 z-50 flex h-dvh w-full max-w-full flex-col overflow-x-hidden overflow-y-auto overscroll-none bg-[#0a0a0a] text-white ${
        portrait
          ? "lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:grid-rows-[auto_minmax(0,1fr)_auto] xl:grid-cols-[minmax(0,1fr)_380px]"
          : ""
      }`}
    >
      <div
        className={`min-w-0 px-4 pt-safe sm:px-6 ${
          portrait
            ? "lg:col-start-2 lg:row-start-1 lg:border-l lg:border-white/10 lg:bg-[#171717] lg:px-7"
            : "lg:flex lg:items-center lg:gap-6 lg:px-8 lg:pb-2"
        }`}
      >
        <div
          className={`flex items-center gap-3 py-2 ${
            portrait ? "lg:mt-5 lg:py-0" : "lg:shrink-0 lg:py-0"
          }`}
        >
          <button
            type="button"
            autoFocus
            aria-label="Cancelar el recorte"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-white/10"
            onClick={onCancel}
          >
            <Icon d={ICONS.x} />
          </button>
          <h2 id="recorte-titulo" className="text-xl font-bold">
            Recortar
          </h2>
          <p role="status" className="sr-only">
            {handleAnnouncement}
          </p>
        </div>
        <p
          id="recorte-ayuda"
          className={`min-w-0 pb-1 text-sm break-words text-white/75 [@media(max-height:520px)_and_(max-width:1023px)]:sr-only ${
            portrait
              ? "lg:mt-4 lg:pb-0 lg:text-base lg:leading-relaxed"
              : "lg:pb-0 lg:text-base"
          }`}
        >
          Arrastra las esquinas y los lados hasta dejar el marco justo sobre
          los bordes del ticket. Con teclado: tabula hasta una esquina o un
          lado y muévelo con las flechas; con Mayúsculas, el paso es más
          fino.
        </p>
      </div>

      <div
        ref={stageRef}
        className={`flex min-h-0 min-w-0 flex-1 touch-none items-center justify-center ${
          portrait ? "lg:col-start-1 lg:row-span-3 lg:row-start-1" : ""
        }`}
      >
        <div
          ref={frameRef}
          className="relative touch-none select-none"
          style={{ width: frameSize.w, height: frameSize.h }}
        >
          <img
            src={photoUrl}
            alt="Foto completa del ticket para ajustar el recorte"
            draggable={false}
            className="absolute inset-0 h-full w-full"
          />
          <svg
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            <path d={shadePath} fill="black" fillOpacity="0.6" fillRule="evenodd" />
            {/* White frame with a dark underlay, so it stays visible both
                on the white paper and on the dark background around it. */}
            <polygon
              points={polygon}
              fill="none"
              stroke="black"
              strokeWidth="5"
              vectorEffect="non-scaling-stroke"
            />
            <polygon
              points={polygon}
              fill="none"
              stroke="white"
              strokeWidth="2.5"
              vectorEffect="non-scaling-stroke"
            />
          </svg>

          {loupe && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute z-20 -translate-x-1/2 overflow-hidden rounded-full border-[3px] border-white bg-black shadow-[0_8px_28px_rgba(0,0,0,0.65)]"
              style={{
                width: LOUPE,
                height: LOUPE,
                left: loupe.left,
                top: loupe.top,
                backgroundImage: `url(${photoUrl})`,
                backgroundRepeat: "no-repeat",
                backgroundSize: `${frameSize.w * ZOOM}px ${frameSize.h * ZOOM}px`,
                backgroundPosition: `${LOUPE / 2 - loupe.cx * ZOOM}px ${LOUPE / 2 - loupe.cy * ZOOM}px`,
              }}
            >
              <span className="absolute top-1/2 left-1/2 h-4 w-[2px] -translate-x-1/2 -translate-y-1/2 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.85)]" />
              <span className="absolute top-1/2 left-1/2 h-[2px] w-4 -translate-x-1/2 -translate-y-1/2 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.85)]" />
            </div>
          )}

          {corners.map((point, i) => (
            <button
              key={`corner-${i}`}
              type="button"
              aria-label={`${CORNER_LABELS[i]}, al ${Math.round(point.x * 100)} % desde la izquierda y ${Math.round(point.y * 100)} % desde arriba`}
              aria-describedby="recorte-ayuda"
              className={handleClass}
              style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }}
              onPointerDown={(e) => startDrag("corner", i, e)}
              onPointerMove={dragMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onContextMenu={(e) => e.preventDefault()}
              onKeyDown={(e) => nudge("corner", i, e)}
            >
              <span
                className={`block h-7 w-7 rounded-full shadow-[0_1px_6px_rgba(0,0,0,0.55)] transition-transform ${
                  active?.kind === "corner" && active.index === i
                    ? "scale-125 border-[3px] border-white bg-black"
                    : "border-[3px] border-black bg-white"
                }`}
              />
            </button>
          ))}
          {corners.map((point, i) => {
            const next = corners[(i + 1) % 4] as Point;
            const mid = { x: (point.x + next.x) / 2, y: (point.y + next.y) / 2 };
            const angle =
              (Math.atan2(next.y - point.y, (next.x - point.x) * aspect) *
                180) /
              Math.PI;
            return (
              <button
                key={`edge-${i}`}
                type="button"
                aria-label={`${EDGE_LABELS[i]}, al ${Math.round(mid.x * 100)} % desde la izquierda y ${Math.round(mid.y * 100)} % desde arriba`}
                aria-describedby="recorte-ayuda"
                className={handleClass}
                style={{ left: `${mid.x * 100}%`, top: `${mid.y * 100}%` }}
                onPointerDown={(e) => startDrag("edge", i, e)}
                onPointerMove={dragMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onContextMenu={(e) => e.preventDefault()}
                onKeyDown={(e) => nudge("edge", i, e)}
              >
                <span
                  className={`block h-4 w-11 rounded-full shadow-[0_1px_6px_rgba(0,0,0,0.55)] ${
                    active?.kind === "edge" && active.index === i
                      ? "border-[3px] border-white bg-black"
                      : "border-[3px] border-black bg-white"
                  }`}
                  style={{ transform: `rotate(${angle}deg)` }}
                />
              </button>
            );
          })}
        </div>
      </div>

      {/*
        «Detección automática». On PC with a portrait photo it fills the
        empty black stretch of the side rail between the help text and
        Cancelar/Todo/Siguiente; on the phone (and landscape PC) it sits
        right above those buttons, one compact row that only takes a
        little height from the photo.
      */}
      <div
        className={`border-t border-white/10 bg-[#171717] px-3 pt-3 sm:px-4 ${
          portrait
            ? "lg:col-start-2 lg:row-start-2 lg:flex lg:flex-col lg:justify-center lg:border-t-0 lg:border-l lg:px-7 lg:pt-0"
            : "lg:px-8"
        }`}
      >
        <div
          className={`mx-auto flex w-full max-w-xl flex-col gap-2 ${
            portrait
              ? "lg:max-w-none"
              : "lg:mx-0 lg:ml-auto lg:w-[min(100%,560px)] lg:max-w-none"
          }`}
        >
          <button
            type="button"
            aria-disabled={detecting || undefined}
            aria-busy={detecting || undefined}
            aria-describedby="recorte-deteccion-ayuda"
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-full border-2 border-white bg-white/10 px-3 text-base font-bold whitespace-nowrap aria-disabled:cursor-not-allowed aria-disabled:opacity-60 lg:min-h-14"
            onClick={runDetection}
          >
            <Icon d={ICONS.scan} size={20} />
            {detecting ? "Detectando…" : "Detección automática"}
          </button>
          <p
            id="recorte-deteccion-ayuda"
            className={`hidden text-sm leading-relaxed text-white/75 ${
              portrait ? "lg:block" : ""
            }`}
          >
            Vuelve a buscar el ticket en la foto y coloca los puntos sobre
            sus bordes, sin cortar datos.
          </p>
          {detectNotice && (
            <StatusBanner
              tone={detectNotice.tone === "ok" ? "success" : "error"}
              onClose={() => setDetectNotice(null)}
            >
              <p className="text-sm font-semibold">{detectNotice.message}</p>
            </StatusBanner>
          )}
        </div>
      </div>

      <div
        className={`bg-[#171717] px-3 pb-safe sm:px-4 ${
          portrait
            ? "lg:col-start-2 lg:row-start-3 lg:border-l lg:border-white/10 lg:px-7"
            : "lg:px-8"
        }`}
      >
        <div
          className={`mx-auto grid max-w-xl grid-cols-3 gap-2 pt-2 pb-3 sm:gap-3 ${
            portrait
              ? "lg:max-w-none lg:grid-cols-1 lg:gap-3 lg:pt-0 lg:pb-5"
              : "lg:mx-0 lg:ml-auto lg:w-[min(100%,560px)]"
          }`}
        >
          <button
            type="button"
            className="flex min-h-14 items-center justify-center gap-2 rounded-full border border-[var(--border)] bg-white/10 px-2 text-base font-bold whitespace-nowrap"
            onClick={onCancel}
          >
            <span className="hidden min-[420px]:flex">
              <Icon d={ICONS.x} size={20} />
            </span>
            Cancelar
          </button>
          <button
            type="button"
            className="flex min-h-14 items-center justify-center gap-2 rounded-full border border-[var(--border)] bg-white/10 px-2 text-base font-bold whitespace-nowrap"
            onClick={() => {
              setCorners(FRAME_CORNERS.map((p) => ({ ...p })));
              setDetectNotice(null);
            }}
          >
            <span className="hidden min-[420px]:flex">
              <Icon d={ICONS.expand} size={20} />
            </span>
            Todo
          </button>
          <button
            type="button"
            className="flex min-h-14 items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-2 text-base font-bold whitespace-nowrap text-[var(--on-accent)]"
            onClick={() => onApply(corners)}
          >
            Siguiente
            <span className="hidden min-[420px]:flex">
              <Icon d={ICONS.arrowRight} size={20} />
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
