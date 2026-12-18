import { foldedName, OUTPUT_LIMITS } from './step-files.ts';
import { windowsNameProblem } from '../../shared/folder-name.ts';

/**
 * What a step may leave where the person chose (spec 6, «Lo que sale»): any file the steps make,
 * with no list of formats, and only safety brakes, on by default. The person may turn each off for a
 * routine on its card or with «Cambiar» (OutputAllow), never a session. Pure: the disk is
 * open-output.ts's.
 *
 * - Nothing that runs when it is opened: a program, a script or shortcut a system opens by running
 *   it (by its extension, also on a folder: `Informe.app`), a file with the permission to run, and an
 *   Office or OpenDocument file with macros.
 * - A sheet without dangerous formulas: a CSV or TSV is written with its formulas as text (neutralizeCsv);
 *   an Office or OpenDocument file is read part by part (output-content.ts): a formula with a
 *   function outside SAFE_FUNCTIONS, or anything fetched from outside when it opens, is refused.
 * - Never over a file of the person's: each run's file takes the date and time of the run in its
 *   name, and a number after it when that name is taken.
 * - Tops of size and number, that the person can raise up to what a step can write at all.
 */

/**
 * The brakes of what leaves that the person turned off for a routine (spec 6, «Los frenos»): any
 * formula (also what a document fetches from outside when it opens), documents with macros and
 * files that run when opened, and no tops. Absent or false: the brake is on.
 */
export interface OutputAllow { anyFormula?: true; runnable?: true; noTops?: true }

/** Where a routine's steps leave files, as the person chose it with the picker, the tops the person set and the brakes turned off. */
export interface OutputChoice {
  path: string; limits?: Partial<OutputLimits>; move?: boolean; allow?: OutputAllow;
  /** How each step's files are written, where the person chose otherwise than the flow proposes (writing.ts), by step id. */
  writing?: Record<string, { mode: 'mismo' | 'nuevo' | 'por_caso'; keep: number | null }>;
}
/** «Probar» on a proposal's card: the brakes and tops the person has on the card at that moment (never a session's). */
export type TrialBrakes = Pick<OutputChoice, 'limits' | 'allow'>;

export interface OutputLimits { files: number; fileBytes: number; totalBytes: number }

/** The tops by default: a Word with pictures fits, a folder full of them does not. */
export const OPEN_LIMITS: OutputLimits = { files: 100, fileBytes: 20 * 1024 * 1024, totalBytes: 100 * 1024 * 1024 };
/** How far the person may raise them: a step never writes a file past 64 MB, nor more than 512 MB in its folder (code-step.ts). */
export const OPEN_CEILINGS: OutputLimits = { files: 1_000, fileBytes: 64 * 1024 * 1024, totalBytes: 512 * 1024 * 1024 };

/** «Sin topes»: no number of files nor size from the routine; what is left is the disk's own room (code-step.ts). */
export const NO_TOPS: OutputLimits = { files: Infinity, fileBytes: Infinity, totalBytes: Infinity };

/** The tops a run applies: none when the person turned them off, else the routine's own (outputLimits). */
export const limitsInForce = (c: Pick<OutputChoice, 'limits' | 'allow'> | null | undefined): OutputLimits => (c?.allow?.noTops ? NO_TOPS : outputLimits(c?.limits));

/** The tops of a routine: its own within the ceilings, else the defaults. */
export function outputLimits(own: Partial<OutputLimits> | undefined): OutputLimits {
  const pick = (k: keyof OutputLimits) => {
    const v = own?.[k];
    return typeof v === 'number' && Number.isInteger(v) && v > 0 ? Math.min(v, OPEN_CEILINGS[k]) : OPEN_LIMITS[k];
  };
  return { files: pick('files'), fileBytes: pick('fileBytes'), totalBytes: pick('totalBytes') };
}

/**
 * Extensions a system opens by running what is inside: programs, scripts, shortcuts and installers
 * of Windows, macOS and Linux desktops. A file with one of them never leaves a step for the person.
 */
export const RUNS_ON_OPEN: ReadonlySet<string> = new Set([
  // Windows: programs, scripts, shortcuts and what the shell runs.
  '.exe', '.com', '.bat', '.cmd', '.lnk', '.pif', '.scr', '.msi', '.msp', '.mst', '.cpl', '.hta', '.ps1', '.psm1', '.psd1', '.ps1xml', '.vb', '.vbs', '.vbe',
  '.js', '.jse', '.ws', '.wsf', '.wsc', '.wsh', '.sct', '.reg', '.inf', '.scf', '.url', '.msc', '.gadget', '.application', '.appref-ms', '.xbap', '.chm',
  '.jar', '.library-ms', '.settingcontent-ms', '.diagcab', '.appx', '.msix', '.msu', '.cab', '.psc1', '.vsto', '.wsb', '.rdp', '.website', '.search-ms', '.shortcut',
  '.mht', '.mhtml', '.one', '.jnlp',
  // Disk images a system mounts and opens on a double click.
  '.iso', '.img', '.vhd', '.vhdx',
  // Office add-ins, web queries, Access databases with code, and text sheets Excel opens with their formulas.
  '.xll', '.wll', '.iqy', '.slk', '.dif', '.accde', '.accdb', '.mde', '.mdb', '.ade', '.adp',
  // Scripts an interpreter runs on a double click.
  '.py', '.pyw', '.pyz',
  // macOS: programs, scripts, Terminal files, installers.
  '.app', '.command', '.tool', '.scpt', '.scptd', '.applescript', '.workflow', '.action', '.terminal', '.pkg', '.mpkg', '.dmg', '.prefpane', '.saver', '.kext', '.plugin', '.bundle', '.webloc', '.inetloc', '.fileloc', '.mobileconfig',
  // Linux desktops and shells.
  '.desktop', '.sh', '.bash', '.zsh', '.csh', '.ksh', '.appimage', '.deb', '.rpm',
  // Office with macros: the formats that carry them by name.
  '.docm', '.dotm', '.xlsm', '.xltm', '.xlam', '.xlsb', '.pptm', '.potm', '.ppsm', '.ppam', '.sldm',
]);

/** The extension of a name, in lowercase, or ''. */
const extOf = (name: string) => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
};

/** Why one part of a path a step leaves cannot be kept, or null. A name that runs passes only when the person allowed it. */
function partProblem(part: string, allow?: OutputAllow): string | null {
  if (part === '' || part === '.' || part === '..') return 'no empty, «.» or «..» part';
  if (part.startsWith('.')) return 'nothing hidden (a name starting with a dot)';
  if (part.length > OUTPUT_LIMITS.nameChars) return `a name of ${OUTPUT_LIMITS.nameChars} characters at most`;
  if (!allow?.runnable && RUNS_ON_OPEN.has(extOf(part))) return `«${extOf(part)}» runs when it is opened: never left for the person`;
  return windowsNameProblem(part);
}

/** One entry of salida/, as listed without following links, with whether it may be run. */
export interface OpenEntry { path: string; kind: 'file' | 'folder' | 'link' | 'other'; size: number; exec?: boolean }

/** Why salida/ as a whole cannot reach the person's folder, or null: kinds, names, what runs (unless allowed), tops, and names a disk would join. */
export function openOutputsProblem(entries: readonly OpenEntry[], limits: OutputLimits, allow?: OutputAllow): string | null {
  let files = 0;
  let total = 0;
  const seen = new Map<string, string>();
  for (const e of entries) {
    if (e.kind === 'link') return `«${e.path}» is a link: only plain files leave a step`;
    if (e.kind === 'other') return `«${e.path}» is not a plain file (a pipe, a device or a socket)`;
    const parts = e.path.split('/');
    if (parts.length > OUTPUT_LIMITS.parts) return `«${e.path}»: ${OUTPUT_LIMITS.parts - 1} folders deep at most`;
    for (const p of parts) {
      const bad = partProblem(p, allow);
      if (bad) return `«${e.path}»: ${bad}`;
    }
    if (e.kind === 'file') {
      if (e.exec && !allow?.runnable) return `«${e.path}» has the permission to run: never left for the person`;
      if (++files > limits.files) return `more than ${limits.files} files`;
      if (e.size > limits.fileBytes) return `«${e.path}» is bigger than ${limits.fileBytes / 1024 / 1024} MB`;
      total += e.size;
      if (total > limits.totalBytes) return `more than ${limits.totalBytes / 1024 / 1024} MB in all`;
    }
    const key = foldedName(e.path);
    const other = seen.get(key);
    if (other !== undefined) return `«${other}» and «${e.path}» differ only in case or accents: a disk would join them`;
    seen.set(key, e.path);
  }
  return null;
}

/** The parts of a zip (by name) that carry macros or code, in Office and OpenDocument files. */
const MACRO_PARTS = /(^|\/)(vbaProject\.bin|vbaData\.xml|vbaProjectSignature\.bin)$|(^|\/)macrosheets\/|(^|\/)activeX\/|^Basic\/|^Scripts\//i;
/** Parts that make a sheet reach outside when it opens: links to other workbooks, data connections, web queries. */
const OUTSIDE_PARTS = /(^|\/)(externalLinks\/|connections\.xml$|queryTables\/)/i;

/** Why a zip's part names say it carries macros or reaches outside, or null: macros pass with `runnable`, what reaches outside with `anyFormula`. */
export function zipPartsProblem(names: readonly string[], allow?: OutputAllow): string | null {
  for (const n of names) {
    if (!allow?.runnable && MACRO_PARTS.test(n)) return 'it carries macros or code that would run when it is opened';
    if (!allow?.anyFormula && OUTSIDE_PARTS.test(n)) return 'it links to other files or data from outside, which a sheet fetches when it is opened';
  }
  return null;
}

/** A compound file of the old Office formats (.doc, .xls, .ppt) with a VBA project: its stream names are UTF-16. */
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const VBA_STREAMS = ['_VBA_PROJECT', 'Macros'].map((s) => Buffer.from(s, 'utf16le'));
export const isOle = (bytes: Buffer): boolean => bytes.subarray(0, 8).equals(OLE_MAGIC);
export const oleMacroProblem = (bytes: Buffer): string | null =>
  isOle(bytes) && VBA_STREAMS.some((s) => bytes.includes(s)) ? 'it carries macros that would run when it is opened' : null;
export const isZip = (bytes: Buffer): boolean => bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50;

/**
 * The functions a formula in what a step leaves may use (spec 6, «Lo que sale»): a list of the ones
 * allowed, never of the ones refused. Math, statistics, text, logic, dates and lookups inside the
 * same workbook, all pure: none reaches outside, runs anything or reads the computer.
 */
export const SAFE_FUNCTIONS: ReadonlySet<string> = new Set([
  // Math.
  'SUM', 'SUMIF', 'SUMIFS', 'SUMPRODUCT', 'SUMSQ', 'PRODUCT', 'ROUND', 'ROUNDUP', 'ROUNDDOWN', 'MROUND', 'CEILING', 'CEILING.MATH', 'FLOOR', 'FLOOR.MATH',
  'INT', 'TRUNC', 'ABS', 'SIGN', 'MOD', 'QUOTIENT', 'POWER', 'SQRT', 'EXP', 'LN', 'LOG', 'LOG10', 'PI', 'RAND', 'RANDBETWEEN', 'GCD', 'LCM', 'FACT', 'EVEN', 'ODD',
  'SUBTOTAL', 'AGGREGATE',
  // Statistics.
  'AVERAGE', 'AVERAGEA', 'AVERAGEIF', 'AVERAGEIFS', 'COUNT', 'COUNTA', 'COUNTBLANK', 'COUNTIF', 'COUNTIFS', 'MIN', 'MINA', 'MINIFS', 'MAX', 'MAXA', 'MAXIFS',
  'MEDIAN', 'MODE', 'MODE.SNGL', 'STDEV', 'STDEV.S', 'STDEV.P', 'VAR', 'VAR.S', 'VAR.P', 'LARGE', 'SMALL', 'RANK', 'RANK.EQ', 'PERCENTILE', 'QUARTILE',
  // Text.
  'CONCAT', 'CONCATENATE', 'TEXTJOIN', 'TEXT', 'LEFT', 'RIGHT', 'MID', 'LEN', 'TRIM', 'UPPER', 'LOWER', 'PROPER', 'SUBSTITUTE', 'REPLACE', 'FIND', 'SEARCH',
  'REPT', 'VALUE', 'NUMBERVALUE', 'EXACT', 'CHAR', 'CODE', 'CLEAN', 'FIXED', 'DOLLAR', 'T', 'N',
  // Logic.
  'IF', 'IFS', 'IFERROR', 'IFNA', 'AND', 'OR', 'NOT', 'XOR', 'TRUE', 'FALSE', 'SWITCH', 'NA', 'ISBLANK', 'ISNUMBER', 'ISTEXT', 'ISNONTEXT', 'ISERROR', 'ISERR',
  'ISNA', 'ISLOGICAL', 'ISEVEN', 'ISODD',
  // Dates.
  'DATE', 'DATEVALUE', 'TIME', 'TIMEVALUE', 'TODAY', 'NOW', 'YEAR', 'MONTH', 'DAY', 'HOUR', 'MINUTE', 'SECOND', 'WEEKDAY', 'WEEKNUM', 'ISOWEEKNUM', 'EDATE',
  'EOMONTH', 'DAYS', 'DATEDIF', 'NETWORKDAYS', 'NETWORKDAYS.INTL', 'WORKDAY', 'WORKDAY.INTL', 'YEARFRAC',
  // Lookups inside the same workbook.
  'VLOOKUP', 'HLOOKUP', 'XLOOKUP', 'LOOKUP', 'INDEX', 'MATCH', 'XMATCH', 'CHOOSE', 'ROW', 'ROWS', 'COLUMN', 'COLUMNS', 'OFFSET', 'FILTER', 'SORT', 'UNIQUE', 'TRANSPOSE',
  // Money, pure arithmetic.
  'PMT', 'FV', 'PV', 'NPV', 'IRR', 'RATE', 'NPER',
]);

/** How Excel writes a function of the list: `_xlfn.` and `_xlws.` before its name. */
/** A function that calls another program: `DDE(…)` (LibreOffice and OpenDocument), under any prefix. */
const DDE_FUNCTION = /(^|\.)DDE(AUTO)?$/;
const functionName = (raw: string) => raw.toUpperCase().replace(/^(_XLFN\.)?(_XLWS\.)?/, '');

/**
 * A formula read in tokens: its texts in double quotes become `""` and its sheet names in single
 * quotes (a quote inside doubled, `'a''b'`) become `''`, each kept apart, so a quote of one kind
 * inside the other never hides what comes after it. What is inside brackets (a table's columns,
 * `Tabla1[[#This Row],[Importe]]`, or another workbook's number) stays in `bare` but not in
 * `outer`; a quote inside them, which Excel reads as one more character of the name, is said.
 */
function tokens(f: string): { bare: string; outer: string; names: string[]; quoteInBrackets: boolean; open: boolean } {
  let bare = '';
  let outer = '';
  let depth = 0;
  let quoteInBrackets = false;
  const names: string[] = [];
  for (let i = 0; i < f.length; i++) {
    const q = f[i]!;
    if (depth > 0) {
      if (q === '"' || q === "'") quoteInBrackets = true;
      if (q === '[') depth++;
      else if (q === ']') depth--;
      bare += q;
      continue;
    }
    if (q === '[') { depth = 1; bare += q; continue; }
    if (q !== '"' && q !== "'") { bare += q; outer += q; continue; }
    let inside = '';
    for (i++; i < f.length; i++) {
      if (f[i] !== q) { inside += f[i]; continue; }
      if (f[i + 1] === q) { inside += q; i++; continue; }
      break;
    }
    bare += q + q;
    outer += q + q;
    if (q === "'") names.push(inside);
  }
  return { bare, outer, names, quoteInBrackets, open: depth > 0 };
}

/**
 * Why a formula cannot leave in what a step makes, or null: a function that is not in SAFE_FUNCTIONS,
 * a reference to another workbook (`[1]Hoja!A1`, `'[otro.xlsx]Hoja'!A1`, a path, a URL), a call to
 * another program (DDE, `cmd|' /c calc'!A1`: a `|` outside texts, names and brackets has no other
 * use) or a quote inside a table's brackets. The text arrives decoded (output-content.ts). Excel's
 * formulas only: an OpenDocument file carries no formula at all, unless the person allowed any.
 * `anyFormula` lets any function and another workbook through; DDE runs another program, so only
 * `runnable` lets it through, and while it is refused a bracket or quote that could hide it still is.
 */
export function formulaProblem(f: string, allow?: OutputAllow): string | null {
  if (allow?.anyFormula && allow.runnable) return null;
  const { bare, outer, names, quoteInBrackets, open } = tokens(f);
  if (!allow?.runnable && (outer.includes('|') || [...outer.matchAll(/([A-Za-z_][A-Za-z0-9_.]*)\s*\(/g)].some((m) => DDE_FUNCTION.test(functionName(m[1]!))))) return 'a formula that calls another program (DDE)';
  // A bracket left open or a quote inside one could hide a call or a function from the checks that are still on.
  if (open) return `a formula with a bracket left open (${f.slice(0, 60)})`;
  if (quoteInBrackets) return `a formula with a quote inside a table's brackets, which could hide what comes after it (${f.slice(0, 60)})`;
  if (allow?.anyFormula) return null;
  // Another workbook: in a sheet's name (a path or `[otro.xlsx]` inside the quotes), or in Excel's own form (`[1]Hoja!A1`).
  if (names.some((n) => /[[\]\\/]|:/.test(n)) || /(?:file|https?|ftp):|\\\\/i.test(bare) || /\[[^\]]+\][^!(),+\-*/&=<>;^]*!/.test(bare)) {
    return `a formula that reads another file (${f.slice(0, 60)})`;
  }
  // Functions outside brackets: a column may be called «Importe (€)».
  for (const m of outer.matchAll(/([A-Za-z_][A-Za-z0-9_.]*)\s*\(/g)) {
    const name = functionName(m[1]!);
    if (!SAFE_FUNCTIONS.has(name)) return `a formula with ${m[1]!.slice(0, 40)}, which what a step leaves may not carry: only math, text, logic, dates and lookups inside the workbook (${f.slice(0, 60)})`;
  }
  return null;
}

/** A sheet written as text whose formulas are neutralized as it leaves (neutralizeCsv). */
export const isTextSheet = (name: string): boolean => ['.csv', '.tsv'].includes(extOf(name));

/**
 * The name a file takes in the person's folder: the run's date and time before its extension
 * (`informe-2026-12-10-0930.md`), and `-2`, `-3`… when that name is already taken.
 */
export function datedName(name: string, stamp: string, n = 1): string {
  const dot = name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  return `${base}-${stamp}${n > 1 ? `-${n}` : ''}${ext}`;
}

/**
 * Where a case's own file goes, from what an earlier step said (`dejar`): a folder relative to the
 * person's chosen one (two levels at most, `""` for that folder itself) and a name (the case's own by
 * default; without an extension it keeps the case's). Every part with the brakes of a name: nothing
 * hidden, no `..`, keepable on Windows, nothing that runs when opened. Or why not: what a step (or the
 * AI) says is never a path out of the chosen folder.
 */
export function placeTarget(folder: unknown, name: unknown, original: string): { ok: true; parts: string[]; name: string } | { ok: false; error: string } {
  if (typeof folder !== 'string') return { ok: false, error: 'the folder for the case is not a text' };
  const clean = folder.trim().replace(/^\/+|\/+$/g, '');
  if (clean.includes('\\') || /^[A-Za-z]:/.test(clean) || folder.trim().startsWith('/')) return { ok: false, error: `«${folder}»: a folder inside the chosen one, never a path of its own` };
  const parts = clean === '' || clean === '.' ? [] : clean.split('/');
  if (parts.length > OUTPUT_LIMITS.parts - 1) return { ok: false, error: `«${folder}»: ${OUTPUT_LIMITS.parts - 1} folders deep at most` };
  for (const p of parts) {
    const bad = partProblem(p);
    if (bad) return { ok: false, error: `«${folder}»: ${bad}` };
  }
  let file = original.normalize('NFC');
  if (name !== undefined && name !== null) {
    if (typeof name !== 'string' || !name.trim() || name.includes('/') || name.includes('\\')) return { ok: false, error: 'the name for the case is a file name, never a path' };
    file = name.trim().normalize('NFC');
    if (!extOf(file) && extOf(original)) file += extOf(original);
  }
  const bad = partProblem(file);
  return bad ? { ok: false, error: `«${file}»: ${bad}` } : { ok: true, parts: parts.map((p) => p.normalize('NFC')), name: file };
}

/** The `n`-th name tried for a file that must not take another's place: its own, then `-2`, `-3`… before the extension. */
export function numberedName(name: string, n: number): string {
  if (n <= 1) return name;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)}-${n}${name.slice(dot)}` : `${name}-${n}`;
}
