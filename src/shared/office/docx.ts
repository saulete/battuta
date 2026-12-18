import { pushText, type Block, type Cell, type Doc, type Fmt, type Inline, type Para } from './model.ts';
import type { Package } from './package.ts';
import { BULLETS, MAX_CELLS, alternate, blipOf, flag, formatNumber, gapOf, mainPart, relOfType, relsOf, safeHref, xmlPart, type Rel } from './ooxml.ts';
import { find, findAll, isEl, kid, kidsOf, textOf, type El } from './xml.ts';

/**
 * Word documents (docx, docm, dotx, dotm): the body's text with headings, lists, tables and
 * pictures (spec 6). No layout: no columns, page breaks, positions, headers, footers
 * or notes. Tracked deletions are left out (the text reads as it would once accepted).
 */
interface Style { heading?: number; num?: { id: string; lvl: number }; basedOn?: string }
interface Level { fmt: string; text: string; start: number }
interface Ctx {
  rels: Map<string, Rel>;
  styles: Map<string, Style>;
  levels: Map<string, Map<number, Level>>;
  counters: Map<string, number[]>;
  maxBlocks: number;
  count: number;
  /** Table cells so far (`MAX_CELLS`). */
  cells: number;
  cut: boolean;
}

function headingOfName(name: string): number | undefined {
  const n = name.toLowerCase();
  if (n === 'title') return 1;
  const m = /^heading\s*([1-9])$/.exec(n);
  return m ? Math.min(6, Number(m[1])) : undefined;
}

function readStyles(xml: El | null): Map<string, Style> {
  const out = new Map<string, Style>();
  if (!xml) return out;
  for (const s of kidsOf(xml, 'w:style')) {
    const id = s.attrs['w:styleId'];
    if (!id) continue;
    const st: Style = {};
    const name = kid(s, 'w:name')?.attrs['w:val'];
    const ppr = kid(s, 'w:pPr');
    const outline = kid(ppr, 'w:outlineLvl')?.attrs['w:val'];
    st.heading = (name ? headingOfName(name) : undefined) ?? (outline !== undefined && Number(outline) < 9 ? Math.min(6, Number(outline) + 1) : undefined);
    const numPr = kid(ppr, 'w:numPr');
    const numId = kid(numPr, 'w:numId')?.attrs['w:val'];
    if (numId) st.num = { id: numId, lvl: Number(kid(numPr, 'w:ilvl')?.attrs['w:val'] ?? 0) || 0 };
    st.basedOn = kid(s, 'w:basedOn')?.attrs['w:val'];
    out.set(id, st);
  }
  return out;
}

/** The levels of each list (`w:num`, through its `w:abstractNum`, with start overrides). */
function readNumbering(xml: El | null): Map<string, Map<number, Level>> {
  const out = new Map<string, Map<number, Level>>();
  if (!xml) return out;
  const abstract = new Map<string, Map<number, Level>>();
  for (const a of kidsOf(xml, 'w:abstractNum')) {
    const levels = new Map<number, Level>();
    for (const l of kidsOf(a, 'w:lvl')) {
      levels.set(Number(l.attrs['w:ilvl'] ?? 0), {
        fmt: kid(l, 'w:numFmt')?.attrs['w:val'] ?? 'decimal',
        text: kid(l, 'w:lvlText')?.attrs['w:val'] ?? '',
        start: Number(kid(l, 'w:start')?.attrs['w:val'] ?? 1) || 1,
      });
    }
    abstract.set(a.attrs['w:abstractNumId'] ?? '', levels);
  }
  for (const n of kidsOf(xml, 'w:num')) {
    const base = abstract.get(kid(n, 'w:abstractNumId')?.attrs['w:val'] ?? '');
    if (!base) continue;
    const levels = new Map(base);
    for (const o of kidsOf(n, 'w:lvlOverride')) {
      const lvl = Number(o.attrs['w:ilvl'] ?? 0);
      const start = kid(o, 'w:startOverride')?.attrs['w:val'];
      const own = kid(o, 'w:lvl');
      const was = levels.get(lvl);
      if (own) levels.set(lvl, { fmt: kid(own, 'w:numFmt')?.attrs['w:val'] ?? was?.fmt ?? 'decimal', text: kid(own, 'w:lvlText')?.attrs['w:val'] ?? was?.text ?? '', start: Number(start ?? kid(own, 'w:start')?.attrs['w:val'] ?? was?.start ?? 1) || 1 });
      else if (was && start !== undefined) levels.set(lvl, { ...was, start: Number(start) || 1 });
    }
    out.set(n.attrs['w:numId'] ?? '', levels);
  }
  return out;
}

/** A style's value, looked up through `basedOn` (at most a few steps: a loop stops). */
function styled<K extends keyof Style>(ctx: Ctx, id: string | undefined, key: K): Style[K] | undefined {
  let cur = id;
  for (let i = 0; cur && i < 12; i++) {
    const s = ctx.styles.get(cur);
    if (!s) return undefined;
    if (s[key] !== undefined) return s[key];
    cur = s.basedOn;
  }
  return undefined;
}

function marker(ctx: Ctx, numId: string, lvl: number): string | undefined {
  const levels = ctx.levels.get(numId);
  if (!levels) return undefined;
  const def = levels.get(lvl);
  if (!def || def.fmt === 'none') return undefined;
  const counts = ctx.counters.get(numId) ?? [];
  counts[lvl] = (counts[lvl] ?? (def.start - 1)) + 1;
  counts.length = lvl + 1;
  ctx.counters.set(numId, counts);
  if (def.fmt === 'bullet') return BULLETS[lvl % BULLETS.length];
  const text = def.text.replace(/%([1-9])/g, (_, k: string) => {
    const i = Number(k) - 1;
    const l = levels.get(i);
    return formatNumber(counts[i] ?? l?.start ?? 1, l?.fmt ?? 'decimal');
  });
  return text.trim() || undefined;
}


function runFormat(rpr: El | undefined, base: Fmt): Fmt {
  const f: Fmt = { ...base };
  if (!rpr) return f;
  const on = (name: string) => kid(rpr, name);
  if (on('w:b')) { if (flag(on('w:b'))) f.b = true; else delete f.b; }
  if (on('w:i')) { if (flag(on('w:i'))) f.i = true; else delete f.i; }
  if (on('w:u')) { if (flag(on('w:u'))) f.u = true; else delete f.u; }
  if (flag(on('w:strike')) || flag(on('w:dstrike'))) f.s = true;
  const va = on('w:vertAlign')?.attrs['w:val'];
  if (va === 'superscript') f.sup = true;
  if (va === 'subscript') f.sub = true;
  return f;
}

/** What a run holds: text, tabs, breaks, pictures; text boxes go after the paragraph. */
function runInto(r: El, f: Fmt, out: Inline[], after: Block[], ctx: Ctx) {
  const fmt = runFormat(kid(r, 'w:rPr'), f);
  for (const k of r.kids) {
    if (!isEl(k)) continue;
    switch (k.name) {
      case 'w:t': pushText(out, textOf(k), fmt); break;
      case 'w:tab': case 'w:ptab': pushText(out, '\t', fmt); break;
      case 'w:br': case 'w:cr': out.push({ br: true }); break;
      case 'w:noBreakHyphen': pushText(out, '‑', fmt); break;
      case 'w:sym': break;
      case 'w:drawing': case 'w:pict': case 'w:object': drawing(k, out, after, ctx); break;
      case 'mc:AlternateContent': runInto({ name: 'w:r', attrs: {}, kids: alternate(k) }, fmt, out, after, ctx); break;
      default: break;
    }
  }
}

function drawing(el: El, out: Inline[], after: Block[], ctx: Ctx) {
  const img = blipOf(el, ctx.rels) ?? (() => {
    const id = find(el, 'v:imagedata')?.attrs['r:id'];
    const r = id ? ctx.rels.get(id) : undefined;
    return r && !r.external ? r.target : null;
  })();
  const doc = find(el, 'wp:docPr');
  if (img) out.push({ img, alt: doc?.attrs.descr || doc?.attrs.title || '' });
  else { const gap = gapOf(el); if (gap) out.push({ gap }); else if (el.name === 'w:object') out.push({ gap: 'object' }); }
  for (const box of findAll(el, 'w:txbxContent')) after.push(...blocksOf(box, ctx));
}

function inlineInto(el: El, f: Fmt, out: Inline[], after: Block[], ctx: Ctx) {
  for (const k of el.kids) {
    if (!isEl(k)) continue;
    switch (k.name) {
      case 'w:r': runInto(k, f, out, after, ctx); break;
      case 'w:hyperlink': {
        const r = k.attrs['r:id'] ? ctx.rels.get(k.attrs['r:id']) : undefined;
        const href = r?.external ? safeHref(r.target) : undefined;
        inlineInto(k, href ? { ...f, href } : f, out, after, ctx);
        break;
      }
      case 'w:ins': case 'w:moveTo': case 'w:smartTag': case 'w:customXml': case 'w:fldSimple': case 'w:bdo': case 'w:dir':
        inlineInto(k, f, out, after, ctx); break;
      case 'w:sdt': inlineInto(kid(k, 'w:sdtContent') ?? k, f, out, after, ctx); break;
      case 'mc:AlternateContent': inlineInto({ name: 'w:p', attrs: {}, kids: alternate(k) }, f, out, after, ctx); break;
      case 'm:oMath': case 'm:oMathPara': pushText(out, findAll(k, 'm:t').map(textOf).join(''), f); break;
      default: break;
    }
  }
}

function para(p: El, ctx: Ctx): Block[] {
  const ppr = kid(p, 'w:pPr');
  const style = kid(ppr, 'w:pStyle')?.attrs['w:val'];
  const outline = kid(ppr, 'w:outlineLvl')?.attrs['w:val'];
  const heading = outline !== undefined && Number(outline) < 9 ? Math.min(6, Number(outline) + 1) : styled(ctx, style, 'heading');
  const numPr = kid(ppr, 'w:numPr');
  const ownId = kid(numPr, 'w:numId')?.attrs['w:val'];
  const fromStyle = styled(ctx, style, 'num');
  const numId = ownId ?? fromStyle?.id;
  const lvl = Math.min(8, Number(kid(numPr, 'w:ilvl')?.attrs['w:val'] ?? fromStyle?.lvl ?? 0) || 0);
  const inl: Inline[] = [];
  const after: Block[] = [];
  inlineInto(p, {}, inl, after, ctx);
  const out: Para = { kind: 'p', inl };
  if (heading) out.heading = heading;
  if (numId && numId !== '0') {
    const m = marker(ctx, numId, lvl);
    if (m) out.marker = m;
    out.depth = lvl;
  }
  return [out, ...after];
}

function table(t: El, ctx: Ctx): Block {
  const rows: Cell[][] = [];
  const rowsOf = (el: El): El[] => kidsOf(el).flatMap((k) => (k.name === 'w:tr' ? [k] : k.name === 'w:sdt' || k.name === 'w:customXml' ? rowsOf(kid(k, 'w:sdtContent') ?? k) : []));
  const cellsOf = (el: El): El[] => kidsOf(el).flatMap((k) => (k.name === 'w:tc' ? [k] : k.name === 'w:sdt' || k.name === 'w:customXml' ? cellsOf(kid(k, 'w:sdtContent') ?? k) : []));
  for (const tr of rowsOf(t)) {
    if (ctx.cells >= MAX_CELLS) { ctx.cut = true; break; }
    const row: Cell[] = [];
    for (const tc of cellsOf(tr)) {
      if (++ctx.cells > MAX_CELLS) { ctx.cut = true; break; }
      const pr = kid(tc, 'w:tcPr');
      const span = Number(kid(pr, 'w:gridSpan')?.attrs['w:val'] ?? 1) || 1;
      const vm = kid(pr, 'w:vMerge');
      // The rest of a cell merged downwards is left empty (no layout).
      const merged = vm && vm.attrs['w:val'] !== 'restart';
      const cell: Cell = { blocks: merged ? [] : blocksOf(tc, ctx) };
      if (span > 1) cell.span = Math.min(span, 1000);
      row.push(cell);
    }
    rows.push(row);
  }
  return { kind: 'table', rows };
}

function blocksOf(container: El, ctx: Ctx): Block[] {
  const out: Block[] = [];
  for (const k of container.kids) {
    if (!isEl(k)) continue;
    if (ctx.count >= ctx.maxBlocks) { ctx.cut = true; break; }
    switch (k.name) {
      case 'w:p': { const b = para(k, ctx); ctx.count += b.length; out.push(...b); break; }
      case 'w:tbl': ctx.count++; out.push(table(k, ctx)); break;
      case 'w:sdt': out.push(...blocksOf(kid(k, 'w:sdtContent') ?? k, ctx)); break;
      case 'w:customXml': case 'w:ins': case 'w:moveTo': case 'w:smartTag': out.push(...blocksOf(k, ctx)); break;
      case 'mc:AlternateContent': out.push(...blocksOf({ name: 'w:body', attrs: {}, kids: alternate(k) }, ctx)); break;
      default: break;
    }
  }
  return out;
}

export async function readDocx(pkg: Package, opts: { maxBlocks?: number } = {}): Promise<Doc> {
  const main = await mainPart(pkg, 'word/document.xml');
  const rels = await relsOf(pkg, main);
  const styles = relOfType(rels, '/styles');
  const numbering = relOfType(rels, '/numbering');
  const ctx: Ctx = {
    rels,
    styles: readStyles(styles ? await xmlPart(pkg, styles) : null),
    levels: readNumbering(numbering ? await xmlPart(pkg, numbering) : null),
    counters: new Map(),
    maxBlocks: opts.maxBlocks ?? 50_000,
    count: 0,
    cells: 0,
    cut: false,
  };
  const doc = await xmlPart(pkg, main);
  const body = doc ? kid(doc, 'w:body') : undefined;
  const blocks = body ? blocksOf(body, ctx) : [];
  return { blocks, cut: ctx.cut };
}
