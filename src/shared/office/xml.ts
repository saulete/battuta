/**
 * A small XML reader for the Office readers (spec 6): no DOM, so the same code reads
 * documents in the page and, later, in the server for the search index.
 *
 * Safe by construction for untrusted files: a DOCTYPE is skipped whole and no entity is ever
 * expanded (only the five of XML and numeric references), so neither external entities nor
 * «billion laughs» exist here. Depth and node counts have caps; nothing is fetched or run.
 *
 * Names come back with a fixed prefix per namespace (`w:p`, `a:t`, `text:p`…), whatever prefix the
 * file used, so the readers can match names without resolving namespaces themselves.
 */
export class XmlError extends Error {}

/** Namespaces the readers use, with the prefix their names get here. */
const NS: Record<string, string> = {
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main': 'w',
  'http://purl.oclc.org/ooxml/wordprocessingml/main': 'w',
  'http://schemas.openxmlformats.org/drawingml/2006/main': 'a',
  'http://purl.oclc.org/ooxml/drawingml/main': 'a',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships': 'r',
  'http://purl.oclc.org/ooxml/officeDocument/relationships': 'r',
  'http://schemas.openxmlformats.org/package/2006/relationships': 'rel',
  'http://schemas.openxmlformats.org/presentationml/2006/main': 'p',
  'http://purl.oclc.org/ooxml/presentationml/main': 'p',
  'http://schemas.openxmlformats.org/spreadsheetml/2006/main': 'x',
  'http://purl.oclc.org/ooxml/spreadsheetml/main': 'x',
  'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing': 'wp',
  'http://schemas.openxmlformats.org/drawingml/2006/picture': 'pic',
  'http://schemas.openxmlformats.org/markup-compatibility/2006': 'mc',
  'http://schemas.openxmlformats.org/officeDocument/2006/math': 'm',
  'urn:schemas-microsoft-com:vml': 'v',
  'urn:oasis:names:tc:opendocument:xmlns:office:1.0': 'office',
  'urn:oasis:names:tc:opendocument:xmlns:text:1.0': 'text',
  'urn:oasis:names:tc:opendocument:xmlns:table:1.0': 'table',
  'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0': 'draw',
  'urn:oasis:names:tc:opendocument:xmlns:style:1.0': 'style',
  'urn:oasis:names:tc:opendocument:xmlns:presentation:1.0': 'presentation',
  'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0': 'fo',
  'urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0': 'svg',
  'http://www.w3.org/1999/xlink': 'xlink',
  'urn:oasis:names:tc:opendocument:xmlns:container': 'ocf',
  'http://www.idpf.org/2007/opf': 'opf',
  'http://purl.org/dc/elements/1.1/': 'dc',
  'http://www.daisy.org/z3986/2005/ncx/': 'ncx',
  'http://www.w3.org/1999/xhtml': 'h',
  'http://www.idpf.org/2007/ops': 'epub',
};

export type Attrs = Record<string, string>;
export interface ScanHandlers {
  /** Return false to stop reading. */
  open?(name: string, attrs: Attrs, empty: boolean): boolean | void;
  close?(name: string): boolean | void;
  text?(text: string): boolean | void;
}

const ENTITY: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const codePoint = (n: number) => (n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '�');
/** The five entities of XML and numeric references; any other `&name;` stays as written. */
export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|lt|gt|amp|quot|apos);/g, (m, e: string) =>
    e[0] === '#' ? codePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITY[e] ?? m);
}

interface Scope { ns: Map<string, string>; names: Map<string, string> }
const NAME = /[^\s/>]+/y;
const ATTR = /\s*([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
const END = /\s*(\/?)>/y;

function resolve(scope: Scope, qname: string, isAttr: boolean): string {
  const key = isAttr ? `@${qname}` : qname;
  const cached = scope.names.get(key);
  if (cached !== undefined) return cached;
  const colon = qname.indexOf(':');
  let out: string;
  if (colon < 0) {
    // Unprefixed attributes have no namespace; elements take the default one.
    const uri = isAttr ? undefined : scope.ns.get('');
    out = uri && NS[uri] ? `${NS[uri]}:${qname}` : qname;
  } else {
    const prefix = qname.slice(0, colon);
    const uri = prefix === 'xml' ? 'xml' : scope.ns.get(prefix);
    const short = uri === 'xml' ? 'xml' : uri ? NS[uri] ?? prefix : prefix;
    out = `${short}:${qname.slice(colon + 1)}`;
  }
  scope.names.set(key, out);
  return out;
}

/** Skips a `<!DOCTYPE …>` with its internal subset; returns where it ends (or -1). */
function skipDeclaration(src: string, at: number): number {
  let depth = 0;
  let quote = 0;
  for (let i = at + 2; i < src.length; i++) {
    const c = src.charCodeAt(i);
    if (quote) { if (c === quote) quote = 0; continue; }
    if (c === 34 || c === 39) quote = c;
    else if (c === 91) depth++;
    else if (c === 93) depth--;
    else if (c === 62 && depth <= 0) return i + 1;
  }
  return -1;
}

/**
 * Reads `src` from start to end calling the handlers. Text is decoded; comments, processing
 * instructions and the DOCTYPE are skipped. An unfinished tag at the very end (a part read only in
 * part) ends the reading quietly; a malformed one is an error.
 */
export function scanXml(src: string, h: ScanHandlers, maxDepth = 256): void {
  const stack: { name: string; scope: Scope }[] = [];
  let scope: Scope = { ns: new Map(), names: new Map() };
  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { if (h.text && stack.length && h.text(decodeEntities(src.slice(i))) === false) return; return; }
    if (lt > i && h.text && stack.length && h.text(decodeEntities(src.slice(i, lt))) === false) return;
    const c = src.charCodeAt(lt + 1);
    if (c === 33) { // <!
      if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt + 4); if (e < 0) return; i = e + 3; continue; }
      if (src.startsWith('<![CDATA[', lt)) {
        const e = src.indexOf(']]>', lt + 9);
        if (e < 0) return;
        if (h.text && stack.length && h.text(src.slice(lt + 9, e)) === false) return;
        i = e + 3;
        continue;
      }
      const e = skipDeclaration(src, lt);
      if (e < 0) return;
      i = e;
      continue;
    }
    if (c === 63) { const e = src.indexOf('?>', lt + 2); if (e < 0) return; i = e + 2; continue; } // <?
    if (c === 47) { // </
      const e = src.indexOf('>', lt + 2);
      if (e < 0) return;
      const top = stack.pop();
      if (top) { scope = top.scope; if (h.close && h.close(top.name) === false) return; }
      i = e + 1;
      continue;
    }
    NAME.lastIndex = lt + 1;
    const m = NAME.exec(src);
    if (!m) { if (lt + 1 >= n) return; throw new XmlError('malformed'); }
    const qname = m[0];
    let p = NAME.lastIndex;
    const raw: [string, string][] = [];
    let declares: [string, string][] | null = null;
    for (;;) {
      ATTR.lastIndex = p;
      const a = ATTR.exec(src);
      if (!a) break;
      const key = a[1]!;
      const value = decodeEntities(a[2] ?? a[3] ?? '');
      if (key === 'xmlns' || key.startsWith('xmlns:')) (declares ??= []).push([key === 'xmlns' ? '' : key.slice(6), value]);
      else raw.push([key, value]);
      p = ATTR.lastIndex;
    }
    END.lastIndex = p;
    const end = END.exec(src);
    if (!end) {
      // An unfinished tag at the end of a part read in part: stop. Anything else is broken XML.
      if (src.indexOf('>', p) < 0) return;
      throw new XmlError('malformed');
    }
    i = END.lastIndex;
    const parent = scope;
    if (declares) {
      const ns = new Map(parent.ns);
      for (const [k, v] of declares) ns.set(k, v);
      scope = { ns, names: new Map() };
    }
    const name = resolve(scope, qname, false);
    const attrs: Attrs = {};
    for (const [k, v] of raw) attrs[resolve(scope, k, true)] = v;
    const empty = end[1] === '/';
    if (!empty) {
      if (stack.length >= maxDepth) throw new XmlError('too-deep');
      stack.push({ name, scope: parent });
    } else scope = parent;
    if (h.open && h.open(name, attrs, empty) === false) return;
    if (empty && h.close && h.close(name) === false) return;
  }
}

/** An element: its name (with the fixed prefix), its attributes and its children (text as strings). */
export interface El { name: string; attrs: Attrs; kids: (El | string)[] }

/** The whole document as a tree, with a cap on its elements (a huge part is refused, not read). */
export function parseXml(src: string, opts: { maxNodes?: number; maxDepth?: number } = {}): El {
  // A million elements is some 150 MB of tree on a phone's main thread: past it, refused.
  const maxNodes = opts.maxNodes ?? 1_000_000;
  const root: El = { name: '#root', attrs: {}, kids: [] };
  const stack: El[] = [root];
  let count = 0;
  scanXml(src, {
    open(name, attrs) {
      if (++count > maxNodes) throw new XmlError('too-big');
      const el: El = { name, attrs, kids: [] };
      stack[stack.length - 1]!.kids.push(el);
      stack.push(el);
    },
    close() { if (stack.length > 1) stack.pop(); },
    text(t) { stack[stack.length - 1]!.kids.push(t); },
  }, opts.maxDepth);
  const top = root.kids.find((k): k is El => typeof k !== 'string');
  if (!top) throw new XmlError('empty');
  return top;
}

export const isEl = (k: El | string): k is El => typeof k !== 'string';
/** The first child element of that name. */
export const kid = (el: El | undefined, name: string): El | undefined => el?.kids.find((k): k is El => isEl(k) && k.name === name);
/** The child elements of that name (or all of them). */
export const kidsOf = (el: El | undefined, name?: string): El[] => (el ? el.kids.filter((k): k is El => isEl(k) && (!name || k.name === name)) : []);
/** The first element of that name anywhere below. */
export function find(el: El, name: string): El | undefined {
  for (const k of el.kids) {
    if (!isEl(k)) continue;
    if (k.name === name) return k;
    const f = find(k, name);
    if (f) return f;
  }
  return undefined;
}
/** Every element of that name below (not inside one already found). */
export function findAll(el: El, name: string, out: El[] = []): El[] {
  for (const k of el.kids) {
    if (!isEl(k)) continue;
    if (k.name === name) out.push(k);
    else findAll(k, name, out);
  }
  return out;
}
/** All the text below, as written. */
export function textOf(el: El): string {
  let s = '';
  for (const k of el.kids) s += isEl(k) ? textOf(k) : k;
  return s;
}
