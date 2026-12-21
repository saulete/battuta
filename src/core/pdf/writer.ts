import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { bytesOf, fontName, type FontStyle } from './fonts.ts';
import { readImage, type PdfImage } from './images.ts';
import { PdfError } from './types.ts';

/**
 * The PDF file from laid-out pages: each page a list of drawing operations, in points from its top
 * left corner (the file's own origin is the bottom left; the flip is done here). Nothing variable is
 * written (no date, no identifier, no producer), so the same pages give the same bytes.
 */

export type Op =
  /** Text on its baseline `y`, already plain (fonts.ts). */
  | { k: 'text'; x: number; y: number; text: string; font: FontStyle; size: number; color: string }
  | { k: 'rect'; x: number; y: number; w: number; h: number; fill?: string | undefined; stroke?: string | undefined; width?: number | undefined; radius?: number | undefined }
  | { k: 'line'; x1: number; y1: number; x2: number; y2: number; stroke: string; width: number; dash?: number[] | undefined }
  | { k: 'circle'; x: number; y: number; r: number; fill?: string | undefined; stroke?: string | undefined; width?: number | undefined }
  | { k: 'path'; points: [number, number][]; close: boolean; fill?: string | undefined; stroke?: string | undefined; width?: number | undefined; dash?: number[] | undefined; opacity?: number | undefined }
  | { k: 'image'; x: number; y: number; w: number; h: number; data: Uint8Array }
  /** What follows until `unclip` is cut to this box. */
  | { k: 'clip'; x: number; y: number; w: number; h: number }
  | { k: 'unclip' }
  /** A place that opens an address, or goes to an anchor of the document. */
  | { k: 'link'; x: number; y: number; w: number; h: number; uri?: string; anchor?: string };

export interface LaidPage { ops: Op[] }

export interface FileInfo {
  width: number;
  height: number;
  title: string;
  lang?: string | undefined;
  /** Where each anchor landed: its page (from 0) and its top. */
  anchors: Map<string, { page: number; y: number }>;
  bookmarks: { title: string; level: 1 | 2; page: number; y: number }[];
  maxBytes: number;
}

const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, ''));

function rgb(hex: string | undefined): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  const v = m ? parseInt(m[1]!, 16) : 0;
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}
const colour = (hex: string | undefined, op: 'rg' | 'RG') => `${rgb(hex).map((c) => num(Math.round(c * 1000) / 1000)).join(' ')} ${op}`;

/** A PDF string literal from bytes: the three characters that would end or escape it, escaped. */
function literal(codes: number[]): string {
  let s = '(';
  for (const c of codes) s += c === 0x28 || c === 0x29 || c === 0x5c ? `\\${String.fromCharCode(c)}` : String.fromCharCode(c);
  return `${s})`;
}

/** A text string of the file's own (a title, a bookmark): UTF-16 with its mark, as hex. */
function textString(s: string): string {
  const b = Buffer.from(`﻿${s}`, 'utf16le');
  for (let i = 0; i < b.length; i += 2) { const t = b[i]!; b[i] = b[i + 1]!; b[i + 1] = t; }
  return `<${b.toString('hex')}>`;
}

/** A rounded rectangle's path (the corners as quarter circles drawn with Bézier curves). */
function roundRect(x: number, y: number, w: number, h: number, r: number): string {
  const k = 0.5523 * r;
  return [
    `${num(x + r)} ${num(y)} m`, `${num(x + w - r)} ${num(y)} l`, `${num(x + w - r + k)} ${num(y)} ${num(x + w)} ${num(y + r - k)} ${num(x + w)} ${num(y + r)} c`,
    `${num(x + w)} ${num(y + h - r)} l`, `${num(x + w)} ${num(y + h - r + k)} ${num(x + w - r + k)} ${num(y + h)} ${num(x + w - r)} ${num(y + h)} c`,
    `${num(x + r)} ${num(y + h)} l`, `${num(x + r - k)} ${num(y + h)} ${num(x)} ${num(y + h - r + k)} ${num(x)} ${num(y + h - r)} c`,
    `${num(x)} ${num(y + r)} l`, `${num(x)} ${num(y + r - k)} ${num(x + r - k)} ${num(y)} ${num(x + r)} ${num(y)} c`, 'h',
  ].join(' ');
}

function circlePath(x: number, y: number, r: number): string {
  const k = 0.5523 * r;
  return [
    `${num(x + r)} ${num(y)} m`, `${num(x + r)} ${num(y + k)} ${num(x + k)} ${num(y + r)} ${num(x)} ${num(y + r)} c`,
    `${num(x - k)} ${num(y + r)} ${num(x - r)} ${num(y + k)} ${num(x - r)} ${num(y)} c`, `${num(x - r)} ${num(y - k)} ${num(x - k)} ${num(y - r)} ${num(x)} ${num(y - r)} c`,
    `${num(x + k)} ${num(y - r)} ${num(x + r)} ${num(y - k)} ${num(x + r)} ${num(y)} c`, 'h',
  ].join(' ');
}

const paint = (fill?: string, stroke?: string) => (fill && stroke ? 'B' : fill ? 'f' : 'S');

class Objects {
  private readonly bodies: (Buffer | null)[] = [];
  reserve(): number { this.bodies.push(null); return this.bodies.length; }
  set(id: number, text: string, stream?: Uint8Array): void {
    const head = Buffer.from(`${id} 0 obj\n${text}\n`, 'latin1');
    this.bodies[id - 1] = stream
      ? Buffer.concat([head, Buffer.from('stream\n', 'latin1'), stream, Buffer.from('\nendstream\nendobj\n', 'latin1')])
      : Buffer.concat([head, Buffer.from('endobj\n', 'latin1')]);
  }
  add(text: string, stream?: Uint8Array): number { const id = this.reserve(); this.set(id, text, stream); return id; }
  file(root: number, info: number, maxBytes: number): Uint8Array {
    const parts: Buffer[] = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
    const offsets: number[] = [];
    let at = parts[0]!.length;
    for (const b of this.bodies) {
      if (!b) throw new Error('pdf: an object reserved and never written');
      offsets.push(at);
      parts.push(b);
      at += b.length;
      if (at > maxBytes) throw new PdfError('bytes');
    }
    const xref = [`xref\n0 ${this.bodies.length + 1}\n`, '0000000000 65535 f \n', ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
    parts.push(Buffer.from(`${xref}trailer\n<< /Size ${this.bodies.length + 1} /Root ${root} 0 R /Info ${info} 0 R >>\nstartxref\n${at}\n%%EOF\n`, 'latin1'));
    return Buffer.concat(parts);
  }
}

const stream = (o: Objects, dict: string, data: Uint8Array) => o.add(`<< ${dict} /Length ${data.length} >>`, data);

export function writeFile(pages: LaidPage[], info: FileInfo): Uint8Array {
  const o = new Objects();
  const catalog = o.reserve();
  const tree = o.reserve();
  const pageIds = pages.map(() => o.reserve());
  const fonts = new Map<string, { id: number; key: string }>();
  const images = new Map<string, { id: number; key: string }>();
  const states = new Map<number, string>();
  const H = info.height;

  const fontKey = (s: FontStyle) => {
    const name = fontName(s);
    let f = fonts.get(name);
    if (!f) { f = { id: o.add(`<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`), key: `F${fonts.size + 1}` }; fonts.set(name, f); }
    return f.key;
  };
  const imageKey = (data: Uint8Array) => {
    const hash = createHash('sha256').update(data).digest('hex');
    let im = images.get(hash);
    if (!im) {
      const pic: PdfImage = readImage(data);
      const smask = pic.mask ? stream(o, `/Type /XObject /Subtype /Image /Width ${pic.width} /Height ${pic.height} ${pic.mask.dict}`, pic.mask.data) : 0;
      const id = stream(o, `/Type /XObject /Subtype /Image /Width ${pic.width} /Height ${pic.height} ${pic.dict}${smask ? ` /SMask ${smask} 0 R` : ''}`, pic.data);
      im = { id, key: `Im${images.size + 1}` };
      images.set(hash, im);
    }
    return im.key;
  };
  const stateKey = (alpha: number) => {
    const a = Math.round(Math.min(1, Math.max(0, alpha)) * 100);
    if (!states.has(a)) states.set(a, `GS${a}`);
    return states.get(a)!;
  };

  const linkRect = (l: { x: number; y: number; w: number; h: number }) => `[${num(l.x)} ${num(H - l.y - l.h)} ${num(l.x + l.w)} ${num(H - l.y)}]`;
  const dest = (anchor: string) => { const a = info.anchors.get(anchor); return a ? `[${pageIds[a.page]} 0 R /XYZ 0 ${num(H - a.y + 4)} null]` : null; };

  // Each page's content is written first; the page objects wait for the resources they share.
  const pageRes: { id: number; content: number; annots: string[] }[] = [];
  pages.forEach((page, index) => {
    const c: string[] = [];
    const annots: string[] = [];
    for (const op of page.ops) {
      switch (op.k) {
        case 'text':
          c.push(`BT /${fontKey(op.font)} ${num(op.size)} Tf ${colour(op.color, 'rg')} 1 0 0 1 ${num(op.x)} ${num(H - op.y)} Tm ${literal(bytesOf(op.text))} Tj ET`);
          break;
        case 'rect': {
          const y = H - op.y - op.h;
          const path = op.radius ? roundRect(op.x, y, op.w, op.h, Math.min(op.radius, op.w / 2, op.h / 2)) : `${num(op.x)} ${num(y)} ${num(op.w)} ${num(op.h)} re`;
          c.push(`q ${op.fill ? colour(op.fill, 'rg') : ''} ${op.stroke ? `${colour(op.stroke, 'RG')} ${num(op.width ?? 0.5)} w` : ''} ${path} ${paint(op.fill, op.stroke)} Q`);
          break;
        }
        case 'line':
          c.push(`q ${colour(op.stroke, 'RG')} ${num(op.width)} w ${op.dash ? `[${op.dash.map(num).join(' ')}] 0 d` : ''} ${num(op.x1)} ${num(H - op.y1)} m ${num(op.x2)} ${num(H - op.y2)} l S Q`);
          break;
        case 'circle':
          c.push(`q ${op.fill ? colour(op.fill, 'rg') : ''} ${op.stroke ? `${colour(op.stroke, 'RG')} ${num(op.width ?? 0.5)} w` : ''} ${circlePath(op.x, H - op.y, op.r)} ${paint(op.fill, op.stroke)} Q`);
          break;
        case 'path': {
          if (op.points.length < 2) break;
          const pts = op.points.map(([x, y], i) => `${num(x)} ${num(H - y)} ${i ? 'l' : 'm'}`).join(' ');
          const gs = op.opacity !== undefined && op.opacity < 1 ? `/${stateKey(op.opacity)} gs` : '';
          const how = op.close ? (op.fill && op.stroke ? 'b' : op.fill ? 'f' : 's') : 'S';
          c.push(`q ${gs} ${op.fill ? colour(op.fill, 'rg') : ''} ${op.stroke ? `${colour(op.stroke, 'RG')} ${num(op.width ?? 1)} w 1 J 1 j` : ''} ${op.dash ? `[${op.dash.map(num).join(' ')}] 0 d` : ''} ${pts} ${how} Q`);
          break;
        }
        case 'image':
          c.push(`q ${num(op.w)} 0 0 ${num(op.h)} ${num(op.x)} ${num(H - op.y - op.h)} cm /${imageKey(op.data)} Do Q`);
          break;
        case 'clip':
          c.push(`q ${num(op.x)} ${num(H - op.y - op.h)} ${num(op.w)} ${num(op.h)} re W n`);
          break;
        case 'unclip':
          c.push('Q');
          break;
        case 'link': {
          if (op.uri) annots.push(`<< /Type /Annot /Subtype /Link /Rect ${linkRect(op)} /Border [0 0 0] /A << /S /URI /URI ${literal(bytesOf(op.uri))} >> >>`);
          else if (op.anchor) { const d = dest(op.anchor); if (d) annots.push(`<< /Type /Annot /Subtype /Link /Rect ${linkRect(op)} /Border [0 0 0] /Dest ${d} >>`); }
          break;
        }
      }
    }
    const content = stream(o, '/Filter /FlateDecode', deflateSync(Buffer.from(c.join('\n'), 'latin1')));
    pageRes.push({ id: pageIds[index]!, content, annots });
  });

  const res = [
    `/Font << ${[...fonts.values()].map((f) => `/${f.key} ${f.id} 0 R`).join(' ')} >>`,
    images.size ? `/XObject << ${[...images.values()].map((i) => `/${i.key} ${i.id} 0 R`).join(' ')} >>` : '',
    states.size ? `/ExtGState << ${[...states].map(([a, k]) => `/${k} << /ca ${num(a / 100)} /CA ${num(a / 100)} >>`).join(' ')} >>` : '',
  ].filter(Boolean).join(' ');
  const resources = o.add(`<< ${res} >>`);
  for (const p of pageRes) {
    o.set(p.id, `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${num(info.width)} ${num(H)}] /Resources ${resources} 0 R /Contents ${p.content} 0 R${p.annots.length ? ` /Annots [${p.annots.join(' ')}]` : ''} >>`);
  }
  o.set(tree, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  const outlines = outlineTree(o, info, pageIds);
  o.set(catalog, `<< /Type /Catalog /Pages ${tree} 0 R${outlines ? ` /Outlines ${outlines} 0 R /PageMode /UseOutlines` : ''}${info.lang ? ` /Lang ${textString(info.lang)}` : ''} >>`);
  const infoId = o.add(`<< /Title ${textString(info.title)} >>`);
  return o.file(catalog, infoId, info.maxBytes);
}

/** The bookmarks: level-1 headings with their level-2 ones under them. */
function outlineTree(o: Objects, info: FileInfo, pageIds: number[]): number | null {
  if (!info.bookmarks.length) return null;
  const H = info.height;
  type Node = { title: string; page: number; y: number; kids: Node[]; id: number };
  const top: Node[] = [];
  for (const b of info.bookmarks) {
    const n: Node = { title: b.title, page: b.page, y: b.y, kids: [], id: o.reserve() };
    if (b.level === 2 && top.length) top[top.length - 1]!.kids.push(n);
    else top.push(n);
  }
  const root = o.reserve();
  const write = (list: Node[], parent: number) => {
    list.forEach((n, i) => {
      const links = [
        `/Parent ${parent} 0 R`, i > 0 ? `/Prev ${list[i - 1]!.id} 0 R` : '', i < list.length - 1 ? `/Next ${list[i + 1]!.id} 0 R` : '',
        n.kids.length ? `/First ${n.kids[0]!.id} 0 R /Last ${n.kids[n.kids.length - 1]!.id} 0 R /Count ${-n.kids.length}` : '',
      ].filter(Boolean).join(' ');
      o.set(n.id, `<< /Title ${textString(n.title)} ${links} /Dest [${pageIds[n.page]} 0 R /XYZ 0 ${num(H - n.y + 4)} null] >>`);
      write(n.kids, n.id);
    });
  };
  write(top, root);
  o.set(root, `<< /Type /Outlines /First ${top[0]!.id} 0 R /Last ${top[top.length - 1]!.id} 0 R /Count ${top.length} >>`);
  return root;
}
