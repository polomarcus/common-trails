/**
 * Minimal ZIP writer that never holds the archive in memory.
 *
 * A Strava export is ~400 MB once unzipped. The result here is a `Blob` made of
 * the small headers we write plus the files themselves (left on disk by the
 * browser when stored as-is, or their compressed copy), and the files are read
 * ONE at a time.
 *
 * Plain ZIP only: under 4 GB and 65,535 entries, far above what the server
 * accepts (2 GB, 20,000 files). Same input → same bytes, so an interrupted
 * upload of the same folder can resume.
 */

export interface ZipEntry {
  /** Path inside the archive, `/`-separated. */
  path: string;
  file: Blob;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Already compressed: deflating again only costs time. */
const COMPRESSED_RE = /\.(gz|zip)$/i;

/** The deflated copy of `file`, or null when the browser cannot (the entry is
 *  then stored as-is, which every unzipper reads too). */
async function deflate(file: Blob): Promise<Blob | null> {
  try {
    return await new Response(
      file.stream().pipeThrough(new CompressionStream('deflate-raw')),
    ).blob();
  } catch {
    return null;
  }
}

const UTF8_NAMES = 0x0800;
const FIXED_DATE = 0x0021; // 1980-01-01, the DOS epoch

interface Written {
  name: Uint8Array;
  method: number;
  crc: number;
  packed: number;
  size: number;
  offset: number;
}

/** The fields shared by the local and the central header of an entry. */
function putCommon(view: DataView, at: number, e: Written): void {
  view.setUint16(at, 20, true); // version needed
  view.setUint16(at + 2, UTF8_NAMES, true);
  view.setUint16(at + 4, e.method, true);
  view.setUint16(at + 6, 0, true); // time
  view.setUint16(at + 8, FIXED_DATE, true);
  view.setUint32(at + 10, e.crc, true);
  view.setUint32(at + 14, e.packed, true);
  view.setUint32(at + 18, e.size, true);
  view.setUint16(at + 22, e.name.length, true);
}

function localHeader(e: Written): ArrayBuffer {
  const buf = new ArrayBuffer(30 + e.name.length);
  const view = new DataView(buf);
  view.setUint32(0, 0x04034b50, true);
  putCommon(view, 4, e);
  new Uint8Array(buf).set(e.name, 30);
  return buf;
}

function centralHeader(e: Written): ArrayBuffer {
  const buf = new ArrayBuffer(46 + e.name.length);
  const view = new DataView(buf);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, 20, true); // version made by
  putCommon(view, 6, e);
  view.setUint32(42, e.offset, true);
  new Uint8Array(buf).set(e.name, 46);
  return buf;
}

export interface ZipResult {
  blob: Blob;
  /** Files the browser could not read (moved, or still in the cloud). */
  unreadable: string[];
}

export async function buildZip(
  entries: readonly ZipEntry[], onProgress?: (done: number, total: number) => void,
): Promise<ZipResult> {
  const parts: BlobPart[] = [];
  const written: Written[] = [];
  const unreadable: string[] = [];
  let offset = 0;
  for (let i = 0; i < entries.length; i++) {
    const { path, file } = entries[i];
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      unreadable.push(path);
      onProgress?.(i + 1, entries.length);
      continue;
    }
    const packed = COMPRESSED_RE.test(path) ? null : await deflate(file);
    const entry: Written = {
      name: new TextEncoder().encode(path),
      method: packed ? 8 : 0,
      crc: crc32(bytes),
      packed: packed ? packed.size : bytes.length,
      size: bytes.length,
      offset,
    };
    const header = localHeader(entry);
    parts.push(header, packed ?? file);
    offset += header.byteLength + entry.packed;
    written.push(entry);
    onProgress?.(i + 1, entries.length);
  }
  let centralSize = 0;
  for (const entry of written) {
    const header = centralHeader(entry);
    parts.push(header);
    centralSize += header.byteLength;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, written.length, true);
  end.setUint16(10, written.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  parts.push(end.buffer as ArrayBuffer);
  return { blob: new Blob(parts, { type: 'application/zip' }), unreadable };
}
