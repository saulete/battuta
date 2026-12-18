/**
 * A picture's kind and size in pixels, from its first bytes: PNG, JPEG and GIF, what Word and
 * Excel show everywhere. Anything else (SVG, WebP, HEIC…) is not a picture here: the document says
 * its text instead, and the person is told.
 */
export interface ImageInfo { ext: 'png' | 'jpeg' | 'gif'; type: string; w: number; h: number }

export function imageInfo(b: Uint8Array): ImageInfo | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return sized({ ext: 'png', type: 'image/png', w: dv.getUint32(16), h: dv.getUint32(20) });
  }
  if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    return sized({ ext: 'gif', type: 'image/gif', w: dv.getUint16(6, true), h: dv.getUint16(8, true) });
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    // The frame header (SOF0…SOF15, not DHT, JPG or DAC) holds the size.
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1]!;
      if (m === 0xff) { i++; continue; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      const len = dv.getUint16(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return sized({ ext: 'jpeg', type: 'image/jpeg', w: dv.getUint16(i + 7), h: dv.getUint16(i + 5) });
      }
      if (m === 0xda || len < 2) break;
      i += 2 + len;
    }
  }
  return null;
}

const sized = (i: ImageInfo) => (i.w > 0 && i.h > 0 && i.w <= 100_000 && i.h <= 100_000 ? i : null);
