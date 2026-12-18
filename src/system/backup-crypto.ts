import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCb, type ScryptOptions } from 'node:crypto';
import { Transform, type TransformCallback } from 'node:stream';

/**
 * The encryption of a backup (spec 4 «Copias de seguridad»): a key from the person's password
 * with scrypt, and the content in AES-256-GCM chunks of 1 MiB, STREAM style. A copy is one file:
 *
 *   header (in clear, HEADER_BYTES) · chunk 0 · chunk 1 · … · last chunk
 *
 * Header: MAGIC (8) · format (1) · log2 N (1) · r (1) · p (1) · log2 chunk size (1) · salt (16) ·
 * nonce prefix (7). Each chunk is its ciphertext and a 16-byte tag. Its nonce is the prefix, the
 * chunk's number (4 bytes) and a last flag (1 byte), never used twice under one key: the salt and the
 * prefix are new for every copy, and the counter is unique within it. The authenticated data are the
 * whole header, the number and the flag, so a header changed, a chunk changed, taken out, moved or a
 * copy cut short never decrypts. A full chunk is never the last one; a copy whose size is a multiple
 * of the chunk ends with an empty last chunk.
 */
export const MAGIC = Buffer.from('BTTCOPIA', 'latin1');
export const FORMAT = 1;
export const HEADER_BYTES = 8 + 5 + 16 + 7;
const TAG = 16;
const SALT = 16;
const PREFIX = 7;

/** What a copy is written with: N = 2^17, r = 8, p = 1 is 128 MiB and well under a second. */
export const WRITE_PARAMS = { log2N: 17, r: 8, p: 1, log2Chunk: 20 } as const;
/** Never more than this to open a copy, whatever its header asks for. */
export const SCRYPT_MAXMEM = 256 * 1024 * 1024 + 1024 * 1024;
/** What a header may ask for, at most (and at least): a forged header cannot make the key cost more. */
const BOUNDS = { log2N: [14, 18], r: [1, 16], p: [1, 4], log2Chunk: [16, 22] } as const;

export class BackupCryptoError extends Error {
  /** `not-a-copy`: no header of ours; `newer`: a format this version does not know; `bad-header`:
   *  out of bounds; `wrong-password-or-damaged`: the first chunk does not open; `damaged`: a later
   *  chunk does not, or the copy is cut short. */
  readonly code: 'not-a-copy' | 'newer' | 'bad-header' | 'wrong-password-or-damaged' | 'damaged';
  constructor(code: BackupCryptoError['code']) { super(code); this.code = code; }
}

export interface Header { format: number; log2N: number; r: number; p: number; log2Chunk: number; salt: Buffer; prefix: Buffer; raw: Buffer }

export function makeHeader(params: { log2N: number; r: number; p: number; log2Chunk: number } = WRITE_PARAMS): Header {
  const salt = randomBytes(SALT);
  const prefix = randomBytes(PREFIX);
  const raw = Buffer.concat([MAGIC, Buffer.from([FORMAT, params.log2N, params.r, params.p, params.log2Chunk]), salt, prefix]);
  return { format: FORMAT, ...params, salt, prefix, raw };
}

/** A header read from the first bytes of a file, checked against the bounds before any key is made. */
export function parseHeader(buf: Buffer): Header {
  if (buf.length < MAGIC.length || !buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new BackupCryptoError('not-a-copy');
  if (buf.length < HEADER_BYTES) throw new BackupCryptoError('not-a-copy');
  const format = buf[8]!;
  if (format > FORMAT) throw new BackupCryptoError('newer');
  if (format !== FORMAT) throw new BackupCryptoError('bad-header');
  const [log2N, r, p, log2Chunk] = [buf[9]!, buf[10]!, buf[11]!, buf[12]!];
  const within = (v: number, [lo, hi]: readonly [number, number]) => v >= lo && v <= hi;
  if (!within(log2N, BOUNDS.log2N) || !within(r, BOUNDS.r) || !within(p, BOUNDS.p) || !within(log2Chunk, BOUNDS.log2Chunk)) throw new BackupCryptoError('bad-header');
  if (128 * 2 ** log2N * r * p > SCRYPT_MAXMEM - 1024 * 1024) throw new BackupCryptoError('bad-header');
  const raw = Buffer.from(buf.subarray(0, HEADER_BYTES));
  return { format, log2N, r, p, log2Chunk, salt: raw.subarray(13, 13 + SALT), prefix: raw.subarray(13 + SALT, HEADER_BYTES), raw };
}

export function deriveKey(password: string, h: Pick<Header, 'log2N' | 'r' | 'p' | 'salt'>): Promise<Buffer> {
  const opts: ScryptOptions = { N: 2 ** h.log2N, r: h.r, p: h.p, maxmem: SCRYPT_MAXMEM };
  return new Promise((ok, fail) => scryptCb(password.normalize('NFC'), h.salt, 32, opts, (e, key) => (e ? fail(e) : ok(key))));
}

const nonceOf = (prefix: Buffer, n: number, last: boolean) => {
  const b = Buffer.alloc(12);
  prefix.copy(b, 0);
  b.writeUInt32BE(n, PREFIX);
  b[11] = last ? 1 : 0;
  return b;
};
const aadOf = (header: Buffer, n: number, last: boolean) => {
  const b = Buffer.alloc(header.length + 5);
  header.copy(b, 0);
  b.writeUInt32BE(n, header.length);
  b[header.length + 4] = last ? 1 : 0;
  return b;
};
/** 2^32 chunks of 1 MiB is 4 PiB: the counter never wraps on a real copy, and is refused if it would. */
const MAX_CHUNKS = 0xffffffff;

function seal(key: Buffer, h: Header, n: number, last: boolean, plain: Buffer): Buffer {
  const c = createCipheriv('aes-256-gcm', key, nonceOf(h.prefix, n, last), { authTagLength: TAG });
  c.setAAD(aadOf(h.raw, n, last));
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
}

function open(key: Buffer, h: Header, n: number, last: boolean, sealed: Buffer): Buffer | null {
  if (sealed.length < TAG) return null;
  const d = createDecipheriv('aes-256-gcm', key, nonceOf(h.prefix, n, last), { authTagLength: TAG });
  d.setAAD(aadOf(h.raw, n, last));
  d.setAuthTag(sealed.subarray(sealed.length - TAG));
  try { return Buffer.concat([d.update(sealed.subarray(0, sealed.length - TAG)), d.final()]); } catch { return null; }
}

/** Plain bytes in, the header and the sealed chunks out. */
export class EncryptStream extends Transform {
  private pending: Buffer[] = [];
  private size = 0;
  private n = 0;
  private readonly chunk: number;
  private readonly key: Buffer;
  private readonly h: Header;
  constructor(key: Buffer, h: Header) {
    super();
    this.key = key;
    this.h = h;
    this.chunk = 2 ** h.log2Chunk;
    this.push(h.raw);
  }
  override _transform(data: Buffer, _enc: BufferEncoding, done: TransformCallback): void {
    this.pending.push(data);
    this.size += data.length;
    try {
      // Strictly more than a chunk: a full chunk is sealed only when more follows, so the last is never full.
      while (this.size > this.chunk) this.emit1(false);
      done();
    } catch (e) { done(e as Error); }
  }
  override _flush(done: TransformCallback): void {
    try {
      // A full chunk at the end goes as a full one, then an empty last chunk.
      while (this.size >= this.chunk) this.emit1(false);
      this.emit1(true);
      done();
    } catch (e) { done(e as Error); }
  }
  private emit1(last: boolean): void {
    const all = Buffer.concat(this.pending);
    const take = last ? all.length : this.chunk;
    if (this.n >= MAX_CHUNKS) throw new Error('backup too large');
    this.push(seal(this.key, this.h, this.n++, last, all.subarray(0, take)));
    this.pending = take < all.length ? [all.subarray(take)] : [];
    this.size = all.length - take;
  }
}

/**
 * The sealed chunks in (after the header), the plain bytes out, each chunk checked before anything of
 * it is given. The first chunk not opening is a wrong password or a damaged copy; a later one, or an
 * end without a last chunk, a damaged copy.
 */
export class DecryptStream extends Transform {
  private pending: Buffer[] = [];
  private size = 0;
  private n = 0;
  private ended = false;
  private readonly sealedChunk: number;
  private readonly key: Buffer;
  private readonly h: Header;
  constructor(key: Buffer, h: Header) {
    super();
    this.key = key;
    this.h = h;
    this.sealedChunk = 2 ** h.log2Chunk + TAG;
  }
  override _transform(data: Buffer, _enc: BufferEncoding, done: TransformCallback): void {
    if (this.ended) { done(new BackupCryptoError('damaged')); return; }
    this.pending.push(data);
    this.size += data.length;
    try {
      // A full sealed chunk with more bytes after it is not the last one.
      while (this.size > this.sealedChunk) this.openNext(false);
      done();
    } catch (e) { done(e as Error); }
  }
  override _flush(done: TransformCallback): void {
    try {
      if (this.size === this.sealedChunk) {
        // A full chunk at the end: only an empty last chunk may follow, and none did. Cut short.
        throw new BackupCryptoError(this.n === 0 ? 'wrong-password-or-damaged' : 'damaged');
      }
      this.openNext(true);
      done();
    } catch (e) { done(e as Error); }
  }
  private openNext(last: boolean): void {
    const all = Buffer.concat(this.pending);
    const len = last ? all.length : this.sealedChunk;
    const plain = open(this.key, this.h, this.n, last, all.subarray(0, len));
    if (!plain) throw new BackupCryptoError(this.n === 0 ? 'wrong-password-or-damaged' : 'damaged');
    this.n++;
    if (last) this.ended = true;
    this.push(plain);
    this.pending = len < all.length ? [all.subarray(len)] : [];
    this.size = all.length - len;
  }
}
