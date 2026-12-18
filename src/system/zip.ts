import { open } from 'node:fs/promises';
import { promisify } from 'node:util';
import { crc32, inflateRaw as inflateRawCb, type InputType, type ZlibOptions } from 'node:zlib';

const inflateRaw = promisify<InputType, ZlibOptions, Buffer>(inflateRawCb);

/**
 * ZIP archives in the Files panel (spec 6): the list of what they hold, read from the central
 * directory at the end of the file, and one entry at a time, inflated in memory with a cap. Nothing
 * is ever written to disk, so names with `../` or absolute paths are only names.
 */
export interface ZipEntry {
  /** Its place in the archive's directory: what identifies it (two entries may share a name). */
  index: number;
  /** For display only: control, bidi and format characters removed. */
  name: string;
  dir: boolean;
  size: number;
  packed: number;
  /** Local time the archive says, as written (ZIP has no time zone): `YYYY-MM-DDTHH:MM:SS`. */
  mtime: string | null;
  encrypted: boolean;
  /** Only «stored» (0) and «deflate» (8) can be opened. */
  supported: boolean;
}

export class ZipError extends Error {}

interface Raw extends ZipEntry { method: number; crc: number; offset: number }

/** At most this many entries are listed; the rest are counted. */
export const MAX_ENTRIES = 10_000;
/** At most this much of the directory is read (10 000 entries take far less). */
const MAX_CD = 8 * 1024 * 1024;
const EOCD = 0x06054b50;
const EOCD64 = 0x06064b50;
const LOC64 = 0x07064b50;
const CEN = 0x02014b50;
const LOC = 0x04034b50;

// Code page 437, the old DOS names of archives made without the UTF-8 flag (bytes 0x80 to 0xFF).
const CP437_HIGH = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
const utf8 = new TextDecoder('utf-8', { fatal: true });

function nameOf(b: Buffer, utf8Flag: boolean): string {
  if (utf8Flag) return b.toString('utf8');
  // Many tools write UTF-8 without the flag (macOS among them); real CP437 is rarely valid UTF-8.
  try { return utf8.decode(b); } catch { /* CP437 */ }
  let s = '';
  for (const c of b) s += c < 0x80 ? String.fromCharCode(c) : CP437_HIGH[c - 0x80];
  return s;
}

/** A name fit to show: no control, bidi or format characters (they could disguise it), not endless. */
const shown = (name: string) => name.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').slice(0, 1000);

function dosTime(time: number, date: number): string | null {
  if (!date) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  const y = 1980 + (date >> 9); const m = (date >> 5) & 15; const d = date & 31;
  if (m < 1 || m > 12 || d < 1) return null;
  return `${y}-${p(m)}-${p(d)}T${p(time >> 11)}:${p((time >> 5) & 63)}:${p((time & 31) * 2)}`;
}

/** Where an archive's bytes come from: a file open (a FileHandle) or bytes already in memory. */
interface Source { read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number }> }
const inMemory = (b: Buffer): Source => ({ read: async (buf, off, len, pos) => ({ bytesRead: pos >= b.length ? 0 : b.copy(buf, off, pos, Math.min(pos + len, b.length)) }) });

async function readAt(fh: Source, pos: number, len: number): Promise<Buffer> {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, pos);
  if (bytesRead !== len) throw new ZipError('corrupt');
  return buf;
}

/** Where the central directory is and how many entries it says it has (ZIP64 too). */
async function directory(fh: Source, size: number): Promise<{ offset: number; length: number; count: number }> {
  const tailLen = Math.min(size, 22 + 0xffff);
  if (tailLen < 22) throw new ZipError('corrupt');
  const tail = await readAt(fh, size - tailLen, tailLen);
  let at = -1;
  for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === EOCD) { at = i; break; }
  if (at < 0) throw new ZipError('corrupt');
  if (tail.readUInt16LE(at + 4) !== 0 || tail.readUInt16LE(at + 6) !== 0) throw new ZipError('unsupported'); // split archives
  let count = tail.readUInt16LE(at + 10);
  let length = tail.readUInt32LE(at + 12);
  let offset = tail.readUInt32LE(at + 16);
  if (count === 0xffff || length === 0xffffffff || offset === 0xffffffff) {
    const locAt = size - tailLen + at - 20;
    if (locAt < 0) throw new ZipError('corrupt');
    const loc = await readAt(fh, locAt, 20);
    if (loc.readUInt32LE(0) !== LOC64) throw new ZipError('corrupt');
    const recAt = Number(loc.readBigUInt64LE(8));
    if (recAt + 56 > size) throw new ZipError('corrupt');
    const rec = await readAt(fh, recAt, 56);
    if (rec.readUInt32LE(0) !== EOCD64) throw new ZipError('corrupt');
    count = Number(rec.readBigUInt64LE(32));
    length = Number(rec.readBigUInt64LE(40));
    offset = Number(rec.readBigUInt64LE(48));
  }
  if (offset + length > size) throw new ZipError('corrupt');
  return { offset, length, count };
}

/**
 * The first `limit` entries of the directory. A directory bigger than `MAX_CD` is read only up to
 * there: what fits is listed and `total` is what the archive says.
 */
async function entriesOf(fh: Source, size: number, limit: number): Promise<{ entries: Raw[]; total: number }> {
  const d = await directory(fh, size);
  const cut = d.length > MAX_CD;
  const cd = await readAt(fh, d.offset, Math.min(d.length, MAX_CD));
  const entries: Raw[] = [];
  let p = 0;
  let total = 0;
  while (p + 46 <= cd.length && cd.readUInt32LE(p) === CEN && entries.length < limit) {
    const flags = cd.readUInt16LE(p + 8);
    const method = cd.readUInt16LE(p + 10);
    const nlen = cd.readUInt16LE(p + 28);
    const xlen = cd.readUInt16LE(p + 30);
    const clen = cd.readUInt16LE(p + 32);
    const end = p + 46 + nlen + xlen + clen;
    if (end > cd.length) { if (cut) break; throw new ZipError('corrupt'); }
    total++;
    {
      let usize = cd.readUInt32LE(p + 24);
      let csize = cd.readUInt32LE(p + 20);
      let offset = cd.readUInt32LE(p + 42);
      // ZIP64 extra field: the 64-bit values, in this order, of the fields that are all ones.
      for (let x = p + 46 + nlen; x + 4 <= p + 46 + nlen + xlen;) {
        const id = cd.readUInt16LE(x); const len = cd.readUInt16LE(x + 2);
        if (id === 0x0001) {
          let q = x + 4;
          const next = () => { const v = q + 8 <= x + 4 + len ? Number(cd.readBigUInt64LE(q)) : -1; q += 8; return v; };
          if (usize === 0xffffffff) usize = next();
          if (csize === 0xffffffff) csize = next();
          if (offset === 0xffffffff) offset = next();
          if (usize < 0 || csize < 0 || offset < 0) throw new ZipError('corrupt');
        }
        x += 4 + len;
      }
      const name = shown(nameOf(cd.subarray(p + 46, p + 46 + nlen), (flags & 0x800) !== 0).replace(/\\/g, '/'));
      entries.push({
        index: total - 1, name, dir: name.endsWith('/'), size: usize, packed: csize, mtime: dosTime(cd.readUInt16LE(p + 12), cd.readUInt16LE(p + 14)),
        encrypted: (flags & 1) !== 0, supported: !(flags & 1) && (method === 0 || method === 8),
        method, crc: cd.readUInt32LE(p + 16), offset,
      });
    }
    p = end;
  }
  // A directory read to its end is counted as it is; otherwise the archive's own count.
  const whole = !cut && entries.length < limit;
  return { entries, total: whole ? total : Math.max(total, d.count) };
}

/** The entries of an archive (at most `MAX_ENTRIES`; `total` counts them all). */
export async function listZip(abs: string): Promise<{ entries: ZipEntry[]; total: number }> {
  const fh = await open(abs, 'r');
  try { return await listFrom(fh, (await fh.stat()).size); } finally { await fh.close(); }
}

/** The same, of an archive already in memory (one inside another). */
export const listZipBytes = (bytes: Buffer): Promise<{ entries: ZipEntry[]; total: number }> => listFrom(inMemory(bytes), bytes.length);

async function listFrom(src: Source, size: number): Promise<{ entries: ZipEntry[]; total: number }> {
  const { entries, total } = await entriesOf(src, size, MAX_ENTRIES);
  return { entries: entries.map(({ method: _m, crc: _c, offset: _o, ...e }) => e), total };
}

/**
 * The bytes of one entry, at most `max` once inflated (the size the archive declares is not
 * trusted: a bomb stops at `max`), checked against its CRC.
 */
export async function readZipEntry(abs: string, index: number, max: number): Promise<{ name: string; data: Buffer }> {
  if (!Number.isSafeInteger(index) || index < 0) throw new ZipError('not-found');
  const fh = await open(abs, 'r');
  try { return await entryFrom(fh, (await fh.stat()).size, index, max); } finally { await fh.close(); }
}

/** The same, of an archive already in memory. */
export async function readZipBytes(bytes: Buffer, index: number, max: number): Promise<{ name: string; data: Buffer }> {
  if (!Number.isSafeInteger(index) || index < 0) throw new ZipError('not-found');
  return entryFrom(inMemory(bytes), bytes.length, index, max);
}

async function entryFrom(fh: Source, size: number, index: number, max: number): Promise<{ name: string; data: Buffer }> {
  const e = (await entriesOf(fh, size, index + 1)).entries[index];
  if (!e || e.dir) throw new ZipError('not-found');
  if (e.encrypted) throw new ZipError('encrypted');
  if (!e.supported) throw new ZipError('unsupported');
  if (e.size > max) throw new ZipError('too-big');
  // Deflate never grows data by more than a few bytes per block: a bigger packed size is a lie.
  if (e.packed > max + (max >> 6) + 1024) throw new ZipError('too-big');
  if (e.offset + 30 > size) throw new ZipError('corrupt');
  const loc = await readAt(fh, e.offset, 30);
  if (loc.readUInt32LE(0) !== LOC) throw new ZipError('corrupt');
  const start = e.offset + 30 + loc.readUInt16LE(26) + loc.readUInt16LE(28);
  if (start + e.packed > size) throw new ZipError('corrupt');
  const packed = await readAt(fh, start, e.packed);
  let data: Buffer;
  if (e.method === 0) data = packed;
  else {
    try { data = await inflateRaw(packed, { maxOutputLength: max }); } catch (err) {
      throw new ZipError((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError ? 'too-big' : 'corrupt');
    }
  }
  if (data.length !== e.size || crc32(data) !== e.crc) throw new ZipError('corrupt');
  return { name: e.name, data };
}
