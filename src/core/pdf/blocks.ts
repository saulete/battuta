import { plain, widthOf, type Family } from './fonts.ts';
import { imageSize } from './images.ts';
import type { Box } from './layout.ts';
import { drawLines, heightOf, INK, looksOf, MUTED, wrap, type Line, type Look } from './text.ts';
import type { PdfBlock, PdfShape, PdfText } from './types.ts';
import type { Op } from './writer.ts';

/**
 * Each block of a document as boxes for the pages (layout.ts): text by its lines, so a paragraph may
 * go on over the page; a table by its rows; a picture or a drawing whole, scaled to fit the text's
 * width and a page's height.
 */

export interface Env {
  /** The text's left edge and width, and how tall a page's text can be. */
  x: number;
  width: number;
  room: number;
  family: Family;
}

const RULE = '#cccccc';
const LIGHT = '#e3e3e3';
const SIZES = { small: 8.8, normal: 10.5, large: 12.5 };
const TABLE = { small: 8.2, normal: 9.4 };

const look = (env: Env, o: Partial<Omit<Look, 'sup'>> = {}): Omit<Look, 'sup'> => ({ family: env.family, bold: false, italic: false, size: SIZES.normal, color: INK, ...o });
const lines = (t: PdfText, l: Omit<Look, 'sup'>, width: number, lead?: number) => wrap(looksOf(t, l), width, lead);

/** Lines as boxes of their own (a paragraph that may cross a page), the first tied to the next. */
function lineBoxes(ls: Line[], x: number, width: number, before: number, align: 'left' | 'center' | 'right' = 'left'): Box[] {
  return ls.map((l, i) => ({
    h: l.height, before: i === 0 ? before : 0, keepNext: i === 0 && ls.length > 1,
    draw: (d, y) => drawLines(d.ops, [l], x, y, width, align),
  }));
}

export function boxesOf(b: PdfBlock, env: Env): Box[] {
  switch (b.type) {
    case 'title': {
      const ls = lines(b.text, look(env, { size: b.size === 'medium' ? 20 : 28 }), env.width, 1.15);
      return [{ h: heightOf(ls), before: 0, draw: (d, y) => drawLines(d.ops, ls, env.x, y, env.width) }];
    }
    case 'heading': {
      const size = b.level === 1 ? 18 : b.level === 2 ? 13.5 : 11;
      const text = b.number ? `${b.number}  ${b.text}` : b.text;
      const ls = lines(text, look(env, { size, bold: b.level > 1 }), env.width, 1.25);
      const after = b.level === 1 ? 10 : 5;
      return [{
        h: heightOf(ls) + after, before: b.level === 1 ? 6 : b.level === 2 ? 16 : 11, keepNext: true, newPage: b.level === 1,
        ...(b.anchor ? { anchor: b.anchor } : {}),
        ...(b.bookmark && b.level < 3 ? { bookmark: { title: plain(text), level: b.level as 1 | 2 } } : {}),
        draw: (d, y) => drawLines(d.ops, ls, env.x, y, env.width),
      }];
    }
    case 'paragraph': {
      const ls = lines(b.text, look(env, { size: SIZES[b.size ?? 'normal'], italic: b.italic ?? false, color: b.tone === 'muted' ? MUTED : INK }), env.width);
      return lineBoxes(ls, env.x, env.width, 6, b.align);
    }
    case 'notice': {
      const pad = 8;
      const ls = lines(b.text, look(env, { family: 'sans', size: 8.8 }), env.width - pad * 2, 1.45);
      const h = heightOf(ls) + pad * 2;
      return [{
        h, before: 10,
        draw: (d, y) => { d.ops.push({ k: 'rect', x: env.x, y, w: env.width, h, stroke: '#999999', width: 0.6 }); drawLines(d.ops, ls, env.x + pad, y + pad, env.width - pad * 2); },
      }];
    }
    case 'list': {
      const size = SIZES[b.size ?? 'normal'];
      const l = look(env, { size });
      const marks = b.items.map((_, i) => (b.ordered ? `${i + 1}.` : '•'));
      const indent = Math.max(...marks.map((m) => widthOf(m, l, size)), 4) + 7;
      return b.items.flatMap((item, i) => {
        const ls = lines(item, l, env.width - indent);
        return ls.map((ln, k): Box => ({
          h: ln.height, before: k === 0 ? (i === 0 ? 6 : 2.5) : 0, keepNext: k === 0 && ls.length > 1,
          draw: (d, y) => {
            if (k === 0) d.ops.push({ k: 'text', x: env.x, y: y + ln.base, text: marks[i]!, font: l, size, color: MUTED });
            drawLines(d.ops, [ln], env.x + indent, y, env.width - indent);
          },
        }));
      });
    }
    case 'fields': {
      const size = b.size === 'small' ? 8.4 : 9.4;
      const labelW = env.width * 0.32;
      const gap = 10;
      return b.rows.map((r, i): Box => {
        const lab = lines(r.label, look(env, { family: 'sans', size, color: MUTED }), labelW - gap);
        const val = lines(r.value, look(env, { family: 'sans', size }), env.width - labelW);
        return {
          h: Math.max(heightOf(lab), heightOf(val)), before: i === 0 ? 8 : 2,
          draw: (d, y) => { drawLines(d.ops, lab, env.x, y, labelW - gap); drawLines(d.ops, val, env.x + labelW, y, env.width - labelW); },
        };
      });
    }
    case 'table': return tableBoxes(b, env);
    case 'image': {
      const size = imageSize(b.data);
      const cap = b.caption ? lines(b.caption, look(env, { family: 'sans', size: 8.4, color: MUTED }), env.width) : [];
      const capH = cap.length ? heightOf(cap) + 4 : 0;
      const s = Math.min(1, (b.width ?? size.width) / size.width, env.width / size.width, (env.room - capH - 10) / size.height);
      const w = size.width * s;
      const h = size.height * s;
      return [{
        h: h + capH, before: 10,
        draw: (d, y) => { d.ops.push({ k: 'image', x: env.x, y, w, h, data: b.data }); drawLines(d.ops, cap, env.x, y + h + 4, env.width); },
      }];
    }
    case 'drawing': {
      const cap = b.caption ? lines(b.caption, look(env, { family: 'sans', size: 8.4, color: MUTED }), env.width) : [];
      const capH = cap.length ? heightOf(cap) + 4 : 0;
      const s = Math.min(1, env.width / b.width, (env.room - capH - 10) / b.height);
      const w = b.width * s;
      const h = b.height * s;
      return [{
        h: h + capH, before: 10,
        draw: (d, y) => {
          d.ops.push({ k: 'clip', x: env.x, y, w, h });
          for (const sh of b.shapes) shape(d.ops, sh, env.x, y, s);
          d.ops.push({ k: 'unclip' });
          drawLines(d.ops, cap, env.x, y + h + 4, env.width);
        },
      }];
    }
    case 'contents': return contentsBoxes(b.entries, env);
    case 'space': return [{ h: Math.max(0, b.size), before: 0, draw: () => {} }];
    case 'rule': return [{ h: 6, before: 6, draw: (d, y) => d.ops.push({ k: 'line', x1: env.x, y1: y + 3, x2: env.x + env.width, y2: y + 3, stroke: RULE, width: 0.6 }) }];
    case 'pageBreak': return [{ h: 0, before: 0, pageBreak: true, draw: () => {} }];
    case 'keep': {
      const inner = b.blocks.flatMap((x) => boxesOf(x, env));
      return inner.map((x, i) => (i < inner.length - 1 ? { ...x, keepNext: true } : x));
    }
  }
}

/** A shape of a drawing, from its box's corner and at its scale. */
function shape(ops: Op[], sh: PdfShape, x0: number, y0: number, s: number): void {
  const X = (x: number) => x0 + x * s;
  const Y = (y: number) => y0 + y * s;
  const W = (w: number | undefined) => (w === undefined ? undefined : Math.max(0.25, w * s));
  switch (sh.kind) {
    case 'line': ops.push({ k: 'line', x1: X(sh.x1), y1: Y(sh.y1), x2: X(sh.x2), y2: Y(sh.y2), stroke: sh.stroke ?? INK, width: W(sh.width ?? 1)!, dash: sh.dash }); break;
    case 'rect': ops.push({ k: 'rect', x: X(sh.x), y: Y(sh.y), w: sh.w * s, h: sh.h * s, fill: sh.fill, stroke: sh.stroke, width: W(sh.width), radius: sh.radius === undefined ? undefined : sh.radius * s }); break;
    case 'circle': ops.push({ k: 'circle', x: X(sh.x), y: Y(sh.y), r: sh.r * s, fill: sh.fill, stroke: sh.stroke, width: W(sh.width) }); break;
    case 'path': ops.push({ k: 'path', points: sh.points.map(([x, y]) => [X(x), Y(y)]), close: sh.close ?? false, fill: sh.fill, stroke: sh.stroke, width: W(sh.width), dash: sh.dash, opacity: sh.opacity }); break;
    case 'image': ops.push({ k: 'image', x: X(sh.x), y: Y(sh.y), w: sh.w * s, h: sh.h * s, data: sh.data }); break;
    case 'text': {
      const size = (sh.size ?? 9) * s;
      const font = { family: sh.font ?? 'sans', bold: sh.bold ?? false, italic: false } as const;
      const text = plain(sh.text).replace(/\n/g, ' ');
      const w = widthOf(text, font, size);
      const x = sh.align === 'center' ? X(sh.x) - w / 2 : sh.align === 'right' ? X(sh.x) - w : X(sh.x);
      ops.push({ k: 'text', x, y: Y(sh.y), text, font, size, color: sh.fill ?? INK });
      break;
    }
  }
}

function tableBoxes(b: Extract<PdfBlock, { type: 'table' }>, env: Env): Box[] {
  const size = TABLE[b.size ?? 'small'];
  const padX = 4;
  const padY = 3;
  const total = b.columns.reduce((n, c) => n + Math.max(0.01, c.weight), 0) || 1;
  const widths = b.columns.map((c) => (env.width * Math.max(0.01, c.weight)) / total);
  const xs = widths.map((_, i) => env.x + widths.slice(0, i).reduce((n, w) => n + w, 0));
  const cellLines = (row: PdfText[], bold: boolean) => widths.map((w, i) => lines(row[i] ?? '', look(env, { family: 'sans', size, bold }), w - padX * 2, 1.3));
  const rowBox = (cells: Line[][], rule: string, header?: Box): Box => {
    const h = Math.max(...cells.map(heightOf), size * 1.3) + padY * 2;
    return {
      h, before: 0, ...(header ? { header } : {}),
      draw: (d, y) => {
        cells.forEach((ls, i) => drawLines(d.ops, ls, xs[i]! + padX, y + padY, widths[i]! - padX * 2, b.columns[i]?.align === 'right' ? 'right' : 'left'));
        d.ops.push({ k: 'line', x1: env.x, y1: y + h, x2: env.x + env.width, y2: y + h, stroke: rule, width: rule === LIGHT ? 0.5 : 0.8 });
      },
    };
  };
  const head = b.header ? rowBox(cellLines(b.header, true), '#999999') : undefined;
  const out: Box[] = [];
  if (head) out.push({ ...head, before: 8, keepNext: b.rows.length > 0 });
  const most = env.room - (head?.h ?? 0) - padY * 2 - 2;
  b.rows.forEach((row, r) => {
    const cells = cellLines(row, false);
    const first = (x: Box): Box => (r === 0 && !head ? { ...x, before: 8 } : x);
    if (Math.max(...cells.map(heightOf)) <= most) { out.push(first(rowBox(cells, LIGHT, head))); return; }
    // A row taller than a page goes on in slices, each cell's lines in the same order.
    const at = cells.map(() => 0);
    while (cells.some((ls, i) => at[i]! < ls.length)) {
      const slice = cells.map((ls, i) => {
        const taken: Line[] = [];
        let h = 0;
        while (at[i]! < ls.length && (h + ls[at[i]!]!.height <= most || !taken.length)) { h += ls[at[i]!]!.height; taken.push(ls[at[i]!]!); at[i]!++; }
        return taken;
      });
      out.push(first(rowBox(slice, LIGHT, head)));
    }
  });
  return out;
}

const NUMBER_W = 30;

function contentsBoxes(entries: Extract<PdfBlock, { type: 'contents' }>['entries'], env: Env): Box[] {
  return entries.map((e, i) => {
    const size = e.level === 1 ? 10.2 : 9.6;
    const indent = e.level === 1 ? 0 : 16;
    const l = look(env, { family: 'sans', size, bold: e.level === 1 });
    const runs = [{ text: e.text }, ...(e.note ? [{ text: ` · ${e.note}`, tone: 'muted' as const, bold: false }] : [])];
    const width = env.width - indent - NUMBER_W - 8;
    const ls = lines(runs, l, width, 1.35);
    const h = heightOf(ls);
    return {
      h, before: e.level === 1 && i > 0 ? 7 : 1.5,
      draw: (d, y) => {
        drawLines(d.ops, ls, env.x + indent, y, width);
        const page = d.pageOf(e.anchor);
        const last = ls[ls.length - 1]!;
        const base = y + h - last.height + last.base;
        if (page !== null) {
          const n = String(page + 1);
          const nw = widthOf(n, l, size);
          d.ops.push({ k: 'text', x: env.x + env.width - nw, y: base, text: n, font: l, size, color: INK });
          // Dotted leaders from the text's end to the number.
          const from = env.x + indent + last.w + 6;
          const to = env.x + env.width - NUMBER_W;
          if (to > from) d.ops.push({ k: 'line', x1: from, y1: base, x2: to, y2: base, stroke: '#aaaaaa', width: 0.6, dash: [0.6, 2.4] });
          d.ops.push({ k: 'link', x: env.x, y, w: env.width, h, anchor: e.anchor });
        }
      },
    };
  });
}
