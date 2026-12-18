import { isMainThread } from 'node:worker_threads';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { serveWorker, type WorkerContext } from './worker-host.ts';
import { etagOf } from './file-etag.ts';
import { foldersAreReal } from './no-links.ts';
import { compile, findAll, preview, replaceAll, type SearchOptions, type Spot } from './text-search.ts';
import { decodeText } from './text-encoding.ts';

/**
 * The worker thread of «Buscar en el proyecto» (spec 6): it reads the files the
 * server chose (project-search.ts) and runs the person's pattern on them, so a pattern that takes
 * forever only ever holds this thread, which the server stops (WorkerHost: a limit per file and one
 * for the whole search). Each file is said to the host before it is looked at (`item`).
 *
 * A file is read only if it is still a plain file reached without any link (each folder on its way
 * is a folder by lstat, and it is opened with O_NOFOLLOW and checked to be the file looked at),
 * not over the size limit, and text (decodeText: never a binary, which has NUL bytes or too many
 * control bytes).
 */

/** One match as the list shows it: its line cut around it if long, and where it starts in that cut. */
export interface ShownMatch extends Spot { text: string; at: number; cutStart: boolean; cutEnd: boolean }
/** A file with matches: its tag (the one Ficheros saves against), how many and the first ones. */
export interface FileHit { path: string; etag: string; count: number; matches: ShownMatch[] }

export interface SearchChunkTask {
  kind: 'search';
  /** The folder's real path; `files` are relative to it, with «/». */
  root: string;
  files: string[];
  from: number;
  /** Files left out (slow on an earlier try). */
  skip: string[];
  query: string;
  options: SearchOptions;
  /** Matches still to show; a file past it keeps its count, with fewer shown. */
  room: number;
  maxFileBytes: number;
  previewChars: number;
  /** After this long, the chunk ends at the next file. */
  budgetMs: number;
}
export interface SearchChunk { next: number; hits: FileHit[]; shown: number; binary: number; tooBig: number }

export interface ReplaceTask { kind: 'replace'; text: string; query: string; options: SearchOptions; replacement: string; only?: Spot }
export interface ReplaceDone { text: string; replaced: number; spots: Spot[] }

export type Task = SearchChunkTask | ReplaceTask;

type Read = { text: string; etag: string } | 'binary' | 'too-big' | 'skip';

const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

async function readOne(root: string, rel: string, max: number, dirs: Map<string, Promise<boolean>>): Promise<Read> {
  const abs = join(root, ...rel.split('/'));
  const st = await lstat(abs).catch(() => null);
  if (!st || !st.isFile()) return 'skip';
  if (st.size > max) return 'too-big';
  // Every folder on its way is a folder, not a link: none was swapped for one since the list was
  // made. Asked by folder (lstat), never by comparing spellings (a Mac's «año» decomposed, «Src»).
  if (!(await foldersAreReal(root, rel, dirs))) return 'skip';
  const fh = await open(abs, READ_FLAGS).catch(() => null);
  if (!fh) return 'skip';
  try {
    const now = await fh.stat();
    if (!now.isFile() || now.ino !== st.ino || now.dev !== st.dev) return 'skip';
    if (now.size > max) return 'too-big';
    const buf = Buffer.allocUnsafe(now.size + 1);
    let n = 0;
    while (n < buf.length) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    if (n > max) return 'too-big';
    const data = buf.subarray(0, n);
    const t = decodeText(data);
    if (!t) return 'binary';
    return { text: t.text, etag: etagOf(data) };
  } finally {
    await fh.close().catch(() => {});
  }
}

export async function searchChunk(task: SearchChunkTask, ctx: WorkerContext): Promise<SearchChunk> {
  const re = compile(task.query, task.options);
  const start = Date.now();
  const skip = new Set(task.skip);
  const dirs = new Map<string, Promise<boolean>>();
  const out: SearchChunk = { next: task.from, hits: [], shown: 0, binary: 0, tooBig: 0 };
  let i = task.from;
  for (; i < task.files.length; i++) {
    if (i > task.from && Date.now() - start > task.budgetMs) break;
    if (out.shown >= task.room || ctx.stopping()) break;
    const rel = task.files[i]!;
    if (skip.has(rel)) continue;
    ctx.item(rel);
    const got = await readOne(task.root, rel, task.maxFileBytes, dirs);
    if (got === 'binary') out.binary++;
    else if (got === 'too-big') out.tooBig++;
    else if (got !== 'skip') {
      const contents = new Map<number, string>();
      const spots = findAll(got.text, re, (line, content) => contents.set(line, content));
      if (spots.length) {
        const room = task.room - out.shown;
        const matches = spots.slice(0, room).map((s) => ({ ...s, ...preview(contents.get(s.line) ?? '', s.col, s.len, task.previewChars) }));
        out.hits.push({ path: rel, etag: got.etag, count: spots.length, matches });
        out.shown += matches.length;
      }
    }
    ctx.idle();
  }
  out.next = i;
  return out;
}

export function replaceIn(task: ReplaceTask, ctx: WorkerContext): ReplaceDone {
  ctx.item('replace');
  const re = compile(task.query, task.options);
  const r = replaceAll(task.text, re, task.replacement, task.options.regex, task.only);
  ctx.idle();
  return r;
}

if (!isMainThread) serveWorker<Task, SearchChunk | ReplaceDone>(async (task, ctx) => (task.kind === 'search' ? searchChunk(task, ctx) : replaceIn(task, ctx)));
