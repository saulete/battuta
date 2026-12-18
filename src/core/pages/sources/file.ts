import { createHash } from 'node:crypto';
import { Files } from '../../../system/files.ts';
import { showFile } from '../../show-file.ts';
import { SOURCE_LIMITS, type RowsMap } from '../../../shared/pages/sources/index.ts';
import type { SheetData, SourceData } from '../../../shared/pages/types.ts';
import { mapRows, type RowsError } from './rows.ts';
import { readSheetData, sheetFormat, type SheetError } from './sheet.ts';
import type { ConnectorCalls, ConnectorError } from './connector.ts';
import type { WebCalls, WebError } from './http.ts';
import type { ScriptCalls, ScriptError } from './script.ts';
import type { Approvals } from './calls.ts';

/**
 * A file of the project read into a page's rows, found with show_file's rules (the session's folder
 * or its project, no link out, never a forbidden place), when the page is made and each time it is
 * opened again: a spreadsheet (.xlsx, .xlsm, .csv, .tsv) with Battuta's own readers, or a JSON file
 * by its `rows`. A file of the same size, time and content is not read again.
 */

export interface SourceDeps {
  forbidden: string[];
  /** Battuta's trash folder for Files. */
  trashDir: string;
  now: () => number;
  /** The person's connectors, for a source that calls one; absent where none can be called. */
  connectors?: ConnectorCalls;
  /** The checked network and the person's keys, for a web address. */
  web?: WebCalls;
  /** The person's programs: run in the page's folder, with the keys they keep for them. */
  scripts?: ScriptCalls;
  /** The person's approvals of the sources that call out, and the card where one can answer. */
  approvals?: Approvals;
  /** Battuta's language now: with the zone, how dates like `05/06/2026` are read when none tells (typed.ts). */
  lang?: () => string;
}

export type SourceError = 'missing' | 'outside' | 'forbidden' | SheetError | RowsError | ConnectorError | WebError | ScriptError;
export type FileRead =
  | { ok: true; changed: false }
  | { ok: true; changed: true; data: SourceData }
  | { ok: false; error: SourceError; sheets?: string[]; column?: string; keys?: string[]; sample?: string };

const hex = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const isJson = (name: string) => /\.json$/i.test(name);

async function bytesOf(files: Files, rel: string): Promise<Buffer> {
  const f = await files.raw(rel, SOURCE_LIMITS.bytes + 1);
  const parts: Buffer[] = [];
  for await (const c of f.stream) parts.push(c as Buffer);
  return Buffer.concat(parts);
}

/** What a file source needs: its path as the session wrote it, a workbook's sheet, a JSON file's rows and zone, and how undecided dates are read. */
export interface FileSpec { file: string; sheet?: string; rows?: RowsMap; zone?: string; dayFirst?: boolean }
/** What the page holds of it, to tell whether it changed. */
export type FileKnown = { modified?: string; size?: number; sha256?: string };

export async function readFile(d: SourceDeps, w: { cwd: string; projectPath: string }, src: FileSpec, known?: FileKnown): Promise<FileRead> {
  const found = await showFile({ path: src.file, cwd: w.cwd, projectPath: w.projectPath, forbidden: d.forbidden });
  if (!found.ok) return { ok: false, error: found.error === 'outside' || found.error === 'forbidden' ? found.error : 'missing' };
  if (!isJson(found.path) && !sheetFormat(found.path)) return { ok: false, error: 'format' };
  const files = new Files(found.scope === 'session' ? w.cwd : w.projectPath, d.trashDir, d.forbidden);
  try {
    const meta = await files.meta(found.path);
    if (meta.size > SOURCE_LIMITS.bytes) return { ok: false, error: 'too-big' };
    const modified = new Date(meta.mtimeMs).toISOString();
    if (known && known.size === meta.size && known.modified === modified) return { ok: true, changed: false };
    const bytes = await bytesOf(files, found.path);
    const sha256 = hex(bytes);
    if (known && known.sha256 === sha256) return { ok: true, changed: false };
    const origin = { kind: 'file' as const, file: src.file, readAt: new Date(d.now()).toISOString(), modified, size: bytes.byteLength, sha256 };
    if (isJson(found.path)) {
      const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      const r = mapRows(text, src.rows ?? {}, { format: 'json', ...(src.zone ? { zone: src.zone } : {}), ...(src.dayFirst !== undefined ? { dayFirst: src.dayFirst } : {}) });
      if (!r.ok) return { ok: false, error: r.error, ...(r.column ? { column: r.column } : {}), ...(r.keys ? { keys: r.keys } : {}), ...(r.sample ? { sample: r.sample } : {}) };
      return { ok: true, changed: true, data: { origin, columns: r.columns, rows: r.rows, ...(r.dateOrder ? { dateOrder: r.dateOrder } : {}) } };
    }
    const read = await readSheetData(found.path, bytes, src.sheet, src.dayFirst !== undefined ? { dayFirst: src.dayFirst } : {});
    if (!read.ok) return { ok: false, error: read.error, ...(read.sheets ? { sheets: read.sheets } : {}) };
    return { ok: true, changed: true, data: { origin: { ...origin, ...(read.sheet ? { sheet: read.sheet } : {}) }, columns: read.columns, rows: read.rows, ...(read.dateOrder ? { dateOrder: read.dateOrder } : {}) } };
  } catch {
    return { ok: false, error: 'unreadable' };
  }
}

/** A page of one sheet from before sources: its sheet, read as it always was. */
export async function readSource(
  d: SourceDeps, w: { cwd: string; projectPath: string }, src: { file: string; sheet?: string }, known?: SheetData['source'],
): Promise<{ ok: true; changed: false } | { ok: true; changed: true; sheet: SheetData } | { ok: false; error: SourceError; sheets?: string[] }> {
  if (isJson(src.file)) return { ok: false, error: 'format' };
  const r = await readFile(d, w, src, known);
  if (!r.ok) return { ok: false, error: r.error, ...(r.sheets ? { sheets: r.sheets } : {}) };
  if (!r.changed) return r;
  const o = r.data.origin;
  return {
    ok: true, changed: true,
    sheet: {
      source: { file: src.file, ...(o.sheet ? { sheet: o.sheet } : {}), readAt: o.readAt, modified: o.modified!, size: o.size!, sha256: o.sha256! },
      columns: r.data.columns, rows: r.data.rows,
    },
  };
}
