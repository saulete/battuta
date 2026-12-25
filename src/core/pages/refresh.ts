import { join, relative } from 'node:path';
import { Files } from '../../system/files.ts';
import { isObj, knownTimeZone } from '../../shared/pages/check.ts';
import { keepUsedColumns } from '../../shared/pages/keep-used.ts';
import { templateOf } from '../../shared/pages/templates/index.ts';
import type { PageFile } from '../../shared/pages/types.ts';
import { sha256, type ExportedFiles } from '../exported-files.ts';
import { hasSources, sameDay } from '../../shared/pages/sources/index.ts';
import { readSource, readSources, type SourceDeps, type SourceProblem } from './sources/index.ts';

/**
 * A panel is never a frozen picture: when it is opened and one of its sources changed since (a file),
 * or is older than its `max_age` (a connector), Battuta reads it again, writes the page again where it was and keeps that as a new version of the same
 * deliverable. A routine that only keeps a spreadsheet up to date is enough for the panel to move. A
 * source that is gone or cannot be read keeps its last rows, shown with their date, and is named in
 * `problems` (never written into the page: a failure makes no version); the others still come in.
 * When the page file was changed by someone else, or its folder is gone, nothing is written.
 */

export type Refreshed = 'fresh' | 'refreshed' | 'source-gone' | 'page-gone' | 'page-changed';
export interface RefreshResult { state: Refreshed; problems?: Record<string, SourceProblem> }

export interface RefreshDeps extends SourceDeps {
  registry: ExportedFiles;
  /** When each source that calls out was last asked (`readSources`), kept while Battuta runs. */
  asked?: Map<string, number>;
  /** Keeps what is now at the row's path as its newest version (Entregables' «Actualizar»). */
  keep: (rowId: string) => Promise<unknown>;
}

/** The deliverable as it is kept: where its page lives, and the bytes of its newest copy. */
export interface PageRow {
  id: string;
  path: string;
  cwd: string;
  projectPath: string;
  copy: Uint8Array;
}

/** What the page reads now: its sources (new rows, or the last ones) or its one sheet; null when nothing changed. */
async function readAgain(d: RefreshDeps, row: PageRow, page: PageFile, force: boolean): Promise<{ next: PageFile | null; problems?: Record<string, SourceProblem>; gone?: boolean }> {
  const w = { cwd: row.cwd, projectPath: row.projectPath };
  if (hasSources(page.recipe)) {
    const read = await readSources(d, w, page.recipe, page.data ?? {}, { force, page: row.path, ...(d.asked ? { asked: d.asked } : {}) });
    const problems = Object.keys(read.problems).length ? { problems: read.problems } : {};
    return { next: read.changed ? { ...page, data: { ...page.data, sources: read.data.sources ?? {} } } : null, ...problems };
  }
  const src = page?.recipe?.source;
  const known = page?.data?.sheet?.source;
  if (!isObj(src) || typeof src.file !== 'string' || !known) return { next: null };
  const zone = page.recipe.time_zone;
  // On another day the same sheet comes in as new, once, so the day it was read moves (as readSources does).
  const today = sameDay(Date.parse(known.readAt), d.now(), typeof zone === 'string' && knownTimeZone(zone) ? zone : undefined);
  const read = await readSource(d, w, { file: src.file, ...(typeof src.sheet === 'string' ? { sheet: src.sheet } : {}) }, today ? known : undefined);
  if (!read.ok) return { next: null, gone: true };
  return { next: read.changed ? { ...page, data: { ...page.data, sheet: read.sheet } } : null };
}

/** `force`: every source that calls out is asked now, whatever its age («Poner al día ahora», a routine). */
export async function refreshPage(d: RefreshDeps, row: PageRow, o: { force?: boolean } = {}): Promise<RefreshResult> {
  let page: PageFile;
  try {
    page = JSON.parse(new TextDecoder().decode(row.copy)) as PageFile;
  } catch {
    return { state: 'fresh' };
  }
  if (!isObj(page) || !isObj(page.recipe)) return { state: 'fresh' };
  // A template this Battuta does not know now (its app removed, or not loaded): which columns it uses
  // is its own to say, so the page is never written again; it keeps the data it has until its app returns.
  if (!templateOf(page.recipe.template)) return { state: 'fresh' };
  const read = await readAgain(d, row, page, !!o.force);
  const said = read.problems ? { problems: read.problems } : {};
  if (read.gone) return { state: 'source-gone' };
  if (!read.next) return { state: 'fresh', ...said };
  const files = new Files(row.cwd, d.trashDir, d.forbidden);
  const rel = relative(row.cwd, row.path).split('\\').join('/');
  let etag: string;
  try {
    const now = await files.read(rel);
    // Written again only over the version kept: a change somebody made to the page stays theirs.
    const bytes = await files.raw(rel, row.copy.byteLength + 1).then(async (f) => { const parts: Buffer[] = []; for await (const c of f.stream) parts.push(c as Buffer); return Buffer.concat(parts); });
    if (sha256(bytes) !== sha256(row.copy)) return { state: 'page-changed', ...said };
    etag = now.etag;
  } catch {
    return { state: 'page-gone', ...said };
  }
  const next: PageFile = keepUsedColumns(read.next);
  const data = Buffer.from(JSON.stringify(next));
  const done = await files.replace(rel, data, etag);
  if ('conflict' in done) return { state: 'page-changed', ...said };
  await d.registry.record(join(await files.realRoot(), done.path), data).catch((e: unknown) => console.error('exported-files:', e));
  await d.keep(row.id);
  return { state: 'refreshed', ...said };
}
