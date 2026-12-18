/**
 * Text files that are not UTF-8 (spec 6): Windows-1252 (Notepad, Excel's CSV on Windows, old
 * mail) and UTF-16 with its BOM (Notepad's «Unicode»). Read as what they are and saved back the
 * same way, so a file never changes encoding because Battuta opened it.
 */
export type TextEncodingName = 'utf-8' | 'windows-1252' | 'utf-16le' | 'utf-16be';

export class EncodingError extends Error {}

// `ignoreBOM`: a BOM stays in the text, so saving writes it back and the bytes do not change.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const cp1252 = new TextDecoder('windows-1252');

/** Windows-1252 maps every byte to one character: the way back is the same table, reversed. */
const TO_1252 = new Map<string, number>();
for (let b = 0; b < 256; b++) TO_1252.set(cp1252.decode(Uint8Array.of(b)), b);

/** Bytes a text file has almost never: C0 controls other than tab, newlines, form feed and escape. */
const isControl = (b: number) => (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c && b !== 0x1b) || b === 0x7f;

const loose = new TextDecoder('utf-8', { ignoreBOM: true });

/**
 * The text of a file and its encoding, or null when it is not text: a NUL byte in the first 8000
 * (the usual rule of version control) or more than 1 % control bytes. `damaged`: UTF-8 with a few
 * broken bytes (shown with �, never saved: the new text would mix encodings).
 */
export function decodeText(buf: Buffer): { text: string; encoding: TextEncodingName; damaged?: true } | null {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return utf16(buf, 'utf-16le');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return utf16(buf, 'utf-16be');
  if (buf.subarray(0, 8000).includes(0)) return null;
  let controls = 0;
  for (const b of buf) if (isControl(b)) controls++;
  if (controls > buf.length / 100) return null;
  try { return { text: utf8.decode(buf), encoding: 'utf-8' }; } catch { /* not UTF-8 */ }
  // Mostly good UTF-8 (it has real multi-byte characters) with a few bad bytes: damaged, not 1252.
  const text = loose.decode(buf);
  let bad = 0; let wide = 0;
  for (const ch of text) { if (ch === '\ufffd') bad++; else if (ch.codePointAt(0)! > 0x7f) wide++; }
  if (wide > 0 && bad <= Math.max(3, buf.length * 0.005)) return { text, encoding: 'utf-8', damaged: true };
  return { text: cp1252.decode(buf), encoding: 'windows-1252' };
}

function utf16(buf: Buffer, encoding: 'utf-16le' | 'utf-16be') {
  if (buf.length % 2) return null;
  try { return { text: new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(buf), encoding }; } catch { return null; }
}

/** The bytes of `text` in `encoding`; a character Windows-1252 has not got is refused, never replaced. */
export function encodeText(text: string, encoding: TextEncodingName): Buffer {
  if (encoding === 'utf-8') return Buffer.from(text, 'utf8');
  if (encoding === 'utf-16le') return Buffer.from(text, 'utf16le');
  if (encoding === 'utf-16be') return Buffer.from(text, 'utf16le').swap16();
  const out = Buffer.alloc(text.length);
  let i = 0;
  for (const ch of text) {
    const b = TO_1252.get(ch);
    if (b === undefined) throw new EncodingError(ch);
    out[i++] = b;
  }
  return out.subarray(0, i);
}
