import { crc32, deflateRawSync, gzipSync } from 'node:zlib';

/** Small ZIP and tar.gz archives for the download tests: good ones and the bad shapes. */

export interface ZipItem { name: string; data?: Buffer; method?: 0 | 8; mode?: number; size?: number }

/** A ZIP: local headers, central directory, end record; `mode` is the Unix mode in the external attributes. */
export function zipOf(items: ZipItem[]): Buffer {
  const locals: Buffer[] = []; const cds: Buffer[] = [];
  let offset = 0;
  for (const it of items) {
    const data = it.data ?? Buffer.alloc(0);
    const method = it.method ?? 8;
    const packed = method === 0 ? data : deflateRawSync(data);
    const name = Buffer.from(it.name, 'utf8');
    const size = it.size ?? data.length;
    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(20, 4); loc.writeUInt16LE(0x800, 6); loc.writeUInt16LE(method, 8);
    loc.writeUInt32LE(crc32(data), 14); loc.writeUInt32LE(packed.length, 18); loc.writeUInt32LE(size, 22); loc.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(0x0314, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x800, 8); cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc32(data), 16); cd.writeUInt32LE(packed.length, 20); cd.writeUInt32LE(size, 24); cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(((it.mode ?? 0o100755) << 16) >>> 0, 38); cd.writeUInt32LE(offset, 42);
    locals.push(loc, name, packed); cds.push(cd, name);
    offset += 30 + name.length + packed.length;
  }
  const cd = Buffer.concat(cds);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(items.length, 8); eocd.writeUInt16LE(items.length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

/** `prefix`: the ustar prefix (paths over 100 bytes); `linkname`: a link's target. */
export interface TarItem { name: string; data?: Buffer; type?: string; mode?: number; size?: number; prefix?: string; linkname?: string }

function tarHeader(it: TarItem, size: number): Buffer {
  const h = Buffer.alloc(512);
  h.write(it.name, 0, 100, 'utf8');
  h.write(`${(it.mode ?? 0o755).toString(8).padStart(7, '0')}\0`, 100);
  h.write('0000000\0', 108); h.write('0000000\0', 116);
  h.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
  h.write('00000000000\0', 136);
  h.write('        ', 148);
  h.write(it.type ?? '0', 156);
  if (it.linkname) h.write(it.linkname, 157, 100, 'utf8');
  if (it.prefix) h.write(it.prefix, 345, 155, 'utf8');
  h.write('ustar\0', 257); h.write('00', 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return h;
}

/** A tar.gz; `size` may lie about the data (a header that says more or less than there is). */
export function tarGzOf(items: TarItem[], tail: Buffer = Buffer.alloc(1024)): Buffer {
  const parts: Buffer[] = [];
  for (const it of items) {
    const data = it.data ?? Buffer.alloc(0);
    parts.push(tarHeader(it, it.size ?? data.length), data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  parts.push(tail);
  return gzipSync(Buffer.concat(parts));
}
