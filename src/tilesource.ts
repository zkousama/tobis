// The map's file, read from the pieces it ships in (cut by vite.config.ts): a screen of map needs a few of
// them, not the whole file. The offline worker keeps the ones that were looked at.
import type { RangeResponse, Source } from "pmtiles";

/** The map can't have a piece for now. Told from a real fault by `notHere`, which survives the trip through
 *  the map's own worker (the class doesn't). */
export class NotHere extends Error {
  notHere = true;
}

/** Pieces held in memory: neighbouring tiles share them, and are asked for together. */
const KEEP = 24;

export class PieceSource implements Source {
  private key: string;
  private dir: string;
  private piece: number;
  private size: number;
  private held = new Map<number, Promise<ArrayBuffer>>();
  /** `key` names the map to the reader; `dir` is the pieces' folder, each `piece` bytes of a `size`-byte file. */
  constructor(key: string, dir: string, piece: number, size: number) {
    this.key = key;
    this.dir = dir;
    this.piece = piece;
    this.size = size;
  }
  getKey() {
    return this.key;
  }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const { piece } = this;
    const end = Math.min(offset + length, this.size);
    const first = Math.floor(offset / piece), last = Math.floor((end - 1) / piece);
    const parts = await Promise.all(Array.from({ length: last - first + 1 }, (_, i) => this.get(first + i)));
    if (parts.length === 1) return { data: parts[0].slice(offset - first * piece, end - first * piece) };
    const out = new Uint8Array(end - offset);
    parts.forEach((p, i) => {
      const at = (first + i) * piece;
      out.set(new Uint8Array(p, Math.max(0, offset - at), Math.min(p.byteLength, end - at) - Math.max(0, offset - at)), Math.max(0, at - offset));
    });
    return { data: out.buffer };
  }
  private get(i: number): Promise<ArrayBuffer> {
    const hit = this.held.get(i);
    this.held.delete(i);
    const p = hit ?? this.load(i);
    this.held.set(i, p); // the latest used is last
    if (this.held.size > KEEP) this.held.delete(this.held.keys().next().value!);
    // A piece that didn't come (no signal) is asked for again next time.
    if (!hit) p.catch(() => this.held.get(i) === p && this.held.delete(i));
    return p;
  }
  private async load(i: number): Promise<ArrayBuffer> {
    const res = await fetch(`${this.dir}/${i}.bin`).catch(() => {
      throw new NotHere(`basemap: piece ${i} isn't on this phone, and there's no signal`);
    });
    if (!res.ok) throw new Error(`basemap: HTTP ${res.status}`);
    const b = await res.arrayBuffer();
    // A host can answer a missing file with the page itself.
    if (b.byteLength !== Math.min(this.piece, this.size - i * this.piece)) throw new Error(`basemap: piece ${i} is ${b.byteLength} bytes`);
    return b;
  }
}
