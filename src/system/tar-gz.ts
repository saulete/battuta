import { createReadStream } from 'node:fs';
import { createGunzip } from 'node:zlib';

/**
 * A downloaded tar.gz read as it streams: each entry's ustar header checked (its checksum, its
 * numbers in octal) and handed to the caller, its data after it, then only the zero blocks that end an
 * archive. What is inflated is capped. The caller decides what each entry may be: this only reads.
 * Errors are `archive: …` (a damaged or refused archive) unless the disk's own (gone, a folder, EIO),
 * which stay as they are; the caller's own errors pass through.
 */
export interface TarHeader {
  /** The entry's path as written: the ustar prefix and the name, joined by «/» when there is a prefix. */
  name: string;
  /** Its type flag: `0` a file (a NUL flag is read as `0`), `1` a hard link, `2` a link, `5` a folder… */
  type: string;
  size: number;
  mode: number;
  /** A link's target, as written. */
  linkname: string;
}

export interface TarVisitor {
  /** A new entry, before its data. Throw to refuse the archive. */
  entry(h: TarHeader): void | Promise<void>;
  /** The data of the last entry, chunk by chunk (exactly its size in all). */
  data(b: Buffer): Promise<void>;
}

export const tarBad = (why: string): Error => new Error(`archive: ${why}`);

const octal = (b: Buffer, from: number, len: number): number => {
  const s = b.subarray(from, from + len).toString('latin1').replace(/\0.*$/s, '').trim();
  if (!/^[0-7]+$/.test(s)) throw tarBad('a header number is not octal');
  return parseInt(s, 8);
};

const text = (b: Buffer, from: number, len: number): string => b.subarray(from, from + len).toString('utf8').replace(/\0.*$/s, '');

/** One header block read: its checksum checked, its fields as the caller sees them. */
function header(h: Buffer): TarHeader {
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i]!;
  if (octal(h, 148, 8) !== sum) throw tarBad('a header checksum does not match');
  const name = text(h, 0, 100);
  const prefix = text(h, 345, 155);
  const flag = String.fromCharCode(h[156]!);
  return { name: prefix ? `${prefix}/${name}` : name, type: flag === '\0' ? '0' : flag, size: octal(h, 124, 12), mode: octal(h, 100, 8), linkname: text(h, 157, 100) };
}

/** Reads `archive`, inflating at most `cap` bytes, and hands each entry to `v`. */
export async function readTarGz(archive: string, cap: number, v: TarVisitor): Promise<void> {
  const raw = createReadStream(archive);
  const gz = raw.pipe(createGunzip());
  // A read error (gone, a folder, the disk) ends the inflating with it: never an uncaught error.
  raw.on('error', (e) => gz.destroy(e));
  let total = 0;
  let seen = false;
  let pending: Buffer = Buffer.alloc(0);
  let left = 0;
  let pad = 0;
  let ended = false;
  /** An error the visitor threw: passed on as it is. */
  let theirs: unknown = null;
  const call = async (f: () => void | Promise<void>) => { try { await f(); } catch (e) { theirs = e; throw e; } };
  const step = async (chunk: Buffer) => {
    total += chunk.length;
    if (total > cap) throw tarBad('it inflates past what the manifest allows');
    let b: Buffer = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    pending = Buffer.alloc(0);
    while (b.length) {
      if (left > 0) {
        const take = Math.min(left, b.length);
        const part = b.subarray(0, take);
        await call(() => v.data(part));
        left -= take;
        b = b.subarray(take);
        continue;
      }
      if (pad > 0) {
        const take = Math.min(pad, b.length);
        pad -= take;
        b = b.subarray(take);
        continue;
      }
      // After the first zero block: only the zero blocks that end an archive.
      if (ended) {
        if (!b.every((x) => x === 0)) throw tarBad('more after the end of the archive');
        return;
      }
      if (b.length < 512) { pending = b; return; }
      const h = b.subarray(0, 512);
      b = b.subarray(512);
      if (h.every((x) => x === 0)) {
        if (!seen) throw tarBad('no entry');
        ended = true;
        continue;
      }
      const e = header(Buffer.from(h));
      seen = true;
      await call(() => v.entry(e));
      left = e.size;
      pad = (512 - (left % 512)) % 512;
    }
  };
  try {
    for await (const chunk of gz) await step(chunk as Buffer);
  } catch (e) {
    raw.destroy();
    gz.destroy();
    if (e === theirs) throw e;
    const m = e instanceof Error ? e.message : String(e);
    // The disk's own errors (gone, a folder, EIO) stay as they are: they are no damaged archive.
    const code = (e as NodeJS.ErrnoException | null)?.code;
    const local = typeof code === 'string' && !code.startsWith('Z_');
    throw m.startsWith('archive:') || local ? e : tarBad(`not a tar.gz (${m})`);
  }
  if (!seen) throw tarBad('no entry');
  if (left > 0 || pad > 0 || pending.length) throw tarBad('cut short');
  if (!ended) throw tarBad('no end of archive');
}
