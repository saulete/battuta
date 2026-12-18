/**
 * The parts of an Office document, an epub or any ZIP-based package, read from its bytes in memory
 * (spec 6). The page gets the bytes from `fs/raw`, as «Descargar» does; the server can
 * hand the same bytes to these readers for the search index. Inflating uses the platform's
 * `DecompressionStream` (browsers and Node), so there is no dependency.
 *
 * Untrusted files: the sizes the archive declares are never trusted. Each part stops at its cap
 * while it is inflated (a zip bomb stops there), the whole document has a budget, and entries and
 * the directory have caps too. Nothing is written anywhere: names are only names.
 */
export class PackageError extends Error {}

export interface Limits {
  /** Entries listed at most (the same as the ZIP view of Ficheros). */
  maxEntries: number;
  /** Bytes of the central directory read at most. */
  maxDirectory: number;
  /** Bytes one part may inflate to. */
  maxPart: number;
  /** Bytes all parts read for one document may inflate to, together. */
  maxTotal: number;
}
export const LIMITS: Limits = { maxEntries: 10_000, maxDirectory: 8 * 1024 * 1024, maxPart: 32 * 1024 * 1024, maxTotal: 256 * 1024 * 1024 };

/** What a reader needs from a package: its parts by name, as text or bytes. */
export interface Package {
  /** Part names as written (folders left out). */
  names(): string[];
  /**
   * Every entry of the central directory as written, folders and repeated names included, with its
   * Unix mode (0 when the archive was not made on Unix) and the size it declares.
   */
  entries(): { name: string; mode: number; size: number }[];
  has(name: string): boolean;
  /**
   * The same package with a budget of its own, for one reading pass (a sheet, a chapter): moving
   * through a big document does not spend the budget of the pictures already shown.
   */
  fresh(): Package;
  /** The part's bytes, or null when there is none. `partial`: past `max`, the first `max` bytes and `cut`. */
  bytes(name: string, opts?: { max?: number; partial?: boolean }): Promise<{ data: Uint8Array; cut: boolean } | null>;
  /** The part as UTF-8 text (a BOM dropped), or null. */
  text(name: string, opts?: { max?: number; partial?: boolean }): Promise<{ text: string; cut: boolean } | null>;
}

interface Entry { name: string; method: number; flags: number; crc: number; packed: number; size: number; offset: number; mode: number }

const u16 = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8);
const u32 = (b: Uint8Array, i: number) => (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0;
const u64 = (b: Uint8Array, i: number) => u32(b, i) + u32(b, i + 4) * 2 ** 32;

let crcTable: Uint32Array | null = null;
function crc32(b: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const decoder = new TextDecoder('utf-8');
const latin1 = new TextDecoder('latin1');

/** The central directory, read from the end of the bytes (ZIP64 too). */
function directory(b: Uint8Array, limits: Limits): Entry[] {
  const min = Math.max(0, b.length - 22 - 0xffff);
  let at = -1;
  for (let i = b.length - 22; i >= min; i--) if (u32(b, i) === 0x06054b50) { at = i; break; }
  if (at < 0) throw new PackageError('corrupt');
  if (u16(b, at + 4) !== 0 || u16(b, at + 6) !== 0) throw new PackageError('unsupported');
  let count = u16(b, at + 10);
  let length = u32(b, at + 12);
  let offset = u32(b, at + 16);
  if (count === 0xffff || length === 0xffffffff || offset === 0xffffffff) {
    const loc = at - 20;
    if (loc < 0 || u32(b, loc) !== 0x07064b50) throw new PackageError('corrupt');
    const rec = u64(b, loc + 8);
    if (rec + 56 > b.length || u32(b, rec) !== 0x06064b50) throw new PackageError('corrupt');
    count = u64(b, rec + 32); length = u64(b, rec + 40); offset = u64(b, rec + 48);
  }
  if (offset + length > b.length) throw new PackageError('corrupt');
  if (length > limits.maxDirectory) throw new PackageError('too-big');
  if (count > limits.maxEntries) throw new PackageError('too-many');
  const out: Entry[] = [];
  let p = offset;
  const end = offset + length;
  while (p + 46 <= end && u32(b, p) === 0x02014b50) {
    if (out.length >= limits.maxEntries) throw new PackageError('too-many');
    const flags = u16(b, p + 8);
    const nlen = u16(b, p + 28); const xlen = u16(b, p + 30); const clen = u16(b, p + 32);
    if (p + 46 + nlen + xlen + clen > end) throw new PackageError('corrupt');
    let size = u32(b, p + 24); let packed = u32(b, p + 20); let local = u32(b, p + 42);
    for (let x = p + 46 + nlen; x + 4 <= p + 46 + nlen + xlen;) {
      const id = u16(b, x); const len = u16(b, x + 2);
      if (id === 1) {
        let q = x + 4;
        const next = () => { const v = q + 8 <= x + 4 + len ? u64(b, q) : -1; q += 8; return v; };
        if (size === 0xffffffff) size = next();
        if (packed === 0xffffffff) packed = next();
        if (local === 0xffffffff) local = next();
        if (size < 0 || packed < 0 || local < 0) throw new PackageError('corrupt');
      }
      x += 4 + len;
    }
    const raw = b.subarray(p + 46, p + 46 + nlen);
    let name: string;
    try { name = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { name = latin1.decode(raw); }
    // The Unix mode, where the archive was made on Unix (the upper byte of «version made by» is 3).
    const mode = u16(b, p + 4) >> 8 === 3 ? u32(b, p + 38) >>> 16 : 0;
    out.push({ name: name.replace(/\\/g, '/'), method: u16(b, p + 10), flags, crc: u32(b, p + 16), packed, size, offset: local, mode });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

/** Inflates `packed` (raw deflate), stopping at `max`: `cut` says it went on. */
async function inflate(packed: Uint8Array, max: number): Promise<{ data: Uint8Array; cut: boolean }> {
  const stream = new Blob([packed as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let cut = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.length > max) { chunks.push(value.subarray(0, max - total)); total = max; cut = true; break; }
      chunks.push(value);
      total += value.length;
    }
  } catch { throw new PackageError('corrupt'); } finally {
    if (cut) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const data = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { data.set(c, o); o += c.length; }
  return { data, cut };
}

/** Opens a package from its bytes. Part names are matched without case (as OOXML says). */
export function openPackage(bytes: Uint8Array, limits: Limits = LIMITS): Package {
  const all = directory(bytes, limits);
  const entries = all.filter((e) => !e.name.endsWith('/'));
  const byName = new Map<string, Entry>();
  for (const e of entries) { const k = e.name.toLowerCase(); if (!byName.has(k)) byName.set(k, e); }
  return reader(bytes, entries, byName, limits, all);
}

function reader(bytes: Uint8Array, entries: Entry[], byName: Map<string, Entry>, limits: Limits, all: Entry[]): Package {
  let spent = 0;
  const get = (name: string) => byName.get(name.replace(/^\/+/, '').toLowerCase());
  const pkg: Package = {
    names: () => entries.map((e) => e.name),
    entries: () => all.map((e) => ({ name: e.name, mode: e.mode, size: e.size })),
    has: (name) => !!get(name),
    fresh: () => reader(bytes, entries, byName, limits, all),
    async bytes(name, opts = {}) {
      const e = get(name);
      if (!e) return null;
      if (e.flags & 1) throw new PackageError('encrypted');
      if (e.method !== 0 && e.method !== 8) throw new PackageError('unsupported');
      const max = Math.min(opts.max ?? limits.maxPart, limits.maxPart);
      if (e.size > max && !opts.partial) throw new PackageError('too-big');
      // Never more than the archive says (inflating past it is a lie: a bomb), nor than the cap.
      const room = Math.min(max, e.size);
      if (room > limits.maxTotal - spent) throw new PackageError('too-big');
      if (e.offset + 30 > bytes.length || u32(bytes, e.offset) !== 0x04034b50) throw new PackageError('corrupt');
      const start = e.offset + 30 + u16(bytes, e.offset + 26) + u16(bytes, e.offset + 28);
      if (start + e.packed > bytes.length) throw new PackageError('corrupt');
      const packed = bytes.subarray(start, start + e.packed);
      // Taken from the budget before inflating, so reads at the same time cannot all pass it.
      spent += room;
      let got: { data: Uint8Array; cut: boolean };
      try {
        got = e.method === 0 ? { data: packed.subarray(0, room), cut: packed.length > room } : await inflate(packed, room);
      } catch (err) { spent -= room; throw err; }
      spent -= room - got.data.length;
      if (got.cut) {
        if (!opts.partial || room < max) throw new PackageError('too-big');
        return got;
      }
      // Whole: it has to be what the archive says it is.
      if (got.data.length !== e.size || crc32(got.data) !== e.crc) throw new PackageError('corrupt');
      return got;
    },
    async text(name, opts) {
      const got = await pkg.bytes(name, opts);
      if (!got) return null;
      let text = decoder.decode(got.data);
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      return { text, cut: got.cut };
    },
  };
  return pkg;
}

/** A path inside the package from a link written in `base` (relative, absolute, %-escaped). */
export function joinPath(base: string, target: string): string {
  let t = target;
  try { t = decodeURIComponent(target); } catch { /* as written */ }
  t = t.replace(/[#?].*$/, '');
  const parts = t.startsWith('/') ? [] : base.split('/').slice(0, -1);
  for (const seg of t.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}
