import { PackageError, joinPath, type Package } from './package.ts';
import { find, isEl, kidsOf, parseXml, type El } from './xml.ts';

/** Helpers shared by the Word, Excel and PowerPoint readers (OOXML, ISO/IEC 29500). */
export interface Rel { target: string; type: string; external: boolean }

/** Where a part's relationships live: `word/document.xml` → `word/_rels/document.xml.rels`. */
const relsPath = (part: string) => { const i = part.lastIndexOf('/'); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };

/** A part as a tree, or null when the package has none. */
export async function xmlPart(pkg: Package, path: string, max?: number): Promise<El | null> {
  const got = await pkg.text(path, { max });
  return got ? parseXml(got.text) : null;
}

/** A part's relationships by id; targets inside the package are full paths. */
export async function relsOf(pkg: Package, part: string): Promise<Map<string, Rel>> {
  const out = new Map<string, Rel>();
  const xml = await xmlPart(pkg, relsPath(part), 4 * 1024 * 1024);
  if (!xml) return out;
  for (const r of kidsOf(xml)) {
    const id = r.attrs.Id; const target = r.attrs.Target;
    if (!id || target === undefined) continue;
    const external = r.attrs.TargetMode === 'External';
    out.set(id, { target: external ? target : joinPath(part, target), type: r.attrs.Type ?? '', external });
  }
  return out;
}

/** The package's main part (`officeDocument`), or `fallback`. */
export async function mainPart(pkg: Package, fallback: string): Promise<string> {
  const rels = await relsOf(pkg, '');
  for (const r of rels.values()) if (r.type.endsWith('/officeDocument') && !r.external && pkg.has(r.target)) return r.target;
  if (pkg.has(fallback)) return fallback;
  throw new PackageError('not-office');
}

/** The first related part of a type (`/styles`, `/numbering`…). */
export function relOfType(rels: Map<string, Rel>, type: string): string | null {
  for (const r of rels.values()) if (!r.external && r.type.endsWith(type)) return r.target;
  return null;
}

/** Only web and mail links are kept (never `javascript:`, `file:` or anything else). */
export function safeHref(href: string | undefined): string | undefined {
  if (!href) return undefined;
  const h = href.trim();
  return /^(https?:\/\/|mailto:)/i.test(h) ? h : undefined;
}

/** On/off properties: present means on, unless its value says off. */
export function flag(el: El | undefined, attr = 'w:val'): boolean {
  if (!el) return false;
  const v = el.attrs[attr];
  return v === undefined || !['0', 'false', 'off', 'none'].includes(v.toLowerCase());
}

/**
 * `mc:AlternateContent`: what the readers understand is the first choice; the fallback is only
 * used when there is no choice (never both, so nothing is shown twice).
 */
export function alternate(el: El): El[] {
  const choice = kidsOf(el, 'mc:Choice')[0] ?? kidsOf(el, 'mc:Fallback')[0];
  return choice ? kidsOf(choice) : [];
}

/** A picture's part from a DrawingML `a:blip` below `el`, through the relationships. */
export function blipOf(el: El, rels: Map<string, Rel>): string | null {
  const blip = find(el, 'a:blip');
  const id = blip?.attrs['r:embed'];
  const r = id ? rels.get(id) : undefined;
  return r && !r.external ? r.target : null;
}

/** What a `a:graphicData` holds that is not shown: a chart or a SmartArt diagram. */
export function gapOf(el: El): 'chart' | 'diagram' | null {
  const g = isEl(el) ? find(el, 'a:graphicData') : undefined;
  const uri = g?.attrs.uri ?? '';
  return uri.includes('/chart') ? 'chart' : uri.includes('/diagram') ? 'diagram' : null;
}

/**
 * Table cells read for one document at most, repeated ones included (an ODF row repeated ten
 * thousand times, in a thousand tables, would otherwise be billions of cells to paint).
 */
export const MAX_CELLS = 50_000;
/** Characters of one cell shown at most (a 30 MB shared string can fill every cell of a sheet). */
export const MAX_CELL_TEXT = 32 * 1024;
export const clip = (s: string) => (s.length > MAX_CELL_TEXT ? `${s.slice(0, MAX_CELL_TEXT)}…` : s);

/** Numbering formats of OOXML and ODF, for list markers. A number past what counts (1e400) as written. */
export function formatNumber(n: number, fmt: string): string {
  if (!Number.isSafeInteger(n) || n <= 0) return String(n);
  const letters = (k: number) => { let s = ''; let x = k; while (x > 0) { x--; s = String.fromCharCode(97 + (x % 26)) + s; x = Math.floor(x / 26); } return s; };
  const roman = (k: number) => {
    if (k <= 0 || k >= 4000) return String(k);
    const t: [number, string][] = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
    let s = ''; let x = k;
    for (const [v, r] of t) while (x >= v) { s += r; x -= v; }
    return s;
  };
  switch (fmt) {
    case 'lowerLetter': case 'a': return letters(n);
    case 'upperLetter': case 'A': return letters(n).toUpperCase();
    case 'lowerRoman': case 'i': return roman(n);
    case 'upperRoman': case 'I': return roman(n).toUpperCase();
    case 'decimalZero': return n < 10 ? `0${n}` : String(n);
    default: return String(n);
  }
}

export const BULLETS = ['•', '◦', '▪'];
