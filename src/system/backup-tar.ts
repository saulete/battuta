import { Writable } from 'node:stream';

/**
 * The archive inside a backup: a POSIX tar written as it goes, never held in memory, with only
 * plain files and folders. A name longer than the ustar field, one that is not plain ASCII, or a
 * size past 8 GiB goes in a PAX header before its entry. The reader takes only what the writer
 * makes, and refuses anything else: a link, a device, a FIFO, a name outside its place.
 */
const BLOCK = 512;
const ZEROS = Buffer.alloc(BLOCK);
const USTAR_MAX_SIZE = 0o77777777777;

export class TarError extends Error {
  readonly code: 'bad-name' | 'unsupported-entry' | 'damaged' | 'too-big';
  constructor(code: TarError['code']) { super(code); this.code = code; }
}

/** A name the archive holds: relative, `/`-separated, without `.`, `..`, empty parts, a NUL or a backslash. */
export function safeTarName(name: string): boolean {
  if (!name || name.length > 4096 || name.startsWith('/') || /[\0\\]/.test(name) || /^[A-Za-z]:/.test(name)) return false;
  return name.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

function octal(n: number, width: number): string {
  return n.toString(8).padStart(width - 1, '0') + '\0';
}

function header(name: string, size: number, mtimeMs: number, type: '0' | '5' | 'x'): Buffer {
  const b = Buffer.alloc(BLOCK);
  b.write(name, 0, 100, 'utf8');
  b.write(octal(type === '5' ? 0o700 : 0o600, 8), 100, 'latin1');
  b.write(octal(0, 8), 108, 'latin1');
  b.write(octal(0, 8), 116, 'latin1');
  b.write(octal(size, 12), 124, 'latin1');
  b.write(octal(Math.max(0, Math.floor(mtimeMs / 1000)), 12), 136, 'latin1');
  b.write('        ', 148, 'latin1');
  b.write(type, 156, 'latin1');
  b.write('ustar\0' + '00', 257, 'latin1');
  let sum = 0;
  for (const x of b) sum += x;
  b.write(octal(sum, 7) + ' ', 148, 'latin1');
  return b;
}

function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body) + 1;
  while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body);
  return `${len}${body}`;
}

const pad = (n: number) => (n % BLOCK ? BLOCK - (n % BLOCK) : 0);

/** Writes entries to `out` with its backpressure respected. */
export class TarWriter {
  private readonly out: Writable;
  constructor(out: Writable) { this.out = out; }

  private write(buf: Buffer): Promise<void> {
    return new Promise((ok, fail) => {
      const onError = (e: Error) => fail(e);
      this.out.once('error', onError);
      const more = this.out.write(buf, (e) => { this.out.off('error', onError); if (e) fail(e); });
      if (more) { this.out.off('error', onError); ok(); } else this.out.once('drain', () => { this.out.off('error', onError); ok(); });
    });
  }

  private async head(name: string, size: number, mtimeMs: number, type: '0' | '5'): Promise<void> {
    if (!safeTarName(name)) throw new TarError('bad-name');
    const plain = /^[\x20-\x7e]*$/.test(name) && Buffer.byteLength(name) <= 99;
    if (!plain || size > USTAR_MAX_SIZE) {
      const pax = Buffer.from(paxRecord('path', name) + (size > USTAR_MAX_SIZE ? paxRecord('size', String(size)) : ''), 'utf8');
      await this.write(header('PaxHeader', pax.length, mtimeMs, 'x'));
      await this.write(Buffer.concat([pax, Buffer.alloc(pad(pax.length))]));
    }
    await this.write(header(plain ? name : name.replace(/[^\x20-\x7e]/g, '_').slice(0, 99), size > USTAR_MAX_SIZE ? 0 : size, mtimeMs, type));
  }

  async folder(name: string, mtimeMs: number): Promise<void> { await this.head(name, 0, mtimeMs, '5'); }

  async buffer(name: string, data: Buffer, mtimeMs = Date.now()): Promise<void> {
    await this.head(name, data.length, mtimeMs, '0');
    await this.write(data);
    if (pad(data.length)) await this.write(ZEROS.subarray(0, pad(data.length)));
  }

  /**
   * A file of exactly `size` bytes from `chunks`. Fewer bytes than that is an error (the file
   * shrank while it was read): the copy is not finished, so no archive ever holds a padded file.
   */
  async file(name: string, size: number, mtimeMs: number, chunks: AsyncIterable<Buffer>): Promise<void> {
    await this.head(name, size, mtimeMs, '0');
    let left = size;
    for await (const c of chunks) {
      if (left <= 0) break;
      const part = c.length > left ? c.subarray(0, left) : c;
      await this.write(part);
      left -= part.length;
    }
    if (left > 0) throw new Error(`file shrank while copied: ${name}`);
    if (pad(size)) await this.write(ZEROS.subarray(0, pad(size)));
  }

  async end(): Promise<void> {
    await this.write(Buffer.concat([ZEROS, ZEROS]));
  }
}

export interface TarEntry { name: string; type: 'file' | 'folder'; size: number; mtimeMs: number }
export interface TarSink {
  /** A new entry; the data of a file follow through `data`, then `done`. */
  entry(e: TarEntry): Promise<void> | void;
  data(chunk: Buffer): Promise<void> | void;
  done(): Promise<void> | void;
}

function readOctal(b: Buffer, at: number, len: number): number {
  const s = b.subarray(at, at + len).toString('latin1').replace(/\0.*$/s, '').trim();
  if (!/^[0-7]*$/.test(s)) throw new TarError('damaged');
  return s ? parseInt(s, 8) : 0;
}

function parsePax(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let at = 0;
  while (at < buf.length) {
    const sp = buf.indexOf(0x20, at);
    if (sp < 0) throw new TarError('damaged');
    const len = Number(buf.subarray(at, sp).toString('latin1'));
    if (!Number.isInteger(len) || len <= sp - at || at + len > buf.length) throw new TarError('damaged');
    const rec = buf.subarray(sp + 1, at + len - 1).toString('utf8');
    const eq = rec.indexOf('=');
    if (eq < 0) throw new TarError('damaged');
    out[rec.slice(0, eq)] = rec.slice(eq + 1);
    at += len;
  }
  return out;
}

/**
 * The archive as it comes, strictly: plain files (`0`), folders (`5`) and the PAX headers before
 * them (`x`, with only `path` and `size`). Any other type, a bad checksum, a name outside its place or
 * data after the end refuses the whole archive. `maxPax` bounds a PAX header held in memory.
 */
export class TarReader extends Writable {
  private buf: Buffer[] = [];
  private size = 0;
  private state: 'head' | 'data' | 'pad' | 'pax' | 'end' = 'head';
  private left = 0;
  private padLeft = 0;
  private pax: Record<string, string> | null = null;
  private paxBuf: Buffer[] = [];
  private zeros = 0;

  private readonly sink: TarSink;
  private readonly maxPax: number;
  constructor(sink: TarSink, maxPax = 64 * 1024) { super(); this.sink = sink; this.maxPax = maxPax; }

  private take(n: number): Buffer {
    const all = this.buf.length === 1 ? this.buf[0]! : Buffer.concat(this.buf);
    const out = all.subarray(0, n);
    const rest = all.subarray(n);
    this.buf = rest.length ? [rest] : [];
    this.size -= n;
    return out;
  }

  override _write(chunk: Buffer, _enc: BufferEncoding, done: (e?: Error | null) => void): void {
    this.buf.push(chunk);
    this.size += chunk.length;
    this.run().then(() => done(), (e: Error) => done(e));
  }

  override _final(done: (e?: Error | null) => void): void {
    if (this.state !== 'end') { done(new TarError('damaged')); return; }
    done();
  }

  private async run(): Promise<void> {
    for (;;) {
      if (this.state === 'end') {
        // Only zeros may follow the end (writers pad to a record).
        const rest = this.take(this.size);
        if (rest.some((x) => x !== 0)) throw new TarError('damaged');
        return;
      }
      if (this.state === 'head') {
        if (this.size < BLOCK) return;
        const h = this.take(BLOCK);
        if (h.every((x) => x === 0)) {
          if (++this.zeros === 2) this.state = 'end';
          continue;
        }
        if (this.zeros) throw new TarError('damaged');
        let sum = 0;
        for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i]!;
        if (sum !== readOctal(h, 148, 8)) throw new TarError('damaged');
        const type = String.fromCharCode(h[156]!);
        let size = readOctal(h, 124, 12);
        if (type === 'x') {
          if (this.pax || size > this.maxPax) throw new TarError('unsupported-entry');
          this.left = size; this.padLeft = pad(size); this.paxBuf = []; this.state = 'pax';
          continue;
        }
        if (type !== '0' && type !== '\0' && type !== '5') throw new TarError('unsupported-entry');
        const prefix = h.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
        let name = h.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
        if (prefix) name = `${prefix}/${name}`;
        if (this.pax) {
          for (const k of Object.keys(this.pax)) if (k !== 'path' && k !== 'size' && k !== 'mtime') throw new TarError('unsupported-entry');
          if (this.pax.path !== undefined) name = this.pax.path;
          if (this.pax.size !== undefined) {
            if (!/^\d{1,16}$/.test(this.pax.size)) throw new TarError('damaged');
            size = Number(this.pax.size);
          }
          this.pax = null;
        }
        const folder = type === '5';
        if (folder) name = name.replace(/\/$/, '');
        if (!safeTarName(name)) throw new TarError('bad-name');
        if (folder && size !== 0) throw new TarError('damaged');
        await this.sink.entry({ name, type: folder ? 'folder' : 'file', size, mtimeMs: readOctal(h, 136, 12) * 1000 });
        this.left = size; this.padLeft = pad(size);
        if (folder) { await this.sink.done(); continue; }
        this.state = 'data';
        if (size === 0) { await this.sink.done(); this.state = 'head'; }
        continue;
      }
      if (this.state === 'pax') {
        if (this.left > 0) {
          if (!this.size) return;
          const part = this.take(Math.min(this.left, this.size));
          this.paxBuf.push(part);
          this.left -= part.length;
          if (this.left > 0) return;
        }
        if (this.size < this.padLeft) return;
        this.take(this.padLeft);
        this.pax = parsePax(Buffer.concat(this.paxBuf));
        this.state = 'head';
        continue;
      }
      if (this.state === 'data') {
        if (!this.size) return;
        const part = this.take(Math.min(this.left, this.size));
        await this.sink.data(part);
        this.left -= part.length;
        if (this.left > 0) return;
        this.state = 'pad';
      }
      if (this.state === 'pad') {
        if (this.size < this.padLeft) return;
        this.take(this.padLeft);
        await this.sink.done();
        this.state = 'head';
      }
    }
  }
}
