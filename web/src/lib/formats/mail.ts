/**
 * A saved email (.eml) read in the page (spec 6): its headers, its HTML or text body and its
 * attachments. MIME by hand (RFC 2045-2047, 2231): multipart, base64, quoted-printable, encoded
 * words and the charsets the browser knows. Nothing here is rendered: the view decides how.
 */
export interface MailAttachment { name: string; type: string; size: number; bytes: Uint8Array; cid: string | null; inline: boolean }
export interface Mail {
  subject: string; from: string; to: string; cc: string; date: string;
  html: string | null; text: string | null;
  attachments: MailAttachment[];
}

const MAX_PARTS = 500;
const MAX_DEPTH = 8;
/** Bigger emails are not read in the page (they freeze it); «Descargar» still works. */
export const MAX_MAIL = 25 * 1024 * 1024;

/** A name fit to show and to save as: no folders, controls or bidi tricks, not endless. */
export function safeName(name: string, fallback: string): string {
  const clean = name.replace(/[\/\\\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').trim().slice(0, 200);
  return clean && clean !== '.' && clean !== '..' ? clean : fallback;
}

/** Bytes as a string of one char per byte (latin1 in the browser is windows-1252, not this). */
function binary(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
}
function toBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/** Text in `charset`, or UTF-8 (then Windows-1252) when the label is unknown or missing. */
export function decodeCharset(bytes: Uint8Array, charset: string | undefined): string {
  if (charset) { try { return new TextDecoder(charset.trim().toLowerCase()).decode(bytes); } catch { /* unknown label */ } }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}

function base64(s: string): Uint8Array {
  const clean = s.replace(/[^A-Za-z0-9+/]/g, '');
  const full = clean.slice(0, clean.length - (clean.length % 4 === 1 ? 1 : 0));
  try { return toBytes(atob(full + '='.repeat((4 - (full.length % 4)) % 4))); } catch { return new Uint8Array(0); }
}

function quotedPrintable(s: string, header = false): Uint8Array {
  const src = header ? s.replace(/_/g, ' ') : s.replace(/=\r?\n/g, '');
  const out: number[] = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(src.slice(i + 1, i + 3))) { out.push(parseInt(src.slice(i + 1, i + 3), 16)); i += 2; } else out.push(src.charCodeAt(i) & 0xff);
  }
  return Uint8Array.from(out);
}

/** RFC 2047 encoded words (`=?utf-8?B?…?=`); the space between two of them is dropped. */
export function decodeWords(value: string): string {
  return value
    .replace(/(=\?[^?\s]+\?[BbQq]\?[^?\s]*\?=)\s+(?==\?[^?\s]+\?[BbQq]\?[^?\s]*\?=)/g, '$1')
    .replace(/=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g, (_m, cs: string, enc: string, data: string) => decodeCharset(enc.toUpperCase() === 'B' ? base64(data) : quotedPrintable(data, true), cs.split('*')[0]));
}

type Headers = Map<string, string>;

/** Headers (lower-case names, unfolded, the first of each) and where the body starts. */
function splitHead(s: string): { headers: Headers; body: string } {
  const m = /\r?\n\r?\n/.exec(s);
  const head = m ? s.slice(0, m.index) : s;
  const body = m ? s.slice(m.index + m[0].length) : '';
  const headers: Headers = new Map();
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const name = line.slice(0, i).trim().toLowerCase();
    if (!headers.has(name)) headers.set(name, line.slice(i + 1).trim());
  }
  return { headers, body };
}

/** `type/subtype; a=b; c="d"` with RFC 2231 continuations and `*=charset''value`. */
export function parseParams(value: string): { value: string; params: Record<string, string> } {
  const parts: string[] = [];
  let cur = ''; let q = false;
  for (const c of value) {
    if (c === '"') q = !q;
    if (c === ';' && !q) { parts.push(cur); cur = ''; } else cur += c;
  }
  parts.push(cur);
  const params: Record<string, string> = {};
  const pieces: Record<string, { n: number; v: string; enc: boolean }[]> = {};
  for (const p of parts.slice(1)) {
    const i = p.indexOf('=');
    if (i < 0) continue;
    const key = p.slice(0, i).trim().toLowerCase();
    let v = p.slice(i + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1).replace(/\\(.)/g, '$1');
    const m = /^([^*]+)(?:\*(\d+))?(\*)?$/.exec(key);
    if (!m) continue;
    if (m[2] === undefined && !m[3]) { params[m[1]!] = v; continue; }
    (pieces[m[1]!] ??= []).push({ n: Number(m[2] ?? 0), v, enc: !!m[3] });
  }
  for (const [key, list] of Object.entries(pieces)) {
    list.sort((a, b) => a.n - b.n);
    let charset = 'utf-8';
    const bytes: number[] = [];
    for (const [k, piece] of list.entries()) {
      let v = piece.v;
      if (piece.enc && k === 0) { const m = /^([^']*)'[^']*'(.*)$/.exec(v); if (m) { charset = m[1] || charset; v = m[2]!; } }
      if (piece.enc) for (let i = 0; i < v.length; i++) {
        if (v[i] === '%' && /^[0-9A-Fa-f]{2}$/.test(v.slice(i + 1, i + 3))) { bytes.push(parseInt(v.slice(i + 1, i + 3), 16)); i += 2; } else bytes.push(v.charCodeAt(i) & 0xff);
      } else for (const b of new TextEncoder().encode(v)) bytes.push(b); // already text: its UTF-8
    }
    params[key] = decodeCharset(Uint8Array.from(bytes), charset);
  }
  return { value: parts[0]!.trim().toLowerCase(), params };
}

function bodyBytes(body: string, encoding: string | undefined): Uint8Array {
  const e = (encoding ?? '').trim().toLowerCase();
  if (e === 'base64') return base64(body);
  if (e === 'quoted-printable') return quotedPrintable(body);
  return toBytes(body);
}

/** Reads an .eml file from its bytes. */
export function parseMail(bytes: Uint8Array): Mail {
  const top = splitHead(binary(bytes));
  const h = (name: string) => decodeWords(decodeCharset(toBytes(top.headers.get(name) ?? ''), undefined));
  const mail: Mail = { subject: h('subject'), from: h('from'), to: h('to'), cc: h('cc'), date: h('date'), html: null, text: null, attachments: [] };
  let parts = 0;
  const walk = (headers: Headers, body: string, depth: number) => {
    if (++parts > MAX_PARTS || depth > MAX_DEPTH) return;
    // Header bytes may be raw UTF-8 (RFC 6532) or old 8-bit: decoded before reading their parameters.
    const hv = (n: string) => decodeCharset(toBytes(headers.get(n) ?? ''), undefined);
    const ct = parseParams(hv('content-type') || 'text/plain');
    const cd = parseParams(hv('content-disposition'));
    if (ct.value.startsWith('multipart/') && ct.params.boundary) {
      const b = `--${ct.params.boundary}`;
      const chunks = body.split(new RegExp(`(?:^|\\r?\\n)${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?[ \\t]*(?:\\r?\\n|$)`));
      // Before the first boundary is the preamble; after the closing one, the epilogue.
      for (const chunk of chunks.slice(1)) { const p = splitHead(chunk); if (p.headers.size || p.body) walk(p.headers, p.body, depth + 1); }
      return;
    }
    const data = bodyBytes(body, headers.get('content-transfer-encoding'));
    const rawName = cd.params.filename ?? ct.params.name;
    const name = rawName ? safeName(decodeWords(rawName), '') : '';
    const attached = cd.value === 'attachment' || (!!name && !ct.value.startsWith('text/'));
    if (!attached && ct.value === 'text/html' && mail.html === null) { mail.html = decodeCharset(data, ct.params.charset); return; }
    if (!attached && ct.value === 'text/plain' && mail.text === null) { mail.text = decodeCharset(data, ct.params.charset); return; }
    const cid = (headers.get('content-id') ?? '').replace(/^\s*<|>\s*$/g, '') || null;
    const ext = ct.value === 'message/rfc822' ? '.eml' : '';
    mail.attachments.push({ name: name || safeName(`${cid ?? `adjunto-${mail.attachments.length + 1}`}${ext}`, `adjunto-${mail.attachments.length + 1}`), type: ct.value, size: data.length, bytes: data, cid, inline: cd.value === 'inline' || (!!cid && cd.value !== 'attachment') });
  };
  walk(top.headers, top.body, 0);
  return mail;
}

/** The picture types an attachment may be shown as, by its first bytes (never SVG). */
export function pictureType(bytes: Uint8Array): string | null {
  const at = (sig: number[], o = 0) => sig.every((x, i) => bytes[o + i] === x);
  if (at([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (at([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (at([0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (at([0x52, 0x49, 0x46, 0x46]) && at([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return null;
}
