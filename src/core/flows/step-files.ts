import { windowsNameProblem } from '../../shared/folder-name.ts';
import type { StepCoverage } from '../../shared/api.ts';

export type { StepCoverage };

/**
 * What goes into a python step's work folder and what may leave it (plan of Flujos, §2, «Lo que
 * entra» and «Lo que sale»), pure: the names the work folder keeps for itself, which names and kinds
 * may leave salida/, the limits, the sheet without formulas, the ledger of what a routine wrote, and
 * whether a step may run where it cannot be enclosed. The disk is the system layer's
 * (src/system/flow-step/); code-step.ts puts the two together.
 */

/** Only documents, never something that runs or that a program opens as instructions. */
export const OUTPUT_EXTENSIONS: readonly string[] = ['.csv', '.md', '.txt', '.json'];

export const OUTPUT_LIMITS = { files: 50, fileBytes: 10 * 1024 * 1024, totalBytes: 40 * 1024 * 1024, parts: 3, nameChars: 120 };

/** One entry of salida/, as listed without following links. */
export interface OutputEntry { path: string; kind: 'file' | 'folder' | 'link' | 'other'; size: number }

/** How a disk that joins case and the forms of an accent (macOS, Windows) sees a name. */
export const foldedName = (p: string): string => p.normalize('NFC').toLowerCase();

/** Why one part of a path a step leaves or reads cannot be kept, or null. */
function partProblem(part: string): string | null {
  if (part === '' || part === '.' || part === '..') return 'no empty, «.» or «..» part';
  if (part.startsWith('.')) return 'nothing hidden (a name starting with a dot)';
  if (part.length > OUTPUT_LIMITS.nameChars) return `a name of ${OUTPUT_LIMITS.nameChars} characters at most`;
  return windowsNameProblem(part);
}

/**
 * Why a file a step left in salida/ cannot reach the project, or null: `/`-separated, a folder or two
 * at most, every part plain and keepable on Windows, and one of the closed list of extensions, in
 * lowercase (`hoja.CSV` is refused rather than guessed).
 */
export function outputPathProblem(path: string): string | null {
  const parts = path.split('/');
  if (parts.length > OUTPUT_LIMITS.parts) return `«${path}»: ${OUTPUT_LIMITS.parts - 1} folders deep at most`;
  for (const p of parts) {
    const bad = partProblem(p);
    if (bad) return `«${path}»: ${bad}`;
  }
  const name = parts[parts.length - 1]!;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot) : '';
  if (!OUTPUT_EXTENSIONS.includes(ext)) return `«${path}»: only ${OUTPUT_EXTENSIONS.join(', ')} files`;
  return null;
}

/** Why salida/ as a whole cannot reach the project, or null: kinds, names, limits and names a disk would join. */
export function outputsProblem(entries: readonly OutputEntry[]): string | null {
  let files = 0;
  let total = 0;
  const seen = new Map<string, string>();
  for (const e of entries) {
    if (e.kind === 'link') return `«${e.path}» is a link: only plain files leave a step`;
    if (e.kind === 'other') return `«${e.path}» is not a plain file (a pipe, a device or a socket)`;
    if (e.kind === 'folder') {
      const bad = e.path.split('/').map(partProblem).find(Boolean);
      if (bad) return `«${e.path}»: ${bad}`;
    } else {
      const bad = outputPathProblem(e.path);
      if (bad) return bad;
      if (++files > OUTPUT_LIMITS.files) return `more than ${OUTPUT_LIMITS.files} files`;
      if (e.size > OUTPUT_LIMITS.fileBytes) return `«${e.path}» is bigger than ${OUTPUT_LIMITS.fileBytes / 1024 / 1024} MB`;
      total += e.size;
      if (total > OUTPUT_LIMITS.totalBytes) return `more than ${OUTPUT_LIMITS.totalBytes / 1024 / 1024} MB in all`;
    }
    const key = foldedName(e.path);
    const other = seen.get(key);
    if (other !== undefined) return `«${other}» and «${e.path}» differ only in case or accents: a disk would join them`;
    seen.set(key, e.path);
  }
  return null;
}

/** The names of the work folder's own files: what Battuta puts there and what it takes back. */
const WORK_NAMES = ['entrada.json', 'anteriores.jsonl', 'estado.json', 'salida.json', 'salida', 'tmp'];
/** The folder of the work folder that holds a copy of what the person chose (a folder or a file), under fixed names. */
export const INPUT_FOLDER = 'entrada';

/**
 * Why a file the step reads (`lee`) cannot be put at its path in the work folder, or null: never
 * over Battuta's own names (and `entrada/` in a flow with `entrada`), the case's file (`caso` and its extension) or a file of the flow, nor a
 * file where the flow has a folder or the other way round. The work folder holds the flow's copy, its
 * input and what it reads side by side, so a script finds them next to itself.
 */
export function workNameProblem(path: string, flowFiles: Iterable<string>, o: { input?: boolean } = {}): string | null {
  const top = foldedName(path.split('/')[0]!);
  // `entrada/` holds what the person chose, for a flow that has it: a flow from before may still read a file of the project called so.
  if (WORK_NAMES.includes(top) || (o.input && top === INPUT_FOLDER)) return `«${path}» is a name the step's work folder keeps for itself`;
  if (/^caso(\.|$)/.test(top)) return `«${path}»: «caso» is the name of the case's file in the work folder`;
  const mine = foldedName(path);
  for (const f of flowFiles) {
    const theirs = foldedName(f);
    if (theirs === mine || theirs.startsWith(`${mine}/`) || mine.startsWith(`${theirs}/`)) return `«${path}» would be put over «${f}» of the flow`;
  }
  return null;
}

const TRIGGERS = new Set(['=', '+', '-', '@']);
/** Where a spreadsheet may start a cell, whichever separator it splits on, and where a line starts. */
const SPLITS = new Set([',', ';', '\t', '\r', '\n']);
const NUMBER = /^[+-]?(\d+([.,]\d+)*|[.,]\d+)([eE][+-]?\d+)?$/;

/**
 * A cell as text no spreadsheet runs. Wherever a cell could start (the cell's start, and after any
 * separator a spreadsheet might split on, or a line break), past spaces and quotes, a `=`, `+`, `-`
 * or `@` gets a `'` before it unless what follows up to the next split is a plain number (`-12.50`
 * stays a number); a tab or a carriage return opening the cell too (OWASP's list). So a sheet written
 * with «,» and opened by a Spanish Excel that splits on «;» carries no formula either.
 */
function neutralizeCell(cell: string): string {
  let out = '';
  let start = true;
  for (let i = 0; i < cell.length; i++) {
    const c = cell[i]!;
    if (start && i === 0 && (c === '\t' || c === '\r')) { out += `'${c}`; start = false; continue; }
    if (SPLITS.has(c)) { out += c; start = true; continue; }
    if (start && (c === ' ' || c === '"')) { out += c; continue; }
    if (start && TRIGGERS.has(c)) {
      let end = i;
      while (end < cell.length && !SPLITS.has(cell[end]!) && cell[end] !== '"') end++;
      if (!NUMBER.test(cell.slice(i, end).trim())) out += "'";
    }
    out += c;
    start = false;
  }
  return out;
}

/**
 * Each piece of a CSV or TSV a spreadsheet would read as a formula (where neutralizeCell puts its
 * `'`): the whole cell, and each part after a split, from its `=`, `+`, `-` or `@`. For the person who
 * allowed any formula, so that a call to another program (DDE) is still looked for in each one.
 */
export function csvFormulas(text: string): string[] {
  const body = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const out: string[] = [];
  for (const r of parseCsv(body, separatorOf(body))) {
    for (const c of r.cells) {
      if (neutralizeCell(c.text) === c.text) continue;
      for (const piece of [c.text, ...c.text.split(/[,;\t\r\n]/)]) {
        const f = piece.replace(/^[ "]+/, '');
        if (TRIGGERS.has(f[0] ?? '') && !NUMBER.test(f.trim())) out.push(f);
      }
    }
  }
  return out;
}

interface Cell { text: string; quoted: boolean }
interface Row { cells: Cell[]; end: string }

/** The separator of the first row: the most frequent of «,», «;» and tab outside quotes («,» if none). */
function separatorOf(text: string): string {
  const counts = new Map([[',', 0], [';', 0], ['\t', 0]]);
  let quoted = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === '\n' || c === '\r')) break;
    else if (!quoted && counts.has(c)) counts.set(c, counts.get(c)! + 1);
  }
  let best = ',';
  for (const [sep, n] of counts) if (n > counts.get(best)!) best = sep;
  return best;
}

/** RFC 4180 with the given separator, lenient: an unclosed quote runs to the end. */
function parseCsv(text: string, sep: string): Row[] {
  const rows: Row[] = [];
  let cells: Cell[] = [];
  let cell = '';
  let quoted = false;
  let inQuotes = false;
  let i = 0;
  const endCell = () => { cells.push({ text: cell, quoted }); cell = ''; quoted = false; };
  while (i < text.length) {
    const c = text[i]!;
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 2; continue; }
      if (c === '"') { inQuotes = false; i++; continue; }
      cell += c; i++; continue;
    }
    if (c === '"' && cell === '' && !quoted) { quoted = true; inQuotes = true; i++; continue; }
    if (c === sep) { endCell(); i++; continue; }
    if (c === '\n' || c === '\r') {
      const end = c === '\r' && text[i + 1] === '\n' ? '\r\n' : c;
      endCell();
      rows.push({ cells, end });
      cells = [];
      i += end.length;
      continue;
    }
    cell += c; i++;
  }
  if (cell !== '' || quoted || cells.length) { endCell(); rows.push({ cells, end: '' }); }
  return rows;
}

/**
 * A sheet that leaves a step, with every cell a spreadsheet would take for a formula neutralized
 * (a supplier called `=HYPERLINK(…)` would run in Excel). Its separator, quoting, line ends and BOM
 * are kept; a cell is quoted if it was, or if it now holds a separator, a quote or a line break.
 */
export function neutralizeCsv(text: string): string {
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const body = bom ? text.slice(1) : text;
  const sep = separatorOf(body);
  return bom + parseCsv(body, sep).map((r) => r.cells.map((c) => {
    const safe = neutralizeCell(c.text);
    return c.quoted || /[,;\t"\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  }).join(sep) + r.end).join('');
}

/**
 * What a routine wrote in the project, so Battuta only ever replaces its own files (§2): a file
 * there that the routine did not write, or that changed since, is the person's. A claim is made
 * before the file is written, so a run cut between the two still finds it its own when repeated.
 * The saved state keeps it (P6); a trial has none and writes nothing.
 */
export interface OutputLedger {
  /** Whether this routine wrote (or was about to write) exactly these bytes at this project path. */
  owns(path: string, sha256: string): Promise<boolean>;
  /**
   * `slot` says which run, case, step and file of salida/ it was, so a step repeated after a cut finds
   * the name it had (slotted). `series` says which step and file of salida/ it was across runs: the
   * files of one series are the ones «guardar solo los últimos» counts (writing.ts), by the `run`
   * that wrote them. `rel` is its path inside the folder the person chose, which «Dejó» shows.
   */
  claim(path: string, sha256: string, slot?: string, series?: string, run?: string, rel?: string): Promise<void>;
  /** The path last claimed for that slot, or null. */
  slotted?(slot: string): Promise<string | null>;
  /** Whether this routine ever wrote at this path, whatever the bytes. */
  ever?(path: string): Promise<boolean>;
  /** The claims of a series, newest first (a path may come more than once: its newest first), with the run that made each. */
  seriesClaims?(series: string): AsyncIterable<SeriesClaim>;
  /** The path is no longer this routine's (taken to the trash, or the person's now): nothing of it is replaced or counted again. */
  forget?(path: string): Promise<void>;
}

/** One claim of a series: the path, the bytes claimed there and the run that claimed them (null: said by none). */
export interface SeriesClaim { path: string; sha256: string; run: string | null }

export class MemoryLedger implements OutputLedger {
  private readonly written = new Map<string, Set<string>>();
  private readonly slots = new Map<string, string>();
  /** Each series' claims, oldest first. */
  private readonly runs = new Map<string, SeriesClaim[]>();
  async owns(path: string, sha256: string): Promise<boolean> { return this.written.get(path)?.has(sha256) ?? false; }
  async claim(path: string, sha256: string, slot?: string, series?: string, run?: string, _rel?: string): Promise<void> {
    const set = this.written.get(path) ?? new Set<string>();
    set.add(sha256);
    this.written.set(path, set);
    if (slot) this.slots.set(slot, path);
    if (series) this.runs.set(series, [...(this.runs.get(series) ?? []), { path, sha256, run: run ?? null }]);
  }
  async slotted(slot: string): Promise<string | null> { return this.slots.get(slot) ?? null; }
  async ever(path: string): Promise<boolean> { return this.written.has(path); }
  async *seriesClaims(series: string): AsyncIterable<SeriesClaim> {
    yield* [...(this.runs.get(series) ?? [])].reverse();
  }
  async forget(path: string): Promise<void> {
    this.written.delete(path);
    for (const [series, claims] of this.runs) this.runs.set(series, claims.filter((c) => c.path !== path));
  }
}

/**
 * How a version (or a trial) was let run: where the steps were enclosed fully, with the box of an
 * enclosure in part, or with the box of running without the enclosure.
 */
export type StepAcceptance = 'enclosed' | 'partial' | 'confirmed';

/**
 * Whether a step may run here, and how (plan of Flujos, §3, «Sin encierro no hay arranque callado»):
 * where it is enclosed fully it always is, however it was accepted. Where it is enclosed in part it
 * runs enclosed only with a box (the one of that enclosure, or the stronger one of running loose):
 * one accepted where it was enclosed fully needs the box here. Where it cannot be enclosed (Windows,
 * Linux without bubblewrap, a container) it runs loose, as an AI routine runs, only with the person's
 * box, and a version accepted enclosed, fully or in part, never runs loose without it. Several people
 * on one Battuta change nothing here: whoever creates the routine ticks the box, warned on the card
 * that a step then reads what the server's account reads (flows, tanda 2: warnings, not walls).
 */
export function stepCover(o: { coverage: StepCoverage; accepted: StepAcceptance | null }): 'enclosed' | 'partial' | 'unenclosed' | 'needs-confirmation' | 'enclosure-lost' {
  if (o.coverage === 'full') return 'enclosed';
  if (o.coverage === 'partial') return o.accepted === 'partial' || o.accepted === 'confirmed' ? 'partial' : 'needs-confirmation';
  if (o.accepted === 'enclosed' || o.accepted === 'partial') return 'enclosure-lost';
  return o.accepted === 'confirmed' ? 'unenclosed' : 'needs-confirmation';
}
