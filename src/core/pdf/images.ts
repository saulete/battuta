import { deflateSync, inflateSync } from 'node:zlib';
import { PdfError } from './types.ts';

/**
 * A picture as a PDF image object. A JPEG goes in as it is (the reader decodes it). A PNG without
 * transparency goes in compressed as it is too, its rows' filters undone by the reader (the PNG
 * predictor); one with an alpha channel or a palette with transparency is decoded here and split
 * into its colour and its alpha (a soft mask). Interlaced PNGs and other formats are refused.
 */
export interface PdfImage {
  width: number;
  height: number;
  /** The image dictionary's entries besides its type, size and length, as PDF text. */
  dict: string;
  data: Uint8Array;
  /** The alpha, as a grey image of the same size. */
  mask?: { dict: string; data: Uint8Array };
}

/** The most pixels a picture may have: about 40 megapixels, what a decoded RGBA picture holds in 160 MB. */
export const MAX_PIXELS = 40_000_000;

/** A picture that says it is bigger than the writer reads is refused from its header, before anything is decoded. */
function sized<T extends { width: number; height: number }>(p: T): T {
  if (p.width * p.height > MAX_PIXELS) throw new PdfError('image', `a picture of ${p.width} × ${p.height}`);
  return p;
}

export function readImage(bytes: Uint8Array): PdfImage {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpeg(bytes);
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return png(bytes);
  throw new PdfError('image', 'not a JPEG or a PNG');
}

const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function jpeg(b: Uint8Array): PdfImage {
  let i = 2;
  let adobe = false;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const marker = b[i + 1]!;
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    if (marker === 0xee) adobe = true;
    if (SOF.has(marker)) {
      const height = (b[i + 5]! << 8) | b[i + 6]!;
      const width = (b[i + 7]! << 8) | b[i + 8]!;
      const comps = b[i + 9]!;
      if (!width || !height || ![1, 3, 4].includes(comps)) break;
      const space = comps === 1 ? '/DeviceGray' : comps === 3 ? '/DeviceRGB' : '/DeviceCMYK';
      // Adobe's CMYK JPEGs are stored inverted.
      const decode = comps === 4 && adobe ? ' /Decode [1 0 1 0 1 0 1 0]' : '';
      return sized({ width, height, dict: `/ColorSpace ${space} /BitsPerComponent 8 /Filter /DCTDecode${decode}`, data: b });
    }
    i += 2 + len;
  }
  throw new PdfError('image', 'a JPEG without its size');
}

interface Png { width: number; height: number; depth: number; color: number; palette: Uint8Array | null; trns: Uint8Array | null; idat: Uint8Array }

function chunks(b: Uint8Array): Png {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 8;
  let head: Omit<Png, 'palette' | 'trns' | 'idat'> | null = null;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (i + 8 <= b.length) {
    const len = view.getUint32(i);
    const type = String.fromCharCode(b[i + 4]!, b[i + 5]!, b[i + 6]!, b[i + 7]!);
    const body = b.subarray(i + 8, i + 8 + len);
    if (body.length !== len) break;
    if (type === 'IHDR') {
      if (body[12] !== 0) throw new PdfError('image', 'an interlaced PNG');
      head = { width: view.getUint32(i + 8), height: view.getUint32(i + 12), depth: body[8]!, color: body[9]! };
    } else if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') trns = body;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    i += 12 + len;
  }
  if (!head || !head.width || !head.height || !idat.length) throw new PdfError('image', 'a PNG without its image');
  return sized({ ...head, palette, trns, idat: Buffer.concat(idat) });
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function png(b: Uint8Array): PdfImage {
  const p = chunks(b);
  const channels = CHANNELS[p.color];
  if (!channels || ![1, 2, 4, 8, 16].includes(p.depth)) throw new PdfError('image', 'a PNG of a kind this cannot read');
  if (p.color === 3 && !p.palette) throw new PdfError('image', 'a PNG without its palette');
  const alpha = p.color === 4 || p.color === 6 || (p.color === 3 && p.trns !== null);
  if (!alpha) {
    const parms = `/DecodeParms << /Predictor 15 /Colors ${channels} /BitsPerComponent ${p.depth} /Columns ${p.width} >>`;
    let space = p.color === 2 ? '/DeviceRGB' : '/DeviceGray';
    if (p.color === 3) space = `[/Indexed /DeviceRGB ${p.palette!.length / 3 - 1} <${Buffer.from(p.palette!).toString('hex')}>]`;
    // A colour that is transparent in a grey or RGB PNG: a colour-key mask.
    let mask = '';
    if (p.trns && (p.color === 0 || p.color === 2) && p.trns.length >= channels * 2) {
      const keys = Array.from({ length: channels }, (_, k) => (p.trns![k * 2]! << 8) | p.trns![k * 2 + 1]!);
      mask = ` /Mask [${keys.map((k) => `${k} ${k}`).join(' ')}]`;
    }
    return { width: p.width, height: p.height, dict: `/ColorSpace ${space} /BitsPerComponent ${p.depth} /Filter /FlateDecode ${parms}${mask}`, data: p.idat };
  }
  return split(p, channels);
}

/** A PNG with alpha, decoded to 8-bit colour rows and alpha rows. */
function split(p: Png, channels: number): PdfImage {
  const rowBytes = Math.ceil((p.width * channels * p.depth) / 8);
  // Never more than its size says: data that inflates beyond it is refused, not decoded.
  let inflated: Buffer;
  try { inflated = inflateSync(p.idat, { maxOutputLength: (rowBytes + 1) * p.height + 1024 }); } catch { throw new PdfError('image', 'a PNG whose data is not its size'); }
  const raw = unfilter(inflated, p.width, p.height, channels, p.depth);
  const n = p.width * p.height;
  const grey = p.color === 4;
  const out = p.color === 3 || p.color === 6 ? 3 : 1;
  const colour = new Uint8Array(n * out);
  const alpha = new Uint8Array(n);
  const sample = (row: number, index: number): number => {
    const base = row * rowBytes;
    if (p.depth === 16) return raw[base + index * 2]!;
    if (p.depth === 8) return raw[base + index]!;
    const bit = index * p.depth;
    return (raw[base + (bit >> 3)]! >> (8 - p.depth - (bit & 7))) & ((1 << p.depth) - 1);
  };
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) {
      const at = y * p.width + x;
      if (p.color === 3) {
        const idx = sample(y, x);
        colour[at * 3] = p.palette![idx * 3] ?? 0; colour[at * 3 + 1] = p.palette![idx * 3 + 1] ?? 0; colour[at * 3 + 2] = p.palette![idx * 3 + 2] ?? 0;
        alpha[at] = p.trns![idx] ?? 255;
      } else {
        for (let c = 0; c < out; c++) colour[at * out + c] = sample(y, x * channels + c);
        alpha[at] = sample(y, x * channels + (grey ? 1 : 3));
      }
    }
  }
  const space = out === 3 ? '/DeviceRGB' : '/DeviceGray';
  return {
    width: p.width, height: p.height, dict: `/ColorSpace ${space} /BitsPerComponent 8 /Filter /FlateDecode`, data: deflateSync(colour),
    mask: { dict: '/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode', data: deflateSync(alpha) },
  };
}

/** The PNG rows with their filters undone (each row without its filter byte). */
function unfilter(data: Uint8Array, width: number, height: number, channels: number, depth: number): Uint8Array {
  const bpp = Math.max(1, Math.ceil((channels * depth) / 8));
  const rowBytes = Math.ceil((width * channels * depth) / 8);
  if (data.length < (rowBytes + 1) * height) throw new PdfError('image', 'a PNG cut short');
  const out = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const filter = data[y * (rowBytes + 1)]!;
    const src = y * (rowBytes + 1) + 1;
    const row = y * rowBytes;
    const prev = row - rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const a = x >= bpp ? out[row + x - bpp]! : 0;
      const b = y > 0 ? out[prev + x]! : 0;
      const c = x >= bpp && y > 0 ? out[prev + x - bpp]! : 0;
      const v = data[src + x]!;
      let r: number;
      switch (filter) {
        case 0: r = v; break;
        case 1: r = v + a; break;
        case 2: r = v + b; break;
        case 3: r = v + ((a + b) >> 1); break;
        case 4: { const pa = Math.abs(b - c); const pb = Math.abs(a - c); const pc = Math.abs(a + b - 2 * c); r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); break; }
        default: throw new PdfError('image', 'a PNG with an unknown filter');
      }
      out[row + x] = r & 0xff;
    }
  }
  return out;
}

/** A picture's size in pixels, read from its header only (the layout needs it before the file is written). */
export function imageSize(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    if (width && height) return sized({ width, height });
    throw new PdfError('image', 'a PNG without its size');
  }
  const { width, height } = readImage(bytes);
  return { width, height };
}
