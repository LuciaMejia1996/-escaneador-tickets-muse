// «Enviar foto al PC»: on PC (wide screens; App only renders PcQrCard
// there, as the home screen's main action instead of «Fotografiar
// ticket», which is phone-only) pressing it opens a floating window
// (centred, darkened backdrop) with a QR carrying a short-lived,
// single-use pairing code; «Cancelar» or its × closes it. The QR is a
// link to this same app («/?codigo=XXXX-XXXX»): the phone's own camera
// opens it straight on the photo step. It can also be scanned from
// «Enviar foto al PC» on the phone's home screen, or typed. The PC waits,
// receives the photo automatically and continues the normal flow
// (automatic crop, enhancement, detected data); the photo is not saved
// as a ticket until the user presses «Guardar ticket».

import { useCallback, useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import jsQR from "jsqr";
import { LIMITS } from "../../server/src/limits";
import { api } from "./api";
import { canvasToJpeg, loadPhoto } from "./scan";
import { StatusBanner } from "./banner";
import { useFocusTrap } from "./modal-focus";
import { PhotoPickButton } from "./photo-pick";

// Same alphabet the server generates codes from: no I, L, O, 0 or 1,
// so a code read off the PC screen is hard to mistype.
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_PATTERN = new RegExp(
  `^([${CODE_CHARS}]{4})-?([${CODE_CHARS}]{4})$`,
);

// Extracts the pairing code from a scanned QR link
// («https://…/?codigo=XXXX-XXXX») or from what the user typed.
export function extractCode(text: string): string | null {
  const value = text.trim();
  const inLink = URL.canParse(value)
    ? (new URL(value).searchParams.get("codigo") ?? "")
    : value;
  const match = inLink.toUpperCase().replace(/\s+/g, "").match(CODE_PATTERN);
  return match ? `${match[1]}-${match[2]}` : null;
}

export function pairingCodeFromUrl(): string | null {
  return extractCode(location.href);
}

// «localhost» en el QR llevaría al móvil a sí mismo, no a este PC.
const isLocalOnly = ["localhost", "127.0.0.1", "[::1]"].includes(
  location.hostname,
);

// Formats what the user types as XXXX-XXXX, dropping characters that can
// never be in a code, so the field itself shows the right shape.
function formatTypedCode(value: string): string {
  const compact = value
    .toUpperCase()
    .split("")
    .filter((char) => CODE_CHARS.includes(char))
    .slice(0, 8)
    .join("");
  return compact.length > 4
    ? `${compact.slice(0, 4)}-${compact.slice(4)}`
    : compact;
}

function formatCountdown(ms: number): string {
  // Capped at the code's 10 minutes: a phone/PC clock slightly behind
  // the server's must not show «caduca en 10:24».
  const totalSeconds = Math.min(
    10 * 60,
    Math.max(0, Math.ceil(ms / 1000)),
  );
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

// Polite screen-reader warnings as a pairing code runs out, instead
// of announcing the countdown every second: at 5 minutes, 1 minute
// and 30 seconds. The visible countdown stays readable on demand.
function useCountdownAnnouncement(secondsLeftMs: number, active: boolean) {
  const [announcement, setAnnouncement] = useState("");
  const announcedRef = useRef<number | null>(null);
  useEffect(() => {
    if (!active) {
      announcedRef.current = null;
      return;
    }
    const seconds = Math.ceil(secondsLeftMs / 1000);
    const thresholds: [number, string][] = [
      [300, "Quedan 5 minutos para que caduque el código."],
      [60, "Queda 1 minuto para que caduque el código."],
      [30, "Quedan 30 segundos para que caduque el código."],
    ];
    for (const [at, message] of thresholds) {
      if (
        seconds <= at &&
        seconds > at - 5 &&
        announcedRef.current !== at
      ) {
        announcedRef.current = at;
        setAnnouncement(message);
      }
    }
    if (seconds > 305) announcedRef.current = null;
  }, [secondsLeftMs, active]);
  return announcement;
}

interface PcSession {
  transferId: string;
  pcSecret: string;
  code: string;
  expiresAt: string;
}

export function PcQrCard({ onPhoto }: { onPhoto: (file: File) => void }) {
  const [phase, setPhase] = useState<
    "idle" | "waiting" | "received" | "expired" | "error"
  >("idle");
  const [generating, setGenerating] = useState(false);
  const [session, setSession] = useState<PcSession | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [message, setMessage] = useState("");
  const sessionRef = useRef<PcSession | null>(null);
  const claimingRef = useRef(false);
  const onPhotoRef = useRef(onPhoto);
  onPhotoRef.current = onPhoto;

  const finish = useCallback((target: PcSession | null) => {
    if (!target) return;
    void api
      .finishPhotoTransfer({
        transferId: target.transferId,
        pcSecret: target.pcSecret,
      })
      .catch(() => undefined);
  }, []);

  // Leaving this screen abandons the pairing so its code dies at once.
  useEffect(
    () => () => {
      finish(sessionRef.current);
      sessionRef.current = null;
    },
    [finish],
  );

  async function generate() {
    if (generating) return;
    setGenerating(true);
    setMessage("");
    claimingRef.current = false;
    try {
      const created = await api.createPhotoTransfer({});
      const next: PcSession = {
        transferId: created.transferId,
        pcSecret: created.pcSecret,
        code: created.code,
        expiresAt: created.expiresAt,
      };
      const url = await QRCode.toDataURL(`${location.origin}/?codigo=${created.code}`, {
        width: 640,
        margin: 2,
        errorCorrectionLevel: "M",
        color: { dark: "#000000", light: "#ffffff" },
      });
      sessionRef.current = next;
      setSession(next);
      setQrUrl(url);
      setSecondsLeft(
        Math.max(0, new Date(created.expiresAt).getTime() - Date.now()),
      );
      setPhase("waiting");
    } catch {
      setPhase("error");
      setMessage("No he podido generar el código QR. Inténtalo otra vez.");
    } finally {
      setGenerating(false);
    }
  }

  function cancel() {
    finish(sessionRef.current);
    sessionRef.current = null;
    setSession(null);
    setQrUrl(null);
    setPhase("idle");
    setMessage("");
  }

  // Countdown while waiting.
  useEffect(() => {
    if (phase !== "waiting" || !session) return;
    const timer = setInterval(() => {
      setSecondsLeft(
        Math.max(0, new Date(session.expiresAt).getTime() - Date.now()),
      );
    }, 500);
    return () => clearInterval(timer);
  }, [phase, session]);

  // Poll for the phone's photo; claim it the moment it arrives.
  useEffect(() => {
    if (phase !== "waiting" || !session) return;
    let stopped = false;
    const timer = setInterval(() => {
      void (async () => {
        if (stopped || claimingRef.current) return;
        try {
          const state = await api.getPhotoTransfer({
            transferId: session.transferId,
            pcSecret: session.pcSecret,
          });
          if (stopped) return;
          if (state.status === "caducada") {
            sessionRef.current = null;
            setPhase("expired");
            return;
          }
          if (state.status !== "recibida" && state.status !== "entregada") {
            return;
          }
          claimingRef.current = true;
          const claim = await api.claimPhotoTransfer({
            transferId: session.transferId,
            pcSecret: session.pcSecret,
          });
          if (!claim.ok || !claim.imageUrl) {
            claimingRef.current = false;
            return;
          }
          const response = await fetch(claim.imageUrl);
          if (!response.ok) throw new Error("Sin foto");
          const blob = await response.blob();
          finish(session);
          sessionRef.current = null;
          setPhase("received");
          onPhotoRef.current(
            new File([blob], "ticket-movil.jpg", { type: "image/jpeg" }),
          );
        } catch {
          claimingRef.current = false;
          // A transient poll failure just waits for the next tick; the
          // expiry path above is what ends the wait for good.
        }
      })();
    }, 2000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [phase, session, finish]);

  // The QR panel is a floating window over the page (the user's request):
  // pressing «Enviar foto al PC» opens it centred over a darkened
  // backdrop instead of generating the panel inline and pushing the
  // page content down. It closes with «Cancelar» or its × (both abandon
  // the pairing, so the code dies at once), and on its own when the
  // photo arrives — then the green «Foto recibida desde tu móvil» sign
  // floats over the review screen. Expired/error stay in the window,
  // in red, with a way to generate another code.
  const modalOpen =
    phase === "waiting" || phase === "expired" || phase === "error";

  const dialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(dialogRef, { active: modalOpen, onEscape: cancel });
  const countdownAnnouncement = useCountdownAnnouncement(
    secondsLeft,
    phase === "waiting",
  );
  useEffect(() => {
    if (!modalOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [modalOpen]);

  // The PC's main action, in place of «Fotografiar ticket» (phone
  // only): one primary button; pressing it generates the code and opens
  // the floating QR window, and the photo arrives into the normal
  // review flow.
  const mainButton = (
    <button
      type="button"
      aria-disabled={generating || undefined}
      aria-busy={generating || undefined}
      aria-haspopup="dialog"
      aria-expanded={modalOpen}
      className="flex min-h-14 w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-6 text-lg font-bold text-[var(--on-accent)] aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
      onClick={() => {
        if (!generating) void generate();
      }}
    >
      <svg
        aria-hidden="true"
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M7 2h10a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z" />
        <path d="M11 18h2" />
      </svg>
      {generating ? "Generando el código QR…" : "Enviar foto al PC"}
    </button>
  );

  return (
    <div>
      {mainButton}
      {modalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 p-4 pb-safe">
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="qr-titulo"
            tabIndex={-1}
            className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-[28px] border border-[var(--border)] bg-[var(--surface)] px-6 py-6 text-center text-[var(--text)] shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3 text-left">
              <h2 id="qr-titulo" className="text-2xl font-bold">
                Enviar foto al PC
              </h2>
              <button
                type="button"
                autoFocus
                aria-label="Cerrar la ventana del código QR"
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--surface-soft)] text-white"
                onClick={cancel}
              >
                <svg
                  aria-hidden="true"
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M5 5l14 14" />
                  <path d="M19 5L5 19" />
                </svg>
              </button>
            </div>

            {phase === "waiting" && session ? (
              <>
                <p className="mt-2 text-base text-[var(--dim)]">
                  Escanea este código QR con la cámara del móvil, abre el
                  enlace y haz la foto: llegará aquí sola, recortada y
                  mejorada como siempre.
                </p>
                {isLocalOnly && (
                  <p className="mt-3 rounded-2xl bg-[var(--warning-bg)] p-3 text-left text-sm font-semibold text-[var(--warning)]">
                    Has abierto la app como «{location.hostname}», una
                    dirección que el móvil no puede alcanzar. Ábrela en este
                    PC con su dirección de red para que el QR funcione.
                  </p>
                )}
                {qrUrl && (
                  <img
                    src={qrUrl}
                    alt={`Código QR de emparejamiento ${session.code} para enviar la foto desde el móvil`}
                    className="mx-auto mt-4 h-64 w-64 max-w-full rounded-2xl bg-white p-1"
                    width={256}
                    height={256}
                  />
                )}
                <p className="mt-4 font-semibold">
                  Esperando la foto de tu móvil… El código caduca en{" "}
                  {formatCountdown(secondsLeft)}.
                  {secondsLeft <= 60_000 &&
                    " Si caduca, podrás generar otro código aquí mismo."}
                </p>
                <p role="status" className="sr-only">
                  {countdownAnnouncement}
                </p>
                <p className="mt-2 text-sm text-[var(--dim)]">
                  Si la cámara no lee el QR, escribe este código en el
                  móvil:
                </p>
                <p className="mt-1 font-mono text-2xl font-bold tracking-[0.18em] break-all text-[var(--text)] min-[420px]:text-3xl min-[420px]:tracking-[0.25em]">
                  {session.code}
                </p>
              </>
            ) : (
              <div
                role="alert"
                className="mt-4 rounded-2xl bg-[var(--error-bg)] p-4 text-left font-semibold text-[var(--error)]"
              >
                {phase === "expired"
                  ? "El código ha caducado sin recibir ninguna foto. Genera otro código para intentarlo de nuevo."
                  : message ||
                    "No he podido generar el código QR. Inténtalo otra vez."}
              </div>
            )}

            <div className="mt-5 flex flex-col gap-3">
              {phase !== "waiting" && (
                <button
                  type="button"
                  aria-disabled={generating || undefined}
                  aria-busy={generating || undefined}
                  className="min-h-14 w-full rounded-full bg-[var(--accent)] px-6 text-lg font-bold text-[var(--on-accent)] aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                  onClick={() => {
                    if (!generating) void generate();
                  }}
                >
                  {generating
                    ? "Generando el código QR…"
                    : "Generar otro código"}
                </button>
              )}
              <button
                type="button"
                className="min-h-12 w-full rounded-full border-2 border-[var(--border)] bg-[var(--surface-soft)] px-5 font-bold"
                onClick={cancel}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Android Chrome's built-in QR reader, when present: far more
// reliable on a phone camera than decoding frames by hand. jsQR is
// the fallback everywhere else.
interface BarcodeDetectorLike {
  detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]>;
}

function createBarcodeDetector(): BarcodeDetectorLike | null {
  const ctor = (
    window as unknown as {
      BarcodeDetector?: new (options: {
        formats: string[];
      }) => BarcodeDetectorLike;
    }
  ).BarcodeDetector;
  if (!ctor) return null;
  try {
    return new ctor({ formats: ["qr_code"] });
  } catch {
    return null;
  }
}

// Decodes a QR from one still image (a camera frame or a photo of the
// PC screen): native detector first, then jsQR over the whole image
// and over its centre, where the QR usually is.
async function decodeQrImage(
  source: HTMLVideoElement | HTMLImageElement,
  sourceWidth: number,
  sourceHeight: number,
): Promise<string | null> {
  const detector = createBarcodeDetector();
  if (detector) {
    try {
      const found = await detector.detect(source);
      for (const item of found) {
        const code = extractCode(item.rawValue);
        if (code) return code;
      }
    } catch {
      // Fall through to jsQR.
    }
  }
  const canvas = document.createElement("canvas");
  const regions = [
    { x: 0, y: 0, w: sourceWidth, h: sourceHeight },
    {
      x: sourceWidth * 0.15,
      y: sourceHeight * 0.15,
      w: sourceWidth * 0.7,
      h: sourceHeight * 0.7,
    },
  ];
  for (const region of regions) {
    const scale = Math.min(1, 1280 / Math.max(region.w, region.h));
    canvas.width = Math.max(1, Math.round(region.w * scale));
    canvas.height = Math.max(1, Math.round(region.h * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) continue;
    context.drawImage(
      source,
      region.x,
      region.y,
      region.w,
      region.h,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    const found = jsQR(image.data, image.width, image.height, {
      inversionAttempts: "attemptBoth",
    });
    const code = found ? extractCode(found.data) : null;
    if (code) return code;
  }
  return null;
}

function cameraErrorMessage(error: unknown): string {
  const name =
    error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "La cámara no tiene permiso aquí. Dale permiso de cámara a esta web en los ajustes del navegador, o escribe el código del PC.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "No he encontrado una cámara utilizable. Escribe el código del PC.";
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return "La cámara está ocupada por otra app o no arranca. Ciérrala y reintenta, o escribe el código del PC.";
  }
  return "No he podido abrir la cámara aquí. Reinténtalo o escribe el código del PC.";
}

export function MobileSendToPc({
  onBack,
  initialCode,
}: {
  onBack: () => void;
  initialCode: string | null;
}) {
  const [step, setStep] = useState<"codigo" | "foto" | "enviado">("codigo");
  const [code, setCode] = useState("");
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [startingCamera, setStartingCamera] = useState(false);
  const [cameraFailed, setCameraFailed] = useState(false);
  const [scanHint, setScanHint] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // Result signs the user has closed with their cross: green for paired /
  // photo sent, red for an expired code, yellow for the scan hint.
  const [dismissedPaired, setDismissedPaired] = useState(false);
  const [dismissedSent, setDismissedSent] = useState(false);
  const [dismissedExpired, setDismissedExpired] = useState(false);
  const [dismissedScanHint, setDismissedScanHint] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const scanStartedAtRef = useRef(0);
  const decodingRef = useRef(false);

  const countdownAnnouncement = useCountdownAnnouncement(
    secondsLeft,
    step === "foto" && expiresAt !== null,
  );
  // Moving between steps (código → foto → enviado) puts focus on the
  // step heading so keyboard/screen-reader users land at its start.
  const stepHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const firstStepRef = useRef(true);
  useEffect(() => {
    if (firstStepRef.current) {
      firstStepRef.current = false;
      return;
    }
    stepHeadingRef.current?.focus({ preventScroll: true });
  }, [step]);
  const codeIsValid = extractCode(code) !== null;
  const codeExpired = step === "foto" && expiresAt !== null && secondsLeft <= 0;

  const stopScanning = useCallback(() => {
    if (scanTimerRef.current !== null) clearInterval(scanTimerRef.current);
    scanTimerRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setScanning(false);
    setScanHint("");
  }, []);

  useEffect(() => stopScanning, [stopScanning]);
  useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    },
    [previewUrl],
  );

  // Countdown of the paired code, so the user can see on the phone how
  // long she has to take and send the photo (same as on the PC).
  // Whole seconds only, and no state change when the second has not
  // moved: this screen holds the camera/gallery pickers, and it must
  // not re-render under the user's finger (or under the opening camera)
  // twice a second.
  useEffect(() => {
    if (!expiresAt) return;
    const update = () => {
      const ms = Math.max(0, new Date(expiresAt).getTime() - Date.now());
      const wholeSecondsMs = Math.ceil(ms / 1000) * 1000;
      setSecondsLeft((previous) =>
        previous === wholeSecondsMs ? previous : wholeSecondsMs,
      );
    };
    update();
    const timer = setInterval(update, 500);
    return () => clearInterval(timer);
  }, [expiresAt]);

  const validateCode = useCallback(async (value: string) => {
    const normalized = extractCode(value);
    if (!normalized) {
      setError(
        "Ese código no tiene el formato del PC (cuatro letras o números, guion y otros cuatro). Revísalo e inténtalo otra vez.",
      );
      return;
    }
    setChecking(true);
    setError("");
    try {
      const result = await api.checkPhotoTransferCode({ code: normalized });
      if (!result.ok) {
        setError(result.error ?? "Ese código ya no vale. Genera otro en el PC.");
        return;
      }
      setCode(normalized);
      setExpiresAt(result.expiresAt);
      setDismissedPaired(false);
      setDismissedExpired(false);
      setStep("foto");
    } catch {
      setError("No he podido comprobar el código. Inténtalo otra vez.");
    } finally {
      setChecking(false);
    }
  }, []);

  // Código llegado en el enlace del QR: se comprueba solo, una vez.
  const initialCodeRef = useRef(initialCode);
  useEffect(() => {
    const value = initialCodeRef.current;
    initialCodeRef.current = null;
    if (value) {
      setCode(value);
      void validateCode(value);
    }
  }, [validateCode]);

  // Attaches the camera stream once the <video> is on screen and
  // reads frames until a QR with a pairing code appears. Attaching
  // from an effect (instead of a timed wait) is what keeps this from
  // racing the render on Android.
  useEffect(() => {
    if (!scanning) return;
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;
    video.srcObject = stream;
    let cancelled = false;
    void video.play().catch(() => undefined);
    scanStartedAtRef.current = Date.now();
    const tick = () => {
      void (async () => {
        if (cancelled || decodingRef.current) return;
        if (Date.now() - scanStartedAtRef.current > 20000) {
          setScanHint(
            "Todavía no leo el QR. Acerca el móvil a la pantalla, evita reflejos y que el código ocupe buena parte del cuadro; si sigue sin leerlo, cancela y escribe el código.",
          );
        }
        if (video.videoWidth === 0 || video.videoHeight === 0) return;
        decodingRef.current = true;
        try {
          const found = await decodeQrImage(
            video,
            video.videoWidth,
            video.videoHeight,
          );
          if (found && !cancelled) {
            stopScanning();
            setCode(found);
            void validateCode(found);
          }
        } finally {
          decodingRef.current = false;
        }
      })();
    };
    scanTimerRef.current = setInterval(tick, 300);
    tick();
    return () => {
      cancelled = true;
      if (scanTimerRef.current !== null) clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    };
  }, [scanning, stopScanning, validateCode]);

  async function startScanning() {
    if (startingCamera || scanning) return;
    setError("");
    setScanHint("");
    setDismissedScanHint(false);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraFailed(true);
      setError(
        "Aquí no puedo abrir la cámara para escanear. Escribe el código del PC.",
      );
      return;
    }
    setStartingCamera(true);
    // Rear camera at a good resolution first; plainer requests as
    // fallbacks, because some Android webviews reject the fancy one.
    const attempts: MediaStreamConstraints[] = [
      {
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      },
      { video: { facingMode: "environment" }, audio: false },
      { video: true, audio: false },
    ];
    let lastError: unknown = null;
    try {
      for (const constraints of attempts) {
        try {
          streamRef.current =
            await navigator.mediaDevices.getUserMedia(constraints);
          break;
        } catch (attemptError) {
          lastError = attemptError;
          const name =
            attemptError instanceof DOMException ? attemptError.name : "";
          // A permission refusal will not change with other settings.
          if (name === "NotAllowedError" || name === "SecurityError") break;
        }
      }
      if (!streamRef.current) throw lastError ?? new Error("Sin cámara");
      setCameraFailed(false);
      setScanning(true);
    } catch (cameraError) {
      streamRef.current = null;
      setCameraFailed(true);
      setError(cameraErrorMessage(cameraError));
    } finally {
      setStartingCamera(false);
    }
  }

  function pickPhoto(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("Ese archivo no es una foto. Elige una imagen del ticket.");
      return;
    }
    setError("");
    setPhoto(file);
    setPreviewUrl(URL.createObjectURL(file));
  }

  async function sendPhoto() {
    if (!photo) return;
    setSending(true);
    setError("");
    try {
      // Full working quality, exactly as photographing directly: the
      // same 3600 px cap as the normal flow (loadPhoto also bakes the
      // EXIF orientation into the pixels, so the re-encoded JPEG
      // arrives upright) and a high JPEG quality. The photo used to
      // travel reduced to 2400 px at quality 0.88, and that softer
      // copy made the PC's automatic crop land worse than on the
      // phone, so the user had to fix it by hand. Only if the result
      // would exceed the server's upload limit does it step down,
      // quality first and size last.
      const canvas = await loadPhoto(photo);
      let { base64 } = await canvasToJpeg(canvas, 0.93);
      if (base64.length > 8_600_000) {
        ({ base64 } = await canvasToJpeg(canvas, 0.86));
      }
      if (base64.length > 8_600_000) {
        const smaller = await loadPhoto(photo, 2600);
        ({ base64 } = await canvasToJpeg(smaller, 0.88));
      }
      const result = await api.uploadPhotoFromMobile({
        code,
        imageBase64: base64,
        mimeType: "image/jpeg",
      });
      if (!result.ok) {
        setError(
          result.error ??
            "No se ha podido enviar la foto. Genera otro código en el PC.",
        );
        return;
      }
      setDismissedSent(false);
      setStep("enviado");
    } catch {
      setError("No se ha podido enviar la foto. Inténtalo otra vez.");
    } finally {
      setSending(false);
    }
  }

  function restartWithAnotherCode() {
    setStep("codigo");
    setCode("");
    setExpiresAt(null);
    setPhoto(null);
    setPreviewUrl(null);
    setError("");
    setDismissedPaired(false);
    setDismissedExpired(false);
  }

  return (
    <section
      aria-labelledby="enviar-pc-titulo"
      className="mt-2 rounded-[28px] border border-[var(--border)] bg-[var(--surface-soft)] px-5 py-8"
    >
      <h1
        id="enviar-pc-titulo"
        ref={stepHeadingRef}
        data-view-heading
        tabIndex={-1}
        className="text-center text-3xl font-bold"
      >
        Enviar foto al PC
      </h1>

      {step === "codigo" && (
        <>
          <p className="mx-auto mt-2 max-w-md text-center text-base text-[var(--dim)]">
            En el PC, pulsa «Enviar foto al PC» para generar el código QR
            y escanéalo aquí. El código vale durante 10 minutos y solo
            sirve una vez.
          </p>
          {scanning ? (
            <div className="mx-auto mt-6 max-w-md">
              <video
                ref={videoRef}
                playsInline
                muted
                aria-label="Cámara para escanear el código QR del PC"
                aria-describedby="escaneo-estado"
                className="aspect-square w-full rounded-[24px] border border-[var(--border)] bg-black object-cover"
              />
              <p
                id="escaneo-estado"
                role="status"
                className="mt-3 text-center font-semibold"
              >
                Apunta al código QR de la pantalla del PC…
              </p>
              {scanHint && !dismissedScanHint && (
                <StatusBanner
                  tone="warning"
                  className="mt-3 text-left text-sm font-semibold"
                  onClose={() => setDismissedScanHint(true)}
                >
                  {scanHint}
                </StatusBanner>
              )}
              <button
                type="button"
                autoFocus
                className="mt-3 min-h-14 w-full rounded-full border-2 border-[var(--border)] bg-[var(--surface)] px-6 text-lg font-bold"
                onClick={stopScanning}
              >
                Cancelar escaneo
              </button>
            </div>
          ) : (
            <div className="mx-auto mt-6 flex max-w-md flex-col gap-3">
              <button
                type="button"
                aria-disabled={startingCamera || checking || undefined}
                aria-busy={startingCamera || undefined}
                className="min-h-14 rounded-full bg-[var(--accent)] px-6 text-lg font-bold text-[var(--on-accent)] aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                onClick={() => {
                  if (!startingCamera && !checking) {
                    void startScanning();
                  }
                }}
              >
                {startingCamera
                  ? "Abriendo la cámara…"
                  : cameraFailed
                    ? "Reintentar escaneo con la cámara"
                    : "Escanear el QR del PC"}
              </button>
              <div>
                <label htmlFor="codigo-pc" className="font-semibold">
                  O escribe el código del PC
                </label>
                <input
                  id="codigo-pc"
                  maxLength={LIMITS.codigo}
                  value={code}
                  onChange={(event) =>
                    setCode(formatTypedCode(event.target.value))
                  }
                  placeholder="Ej.: ABCD-EFGH"
                  autoCapitalize="characters"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  inputMode="text"
                  aria-invalid={error && step === "codigo" ? true : undefined}
                  aria-describedby={
                    error && step === "codigo"
                      ? "codigo-pc-ayuda codigo-pc-error"
                      : "codigo-pc-ayuda"
                  }
                  className="mt-1 box-border w-full max-w-full min-w-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 text-center font-mono text-xl tracking-widest placeholder:text-base placeholder:tracking-normal"
                />
                <p
                  id="codigo-pc-ayuda"
                  className="mt-1.5 text-sm text-[var(--dim)]"
                >
                  Es el código de ocho letras o números que se ve bajo el
                  QR en el PC, con un guion en medio.
                </p>
              </div>
              <button
                type="button"
                aria-disabled={checking || !codeIsValid || undefined}
                aria-busy={checking || undefined}
                aria-describedby={!codeIsValid ? "codigo-pc-ayuda" : undefined}
                className="min-h-14 rounded-full border-2 border-[var(--accent)] bg-[var(--surface)] px-6 text-lg font-bold text-[var(--accent-strong)] aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                onClick={() => {
                  if (!checking && codeIsValid) void validateCode(code);
                }}
              >
                {checking ? "Comprobando…" : "Usar este código"}
              </button>
            </div>
          )}
        </>
      )}

      {step === "foto" && (
        <>
          {!dismissedPaired && (
            <StatusBanner
              tone="success"
              className="mx-auto mt-2 max-w-md text-left font-semibold"
              onClose={() => setDismissedPaired(true)}
            >
              PC emparejado con el código{" "}
              <strong className="font-mono tracking-widest">{code}</strong>.
              Haz la foto del ticket y envíala; en el PC se recortará sola.
            </StatusBanner>
          )}
          {codeExpired ? (
            !dismissedExpired && (
              <StatusBanner
                tone="error"
                className="mx-auto mt-3 max-w-md text-left font-semibold"
                onClose={() => setDismissedExpired(true)}
              >
                El código ha caducado. Genera otro en el PC y úsalo aquí.
              </StatusBanner>
            )
          ) : (
            <>
              <p className="mx-auto mt-3 max-w-md text-center font-semibold">
                Te quedan {formatCountdown(secondsLeft)} para enviar la
                foto.
                {secondsLeft <= 60_000 &&
                  " Si caduca, genera otro código en el PC."}
              </p>
              <p role="status" className="sr-only">
                {countdownAnnouncement}
              </p>
            </>
          )}
          {previewUrl && (
            <img
              src={previewUrl}
              alt="Foto del ticket lista para enviar al PC"
              className="mx-auto mt-5 max-h-[55vh] w-auto max-w-full rounded-[24px] border border-[var(--border)] object-contain"
            />
          )}
          <div className="mx-auto mt-6 flex max-w-md flex-col gap-3">
            <PhotoPickButton
              ariaLabel={photo ? "Hacer otra foto" : "Fotografiar ticket"}
              captureCamera
              onFile={pickPhoto}
              className="bg-[var(--accent)] text-[var(--on-accent)]"
            >
              {photo ? "Hacer otra foto" : "Fotografiar ticket"}
            </PhotoPickButton>
            <PhotoPickButton
              ariaLabel="Elegir de la galería"
              onFile={pickPhoto}
              className="border-2 border-[var(--accent)] bg-[var(--surface)] text-[var(--accent-strong)]"
            >
              Elegir de la galería
            </PhotoPickButton>
            {photo && (
              <button
                type="button"
                aria-disabled={sending || codeExpired || undefined}
                aria-busy={sending || undefined}
                className="min-h-14 rounded-full bg-[var(--accent)] px-6 text-lg font-bold text-[var(--on-accent)] aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                onClick={() => {
                  if (!sending && !codeExpired) void sendPhoto();
                }}
              >
                {sending ? "Enviando…" : "Enviar al PC"}
              </button>
            )}
            <button
              type="button"
              className="min-h-12 rounded-full px-6 font-bold text-[var(--dim)]"
              onClick={restartWithAnotherCode}
            >
              Usar otro código
            </button>
          </div>
        </>
      )}

      {step === "enviado" && (
        <div className="mx-auto mt-4 max-w-md text-center">
          {!dismissedSent && (
            <StatusBanner
              tone="success"
              className="text-left text-lg font-semibold"
              onClose={() => setDismissedSent(true)}
            >
              Foto enviada. Sigue en tu PC: allí se recorta, se mejora y
              podrás guardar el ticket.
            </StatusBanner>
          )}
          <p className="mt-2 text-base text-[var(--dim)]">
            El código ya no sirve otra vez; para otro ticket, genera uno
            nuevo en el PC.
          </p>
        </div>
      )}

      {error && (
        <StatusBanner
          tone="error"
          id="codigo-pc-error"
          className="mx-auto mt-5 max-w-md text-left font-semibold"
          onClose={() => setError("")}
        >
          {error}
        </StatusBanner>
      )}

      <div className="mx-auto mt-6 max-w-md">
        <button
          type="button"
          className="min-h-12 w-full rounded-full border-2 border-[var(--border)] bg-[var(--surface)] px-6 font-bold"
          onClick={() => {
            stopScanning();
            onBack();
          }}
        >
          Volver
        </button>
      </div>
    </section>
  );
}
