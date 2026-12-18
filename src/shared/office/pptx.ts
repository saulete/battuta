import { pushText, type Block, type Cell, type Deck, type Fmt, type Inline, type Para, type Slide } from './model.ts';
import type { Package } from './package.ts';
import { BULLETS, MAX_CELLS, alternate, blipOf, flag, formatNumber, gapOf, mainPart, relsOf, safeHref, xmlPart, type Rel } from './ooxml.ts';
import { find, kid, kidsOf, textOf, type El } from './xml.ts';

/**
 * PowerPoint presentations (pptx, pptm, potx, potm, ppsx, ppsm): slide by slide, the title, the
 * text with its levels and the pictures and tables (spec 6). Shapes in the order of
 * the slide; no positions, animations, charts or SmartArt (they say they are there).
 */
export const MAX_SLIDES = 2000;

function runFormat(rpr: El | undefined, rels: Map<string, Rel>): Fmt {
  const f: Fmt = {};
  if (!rpr) return f;
  if (flag(rpr, 'b') && rpr.attrs.b !== undefined) f.b = true;
  if (flag(rpr, 'i') && rpr.attrs.i !== undefined) f.i = true;
  if (rpr.attrs.u && rpr.attrs.u !== 'none') f.u = true;
  if (rpr.attrs.strike && rpr.attrs.strike !== 'noStrike') f.s = true;
  const base = Number(rpr.attrs.baseline ?? 0);
  if (base > 0) f.sup = true;
  if (base < 0) f.sub = true;
  const link = kid(rpr, 'a:hlinkClick')?.attrs['r:id'];
  const r = link ? rels.get(link) : undefined;
  const href = r?.external ? safeHref(r.target) : undefined;
  if (href) f.href = href;
  return f;
}

/** The paragraphs of a text body; `bullets`: a body placeholder, whose bullets come from the master. */
function textBody(body: El | undefined, rels: Map<string, Rel>, bullets: boolean): Para[] {
  const out: Para[] = [];
  const counters: number[] = [];
  for (const p of kidsOf(body, 'a:p')) {
    const ppr = kid(p, 'a:pPr');
    const lvl = Math.min(8, Number(ppr?.attrs.lvl ?? 0) || 0);
    const inl: Inline[] = [];
    for (const k of kidsOf(p)) {
      if (k.name === 'a:r' || k.name === 'a:fld') pushText(inl, textOf(kid(k, 'a:t') ?? { name: '', attrs: {}, kids: [] }), runFormat(kid(k, 'a:rPr'), rels));
      else if (k.name === 'a:br') inl.push({ br: true });
    }
    const para: Para = { kind: 'p', inl };
    const empty = !inl.some((x) => 'text' in x && x.text.trim());
    const auto = kid(ppr, 'a:buAutoNum');
    const char = kid(ppr, 'a:buChar')?.attrs.char;
    counters.length = lvl + 1;
    if (!empty && auto) {
      counters[lvl] = (counters[lvl] ?? (Number(auto.attrs.startAt ?? 1) - 1)) + 1;
      const scheme = auto.attrs.type ?? 'arabicPeriod';
      const fmt = scheme.startsWith('alphaLc') ? 'lowerLetter' : scheme.startsWith('alphaUc') ? 'upperLetter' : scheme.startsWith('romanLc') ? 'lowerRoman' : scheme.startsWith('romanUc') ? 'upperRoman' : 'decimal';
      const n = formatNumber(counters[lvl]!, fmt);
      para.marker = scheme.endsWith('ParenBoth') ? `(${n})` : scheme.endsWith('ParenR') ? `${n})` : scheme.endsWith('Plain') ? n : `${n}.`;
    } else if (!empty && !kid(ppr, 'a:buNone') && (char || bullets)) para.marker = char && /^[\p{L}\p{N}\p{P}\p{S}]$/u.test(char) && char.charCodeAt(0) < 0xe000 ? char : BULLETS[lvl % BULLETS.length];
    if (para.marker || lvl) para.depth = lvl;
    out.push(para);
  }
  // Empty paragraphs at the end of a box say nothing.
  while (out.length && !out[out.length - 1]!.inl.length) out.pop();
  return out;
}

/** Table cells of the whole presentation so far (`MAX_CELLS`). */
interface Count { cells: number }

function table(tbl: El, rels: Map<string, Rel>, count: Count): Block {
  const rows: Cell[][] = kidsOf(tbl, 'a:tr').filter(() => count.cells < MAX_CELLS).map((tr) => kidsOf(tr, 'a:tc').map((tc) => {
    count.cells++;
    // Cells covered by a merge are left empty (no layout).
    if (tc.attrs.hMerge === '1' || tc.attrs.vMerge === '1') return { blocks: [] };
    const cell: Cell = { blocks: textBody(kid(tc, 'a:txBody'), rels, false) };
    const span = Number(tc.attrs.gridSpan ?? 1) || 1;
    if (span > 1) cell.span = Math.min(span, 100);
    return cell;
  }));
  return { kind: 'table', rows };
}

function shapes(tree: El, rels: Map<string, Rel>, slide: Slide, count: Count) {
  for (const k of kidsOf(tree)) {
    switch (k.name) {
      case 'p:sp': {
        const ph = find(kid(k, 'p:nvSpPr') ?? k, 'p:ph');
        const type = ph?.attrs.type;
        const paras = textBody(kid(k, 'p:txBody'), rels, !!ph && (type === undefined || type === 'body' || type === 'obj'));
        if ((type === 'title' || type === 'ctrTitle') && !slide.title) {
          slide.title = paras.map((p) => p.inl.map((x) => ('text' in x ? x.text : ' ')).join('')).join(' ').trim();
          break;
        }
        if (type === 'sldNum' || type === 'dt' || type === 'ftr') break;
        slide.blocks.push(...paras);
        break;
      }
      case 'p:pic': {
        const img = blipOf(k, rels);
        const pr = find(k, 'p:cNvPr');
        if (img) slide.blocks.push({ kind: 'p', inl: [{ img, alt: pr?.attrs.descr || pr?.attrs.title || '' }] });
        break;
      }
      case 'p:graphicFrame': {
        const tbl = find(k, 'a:tbl');
        if (tbl) { slide.blocks.push(table(tbl, rels, count)); break; }
        const gap = gapOf(k);
        slide.blocks.push({ kind: 'p', inl: [{ gap: gap ?? 'object' }] });
        break;
      }
      case 'p:grpSp': shapes(k, rels, slide, count); break;
      case 'mc:AlternateContent': shapes({ name: 'p:spTree', attrs: {}, kids: alternate(k) }, rels, slide, count); break;
      default: break;
    }
  }
}

export async function readPptx(pkg: Package): Promise<Deck> {
  const main = await mainPart(pkg, 'ppt/presentation.xml');
  const rels = await relsOf(pkg, main);
  const pres = await xmlPart(pkg, main, 8 * 1024 * 1024);
  const ids = kidsOf(kid(pres ?? undefined, 'p:sldIdLst'), 'p:sldId');
  const paths = ids.map((s) => rels.get(s.attrs['r:id'] ?? '')).filter((r): r is Rel => !!r && !r.external && pkg.has(r.target)).map((r) => r.target);
  const slides: Slide[] = [];
  const count: Count = { cells: 0 };
  for (const path of paths.slice(0, MAX_SLIDES)) {
    const xml = await xmlPart(pkg, path, 8 * 1024 * 1024);
    const slide: Slide = { title: '', blocks: [] };
    if (xml?.attrs.show === '0') slide.hidden = true;
    const tree = xml ? kid(kid(xml, 'p:cSld'), 'p:spTree') : undefined;
    if (tree) shapes(tree, await relsOf(pkg, path), slide, count);
    slides.push(slide);
  }
  return { slides, total: paths.length };
}
