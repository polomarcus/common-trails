// The trace network: every shared ride merged into one graph, published by the
// heatmap build next to the PMTiles (backend/app/services/trace_network.py).
// One immutable file read by HTTP ranges: index first, then the tiles needed.

/** Longest index accepted, so that a wrong file cannot ask for a huge download. */
const MAX_INDEX_BYTES = 4_000_000;
const MAGIC = 0x4354524e; // "CTRN"

export interface NetworkIndex {
  z: number;
  extent: number;
  /** Where the tiles start in the file. */
  dataStart: number;
  /** "x/y" → [offset from `dataStart`, length]. */
  tiles: Record<string, [number, number]>;
}

export interface NetworkTile {
  x: number;
  y: number;
  /** Position of each node in the tile, out of `extent`. */
  px: Uint16Array;
  py: Uint16Array;
  /** Popularity levels: route | offroad << 4, then running | axis << 4. */
  p1: Uint8Array;
  p2: Uint8Array;
  /** Links inside the tile, and their flags (see `SEEN_*`). */
  from: Uint32Array;
  to: Uint32Array;
  flags: Uint8Array;
  /** Links to a neighbouring tile. */
  cross: { from: number; dx: number; dy: number; to: number; flags: number }[];
}

export const SEEN_FORWARD = 1;
export const SEEN_BACKWARD = 2;

/** The index, or how many bytes are needed to read it. */
export function parseNetworkIndex(buffer: ArrayBuffer): NetworkIndex | { need: number } {
  const view = new DataView(buffer);
  if (buffer.byteLength < 8 || view.getUint32(0, false) !== MAGIC) throw new Error('not a trace network');
  const length = view.getUint32(4, true);
  if (length > MAX_INDEX_BYTES) throw new Error('trace network index too long');
  if (buffer.byteLength < 8 + length) return { need: 8 + length };
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length)));
  if (head.v !== 1) throw new Error(`unknown trace network version ${head.v}`);
  return { z: head.z, extent: head.extent, tiles: head.tiles, dataStart: 8 + length };
}

/** A decompressed tile. */
export function parseNetworkTile(raw: Uint8Array, x: number, y: number): NetworkTile {
  const buffer = raw.slice().buffer as ArrayBuffer; // aligned copy, for the 16-bit columns
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const nodes = view.getUint32(0, true);
  const links = view.getUint32(4, true);
  const crossLinks = view.getUint32(8, true);
  let at = 12;
  const px = new Uint16Array(buffer, at, nodes); at += 2 * nodes;
  const py = new Uint16Array(buffer, at, nodes); at += 2 * nodes;
  const p1 = new Uint8Array(buffer, at, nodes); at += nodes;
  const p2 = new Uint8Array(buffer, at, nodes); at += nodes;

  const varint = () => {
    let value = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = bytes[at++];
      value |= (byte & 127) << shift;
      shift += 7;
    } while (byte > 127);
    return value;
  };
  const from = new Uint32Array(links);
  const to = new Uint32Array(links);
  let previous = 0;
  for (let i = 0; i < links; i++) {
    previous += varint();
    from[i] = previous;
    to[i] = previous + varint();
  }
  const flags = bytes.slice(at, at + links); at += links;

  const cross: NetworkTile['cross'] = [];
  for (let i = 0; i < crossLinks; i++, at += 11) {
    cross.push({
      from: view.getUint32(at, true), dx: view.getInt8(at + 4), dy: view.getInt8(at + 5),
      to: view.getUint32(at + 6, true), flags: view.getUint8(at + 10),
    });
  }
  return { x, y, px, py, p1, p2, from, to, flags, cross };
}
