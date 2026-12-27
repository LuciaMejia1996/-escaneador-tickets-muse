// Minimal single-page PDF writer: embeds one JPEG on an A4 page.
// Deterministic and dependency-free; the JPEG bytes go in untouched
// (DCTDecode), so quality is exactly the canvas export quality.

const A4_SHORT = 595.28;
const A4_LONG = 841.89;
const MARGIN = 36;

function escapePdfText(text: string): string {
  return text.replace(/[\\()]/g, (c) => `\\${c}`).replace(/[^\x20-\x7e]/g, "?");
}

export function buildPdfFromJpeg(
  jpeg: Uint8Array,
  imageWidth: number,
  imageHeight: number,
  title: string,
): Uint8Array {
  const landscape = imageWidth > imageHeight;
  const pageW = landscape ? A4_LONG : A4_SHORT;
  const pageH = landscape ? A4_SHORT : A4_LONG;
  const availW = pageW - MARGIN * 2;
  const availH = pageH - MARGIN * 2;
  const scale = Math.min(availW / imageWidth, availH / imageHeight);
  const drawW = imageWidth * scale;
  const drawH = imageHeight * scale;
  const x = (pageW - drawW) / 2;
  const y = (pageH - drawH) / 2;
  const content = `q\n${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm\n/Im1 Do\nQ\n`;

  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let length = 0;
  const push = (data: Uint8Array | string) => {
    const bytes = typeof data === "string" ? encoder.encode(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };

  push("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n");
  const offsets: number[] = [];
  const object = (num: number, body: () => void) => {
    offsets[num] = length;
    push(`${num} 0 obj\n`);
    body();
    push("\nendobj\n");
  };

  object(1, () => push("<< /Type /Catalog /Pages 2 0 R >>"));
  object(2, () => push("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"));
  object(3, () =>
    push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}] ` +
        `/Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>`,
    ),
  );
  object(4, () => {
    push(
      `<< /Type /XObject /Subtype /Image /Width ${imageWidth} /Height ${imageHeight} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
    );
    push(jpeg);
    push("\nendstream");
  });
  object(5, () => {
    push(`<< /Length ${encoder.encode(content).length} >>\nstream\n`);
    push(content);
    push("endstream");
  });
  object(6, () =>
    push(
      `<< /Title (${escapePdfText(title)}) /Producer (Escaneador de tickets) >>`,
    ),
  );

  const xrefStart = length;
  const count = 7;
  let xref = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let i = 1; i < count; i++) {
    xref += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  xref +=
    `trailer\n<< /Size ${count} /Root 1 0 R /Info 6 0 R >>\n` +
    `startxref\n${xrefStart}\n%%EOF\n`;
  push(xref);

  const out = new Uint8Array(length);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}
