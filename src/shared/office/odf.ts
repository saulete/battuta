import { FLAGS, pushText, type Block, type Cell, type Deck, type Doc, type Fmt, type Inline, type Para, type SheetPage, type SheetRow, type Slide, type Workbook } from './model.ts';
import { PackageError, joinPath, type Package } from './package.ts';
import { BULLETS, MAX_CELLS, clip, formatNumber, safeHref } from './ooxml.ts';
import { MAX_COLS } from './xlsx.ts';
import { isEl, kid, kidsOf, parseXml, scanXml, textOf, type El } from './xml.ts';

/**
 * OpenDocument (ISO/IEC 26300): Writer (odt, ott), Calc (ods, ots) and Impress (odp, otp), from
 * `content.xml` and the styles (spec 6). The same text code serves the three.
 */
interface TextStyle { b?: true; i?: true; u?: true; s?: true; sup?: true; sub?: true; parent?: string; heading?: number }
interface ListLevel { bullet: boolean; fmt: string; prefix: string; suffix: string; start: number }
interface Ctx {
  styles: Map<string, TextStyle>;
  lists: Map<string, Map<number, ListLevel>>;
  maxBlocks: number;
  /** Table cells so far, repeated ones included (`MAX_CELLS`). */
  cells: number;
  count: number;
  cut: boolean;
}

function readStyles(roots: El[], ctx: Ctx) {
  for (const root of roots) {
    for (const group of ['office:styles', 'office:automatic-styles']) {
      for (const s of kidsOf(kid(root, group))) {
        if (s.name === 'style:style') {
          const p = kid(s, 'style:text-properties');
          const st: TextStyle = {};
          if (p) {
            if (/^(bold|[6-9]00)$/.test(p.attrs['fo:font-weight'] ?? '')) st.b = true;
            if (/^(italic|oblique)$/.test(p.attrs['fo:font-style'] ?? '')) st.i = true;
            const ul = p.attrs['style:text-underline-style'];
            if (ul && ul !== 'none') st.u = true;
            const lt = p.attrs['style:text-line-through-style'];
            if (lt && lt !== 'none') st.s = true;
            const pos = p.attrs['style:text-position'] ?? '';
            if (/^super|^[1-9]/.test(pos)) st.sup = true;
            else if (/^sub|^-/.test(pos)) st.sub = true;
          }
          const parent = s.attrs['style:parent-style-name'];
          if (parent) st.parent = parent;
          const name = (s.attrs['style:display-name'] ?? s.attrs['style:name'] ?? '').replace(/_20_/g, ' ').toLowerCase();
          const m = /^heading ([1-9])$/.exec(name);
          if (m) st.heading = Math.min(6, Number(m[1]));
          else if (name === 'title') st.heading = 1;
          const level = s.attrs['style:default-outline-level'];
          if (!st.heading && level) st.heading = Math.min(6, Number(level) || 1);
          ctx.styles.set(s.attrs['style:name'] ?? '', st);
        } else if (s.name === 'text:list-style') {
          const levels = new Map<number, ListLevel>();
          for (const l of kidsOf(s)) {
            const n = Number(l.attrs['text:level'] ?? 1) - 1;
            if (l.name === 'text:list-level-style-bullet') levels.set(n, { bullet: true, fmt: '', prefix: '', suffix: '', start: 1 });
            else if (l.name === 'text:list-level-style-number') levels.set(n, { bullet: false, fmt: l.attrs['style:num-format'] ?? '1', prefix: l.attrs['style:num-prefix'] ?? '', suffix: l.attrs['style:num-suffix'] ?? '', start: Number(l.attrs['text:start-value'] ?? 1) || 1 });
          }
          ctx.lists.set(s.attrs['style:name'] ?? '', levels);
        }
      }
    }
  }
}

/** A style's value through its parents (a loop stops). */
function styled<K extends keyof TextStyle>(ctx: Ctx, name: string | undefined, key: K): TextStyle[K] | undefined {
  let cur = name;
  for (let i = 0; cur && i < 12; i++) {
    const s = ctx.styles.get(cur);
    if (!s) return undefined;
    if (s[key] !== undefined) return s[key];
    cur = s.parent;
  }
  return undefined;
}

function inlineInto(el: El, f: Fmt, out: Inline[], after: Block[], ctx: Ctx, base: string) {
  for (const k of el.kids) {
    if (!isEl(k)) {
      // Runs of white space are one space in ODF; `text:s` writes the others.
      pushText(out, k.replace(/[ \t\r\n]+/g, ' '), f);
      continue;
    }
    switch (k.name) {
      case 'text:span': {
        const st = k.attrs['text:style-name'];
        const g: Fmt = { ...f };
        for (const key of FLAGS) if (styled(ctx, st, key)) g[key] = true;
        inlineInto(k, g, out, after, ctx, base);
        break;
      }
      case 'text:a': {
        const href = safeHref(k.attrs['xlink:href']);
        inlineInto(k, href ? { ...f, href } : f, out, after, ctx, base);
        break;
      }
      case 'text:s': pushText(out, ' '.repeat(Math.min(100, Number(k.attrs['text:c'] ?? 1) || 1)), f); break;
      case 'text:tab': pushText(out, '\t', f); break;
      case 'text:line-break': out.push({ br: true }); break;
      case 'draw:frame': frame(k, out, after, ctx, base); break;
      case 'draw:a': inlineInto(k, f, out, after, ctx, base); break;
      case 'office:annotation': case 'office:annotation-end': case 'text:note': case 'text:tracked-changes': case 'text:bookmark':
      case 'text:bookmark-start': case 'text:bookmark-end': case 'text:soft-page-break': case 'text:change': case 'text:change-start': case 'text:change-end':
        break;
      default: inlineInto(k, f, out, after, ctx, base); break;
    }
  }
}

/** A frame: a picture, or a text box whose content goes after the paragraph. */
function frame(el: El, out: Inline[], after: Block[], ctx: Ctx, base: string) {
  const img = kid(el, 'draw:image');
  const href = img?.attrs['xlink:href'];
  const alt = textOf(kid(el, 'svg:desc') ?? kid(el, 'svg:title') ?? { name: '', attrs: {}, kids: [] }) || el.attrs['draw:name'] || '';
  if (href && !/^[a-z][a-z0-9+.-]*:/i.test(href)) out.push({ img: joinPath(base, href), alt });
  else if (kid(el, 'draw:object') || kid(el, 'draw:object-ole')) out.push({ gap: 'object' });
  const box = kid(el, 'draw:text-box');
  if (box) after.push(...blocksOf(box, ctx, base));
}

function para(el: El, ctx: Ctx, base: string, list?: { marker?: string; depth: number }): Block[] {
  const inl: Inline[] = [];
  const after: Block[] = [];
  const style = el.attrs['text:style-name'];
  inlineInto(el, {}, inl, after, ctx, base);
  // Leading and trailing spaces of a paragraph are not shown.
  const first = inl[0];
  if (first && 'text' in first) first.text = first.text.replace(/^ +/, '');
  const p: Para = { kind: 'p', inl };
  const heading = el.name === 'text:h' ? Math.min(6, Number(el.attrs['text:outline-level'] ?? 1) || 1) : styled(ctx, style, 'heading');
  if (heading) p.heading = heading;
  if (list) { if (list.marker) p.marker = list.marker; p.depth = list.depth; }
  return [p, ...after];
}

function list(el: El, ctx: Ctx, base: string, depth: number, styleName: string | undefined, out: Block[]) {
  const name = el.attrs['text:style-name'] ?? styleName;
  const level = ctx.lists.get(name ?? '')?.get(depth);
  let n = (level?.start ?? 1) - 1;
  for (const item of kidsOf(el)) {
    if (item.name !== 'text:list-item' && item.name !== 'text:list-header') continue;
    const counted = item.name === 'text:list-item';
    if (counted) n = item.attrs['text:start-value'] ? Number(item.attrs['text:start-value']) : n + 1;
    let first = counted;
    for (const k of kidsOf(item)) {
      if (k.name === 'text:list') { list(k, ctx, base, depth + 1, name, out); continue; }
      if (k.name !== 'text:p' && k.name !== 'text:h') { out.push(...blocksOf({ name: 'x', attrs: {}, kids: [k] }, ctx, base)); continue; }
      const marker = first ? (!level || level.bullet ? BULLETS[depth % BULLETS.length] : `${level.prefix}${formatNumber(n, level.fmt)}${level.suffix}`) : undefined;
      first = false;
      const b = para(k, ctx, base, { marker, depth });
      ctx.count += b.length;
      out.push(...b);
    }
  }
}

const MAX_TABLE_ROWS = 10_000;

/** ODF repeats rows and cells by count (a million empty rows is common): capped, and trimmed. */
function table(el: El, ctx: Ctx, base: string): Block {
  const rows: Cell[][] = [];
  let empty = 0;
  const rowsOf = (e: El): El[] => kidsOf(e).flatMap((k) => (k.name === 'table:table-row' ? [k] : /^table:table-(header-)?rows$|^table:table-row-group$/.test(k.name) ? rowsOf(k) : []));
  for (const tr of rowsOf(el)) {
    if (ctx.cells >= MAX_CELLS) { ctx.cut = true; break; }
    const row: Cell[] = [];
    for (const tc of kidsOf(tr)) {
      if (tc.name !== 'table:table-cell') continue;
      const times = Math.min(Number(tc.attrs['table:number-columns-repeated'] ?? 1) || 1, MAX_COLS);
      const span = Number(tc.attrs['table:number-columns-spanned'] ?? 1) || 1;
      // Read once, however many times it repeats.
      const cell: Cell = { blocks: blocksOf(tc, ctx, base) };
      if (span > 1) cell.span = Math.min(span, MAX_COLS);
      for (let i = 0; i < times && row.length < MAX_COLS; i++) row.push(cell);
    }
    while (row.length && row[row.length - 1]!.blocks.length === 0) row.pop();
    const times = Math.min(Number(tr.attrs['table:number-rows-repeated'] ?? 1) || 1, MAX_TABLE_ROWS);
    // Empty rows only count once something comes after them (the trailing ones never do).
    if (!row.length) { empty += times; continue; }
    for (let i = 0; i < empty + times && rows.length < MAX_TABLE_ROWS && ctx.cells < MAX_CELLS; i++) {
      const r = i < empty ? [] : row;
      rows.push(r);
      ctx.cells += Math.max(1, r.length);
    }
    empty = 0;
    if (rows.length >= MAX_TABLE_ROWS || ctx.cells >= MAX_CELLS) { ctx.cut = true; break; }
  }
  return { kind: 'table', rows };
}

function blocksOf(container: El, ctx: Ctx, base: string): Block[] {
  const out: Block[] = [];
  for (const k of container.kids) {
    if (!isEl(k)) continue;
    if (ctx.count >= ctx.maxBlocks) { ctx.cut = true; break; }
    switch (k.name) {
      case 'text:p': case 'text:h': { const b = para(k, ctx, base); ctx.count += b.length; out.push(...b); break; }
      case 'text:list': list(k, ctx, base, 0, undefined, out); break;
      case 'table:table': ctx.count++; out.push(table(k, ctx, base)); break;
      case 'text:section': case 'text:index-body': case 'text:table-of-content': case 'text:alphabetical-index': case 'text:illustration-index':
        out.push(...blocksOf(k, ctx, base)); break;
      case 'draw:frame': { const inl: Inline[] = []; const after: Block[] = []; frame(k, inl, after, ctx, base); if (inl.length) out.push({ kind: 'p', inl }); out.push(...after); break; }
      default: break;
    }
  }
  return out;
}

async function contentOf(pkg: Package): Promise<{ content: El; ctx: Ctx }> {
  const got = await pkg.text('content.xml');
  if (!got) throw new PackageError('not-office');
  const content = parseXml(got.text);
  const stylesXml = await pkg.text('styles.xml', { max: 8 * 1024 * 1024 });
  const ctx: Ctx = { styles: new Map(), lists: new Map(), maxBlocks: 50_000, count: 0, cells: 0, cut: false };
  readStyles([...(stylesXml ? [parseXml(stylesXml.text)] : []), content], ctx);
  return { content, ctx };
}

export async function readOdt(pkg: Package): Promise<Doc> {
  const { content, ctx } = await contentOf(pkg);
  const body = kid(kid(content, 'office:body'), 'office:text');
  return { blocks: body ? blocksOf(body, ctx, '') : [], cut: ctx.cut };
}

export async function readOdp(pkg: Package): Promise<Deck> {
  const { content, ctx } = await contentOf(pkg);
  const pres = kid(kid(content, 'office:body'), 'office:presentation');
  const slides: Slide[] = [];
  const shapes = (el: El, slide: Slide) => {
    for (const k of kidsOf(el)) {
      if (k.name === 'draw:g') { shapes(k, slide); continue; }
      if (k.name === 'presentation:notes') continue;
      const cls = k.attrs['presentation:class'];
      const blocks = k.name === 'draw:frame'
        ? (() => { const inl: Inline[] = []; const after: Block[] = []; frame(k, inl, after, ctx, ''); const t = kid(k, 'table:table'); return [...(inl.length ? [{ kind: 'p', inl } as Para] : []), ...after, ...(t ? [table(t, ctx, '')] : [])]; })()
        : blocksOf(k, ctx, '');
      if (cls === 'title' && !slide.title) { slide.title = blocks.map((b) => (b.kind === 'p' ? b.inl.map((x) => ('text' in x ? x.text : ' ')).join('') : '')).join(' ').trim(); continue; }
      slide.blocks.push(...blocks);
    }
  };
  for (const page of kidsOf(pres, 'draw:page')) {
    const slide: Slide = { title: '', blocks: [] };
    shapes(page, slide);
    slides.push(slide);
  }
  return { slides, total: slides.length };
}

/** A Calc workbook: the sheet names, then one sheet's rows read by scanning, up to `maxRows`. */
export async function readOds(pkg: Package): Promise<Workbook> {
  const got = await pkg.text('content.xml', { partial: true });
  if (!got) throw new PackageError('not-office');
  const xml = got.text;
  const sheets: { name: string }[] = [];
  let depth = 0;
  scanXml(xml, {
    // An empty `<table:table/>` gets its close at once: it counts as opened too.
    open(name, a) { if (name === 'table:table') { if (depth === 0) sheets.push({ name: a['table:name'] ?? '' }); depth++; } },
    close(name) { if (name === 'table:table') depth--; },
  });
  return { sheets, read: async (index, maxRows) => readOdsSheet(xml, got.cut, index, maxRows) };
}

function readOdsSheet(xml: string, cut: boolean, index: number, maxRows: number): SheetPage {
  const rows: SheetRow[] = [];
  let sheet = -1;
  let depth = 0; // nested tables (inside a cell) are part of the cell's text
  let emptyTable = false;
  let rowNo = 0;
  let more = false;
  let wide = false;
  let cols = 0;
  let row: { cells: SheetRow['cells']; times: number } | null = null;
  let cell: { times: number; num: boolean; text: string; paras: number } | null = null;
  /** Empty rows are only added when something comes after them. */
  let pendingEmpty = 0;
  let done = false;
  const flushEmpty = () => {
    for (let i = 0; i < pendingEmpty && rows.length < maxRows; i++) rows.push({ n: ++rowNo, cells: [] });
    if (pendingEmpty && rows.length >= maxRows) more = true;
    pendingEmpty = 0;
  };
  scanXml(xml, {
    open(name, a, empty) {
      if (name === 'table:table') {
        // Every table counts its depth (one in a cell of another sheet too); only top ones are sheets.
        if (depth === 0) sheet++;
        if (sheet > index) return false;
        if (empty) emptyTable = true; else depth++;
        return;
      }
      // Inside a table in a cell: its paragraphs are lines of the cell.
      if (cell && sheet === index && depth > 1) { if (name === 'text:p' && cell.paras++) cell.text += '\n'; return; }
      if (sheet !== index || depth !== 1) return;
      if (name === 'table:table-row') {
        row = { cells: [], times: Math.max(1, Number(a['table:number-rows-repeated'] ?? 1) || 1) };
        if (empty) { pendingEmpty += row.times; row = null; }
      } else if ((name === 'table:table-cell' || name === 'table:covered-table-cell') && row) {
        const times = Math.max(1, Number(a['table:number-columns-repeated'] ?? 1) || 1);
        const type = a['office:value-type'] ?? '';
        cell = { times, num: ['float', 'percentage', 'currency', 'date', 'time'].includes(type), text: '', paras: 0 };
        if (empty) endCell();
      } else if (name === 'text:p' && cell) {
        if (cell.paras++) cell.text += '\n';
      } else if (name === 'text:s' && cell) cell.text += ' '.repeat(Math.min(100, Number(a['text:c'] ?? 1) || 1));
      else if (name === 'text:tab' && cell) cell.text += '\t';
    },
    close(name) {
      if (name === 'table:table') {
        // The close an empty `<table:table/>` gets right after its open changes no depth.
        if (emptyTable) emptyTable = false; else if (depth > 0) depth--;
        if (sheet === index && depth === 0) { done = true; return false; }
        return;
      }
      if (sheet !== index || depth !== 1) return;
      if ((name === 'table:table-cell' || name === 'table:covered-table-cell') && cell) endCell();
      else if (name === 'table:table-row' && row && endRow() === false) return false;
    },
    text(t) { if (cell && sheet === index && depth >= 1) cell.text += t; },
  });
  function endCell() {
    if (!row || !cell) return;
    const value = cell.text;
    for (let i = 0; i < cell.times; i++) {
      if (row.cells.length >= MAX_COLS) { if (value) wide = true; break; }
      row.cells.push(value ? { v: clip(value), ...(cell.num ? { num: true as const } : {}) } : null);
    }
    cell = null;
  }
  /** False: the rows asked for are read and this one is past them. */
  function endRow(): boolean {
    if (!row) return true;
    while (row.cells.length && row.cells[row.cells.length - 1] === null) row.cells.pop();
    if (!row.cells.length) { pendingEmpty += row.times; row = null; return true; }
    if (rows.length >= maxRows) { more = true; done = true; return false; }
    flushEmpty();
    for (let i = 0; i < row.times && rows.length < maxRows; i++) rows.push({ n: ++rowNo, cells: row.cells });
    if (row.times > 1 && rows.length >= maxRows) more = true;
    cols = Math.max(cols, row.cells.length);
    row = null;
    return true;
  }
  return { rows, more: more || (cut && !done), cols, wide, total: null, cut: cut && !done };
}
