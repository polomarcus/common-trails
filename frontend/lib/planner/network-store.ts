import { buildGraph, type Graph } from '@/lib/planner/network-graph';
import { parseNetworkIndex, parseNetworkTile, type NetworkIndex, type NetworkTile } from '@/lib/planner/network-format';
import { fetchWithin } from '@/lib/planner/shared-queue';
import type { LngLat, PlannerSport } from '@/lib/planner/types';

/** Bytes `start` to `start + length` of the network file. */
export type RangeReader = (start: number, length: number) => Promise<ArrayBuffer>;

/** First read: enough for the index of a few thousand tiles. */
const HEAD_BYTES = 65_536;
/** Straight-line distance over which one search would weigh too much on a phone. */
export const MAX_LEG_KM = 100;
/** Tiles kept in memory (about 10 MB at worst). */
const MAX_TILES = 160;
/** A read that never answers must not hold the drawing. Long: a whole region comes at once on a slow network. */
const READ_TIMEOUT_MS = 30_000;

export class TooFarError extends Error {}

/** HTTP reader. A server that ignores `Range` sends the whole file: still right. */
export function httpRangeReader(url: string): RangeReader {
  return (start, length) => fetchWithin(
    READ_TIMEOUT_MS, url, { headers: { Range: `bytes=${start}-${start + length - 1}` } },
    async (response) => {
      if (response.status !== 206 && response.status !== 200) throw new Error(`trace network: HTTP ${response.status}`);
      const body = await response.arrayBuffer();
      return response.status === 206 ? body : body.slice(start, start + length);
    });
}

async function gunzip(data: ArrayBuffer): Promise<Uint8Array> {
  const stream = new Response(data).body!.pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Loads the tiles around a trip and keeps the last graph: edits reuse it. */
export class NetworkStore {
  private index: Promise<NetworkIndex> | null = null;
  private tiles = new Map<string, Promise<NetworkTile>>();
  private last: { keys: Set<string>; sport: PlannerSport; graph: Graph } | null = null;

  constructor(private readonly read: RangeReader) {}

  private loadIndex(): Promise<NetworkIndex> {
    this.index ??= (async () => {
      const head = await this.read(0, HEAD_BYTES);
      const parsed = parseNetworkIndex(head);
      if (!('need' in parsed)) return parsed;
      const whole = parseNetworkIndex(await this.read(0, parsed.need));
      if ('need' in whole) throw new Error('trace network: index cut short');
      return whole;
    })().catch((error) => { this.index = null; throw error; });
    return this.index;
  }

  private loadTile(index: NetworkIndex, key: string): Promise<NetworkTile> {
    let tile = this.tiles.get(key);
    if (tile) {
      this.tiles.delete(key); // back in last position: the oldest goes first
    } else {
      const [offset, length] = index.tiles[key];
      const [x, y] = key.split('/').map(Number);
      tile = this.read(index.dataStart + offset, length).then(gunzip).then((raw) => parseNetworkTile(raw, x, y));
      tile.catch(() => this.tiles.delete(key));
    }
    this.tiles.set(key, tile);
    for (const old of this.tiles.keys()) {
      if (this.tiles.size <= MAX_TILES) break;
      this.tiles.delete(old);
    }
    return tile;
  }

  /** The graph around all the points: every tile a sensible detour could use. */
  async graphFor(points: LngLat[], sport: PlannerSport): Promise<Graph> {
    const index = await this.loadIndex();
    const keys = tilesAround(index, points);
    if (this.last && this.last.sport === sport && keys.every((key) => this.last!.keys.has(key))) return this.last.graph;
    const tiles = await Promise.all(keys.map((key) => this.loadTile(index, key)));
    const graph = buildGraph(tiles, index.z, index.extent, sport);
    this.last = { keys: new Set(keys), sport, graph };
    return graph;
  }
}

/** Tiles inside the ellipse where a detour of 40 % still fits (plus 4 km). */
export function tilesAround(index: Pick<NetworkIndex, 'z' | 'tiles'>, points: LngLat[]): string[] {
  const world = 2 ** index.z;
  const lat = points.reduce((sum, p) => sum + p[1], 0) / points.length;
  const tileKm = (360 / world) * 111.195 * Math.cos((lat * Math.PI) / 180);
  const at = points.map(([lon, la]) => [
    ((lon + 180) / 360) * world,
    ((1 - Math.asinh(Math.tan((la * Math.PI) / 180)) / Math.PI) / 2) * world,
  ]);
  const keys = new Set<string>();
  const pairs = at.length > 1 ? at.slice(1).map((p, i) => [at[i], p]) : [[at[0], at[0]]];
  for (const [a, b] of pairs) {
    const crow = Math.hypot(a[0] - b[0], a[1] - b[1]) * tileKm;
    if (crow > MAX_LEG_KM) throw new TooFarError();
    const reach = 1.4 * crow + 4;
    const half = reach / tileKm / 2 + 1;
    const midX = (a[0] + b[0]) / 2;
    const midY = (a[1] + b[1]) / 2;
    const away = (p: number[], x: number, y: number) => tileKm * Math.hypot(
      Math.max(x - p[0], 0, p[0] - x - 1), Math.max(y - p[1], 0, p[1] - y - 1));
    for (let x = Math.floor(midX - half); x <= midX + half; x++) {
      for (let y = Math.floor(midY - half); y <= midY + half; y++) {
        const key = `${x}/${y}`;
        if (key in index.tiles && away(a, x, y) + away(b, x, y) < reach) keys.add(key);
      }
    }
  }
  return [...keys].sort();
}
