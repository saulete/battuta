import { FLAGS, pushText, type Block, type Cell, type Doc, type Fmt, type Inline, type Para } from './model.ts';
import { safeHref } from './ooxml.ts';

/**
 * RTF (spec 6): the text with bold, italics, underline, headings (their outline
 * level), simple tables and links. Fonts, colours, pictures, objects, headers and footers are left
 * out. The bytes are read as Latin-1 so each `\'xx` keeps its byte, decoded with the document's
 * code page; `\uN` gives the character itself.
 */
export const MAX_RTF = 20 * 1024 * 1024;
const MAX_DEPTH = 256;
/** Words that shape the document: inside a destination left out (a footnote, a header) they change nothing. */
const STRUCTURE = new Set(['par', 'sect', 'line', 'pard', 'outlinelevel', 'intbl', 'cell', 'nestcell', 'row', 'nestrow', 'trowd', 'listtext', 'fldrslt']);

/** Destinations whose text is not part of the document. */
const SKIP = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'headerl', 'headerr', 'headerf', 'footer', 'footerl', 'footerr', 'footerf',
  'footnote', 'themedata', 'colorschememapping', 'datastore', 'xmlnstbl', 'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'latentstyles', 'pgdsctbl', 'revtbl',
  'filetbl', 'mmathPr', 'pn', 'pntext', 'bkmkstart', 'bkmkend', 'annotation', 'atnid', 'atnauthor', 'nonshppict', 'shppict', 'shp', 'blipuid', 'docvar', 'userprops', 'wgrffmtfilter', 'fchars', 'lchars']);

interface State { b?: true; i?: true; u?: true; s?: true; sup?: true; sub?: true; skip: boolean; uc: number; field?: 'inst' | 'result'; list?: true }

export function readRtf(text: string): Doc {
  if (!text.startsWith('{\\rtf')) throw new Error('not-rtf');
  const src = text.length > MAX_RTF ? text.slice(0, MAX_RTF) : text;
  let decoder: TextDecoder = new TextDecoder('windows-1252');
  const blocks: Block[] = [];
  let inl: Inline[] = [];
  let heading: number | undefined;
  let marker = '';
  let inTable = false;
  let row: Cell[] = [];
  let cell: Block[] = [];
  let table: Cell[][] | null = null;
  let fieldInst = '';
  let href: string | undefined;
  let bytes: number[] = [];
  let toSkip = 0;
  let st: State = { skip: false, uc: 1 };
  const stack: State[] = [];

  const flushBytes = () => {
    if (!bytes.length) return;
    const s = decoder.decode(Uint8Array.from(bytes));
    bytes = [];
    put(s);
  };
  function put(s: string) {
    if (st.skip) return;
    if (st.field === 'inst') { fieldInst += s; return; }
    if (st.list) { marker += s; return; }
    const f: Fmt = {};
    for (const k of FLAGS) if (st[k]) f[k] = true;
    if (href) f.href = href;
    pushText(inl, s, f);
  }
  const endPara = () => {
    flushBytes();
    const p: Para = { kind: 'p', inl };
    if (heading !== undefined) p.heading = heading;
    const m = marker.replace(/\t/g, '').trim();
    if (m) { p.marker = m === '·' ? '•' : m; p.depth = 0; }
    (inTable ? cell : blocks).push(p);
    inl = []; marker = '';
  };
  const closeTable = () => {
    if (table && table.length) blocks.push({ kind: 'table', rows: table });
    table = null;
  };

  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i]!;
    if (c === '{') {
      flushBytes();
      if (stack.length >= MAX_DEPTH) throw new Error('too-deep');
      stack.push(st);
      st = { ...st };
      i++;
      // `{\*\name …}`: a destination to leave out unless it is one we know.
      if (src.startsWith('\\*', i)) {
        const m = /^\\\*\\([a-zA-Z]+)/.exec(src.slice(i, i + 40));
        if (m?.[1] === 'fldinst') st.field = 'inst';
        else st.skip = true;
      }
      continue;
    }
    if (c === '}') {
      flushBytes();
      const was = st;
      st = stack.pop() ?? { skip: false, uc: 1 };
      if (was.field === 'inst' && st.field !== 'inst') {
        const m = /HYPERLINK\s+"([^"]+)"/.exec(fieldInst);
        href = m ? safeHref(m[1]) : undefined;
        fieldInst = '';
      }
      if (was.field === 'result' && st.field !== 'result') href = undefined;
      i++;
      if (stack.length === 0) break;
      continue;
    }
    if (c === '\\') {
      const next = src[i + 1] ?? '';
      if (next === '\'') {
        const hex = src.slice(i + 2, i + 4);
        i += 4;
        if (toSkip > 0) { toSkip--; continue; }
        const v = parseInt(hex, 16);
        if (!Number.isNaN(v) && !st.skip) bytes.push(v);
        continue;
      }
      if (/[\\{}]/.test(next)) { flushBytes(); i += 2; if (toSkip > 0) { toSkip--; continue; } put(next); continue; }
      if (next === '~') { flushBytes(); i += 2; put(' '); continue; }
      if (next === '_') { flushBytes(); i += 2; put('‑'); continue; }
      if (next === '-' || next === '*' || next === ':' || next === '|') { i += 2; continue; }
      if (next === '\n' || next === '\r') { i += 2; endPara(); continue; }
      const m = /^([a-zA-Z]{1,32})(-?\d{1,10})? ?/.exec(src.slice(i + 1, i + 50));
      if (!m) { i += 2; continue; }
      i += 1 + m[0].length;
      const word = m[1]!;
      const arg = m[2] !== undefined ? Number(m[2]) : undefined;
      if (word !== 'u') flushBytes();
      if (toSkip > 0 && word !== 'u') { toSkip--; continue; }
      // \binN is followed by N raw bytes, never read as RTF.
      if (word === 'bin') { i += Math.max(0, Math.min(arg ?? 0, n)); continue; }
      if (st.skip && STRUCTURE.has(word)) continue;
      switch (word) {
        case 'ansicpg': try { decoder = new TextDecoder(`windows-${arg}`); } catch { /* keep 1252 */ } break;
        case 'par': case 'sect': if (!inTable) closeTable(); endPara(); break;
        case 'line': if (!st.skip && !st.field && !st.list) inl.push({ br: true }); break;
        case 'tab': put('\t'); break;
        case 'emdash': put('—'); break;
        case 'endash': put('–'); break;
        case 'bullet': put('•'); break;
        case 'lquote': put('‘'); break;
        case 'rquote': put('’'); break;
        case 'ldblquote': put('“'); break;
        case 'rdblquote': put('”'); break;
        case 'u': {
          flushBytes();
          if (arg !== undefined) { const cp = arg < 0 ? arg + 65536 : arg; if (!st.skip) put(String.fromCharCode(cp)); toSkip = st.uc; }
          break;
        }
        case 'uc': st.uc = Math.max(0, Math.min(10, arg ?? 1)); break;
        case 'b': if (arg === 0) delete st.b; else st.b = true; break;
        case 'i': if (arg === 0) delete st.i; else st.i = true; break;
        case 'ul': if (arg === 0) delete st.u; else st.u = true; break;
        case 'ulnone': delete st.u; break;
        case 'strike': case 'striked': if (arg === 0) delete st.s; else st.s = true; break;
        case 'super': st.sup = true; delete st.sub; break;
        case 'sub': st.sub = true; delete st.sup; break;
        case 'nosupersub': delete st.sup; delete st.sub; break;
        case 'plain': for (const k of ['b', 'i', 'u', 's', 'sup', 'sub'] as const) delete st[k]; break;
        case 'pard': heading = undefined; if (inTable) inTable = false; break;
        case 'outlinelevel': heading = arg !== undefined && arg < 9 ? Math.min(6, arg + 1) : undefined; break;
        case 'intbl': inTable = true; table ??= []; break;
        case 'cell': case 'nestcell': {
          flushBytes();
          if (inl.length || marker) endPara();
          row.push({ blocks: cell }); cell = [];
          break;
        }
        case 'row': case 'nestrow': if (table) table.push(row); row = []; inTable = false; break;
        case 'trowd': inTable = true; table ??= []; break;
        case 'listtext': st.list = true; break;
        case 'fldrslt': st.field = 'result'; break;
        default: if (SKIP.has(word)) st.skip = true; break;
      }
      continue;
    }
    if (c === '\r' || c === '\n') { i++; continue; }
    // Plain text up to the next control character.
    let j = i;
    while (j < n && src[j] !== '\\' && src[j] !== '{' && src[j] !== '}' && src[j] !== '\r' && src[j] !== '\n') j++;
    let chunk = src.slice(i, j);
    i = j;
    if (toSkip > 0) { const k = Math.min(toSkip, chunk.length); chunk = chunk.slice(k); toSkip -= k; }
    if (!chunk) continue;
    // Literal bytes above 0x7f are in the code page too.
    let from = 0;
    for (let k = 0; k < chunk.length; k++) {
      const code = chunk.charCodeAt(k);
      if (code <= 0x7f) continue;
      if (k > from) { flushBytes(); put(chunk.slice(from, k)); }
      bytes.push(code & 0xff);
      from = k + 1;
    }
    if (from < chunk.length) { flushBytes(); put(chunk.slice(from)); }
  }
  flushBytes();
  if (inl.length) endPara();
  closeTable();
  // Empty paragraphs at the end say nothing.
  while (blocks.length) { const last = blocks[blocks.length - 1]!; if (last.kind === 'p' && !last.inl.length) blocks.pop(); else break; }
  return { blocks, cut: text.length > MAX_RTF };
}
