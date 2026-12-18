import { scanXml } from '../../shared/office/xml.ts';
import { formulaProblem, isOle, isZip, oleMacroProblem, RUNS_ON_OPEN, zipPartsProblem, type OutputAllow } from './output-rules.ts';

/**
 * What is inside an Office or OpenDocument file a step leaves (spec 6, «Lo que sale»), read with the
 * XML reader of the Office readers: names with any prefix come back by their namespace, entities and
 * CDATA are decoded, nothing is fetched or expanded. Pure: the zip is read by whoever calls.
 *
 * - Excel's formulas only with safe functions (formulaProblem, SAFE_FUNCTIONS): every formula of the
 *   package (a cell's `<f>`, names, validations, formats, a chart's range) is read decoded and checked
 *   against the list of functions allowed. An OpenDocument file carries no formula anywhere.
 * - Nothing it cannot read whole: more parts than are read, one part twice, another encoding.
 * - The parts read as XML are the ones `[Content_Types].xml` says are XML. Any other is looked at
 *   as what it is: a package inside (a presentation's chart carries a workbook) with these same
 *   brakes, an old Office file for macros or a file packaged inside, and anything that runs refused.
 * - Nothing fetched from outside when it opens: a relationship marked external, or whose target has
 *   a scheme, a share or goes above the package (resolved from the folder of the part that names
 *   it), is refused, except a link the person clicks (`hyperlink`, to http, https or mailto); the
 *   same for an OpenDocument `xlink:href`.
 * - Word fields that fetch or call (DDE, DDEAUTO, INCLUDETEXT, INCLUDEPICTURE, IMPORT, LINK), DDE
 *   links in OpenDocument, and names, validations or conditional formats with a formula that reaches
 *   outside (formulaProblem) are refused.
 *
 * The person may turn two brakes off for a routine (OutputAllow): `anyFormula` lets any formula
 * through, OpenDocument's too, and what a document fetches from outside when it opens (another
 * file, data, a remote template or picture, a field that includes one); `runnable` lets macros,
 * programs and scripts inside, files packaged inside and calls to another program (DDE) through.
 */

/** Formulas besides a cell's (any element named `f`: `x:f`, a chart's range, `xm:f`): Excel evaluates them too (names, validations, conditional formats). */
const OTHER_FORMULAS = new Set(['x:definedName', 'x:formula', 'x:formula1', 'x:formula2']);
/** Word field codes that call another program, and those that fetch something, looked for in each field on its own. */
const CALLING_FIELD = /(^|[^A-Z])(DDE|DDEAUTO)(?![A-Z])/i;
const FETCHING_FIELD = /(^|[^A-Z])(INCLUDE[A-Z]*|IMPORT|LINK)(?![A-Z])/i;
/** Between two fields: each `w:fldChar` (begin, separate, end) and each `w:fldSimple` closes the field before it. */
const FIELD_BREAK = '\n';
/** An OpenDocument target with a scheme, an absolute path, a share or a way up: outside the package. */
const outside = (t: string) => /^[a-z][a-z0-9+.-]*:/i.test(t.trim()) || /^[\\/]/.test(t.trim()) || t.split(/[\\/]/).includes('..');
/**
 * Whether a relationship's target is a part of the package: resolved from the folder of the part
 * that names it (`xl/worksheets/_rels/sheet1.xml.rels` names from `xl/worksheets/`; one starting with
 * `/` from the package's root). A scheme, a share or a way above the root is outside.
 */
function inPackage(rels: string, target: string): boolean {
  let t = target.trim();
  try { t = decodeURIComponent(t); } catch { /* as written */ }
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) || /^(\/\/|\\\\)/.test(t)) return false;
  const at = rels.split('/').slice(0, -1);
  if (at[at.length - 1] === '_rels') at.pop();
  const path = t.startsWith('/') || t.startsWith('\\') ? [] : at;
  for (const seg of t.split(/[\\/]/)) {
    if (seg === '' || seg === '.') continue;
    if (seg !== '..') path.push(seg);
    else if (!path.pop()) return false;
  }
  return true;
}
/** The elements of a DDE link, by their name in each format: `ddeLink`, `ddeItems`, `dde-source`, `dde-connection-decl`… */
const DDE_ELEMENT = /^dde/i;
/** A type of `[Content_Types].xml` whose part is XML (VML drawings are XML too). */
const xmlType = (t: string) => /[+/]xml$/i.test(t.split(';')[0]!.trim()) || /\.vmlDrawing$/i.test(t.trim());
/** The first bytes of a program (Windows, Linux, macOS) or a script with its interpreter. */
const PROGRAM_MAGIC = [[0x4d, 0x5a], [0x7f, 0x45, 0x4c, 0x46], [0xfe, 0xed, 0xfa, 0xce], [0xfe, 0xed, 0xfa, 0xcf], [0xce, 0xfa, 0xed, 0xfe], [0xcf, 0xfa, 0xed, 0xfe], [0xca, 0xfe, 0xba, 0xbe], [0x23, 0x21]].map((m) => Buffer.from(m));
/** The stream an old Office file keeps a file packaged inside in (an object that runs what it holds on a double click). */
const PACKAGED = Buffer.from('\u0001Ole10Native', 'utf16le');
/** How many packages one inside another are looked into. */
export const NESTED_MAX = 3;
/** Attributes where OpenDocument keeps a formula (a cell's, a name's, a validation's or a format's), in any namespace. */
const ODF_FORMULA_ATTRS = new Set(['formula', 'expression', 'condition']);
/** A call to another program in an OpenDocument formula, outside its texts and names: the DDE function, or Excel's `programa|tema`. */
const odfCallsProgram = (v: string): boolean => /(^|[^A-Za-z0-9_])DDE(AUTO)?\s*\(|\|/i.test(v.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/g, '""'));
/** A formula however OpenDocument marks it: its namespace before it, or a conditional format's `formula-is(…)`. */
const ODF_FORMULA_VALUE = /^\s*(of|oooc|ooow|msoxl):|\b(formula-is|is-true-formula)\s*\(/i;
/** A name without its prefix. */
const local = (n: string) => n.slice(n.indexOf(':') + 1);
const clickable = (t: string) => /^(https?:|mailto:)/i.test(t.trim());

/** Why one XML part cannot leave, or null. */
export function xmlPartProblem(name: string, xml: string, allow?: OutputAllow): string | null {
  // Read as UTF-8 or UTF-16 only: a part that says it is written otherwise could hide what it holds.
  const declared = /^\s*<\?xml[^>]*\bencoding\s*=\s*["']([^"']+)["']/i.exec(xml)?.[1];
  if (declared && !/^utf-?(8|16)(le|be)?$/i.test(declared)) return `its part «${name}» is written in ${declared.slice(0, 20)}, not UTF-8 or UTF-16`;
  const rels = /\.rels$/i.test(name);
  let problem: string | null = null;
  let collect: string | null = null;
  let text = '';
  let fields = '';
  const stop = (p: string) => { problem = p; return false; };
  try {
    scanXml(xml, {
      open(n, attrs) {
        // OpenDocument carries no formula at all, wherever it is (cells, names, validations, conditional formats): only values.
        if (!(allow?.anyFormula && allow.runnable)) for (const [k, v] of Object.entries(attrs)) {
          if (!ODF_FORMULA_ATTRS.has(local(k)) && !ODF_FORMULA_VALUE.test(v)) continue;
          if (!allow?.anyFormula) return stop('an OpenDocument file with a formula: what a step leaves in OpenDocument carries values only');
          // Any formula, but a call to another program stays with the brake of what runs.
          if (odfCallsProgram(v)) return stop('a formula that calls another program (DDE)');
        }
        if (!allow?.runnable && DDE_ELEMENT.test(local(n))) return stop('it calls another program when it is opened (DDE)');
        if (!allow?.anyFormula && rels && local(n) === 'Relationship') {
          const target = attrs.Target ?? '';
          const external = (attrs.TargetMode ?? '').toLowerCase() === 'external' || !inPackage(name, target);
          if (external && !(/\/hyperlink$/.test(attrs.Type ?? '') && clickable(target))) return stop(`it fetches «${target.slice(0, 80)}» from outside when it is opened (a remote template, a linked picture or another file)`);
        }
        const href = attrs['xlink:href'];
        if (!allow?.anyFormula && href !== undefined && outside(href) && !((n === 'text:a' || n === 'draw:a') && clickable(href))) return stop(`it fetches «${href.slice(0, 80)}» from outside when it is opened`);
        if (n === 'w:fldChar') fields += FIELD_BREAK;
        if (n === 'w:fldSimple') fields += `${FIELD_BREAK}${attrs['w:instr'] ?? ''}${FIELD_BREAK}`;
        if (n === 'w:instrText' || local(n) === 'f' || OTHER_FORMULAS.has(n)) { collect = n; text = ''; }
      },
      text(t) { if (collect) text += t; },
      close(n) {
        if (collect !== n) return;
        collect = null;
        if (n === 'w:instrText') { fields += text; return; }
        const bad = formulaProblem(text, allow);
        if (bad) return stop(bad);
      },
    });
  } catch {
    return `its part «${name}» is not XML that can be read to check it`;
  }
  const each = fields.split(FIELD_BREAK);
  if (!problem && !allow?.runnable && each.some((f) => CALLING_FIELD.test(f))) problem = 'a Word field that calls another program when it is opened (DDE)';
  if (!problem && !allow?.anyFormula && each.some((f) => FETCHING_FIELD.test(f))) problem = 'a Word field that fetches something from outside when it is opened';
  return problem;
}

/**
 * The parts of a package whose content is XML: by their extension (`.xml`, `.rels`, `.vml`) or by
 * their type in `[Content_Types].xml` (its own `Override`, else the `Default` of its extension),
 * either one: whoever writes the file writes that list too, so a type never takes a part out of
 * the check. Null when that list cannot be read.
 */
export function xmlParts(names: readonly string[], contentTypes: string | null): Set<string> | null {
  const byExt = new Map<string, string>();
  const byPart = new Map<string, string>();
  if (contentTypes) {
    try {
      scanXml(contentTypes, {
        open(n, a) {
          if (local(n) === 'Default' && a.Extension) byExt.set(a.Extension.toLowerCase(), a.ContentType ?? '');
          if (local(n) === 'Override' && a.PartName) byPart.set(a.PartName.replace(/^\//, '').toLowerCase(), a.ContentType ?? '');
        },
      });
    } catch { return null; }
  }
  return new Set(names.filter((x) => {
    const ext = x.slice(x.lastIndexOf('.') + 1).toLowerCase();
    const type = byPart.get(x.toLowerCase()) ?? byExt.get(ext);
    return ext === 'xml' || ext === 'rels' || ext === 'vml' || (type !== undefined && xmlType(type));
  }));
}

/** Why a part that is not XML cannot leave, or null: it runs, or an old Office file inside with macros or a file packaged in it; all of it passes with `runnable`. */
export function binaryPartProblem(name: string, bytes: Buffer, allow?: OutputAllow): string | null {
  if (allow?.runnable) return null;
  const dot = name.lastIndexOf('.');
  if ((dot > name.lastIndexOf('/') && RUNS_ON_OPEN.has(name.slice(dot).toLowerCase())) || PROGRAM_MAGIC.some((m) => bytes.subarray(0, m.length).equals(m))) {
    return `its part «${name}» is a program or a script`;
  }
  if (isOle(bytes)) {
    const macros = oleMacroProblem(bytes);
    if (macros) return `its part «${name}»: ${macros}`;
    if (bytes.includes(PACKAGED)) return `its part «${name}» carries a file packaged inside, which runs on a double click`;
  }
  return null;
}

/** XML text from a part's bytes: UTF-8, or UTF-16 by its mark. */
export function xmlText(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  if (bytes[0] === 0xfe && bytes[1] === 0xff) { const b = Buffer.from(bytes.subarray(2)); b.swap16(); return b.toString('utf16le'); }
  return bytes.toString('utf8');
}

/**
 * Why a package (its part names, and a reader of one part) cannot leave, or null. `nested` looks
 * into a package found inside it (a zip part) with these same brakes; without it, one is refused.
 */
export async function packageProblem(names: readonly string[], read: (name: string) => Promise<Buffer>, nested?: (bytes: Buffer) => Promise<string | null>, allow?: OutputAllow): Promise<string | null> {
  // Two parts with one name: which one a program opens is the program's; the check never depends on that.
  const seen = new Set<string>();
  for (const n of names) {
    const k = n.toLowerCase();
    if (seen.has(k)) return `it has the part «${n}» twice`;
    seen.add(k);
  }
  const parts = zipPartsProblem(names, allow);
  if (parts) return parts;
  const listed = names.find((n) => n.toLowerCase() === '[content_types].xml');
  const types = listed ? xmlText(await read(listed)) : null;
  const xml = xmlParts(names, types);
  if (!xml) return 'its list of parts ([Content_Types].xml) cannot be read to check it';
  for (const n of names) {
    const bytes = await read(n);
    if (xml.has(n)) {
      const bad = xmlPartProblem(n, xmlText(bytes), allow);
      if (bad) return bad;
      continue;
    }
    if (isZip(bytes)) {
      const inside = nested ? await nested(bytes) : 'more packages one inside another than are read to check it';
      if (inside) return `its part «${n}»: ${inside}`;
      continue;
    }
    const bad = binaryPartProblem(n, bytes, allow);
    if (bad) return bad;
  }
  return null;
}
