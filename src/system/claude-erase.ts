import { lstat, readdir, readFile, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { writeFileAtomic } from './library-files.ts';

/**
 * What Claude Code keeps of a session and of a folder, erased for good (a project erased
 * for good by its app). Claude Code writes, under its folder (`claudeHome`):
 * - by session id: the transcript `projects/<slug>/<id>.jsonl` and its folder `<id>/` (subagents),
 *   `file-history/<id>/` (copies of the files it changed), `session-env/<id>/`, `debug/<id>.txt`,
 *   `todos/<id>-*.json` and the telemetry it could not send (`telemetry/*.<id>.*.json`);
 * - plans (`plans/<name>.md`), named by words, which its transcript names: those named go;
 * - what the person typed, `history.jsonl`, a line each with the session and the folder, and the
 *   long pastes it points to (`paste-cache/<hash>.txt`);
 * - by folder: its entry in `.claude.json` (and in the backups of that file) and `projects/<slug>/`
 *   with the folder's memory.
 * `shell-snapshots/` holds the shell's settings, nothing of a session: it is left.
 *
 * Nothing is followed through a link (a link is removed as itself) and only names that are an id
 * become paths. Each function answers what it could not erase (`claude:<place>`), never throws for it.
 */

const ID = /^[A-Za-z0-9-]{1,80}$/;
const HASH = /^[A-Za-z0-9]{1,128}$/;
/** How much of a transcript is read to find the plans it names (they are named early and often). */
const PLAN_SCAN_BYTES = 16 * 1024 * 1024;

/** Claude Code's name for a folder's place under `projects/`: every character not a letter or a digit is a dash. */
export const claudeSlug = (folder: string): string => folder.replace(/[^a-zA-Z0-9]/g, '-');

const under = (path: string, folder: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

async function remove(path: string, left: string[], what: string): Promise<void> {
  try { await rm(path, { recursive: true, force: true }); } catch { left.push(`claude:${what}`); }
}

async function names(dir: string): Promise<string[]> {
  const st = await lstat(dir).catch(() => null);
  if (!st?.isDirectory()) return [];
  return readdir(dir).catch(() => []);
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * How a transcript names a plan of this Claude Code: by its whole path, `<claudeHome>/plans/<name>.md`
 * (as it is, or with its backslashes escaped in JSON). A bare `plans/<name>.md` may be another
 * project's own file and is never taken.
 */
function planPattern(claudeHome: string): RegExp {
  const homes = [...new Set([claudeHome, claudeHome.replace(/\\/g, '\\\\')])].map(escaped).join('|');
  return new RegExp(`(?:${homes})(?:[\\\\/])+plans(?:[\\\\/])+([A-Za-z0-9._-]{1,120}\\.md)`, 'g');
}

/** The plans a text names, by their file name only. */
export function plansIn(text: string, claudeHome: string): string[] {
  return [...text.matchAll(planPattern(claudeHome))].map((m) => m[1]!).filter((n) => !n.startsWith('.'));
}

async function readCapped(path: string): Promise<string> {
  const st = await lstat(path).catch(() => null);
  if (!st?.isFile()) return '';
  if (st.size <= PLAN_SCAN_BYTES) return readFile(path, 'utf8').catch(() => '');
  return (await readFile(path).catch(() => Buffer.alloc(0))).subarray(0, PLAN_SCAN_BYTES).toString('utf8');
}

/** A JSON-lines file without the lines `goes` takes, written whole; the long pastes those lines named. */
async function filterLines(file: string, goes: (line: Record<string, unknown>) => boolean): Promise<{ pastes: string[]; failed: boolean }> {
  const pastes: string[] = [];
  // A running Claude Code of another folder may add a line meanwhile: written only if the file did
  // not change while it was read, tried again otherwise.
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await lstat(file).catch(() => null);
    if (!before?.isFile()) return { pastes, failed: false };
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text === null) return { pastes, failed: true };
    const kept: string[] = [];
    let dropped = 0;
    for (const raw of text.split('\n')) {
      if (!raw.trim()) continue;
      let line: Record<string, unknown> | null = null;
      try { line = JSON.parse(raw) as Record<string, unknown>; } catch { /* kept as it is */ }
      if (line && goes(line)) {
        dropped++;
        for (const p of Object.values((line.pastedContents as Record<string, { contentHash?: unknown }> | undefined) ?? {})) {
          if (typeof p?.contentHash === 'string' && HASH.test(p.contentHash)) pastes.push(p.contentHash);
        }
      } else kept.push(raw);
    }
    if (!dropped) return { pastes, failed: false };
    const now = await stat(file).catch(() => null);
    if (!now || now.size !== before.size || now.mtimeMs !== before.mtimeMs) continue;
    try {
      await writeFileAtomic(file, kept.length ? `${kept.join('\n')}\n` : '', before.mode & 0o777);
      return { pastes, failed: false };
    } catch { return { pastes, failed: true }; }
  }
  return { pastes, failed: true };
}

async function dropPastes(claudeHome: string, hashes: string[], left: string[]): Promise<void> {
  for (const h of new Set(hashes)) await remove(join(claudeHome, 'paste-cache', `${h}.txt`), left, 'paste-cache');
}

/** One session of Claude Code, everywhere it keeps it. */
export async function eraseClaudeSession(claudeHome: string, sessionId: string): Promise<string[]> {
  const left: string[] = [];
  if (!ID.test(sessionId)) return left;
  const projects = join(claudeHome, 'projects');
  const plans = new Set<string>();
  for (const slug of await names(projects)) {
    const dir = join(projects, slug);
    const transcript = join(dir, `${sessionId}.jsonl`);
    for (const p of plansIn(await readCapped(transcript), claudeHome)) plans.add(p);
    for (const sub of await names(join(dir, sessionId, 'subagents'))) for (const p of plansIn(await readCapped(join(dir, sessionId, 'subagents', sub)), claudeHome)) plans.add(p);
    await remove(transcript, left, 'transcript');
    await remove(join(dir, sessionId), left, 'transcript');
  }
  for (const p of plans) await remove(join(claudeHome, 'plans', p), left, 'plans');
  for (const sub of ['file-history', 'session-env']) await remove(join(claudeHome, sub, sessionId), left, sub);
  await remove(join(claudeHome, 'debug', `${sessionId}.txt`), left, 'debug');
  for (const n of await names(join(claudeHome, 'todos'))) if (n.startsWith(`${sessionId}-`)) await remove(join(claudeHome, 'todos', n), left, 'todos');
  for (const n of await names(join(claudeHome, 'telemetry'))) if (n.includes(`.${sessionId}.`)) await remove(join(claudeHome, 'telemetry', n), left, 'telemetry');
  const typed = await filterLines(join(claudeHome, 'history.jsonl'), (l) => l.sessionId === sessionId);
  if (typed.failed) left.push('claude:history');
  await dropPastes(claudeHome, typed.pastes, left);
  return [...new Set(left)];
}

/**
 * A config file without the projects under `folder`; false when it could not be looked at (a link,
 * not JSON) or rewritten. A running Claude Code may write it meanwhile: written only if it did not
 * change while it was read (the same bytes read again just before), tried again otherwise, so the
 * person's settings are never lost.
 * `afterRead` lets a test change the file in that gap.
 */
export async function dropProjects(file: string, folder: string, o: { afterRead?: () => Promise<void> } = {}): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const st = await lstat(file).catch(() => null);
    if (!st) return true;
    // A link or something not a file, or one that is not JSON, could not be looked at: said as left.
    if (!st.isFile()) return false;
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text === null) return false;
    let v: unknown;
    try { v = JSON.parse(text); } catch { return false; }
    const projects = (v as { projects?: unknown } | null)?.projects;
    if (!projects || typeof projects !== 'object' || Array.isArray(projects)) return true;
    const keys = Object.keys(projects).filter((k) => under(k, folder));
    if (!keys.length) return true;
    for (const k of keys) delete (projects as Record<string, unknown>)[k];
    await o.afterRead?.();
    const now = await stat(file).catch(() => null);
    if (!now || now.size !== st.size || now.mtimeMs !== st.mtimeMs || (await readFile(file, 'utf8').catch(() => null)) !== text) continue;
    try { await writeFileAtomic(file, JSON.stringify(v, null, 2), st.mode & 0o777); return true; } catch { return false; }
  }
  return false;
}

/** The first `cwd` a transcript names (its folder); null when it names none in its first lines. */
async function cwdOf(path: string): Promise<string | null> {
  const head = (await readFile(path).catch(() => Buffer.alloc(0))).subarray(0, 64 * 1024).toString('utf8');
  for (const raw of head.split('\n')) {
    try { const l = JSON.parse(raw) as { cwd?: unknown }; if (typeof l.cwd === 'string') return l.cwd; } catch { /* a cut line */ }
  }
  return null;
}

/**
 * What Claude Code keeps of a folder: the lines typed there, its entry in `.claude.json` (and that
 * file's backups), and its place under `projects/`: the conversations held there in this folder go
 * (sessions from outside Battuta too), and the place with its memory goes once nothing of another
 * folder is in it (two folders can share a slug).
 */
export async function eraseClaudeFolder(claudeHome: string, configFile: string, folder: string): Promise<string[]> {
  const left: string[] = [];
  const typed = await filterLines(join(claudeHome, 'history.jsonl'), (l) => typeof l.project === 'string' && under(l.project, folder));
  if (typed.failed) left.push('claude:history');
  await dropPastes(claudeHome, typed.pastes, left);
  const configs = [configFile];
  for (const dir of [dirname(configFile), join(claudeHome, 'backups')]) {
    for (const n of await names(dir)) if (n.startsWith(`${basename(configFile)}.backup`)) configs.push(join(dir, n));
  }
  for (const f of configs) if (!(await dropProjects(f, folder))) left.push('claude:config');
  const slug = join(claudeHome, 'projects', claudeSlug(folder));
  let foreign = false;
  for (const n of await names(slug)) {
    if (!n.endsWith('.jsonl')) continue;
    const id = n.slice(0, -'.jsonl'.length);
    const cwd = await cwdOf(join(slug, n));
    if (cwd !== null && !under(cwd, folder)) { foreign = true; continue; }
    left.push(...await eraseClaudeSession(claudeHome, id));
  }
  if (foreign) await remove(join(slug, 'memory'), left, 'memory');
  else await remove(slug, left, 'memory');
  return [...new Set(left)];
}
