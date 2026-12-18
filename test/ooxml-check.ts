import { JSDOM } from 'jsdom';
import { openPackage, type Package } from '../src/shared/office/package.ts';

/**
 * A structural check of a Word or Excel file Battuta wrote, stricter than Battuta's own readers
 * (which forgive what Word and Excel refuse): every part well-formed XML (a strict parser), every
 * part with a content type, every relationship pointing at a part that is there, no macros, only
 * http, https or mailto outside the package; for Word, real heading styles and lists whose numbers
 * exist; for Excel, shared strings and styles that add up, cells in order inside the dimension.
 * Returns the problems found, none when the file is sound.
 */
const { DOMParser } = new JSDOM('').window;

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const X = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';

const MACRO_TYPES = /macroEnabled|vbaProject|ms-office\.vba/i;

async function xml(pkg: Package, name: string, problems: string[]): Promise<Document | null> {
  const got = await pkg.text(name);
  if (!got) { problems.push(`${name}: missing`); return null; }
  const doc = new DOMParser().parseFromString(got.text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) { problems.push(`${name}: not well-formed XML`); return null; }
  if (!got.text.startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>')) problems.push(`${name}: no XML declaration`);
  return doc;
}

const els = (d: Document | Element, ns: string, name: string) => [...d.getElementsByTagNameNS(ns, name)];
const relsPath = (part: string) => { const i = part.lastIndexOf('/'); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };
const joinPart = (from: string, target: string) => {
  const base = from.slice(0, from.lastIndexOf('/') + 1).split('/').filter(Boolean);
  for (const p of target.split('/')) { if (p === '..') base.pop(); else if (p && p !== '.') base.push(p); }
  return base.join('/');
};

export interface Checked { problems: string[]; pkg: Package; parts: Map<string, Document> }

/** `formulas`: a workbook that may hold formulas (from `export_file`): each without a made-up value, and recalculated on opening. */
export async function checkPackage(bytes: Uint8Array, kind: 'docx' | 'xlsx', o: { formulas?: boolean } = {}): Promise<Checked> {
  const problems: string[] = [];
  const pkg = openPackage(bytes);
  const names = pkg.names();
  if (names[0] !== '[Content_Types].xml') problems.push('[Content_Types].xml is not the first entry');
  const parts = new Map<string, Document>();
  const ct = await xml(pkg, '[Content_Types].xml', problems);
  const defaults = new Map<string, string>();
  const overrides = new Map<string, string>();
  if (ct) {
    for (const d of els(ct, CT, 'Default')) defaults.set(d.getAttribute('Extension')!.toLowerCase(), d.getAttribute('ContentType')!);
    for (const o of els(ct, CT, 'Override')) overrides.set(o.getAttribute('PartName')!.replace(/^\//, ''), o.getAttribute('ContentType')!);
  }
  for (const [part] of overrides) if (!pkg.has(part)) problems.push(`content type for a part that is not there: ${part}`);
  for (const n of names) {
    if (n === '[Content_Types].xml') continue;
    const type = overrides.get(n) ?? defaults.get(n.split('.').pop()!.toLowerCase());
    if (!type) problems.push(`${n}: no content type`);
    // A part of the document read as plain XML is not read at all: it needs its own type.
    else if (n.endsWith('.xml') && !overrides.has(n)) problems.push(`${n}: no content type of its own (${type})`);
    else if (MACRO_TYPES.test(type)) problems.push(`${n}: macro content type ${type}`);
    if (/vbaProject/i.test(n)) problems.push(`${n}: macros`);
    if (n.endsWith('.xml') || n.endsWith('.rels')) { const d = await xml(pkg, n, problems); if (d) parts.set(n, d); }
  }
  // Relationships: every internal target exists; external ones are links, and only safe ones.
  for (const n of names.filter((x) => x.endsWith('.rels'))) {
    const d = parts.get(n);
    if (!d) continue;
    // The part these relationships belong to: `word/_rels/document.xml.rels` is `word/document.xml`'s.
    const at = n.lastIndexOf('_rels/');
    const owner = n.slice(0, at) + n.slice(at + 6).replace(/\.rels$/, '');
    const ids = new Set<string>();
    for (const r of els(d, PR, 'Relationship')) {
      const id = r.getAttribute('Id') ?? '';
      if (ids.has(id)) problems.push(`${n}: duplicate id ${id}`);
      ids.add(id);
      const target = r.getAttribute('Target') ?? '';
      if (r.getAttribute('TargetMode') === 'External') {
        if (!r.getAttribute('Type')!.endsWith('/hyperlink')) problems.push(`${n}: external ${r.getAttribute('Type')}`);
        if (!/^(https?:\/\/|mailto:)/i.test(target)) problems.push(`${n}: unsafe link ${target}`);
      } else {
        const to = target.startsWith('/') ? target.slice(1) : joinPart(owner, target);
        if (!pkg.has(to)) problems.push(`${n}: ${id} points at a missing part ${to}`);
      }
    }
  }
  const root = parts.get('_rels/.rels');
  const main = root && els(root, PR, 'Relationship').find((r) => r.getAttribute('Type')!.endsWith('/officeDocument'))?.getAttribute('Target')?.replace(/^\//, '');
  if (!main) { problems.push('no main part'); return { problems, pkg, parts }; }
  const mainRels = parts.get(relsPath(main));
  const relTargets = new Map<string, Element>();
  for (const r of mainRels ? els(mainRels, PR, 'Relationship') : []) relTargets.set(r.getAttribute('Id')!, r);
  if (kind === 'docx') checkDocx(main, parts, relTargets, overrides, problems);
  else checkXlsx(main, parts, relTargets, overrides, problems, !!o.formulas);
  return { problems, pkg, parts };
}

function checkDocx(main: string, parts: Map<string, Document>, rels: Map<string, Element>, overrides: Map<string, string>, problems: string[]) {
  if (overrides.get(main) !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml') problems.push(`${main}: not a plain Word document type`);
  const doc = parts.get(main);
  const styles = parts.get('word/styles.xml');
  if (!doc || !styles) { problems.push('no document or styles'); return; }
  const styleIds = new Map<string, Element>();
  for (const s of els(styles, W, 'style')) styleIds.set(s.getAttributeNS(W, 'styleId')!, s);
  for (let n = 1; n <= 6; n++) {
    const s = styleIds.get(`Heading${n}`);
    const name = s && els(s, W, 'name')[0]?.getAttributeNS(W, 'val');
    const lvl = s && els(s, W, 'outlineLvl')[0]?.getAttributeNS(W, 'val');
    if (name !== `heading ${n}` || lvl !== String(n - 1)) problems.push(`Heading${n}: not a real heading style`);
  }
  for (const tag of ['pStyle', 'rStyle', 'tblStyle']) {
    for (const e of els(doc, W, tag)) if (!styleIds.has(e.getAttributeNS(W, 'val')!)) problems.push(`style ${e.getAttributeNS(W, 'val')} not defined`);
  }
  const numbering = parts.get('word/numbering.xml');
  const nums = new Set<string>();
  if (numbering) {
    const abstract = new Set(els(numbering, W, 'abstractNum').map((a) => a.getAttributeNS(W, 'abstractNumId')!));
    for (const n of els(numbering, W, 'num')) {
      nums.add(n.getAttributeNS(W, 'numId')!);
      if (!abstract.has(els(n, W, 'abstractNumId')[0]!.getAttributeNS(W, 'val')!)) problems.push(`num ${n.getAttributeNS(W, 'numId')} has no abstractNum`);
    }
    // In the schema, every w:abstractNum comes before the first w:num.
    const kids = [...numbering.documentElement.children].map((k) => k.localName);
    if (kids.lastIndexOf('abstractNum') > kids.indexOf('num') && kids.includes('num')) problems.push('numbering: abstractNum after num');
  }
  for (const e of els(doc, W, 'numId')) if (!nums.has(e.getAttributeNS(W, 'val')!)) problems.push(`list ${e.getAttributeNS(W, 'val')} not in numbering`);
  for (const e of [...els(doc, W, 'hyperlink')]) {
    const id = e.getAttributeNS(R, 'id');
    if (id && !rels.get(id)?.getAttribute('Type')?.endsWith('/hyperlink')) problems.push(`hyperlink ${id} without its relationship`);
  }
  for (const b of els(doc, 'http://schemas.openxmlformats.org/drawingml/2006/main', 'blip')) {
    const id = b.getAttributeNS(R, 'embed');
    if (!id || !rels.get(id)?.getAttribute('Type')?.endsWith('/image')) problems.push(`picture ${id} without its relationship`);
  }
  // Every table cell holds a paragraph (Word refuses one that does not).
  for (const tc of els(doc, W, 'tc')) if (!els(tc, W, 'p').length) problems.push('a table cell without a paragraph');
  const ids = els(doc, 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', 'docPr').map((d) => d.getAttribute('id'));
  if (new Set(ids).size !== ids.length) problems.push('drawing ids repeat');
  const body = els(doc, W, 'body')[0];
  if (!body || body.lastElementChild?.localName !== 'sectPr') problems.push('body does not end with sectPr');
}

const colOf = (ref: string) => { let n = 0; for (const ch of /^[A-Z]+/.exec(ref)![0]) n = n * 26 + ch.charCodeAt(0) - 64; return n; };

function checkXlsx(main: string, parts: Map<string, Document>, rels: Map<string, Element>, overrides: Map<string, string>, problems: string[], formulas: boolean) {
  let anyFormula = false;
  if (overrides.get(main) !== 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml') problems.push(`${main}: not a plain workbook type`);
  const wb = parts.get(main);
  if (!wb) return;
  const target = (type: string) => [...rels.values()].find((r) => r.getAttribute('Type')!.endsWith(type))?.getAttribute('Target');
  const sst = parts.get(joinPart(main, target('/sharedStrings') ?? ''));
  const styles = parts.get(joinPart(main, target('/styles') ?? ''));
  if (!styles) problems.push('no styles');
  let unique = 0;
  if (sst) {
    const si = els(sst, X, 'si').length;
    unique = Number(sst.documentElement.getAttribute('uniqueCount'));
    if (unique !== si) problems.push(`sharedStrings: uniqueCount ${unique}, ${si} strings`);
  }
  let xfs = 1;
  if (styles) {
    const cellXfs = els(styles, X, 'cellXfs')[0];
    xfs = cellXfs ? els(cellXfs, X, 'xf').length : 0;
    if (Number(cellXfs?.getAttribute('count')) !== xfs) problems.push('styles: cellXfs count wrong');
    for (const [tag, list] of [['fonts', 'font'], ['fills', 'fill'], ['borders', 'border']] as const) {
      const box = els(styles, X, tag)[0];
      if (Number(box?.getAttribute('count')) !== (box ? els(box, X, list).length : -1)) problems.push(`styles: ${tag} count wrong`);
    }
    if (els(styles, X, 'fill').length < 2) problems.push('styles: Excel needs the two default fills');
  }
  const names = new Set<string>();
  let stringCells = 0;
  for (const s of els(wb, X, 'sheet')) {
    const name = s.getAttribute('name') ?? '';
    if (!name || name.length > 31 || /[[\]:*?/\\]/.test(name) || /^'|'$/.test(name)) problems.push(`sheet name not allowed: ${name}`);
    if (names.has(name.toLowerCase())) problems.push(`sheet name repeated: ${name}`);
    names.add(name.toLowerCase());
    const rel = rels.get(s.getAttributeNS(R, 'id') ?? '');
    const sheet = rel && parts.get(joinPart(main, rel.getAttribute('Target')!));
    if (!sheet) { problems.push(`sheet ${name}: no part`); continue; }
    const order = [...sheet.documentElement.children].map((k) => k.localName);
    const want = ['sheetPr', 'dimension', 'sheetViews', 'sheetFormatPr', 'cols', 'sheetData'];
    const seen = order.filter((k) => want.includes(k));
    if (seen.join() !== want.filter((k) => seen.includes(k)).join()) problems.push(`sheet ${name}: elements out of order (${order.join(',')})`);
    const fs = els(sheet, X, 'f');
    if (fs.length && !formulas) problems.push(`sheet ${name}: holds formulas`);
    if (fs.length) anyFormula = true;
    for (const f of fs) if (els(f.parentElement!, X, 'v').length) problems.push(`sheet ${name}: a formula with a value Battuta made up`);
    let lastRow = 0;
    let maxRow = 0;
    let maxCol = 0;
    for (const row of els(sheet, X, 'row')) {
      const r = Number(row.getAttribute('r'));
      if (!(r > lastRow)) problems.push(`sheet ${name}: row ${r} out of order`);
      lastRow = r;
      let lastCol = 0;
      for (const c of els(row, X, 'c')) {
        const ref = c.getAttribute('r') ?? '';
        const m = /^([A-Z]+)(\d+)$/.exec(ref);
        if (!m || Number(m[2]) !== r) { problems.push(`sheet ${name}: cell ${ref} in row ${r}`); continue; }
        const col = colOf(ref);
        if (!(col > lastCol)) problems.push(`sheet ${name}: cell ${ref} out of order`);
        lastCol = col; maxCol = Math.max(maxCol, col); maxRow = r;
        const style = Number(c.getAttribute('s') ?? 0);
        if (style >= xfs) problems.push(`sheet ${name}: cell ${ref} style ${style} not defined`);
        const v = els(c, X, 'v')[0]?.textContent ?? '';
        const t = c.getAttribute('t') ?? 'n';
        if (t === 's') { stringCells++; if (!(Number(v) < unique)) problems.push(`sheet ${name}: cell ${ref} string ${v} not in sharedStrings`); }
        else if (t === 'n' && !Number.isFinite(Number(v))) problems.push(`sheet ${name}: cell ${ref} not a number: ${v}`);
        else if (t === 'b' && v !== '0' && v !== '1') problems.push(`sheet ${name}: cell ${ref} not a boolean`);
        else if (!['s', 'n', 'b'].includes(t)) problems.push(`sheet ${name}: cell ${ref} of type ${t}`);
      }
    }
    const dim = els(sheet, X, 'dimension')[0]?.getAttribute('ref');
    if (maxRow && dim !== `A1:${colName(maxCol)}${maxRow}` && !(maxRow === 1 && maxCol === 1 && dim === 'A1')) problems.push(`sheet ${name}: dimension ${dim}, cells up to ${colName(maxCol)}${maxRow}`);
  }
  const calc = els(wb, X, 'calcPr')[0];
  if (anyFormula && calc?.getAttribute('fullCalcOnLoad') !== '1') problems.push('formulas, but the workbook does not ask to be recalculated on opening');
  if (sst && Number(sst.documentElement.getAttribute('count')) !== stringCells) problems.push(`sharedStrings: count ${sst.documentElement.getAttribute('count')}, ${stringCells} cells`);
}

function colName(n: number): string { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
