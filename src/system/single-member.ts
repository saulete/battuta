import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, rm, type FileHandle } from 'node:fs/promises';
import { createInflateRaw } from 'node:zlib';
import type { Readable } from 'node:stream';
import { readTarGz, tarBad as bad } from './tar-gz.ts';

/**
 * The one executable of a downloaded archive, taken out as it streams: only the member the
 * manifest declares, by its exact name, a plain file; exactly its size and sha256; written new, owner
 * only, with execute permission. Any other entry (one more, another name, `../`, a link, a folder, a
 * tar extension header) refuses the whole archive. On any failure nothing is left at `out`.
 *
 * Nothing else of the archive is ever written, so its names are only compared, never used as paths.
 */
export type ArchiveKind = 'zip' | 'tar.gz';

export async function extractOnlyMember(archive: string, kind: ArchiveKind, member: string, want: { size: number; sha256: string }, out: string): Promise<void> {
  const fh = await open(out, 'wx', 0o700);
  const hash = createHash('sha256');
  let written = 0;
  const sink = async (b: Buffer) => {
    written += b.length;
    if (written > want.size) throw new Error(`size: more than the ${want.size} bytes of the manifest`);
    hash.update(b);
    await fh.write(b);
  };
  try {
    try {
      if (kind === 'zip') await fromZip(archive, member, sink);
      else await fromTarGz(archive, member, want.size, sink);
    } finally { await fh.close(); }
    if (written !== want.size) throw new Error(`size: ${written} bytes, the manifest says ${want.size}`);
    const got = hash.digest('hex');
    if (got !== want.sha256) throw new Error(`sha256: the executable ${got} is not the manifest's`);
  } catch (e) {
    await rm(out, { force: true });
    throw e;
  }
}

async function readAt(fh: FileHandle, pos: number, len: number): Promise<Buffer> {
  const b = Buffer.alloc(len);
  const { bytesRead } = await fh.read(b, 0, len, pos);
  if (bytesRead !== len) throw bad('cut short');
  return b;
}

const EOCD = 0x06054b50;
const CEN = 0x02014b50;
const LOC = 0x04034b50;
const S_IFMT = 0o170000;
const S_IFREG = 0o100000;

/** ZIP: one central entry, the member, a plain file, stored or deflated; no ZIP64, no encryption. */
async function fromZip(archive: string, member: string, sink: (b: Buffer) => Promise<void>): Promise<void> {
  const fh = await open(archive, 'r');
  let start: number; let packed: number; let method: number;
  try {
    const size = (await fh.stat()).size;
    // The end record: in the last 22 bytes plus a comment of at most 64 KiB.
    const tailLen = Math.min(size, 22 + 0xffff);
    const tail = await readAt(fh, size - tailLen, tailLen);
    let at = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === EOCD) { at = i; break; }
    if (at < 0) throw bad('no ZIP end record');
    const entries = tail.readUInt16LE(at + 10);
    const cdSize = tail.readUInt32LE(at + 12);
    const cdOffset = tail.readUInt32LE(at + 16);
    if (tail.readUInt16LE(at + 8) !== 1 || entries !== 1) throw bad(`${entries} entries, only the executable is expected`);
    if (cdOffset === 0xffffffff || cdSize === 0xffffffff || cdOffset + cdSize > size || cdSize > 64 * 1024) throw bad('its directory is out of place');
    const cd = await readAt(fh, cdOffset, cdSize);
    if (cd.length < 46 || cd.readUInt32LE(0) !== CEN) throw bad('no central entry');
    const flags = cd.readUInt16LE(8);
    method = cd.readUInt16LE(10);
    packed = cd.readUInt32LE(20);
    const nameLen = cd.readUInt16LE(28);
    const extraLen = cd.readUInt16LE(30);
    const commentLen = cd.readUInt16LE(32);
    const madeBy = cd.readUInt16LE(4) >> 8;
    const attr = cd.readUInt32LE(38);
    const offset = cd.readUInt32LE(42);
    if (46 + nameLen + extraLen + commentLen !== cd.length) throw bad('more than one entry in its directory');
    const name = cd.subarray(46, 46 + nameLen).toString('utf8');
    if (name !== member) throw bad(`an entry named ${JSON.stringify(name.slice(0, 200))}, not ${member}`);
    if (flags & 0x1) throw bad('encrypted');
    if (method !== 0 && method !== 8) throw bad(`compression method ${method}`);
    if (packed === 0xffffffff || offset === 0xffffffff) throw bad('ZIP64');
    // A Unix mode, when the archive gives one: only a plain file (never a link or a folder).
    const mode = attr >>> 16;
    if (madeBy === 3 && mode !== 0 && (mode & S_IFMT) !== S_IFREG) throw bad('the entry is not a plain file');
    if (name.endsWith('/')) throw bad('the entry is a folder');
    const loc = await readAt(fh, offset, 30);
    if (loc.readUInt32LE(0) !== LOC) throw bad('no local header');
    const locName = await readAt(fh, offset + 30, loc.readUInt16LE(26));
    if (locName.toString('utf8') !== member) throw bad('the local header names another file');
    start = offset + 30 + loc.readUInt16LE(26) + loc.readUInt16LE(28);
    if (start + packed > cdOffset) throw bad('its data runs into the directory');
  } finally { await fh.close(); }
  if (packed === 0) return;
  const raw = createReadStream(archive, { start, end: start + packed - 1 });
  // A read error ends the inflating with it (`pipe` does not pass errors on).
  const stream = method === 8 ? raw.pipe(createInflateRaw()) : raw;
  if (stream !== raw) raw.on('error', (e) => stream.destroy(e));
  await drain(stream, sink, () => raw.destroy());
}

async function drain(stream: Readable, sink: (b: Buffer) => Promise<void>, stop: () => void): Promise<void> {
  try {
    for await (const chunk of stream) await sink(chunk as Buffer);
  } catch (e) {
    stop();
    stream.destroy();
    throw e;
  }
}

/**
 * tar.gz: one header, the member, a plain file (`0`), then only zero blocks to the end. No extension
 * headers (pax, GNU long names), no prefix. What is inflated is capped: the member and a little more.
 */
async function fromTarGz(archive: string, member: string, size: number, sink: (b: Buffer) => Promise<void>): Promise<void> {
  let seen = false;
  await readTarGz(archive, size + 1024 * 1024, {
    entry: (h) => {
      if (seen) throw bad('more after the executable');
      seen = true;
      if (h.type !== '0') throw bad(`an entry of type ${JSON.stringify(h.type)}, only a plain file is expected`);
      if (h.name !== member) throw bad(`an entry named ${JSON.stringify(h.name).slice(0, 200)}, not ${member}`);
      if (h.size !== size) throw new Error(`size: the entry says ${h.size} bytes, the manifest ${size}`);
    },
    data: sink,
  });
}
