import assert from 'node:assert/strict';
import { crc32, inflateSync } from 'node:zlib';

/** Width, height and the RGBA pixels of a PNG made by appIconPng (8-bit RGBA, filter 0 rows). */
export function decodePng(buf: Buffer): { width: number; height: number; px: (x: number, y: number) => [number, number, number, number] } {
  assert.deepEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'PNG signature');
  let off = 8;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    assert.equal(buf.readUInt32BE(off + 8 + len), crc32(buf.subarray(off + 4, off + 8 + len)) >>> 0, `${type}: its CRC`);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8, 'bit depth');
      assert.equal(data[9], 6, 'RGBA');
    }
    if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4 + 1;
  assert.equal(raw.length, stride * height);
  return { width, height, px: (x, y) => { const i = y * stride + 1 + x * 4; return [raw[i]!, raw[i + 1]!, raw[i + 2]!, raw[i + 3]!]; } };
}
