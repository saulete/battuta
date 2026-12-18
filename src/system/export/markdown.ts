import { Lexer, type Token, type Tokens } from 'marked';
import { safeHref } from '../../shared/office/ooxml.ts';
import { EXPORT_LIMITS, ExportError } from './limits.ts';

/**
 * A Markdown document as blocks to write (spec 6): headings, paragraphs with bold, italic,
 * strikethrough, code and links, lists (nested, numbered, tasks), tables, code blocks, quotes,
 * rules and pictures. What is not guaranteed is kept as text: raw HTML is never interpreted (it
 * shows as written; comments go), Mermaid diagrams and formulas stay as their code. Links are kept
 * only to http, https and mailto; any other is its text.
 */
export interface WRun { text: string; b?: true; i?: true; s?: true; code?: true; href?: string }
/** A picture by its address as written (`localImage` says whether it is a file of the folder). */
export type WInline = WRun | { br: true } | { img: string; alt: string };
export interface WList { id: number; ordered: boolean; start: number; depth: number }
export interface WPara {
  kind: 'p';
  inl: WInline[];
  heading?: number;
  list?: WList;
  /** A paragraph that continues a list item: indented to that item's text. */
  indent?: number;
  style?: 'code' | 'quote';
  rule?: true;
}
export type Align = 'left' | 'center' | 'right' | null;
/** A table; its first row is the header. */
export interface WTable { kind: 'table'; align: Align[]; rows: WInline[][][] }
export type WBlock = WPara | WTable;

type Fmt = Omit<WRun, 'text'>;
const FLAGS = ['b', 'i', 's', 'code'] as const;

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™', hellip: '…',
  mdash: '—', ndash: '–', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', euro: '€', pound: '£',
  yen: '¥', cent: '¢', deg: '°', middot: '·', bull: '•', times: '×', divide: '÷', plusmn: '±', iexcl: '¡', iquest: '¿',
  sect: '§', para: '¶', larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', le: '≤', ge: '≥', ne: '≠', check: '✓',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', uuml: 'ü', ccedil: 'ç',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Ntilde: 'Ñ', Uuml: 'Ü', Ccedil: 'Ç',
};
/** HTML's entities in text, as a browser would show them: numeric ones and the common named ones. */
export function decodeHtml(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,15});/gi, (all, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '�';
    }
    return NAMED[e] ?? all;
  });
}

/**
 * A picture's address as a path of the folder, relative to the document (`%20` decoded, `?…` and
 * `#…` left out), or null when it is not one: a web address, `data:`, an absolute path.
 */
export function localImage(href: string): string | null {
  const h = href.trim();
  if (!h || /^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith('//') || h.startsWith('/') || h.startsWith('\\')) return null;
  const bare = h.replace(/[?#].*$/, '');
  let path = bare;
  try { path = decodeURIComponent(bare); } catch { /* as written */ }
  return path && !path.includes('\0') ? path : null;
}
/**
 * A link's address as it goes in the file: http, https or mailto only, made plain by the URL parser
 * (spaces and other characters encoded); null when it is not one of those or does not parse.
 */
export function linkTarget(href: string | undefined): string | null {
  const safe = safeHref(href);
  if (!safe) return null;
  try {
    const u = new URL(safe);
    return /^(https?|mailto):$/.test(u.protocol) ? u.href : null;
  } catch { return null; }
}
export const isRemote = (href: string) => /^(https?:)?\/\//i.test(href.trim());

const lex = (md: string) => new Lexer({ gfm: true }).lex(md);

function walkTokens(tokens: Token[], fn: (t: Token) => void): void {
  for (const t of tokens) {
    fn(t);
    const g = t as Tokens.Generic;
    if (g.tokens) walkTokens(g.tokens, fn);
    if (t.type === 'list') for (const item of (t as Tokens.List).items) walkTokens(item.tokens, fn);
    if (t.type === 'table') {
      const tt = t as Tokens.Table;
      for (const c of tt.header) walkTokens(c.tokens, fn);
      for (const r of tt.rows) for (const c of r) walkTokens(c.tokens, fn);
    }
  }
}

/** The pictures of the folder a document names, each once (Battuta reads them before converting). */
export function imageRefs(md: string): string[] {
  const out = new Set<string>();
  walkTokens(lex(md), (t) => {
    if (t.type !== 'image') return;
    const p = localImage((t as Tokens.Image).href);
    if (p) out.add(p);
  });
  return [...out];
}

function pushRun(out: WInline[], text: string, f: Fmt): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && 'text' in last && FLAGS.every((k) => last[k] === f[k]) && last.href === f.href) { last.text += text; return; }
  const run: WRun = { text };
  for (const k of FLAGS) if (f[k]) run[k] = true;
  if (f.href) run.href = f.href;
  out.push(run);
}

const isComment = (html: string) => /^\s*<!--[\s\S]*-->\s*$/.test(html);

function inline(tokens: Token[] | undefined, f: Fmt, out: WInline[]): WInline[] {
  for (const t of tokens ?? []) {
    switch (t.type) {
      case 'text': {
        const tt = t as Tokens.Text;
        if (tt.tokens?.length) inline(tt.tokens, f, out);
        // A soft line break inside a paragraph reads as a space, as on the page.
        else pushRun(out, decodeHtml(tt.text).replace(/\n/g, ' '), f);
        break;
      }
      case 'escape': pushRun(out, decodeHtml((t as Tokens.Escape).text), f); break;
      case 'strong': inline((t as Tokens.Strong).tokens, { ...f, b: true }, out); break;
      case 'em': inline((t as Tokens.Em).tokens, { ...f, i: true }, out); break;
      case 'del': inline((t as Tokens.Del).tokens, { ...f, s: true }, out); break;
      case 'codespan': pushRun(out, (t as Tokens.Codespan).text, { ...f, code: true }); break;
      case 'br': out.push({ br: true }); break;
      case 'link': {
        const l = t as Tokens.Link;
        const href = linkTarget(l.href) ?? undefined;
        inline(l.tokens, href ? { ...f, href } : f, out);
        break;
      }
      case 'image': { const im = t as Tokens.Image; out.push({ img: im.href, alt: decodeHtml(im.text) }); break; }
      case 'html': {
        const h = (t as Tokens.HTML).text;
        if (/^<br\s*\/?>$/i.test(h.trim())) out.push({ br: true });
        else if (!isComment(h)) pushRun(out, h, f);
        break;
      }
      case 'checkbox': pushRun(out, (t as Tokens.Checkbox).checked ? '☒ ' : '☐ ', f); break;
      default: {
        const g = t as Tokens.Generic;
        if (g.tokens) inline(g.tokens, f, out);
        else if (typeof g.text === 'string') pushRun(out, decodeHtml(g.text), f);
      }
    }
  }
  return out;
}

interface Ctx { blocks: WBlock[]; lists: number; cells: number; quote: boolean; indent: number }

function add(ctx: Ctx, b: WBlock): void {
  if (ctx.blocks.length >= EXPORT_LIMITS.blocks) throw new ExportError('too-many-blocks');
  ctx.blocks.push(b);
}

function para(ctx: Ctx, inl: WInline[], extra: Partial<WPara> = {}): void {
  const p: WPara = { kind: 'p', inl, ...extra };
  if (ctx.quote && !p.style && !p.heading) p.style = 'quote';
  if (ctx.indent && !p.list && p.indent === undefined) p.indent = ctx.indent;
  add(ctx, p);
}

function list(ctx: Ctx, l: Tokens.List, depth: number): void {
  const id = ++ctx.lists;
  // Word takes a list's first number from 0 to 32767.
  const start = l.ordered && typeof l.start === 'number' ? Math.min(32767, Math.max(0, Math.floor(l.start))) : 1;
  const d = Math.min(8, depth);
  for (const item of l.items) {
    const tokens = item.tokens.filter((t) => t.type !== 'space');
    const prefix: WInline[] = [];
    let first = true;
    for (const t of tokens) {
      if (t.type === 'checkbox') { pushRun(prefix, (t as Tokens.Checkbox).checked ? '☒ ' : '☐ ', {}); continue; }
      if (first && (t.type === 'text' || t.type === 'paragraph')) {
        para(ctx, inline((t as Tokens.Text).tokens ?? [{ type: 'text', raw: '', text: (t as Tokens.Text).text } as Tokens.Text], {}, [...prefix]), { list: { id, ordered: l.ordered, start, depth: d } });
        first = false;
        continue;
      }
      if (first) { para(ctx, [...prefix], { list: { id, ordered: l.ordered, start, depth: d } }); first = false; }
      if (t.type === 'list') { list(ctx, t as Tokens.List, depth + 1); continue; }
      const was = ctx.indent;
      ctx.indent = d + 1;
      block(ctx, t);
      ctx.indent = was;
    }
    if (first) para(ctx, prefix, { list: { id, ordered: l.ordered, start, depth: d } });
  }
}

function block(ctx: Ctx, t: Token): void {
  switch (t.type) {
    case 'space': case 'def': return;
    case 'heading': { const h = t as Tokens.Heading; para(ctx, inline(h.tokens, {}, []), { heading: Math.min(6, Math.max(1, h.depth)) }); return; }
    case 'paragraph': case 'text': {
      const p = t as Tokens.Paragraph;
      para(ctx, inline(p.tokens ?? [{ type: 'text', raw: p.text, text: p.text } as Tokens.Text], {}, []));
      return;
    }
    case 'list': list(ctx, t as Tokens.List, 0); return;
    case 'table': {
      const tt = t as Tokens.Table;
      ctx.cells += tt.header.length * (tt.rows.length + 1);
      if (ctx.cells > EXPORT_LIMITS.tableCells) throw new ExportError('too-many-cells');
      add(ctx, {
        kind: 'table',
        align: tt.align.map((a) => a ?? null),
        rows: [tt.header.map((c) => inline(c.tokens, {}, [])), ...tt.rows.map((r) => r.map((c) => inline(c.tokens, {}, [])))],
      });
      return;
    }
    case 'code': {
      // A line per paragraph, as written: a diagram or a formula stays its code.
      for (const line of (t as Tokens.Code).text.split('\n')) para(ctx, line ? [{ text: line, code: true }] : [], { style: 'code' });
      return;
    }
    case 'blockquote': {
      const was = ctx.quote;
      ctx.quote = true;
      for (const k of (t as Tokens.Blockquote).tokens) block(ctx, k);
      ctx.quote = was;
      return;
    }
    case 'hr': para(ctx, [], { rule: true }); return;
    case 'html': {
      const h = (t as Tokens.HTML).text.replace(/<!--[\s\S]*?-->/g, '').trim();
      if (!h) return;
      const inl: WInline[] = [];
      h.split('\n').forEach((line, i) => { if (i) inl.push({ br: true }); pushRun(inl, line, {}); });
      para(ctx, inl);
      return;
    }
    default: {
      const g = t as Tokens.Generic;
      if (g.tokens) para(ctx, inline(g.tokens, {}, []));
      else if (typeof g.text === 'string' && g.text) para(ctx, [{ text: g.text }]);
    }
  }
}

const plain = (inl: WInline[]) => inl.map((x) => ('text' in x ? x.text : '')).join('').trim();

/** The blocks of a document, and its title: the text of its first heading (null when it has none). */
export function markdownBlocks(md: string): { blocks: WBlock[]; title: string | null } {
  const ctx: Ctx = { blocks: [], lists: 0, cells: 0, quote: false, indent: 0 };
  for (const t of lex(md)) block(ctx, t);
  const h = ctx.blocks.find((b): b is WPara => b.kind === 'p' && !!b.heading);
  return { blocks: ctx.blocks, title: h ? plain(h.inl) || null : null };
}
