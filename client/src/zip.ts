// ZIP writer for «Descargar todos los tickets (ZIP)».
//
// Hand-rolled like the PDF generator (pdf.ts): the ticket PDFs are
// already-compressed JPEG scans, so entries are stored uncompressed
// (method 0) and the archive is just local headers + central
// directory + end record — no compression library needed. Filenames
// are written as UTF-8 (flag bit 11) so accented names survive, and
// a repeated name gets «-2», «-3»… before the extension instead of
// silently replacing the earlier ticket inside the archive.

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = (CRC_TABLE[(crc ^ (data[i] as number)) & 0xff] as number) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Two tickets can share a filename (saved twice with «Guardar
// igualmente»): inside one ZIP the second must not overwrite the
// first, so repeats are numbered «nombre-2.pdf», «nombre-3.pdf»…
export function uniqueZipNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((raw) => {
    const name = raw.trim() || "ticket.pdf";
    if (!used.has(name.toLowerCase())) {
      used.add(name.toLowerCase());
      return name;
    }
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    let n = 2;
    let candidate = `${stem}-${n}${ext}`;
    while (used.has(candidate.toLowerCase())) {
      n++;
      candidate = `${stem}-${n}${ext}`;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

function dosDateTime(date: Date): { time: number; day: number } {
  const year = Math.max(1980, date.getFullYear());
  const day =
    ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const time =
    (date.getHours() << 11) |
    (date.getMinutes() << 5) |
    Math.floor(date.getSeconds() / 2);
  return { time, day };
}

export function buildZip(entries: ZipEntry[], date = new Date()): Blob {
  const encoder = new TextEncoder();
  const names = uniqueZipNames(entries.map((entry) => entry.name));
  const { time, day } = dosDateTime(date);
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  entries.forEach((entry, index) => {
    const nameBytes = encoder.encode(names[index] as string);
    const crc = crc32(entry.data);
    const size = entry.data.length;

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); // local file header
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // UTF-8 filenames
    local.setUint16(8, 0, true); // stored, no compression
    local.setUint16(10, time, true);
    local.setUint16(12, day, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true); // compressed size
    local.setUint32(22, size, true); // uncompressed size
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true); // no extra field
    chunks.push(new Uint8Array(local.buffer), nameBytes, entry.data);

    const header = new DataView(new ArrayBuffer(46));
    header.setUint32(0, 0x02014b50, true); // central directory entry
    header.setUint16(4, 20, true); // version made by
    header.setUint16(6, 20, true); // version needed
    header.setUint16(8, 0x0800, true); // UTF-8 filenames
    header.setUint16(10, 0, true); // stored
    header.setUint16(12, time, true);
    header.setUint16(14, day, true);
    header.setUint32(16, crc, true);
    header.setUint32(20, size, true);
    header.setUint32(24, size, true);
    header.setUint16(28, nameBytes.length, true);
    // extra/comment/disk/attributes all zero (bytes 30–41)
    header.setUint32(42, offset, true); // local header offset
    central.push(new Uint8Array(header.buffer), nameBytes);

    offset += 30 + nameBytes.length + size;
  });

  const centralSize = central.reduce((sum, chunk) => sum + chunk.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); // end of central directory
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);

  return new Blob(
    [...chunks, ...central, new Uint8Array(end.buffer)] as BlobPart[],
    { type: "application/zip" },
  );
}
