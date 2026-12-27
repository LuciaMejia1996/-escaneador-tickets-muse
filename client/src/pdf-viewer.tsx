// Visor de PDF con PDF.js: funciona igual en todos los navegadores (en
// Android, por ejemplo, un <iframe> no enseña los PDF). Se carga solo al
// abrir el primer PDF. El PDF también se puede descargar desde el visor.
import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";

async function openPdf(src: string) {
  const [pdfjs, worker] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs.getDocument({ url: src });
}

export function PdfViewer({
  src,
  ariaLabel,
}: {
  src: string;
  ariaLabel: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [rendered, setRendered] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    let close = () => {};
    setPdf(null);
    setPageNumber(1);
    setError("");
    void (async () => {
      try {
        const task = await openPdf(src);
        close = () => void task.destroy();
        if (cancelled) return close();
        const document = await task.promise;
        if (!cancelled) setPdf(document);
      } catch {
        if (!cancelled) setError("No se ha podido abrir el PDF.");
      }
    })();
    return () => {
      cancelled = true;
      close();
    };
  }, [src]);

  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    let stop = () => {};
    setRendered(false);
    void (async () => {
      try {
        const page = await pdf.getPage(pageNumber);
        const canvas = canvasRef.current;
        if (cancelled || !canvas) return;
        // Al doble del ancho visible para poder ampliar con los dedos.
        const width = (canvas.parentElement?.clientWidth || 600) * 2;
        const viewport = page.getViewport({
          scale: width / page.getViewport({ scale: 1 }).width,
        });
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        const task = page.render({ canvas, viewport });
        stop = () => task.cancel();
        await task.promise;
        if (!cancelled) setRendered(true);
      } catch {
        if (!cancelled) setError("No se ha podido mostrar esta página.");
      }
    })();
    return () => {
      cancelled = true;
      stop();
    };
  }, [pdf, pageNumber]);

  if (error) {
    return (
      <p
        role="alert"
        className="rounded-2xl bg-[var(--error-bg)] p-4 font-semibold text-[var(--error)]"
      >
        {error}
      </p>
    );
  }
  const total = pdf?.numPages ?? 1;
  return (
    <div role="region" aria-label={ariaLabel}>
      {!rendered && (
        <p role="status" className="py-4 text-center text-[var(--dim)]">
          Cargando el PDF…
        </p>
      )}
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={`Página ${pageNumber} de ${total} del ticket`}
        className={`h-auto w-full rounded-xl bg-white ${rendered ? "" : "invisible"}`}
      />
      {total > 1 && (
        <nav
          aria-label="Navegación de páginas del PDF"
          className="mt-3 flex items-center justify-center gap-3"
        >
          <button
            type="button"
            className="rounded-full bg-[var(--surface-soft)] px-4 font-bold disabled:opacity-60"
            disabled={pageNumber <= 1}
            onClick={() => setPageNumber((n) => n - 1)}
          >
            Página anterior
          </button>
          <span>
            Página {pageNumber} de {total}
          </span>
          <button
            type="button"
            className="rounded-full bg-[var(--surface-soft)] px-4 font-bold disabled:opacity-60"
            disabled={pageNumber >= total}
            onClick={() => setPageNumber((n) => n + 1)}
          >
            Página siguiente
          </button>
        </nav>
      )}
    </div>
  );
}
