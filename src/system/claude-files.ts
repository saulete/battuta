import { lstat, readdir, readFile, open, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { isPidAlive, processStartMs } from './process.ts';
import type { RegistryEntry } from '../core/conversation-reader.ts';

export { readTail } from './tail.ts';

/**
 * Read-only access to Claude Code's own files (spec 4). Never settings.json, .credentials.json or
 * the registry's .key files: only the paths named here.
 */
export type { RegistryEntry };

const REGISTRY_FILE = /^\d+\.json$/;

/**
 * `checkStart` limits the (one `ps` per entry) reused-pid check to the sessions that matter: Battuta's
 * own, where a wrong «alive» blocks resuming and a wrong «dead» could start a second process.
 */
/** Reused-pid verdicts, by pid and registration time: one `ps` per process, not one per poll. */
const startVerdicts = new Map<string, boolean>();

export async function readRegistry(claudeHome: string, checkStart: (sessionId: string) => boolean = () => true, strict = false): Promise<RegistryEntry[]> {
  const dir = join(claudeHome, 'sessions');
  let names: string[];
  try { names = await readdir(dir); } catch (e) {
    // Where the answer decides whether to start a process, «could not read» is not «nobody».
    if (strict && (e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    return [];
  }
  const out: RegistryEntry[] = [];
  for (const name of names.filter((n) => REGISTRY_FILE.test(n))) {
    try {
      const v = JSON.parse(await readFile(join(dir, name), 'utf8')) as Record<string, unknown>;
      const pid = Number(v.pid);
      if (!Number.isInteger(pid) || typeof v.sessionId !== 'string') continue;
      const s = (k: string) => (typeof v[k] === 'string' ? (v[k] as string) : null);
      // A pid alive is not enough after a crash: it may have been reused. A reused pid belongs to a
      // process that started after the session registered; when unsure, it counts as alive (safe side).
      let alive = isPidAlive(pid);
      const registeredAt = typeof v.startedAt === 'number' ? v.startedAt : null;
      if (alive && registeredAt && checkStart(v.sessionId)) {
        const key = `${pid}:${registeredAt}`;
        let ok = startVerdicts.get(key);
        if (ok === undefined) {
          const started = await processStartMs(pid);
          ok = !(started !== null && started > registeredAt + 60_000);
          startVerdicts.set(key, ok);
          if (startVerdicts.size > 2000) startVerdicts.clear();
        }
        alive = ok;
      }
      const recorded = s('procStart');
      out.push({
        pid, sessionId: v.sessionId, cwd: s('cwd') ?? '', status: s('status') ?? 'unknown', entrypoint: s('entrypoint'), kind: s('kind'),
        name: s('name'), procStart: recorded, startedAt: typeof v.startedAt === 'number' ? v.startedAt : null, alive,
      });
    } catch {
      // Being written or broken: if its pid is alive, it counts as a live process of unknown session
      // (safe side: nothing is adopted or resumed on a guess).
      const pid = Number(name.slice(0, -'.json'.length));
      if (isPidAlive(pid)) out.push({ pid, sessionId: '*', cwd: '', status: 'unknown', entrypoint: null, kind: null, name: null, procStart: null, startedAt: null, alive: true });
    }
  }
  return out;
}

export interface TranscriptFile { slug: string; sessionId: string; path: string; size: number; mtimeMs: number }

const SESSION_ID = /^[A-Za-z0-9-]{1,80}$/;

/** Every `<project>/<sessionId>.jsonl` under Claude Code's projects folder. */
export async function listTranscripts(claudeHome: string): Promise<TranscriptFile[]> {
  const root = join(claudeHome, 'projects');
  let slugs: string[];
  try { slugs = await readdir(root); } catch { return []; }
  const out: TranscriptFile[] = [];
  for (const slug of slugs) {
    let names: string[];
    try { names = await readdir(join(root, slug)); } catch { continue; }
    for (const n of names) {
      if (!n.endsWith('.jsonl')) continue;
      const sessionId = n.slice(0, -'.jsonl'.length);
      if (!SESSION_ID.test(sessionId)) continue;
      const path = join(root, slug, n);
      try {
        const st = await stat(path);
        if (st.isFile()) out.push({ slug, sessionId, path, size: st.size, mtimeMs: st.mtimeMs });
      } catch { /* gone */ }
    }
  }
  return out;
}

export async function findTranscript(claudeHome: string, sessionId: string): Promise<string | null> {
  if (!SESSION_ID.test(sessionId)) return null;
  const root = join(claudeHome, 'projects');
  let slugs: string[];
  try { slugs = await readdir(root); } catch { return null; }
  for (const slug of slugs) {
    const p = join(root, slug, `${sessionId}.jsonl`);
    if (await stat(p).then((s) => s.isFile(), () => false)) return p;
  }
  return null;
}

/** The registry folder is there (readRegistry takes «none» for «no process», fine for reading only). */
export async function registryExists(claudeHome: string): Promise<boolean> {
  return stat(join(claudeHome, 'sessions')).then((s) => s.isDirectory(), () => false);
}

/**
 * A session's transcript only if it sits where Claude Code keeps it (before moving it):
 * a plain file right inside a project folder of `<claudeHome>/projects`, that folder and the one
 * with the session's id (if any) real folders, nothing reached through a link.
 */
export async function plainTranscript(claudeHome: string, sessionId: string): Promise<{ path: string } | { error: 'not-found' | 'forbidden' }> {
  const path = await findTranscript(claudeHome, sessionId);
  if (!path) return { error: 'not-found' };
  const root = join(claudeHome, 'projects');
  const rel = relative(root, path).split(sep);
  if (rel.length !== 2 || rel[0] === '..' || isAbsolute(rel[0]!)) return { error: 'forbidden' };
  const [slug, file, folder] = await Promise.all([join(root, rel[0]!), path, path.slice(0, -'.jsonl'.length)].map((p) => lstat(p).catch(() => null)));
  if (!slug?.isDirectory() || !file?.isFile() || (folder && !folder.isDirectory())) return { error: 'forbidden' };
  // A case-blind disk (APFS, NTFS) finds `ABC.jsonl` for `abc`: only the very name is that session.
  const names = await readdir(join(root, rel[0]!)).catch(() => [] as string[]);
  if (!names.includes(rel[1]!)) return { error: 'not-found' };
  const real = await realpath(path).catch(() => null);
  const realRoot = await realpath(root).catch(() => null);
  if (!real || !realRoot || real !== join(realRoot, rel[0]!, rel[1]!)) return { error: 'forbidden' };
  return { path };
}

/** The working folder recorded in the first lines of a transcript (to name its project). */
export async function readFirstCwd(path: string, maxBytes = 65_536): Promise<string | null> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
    for (const line of buf.subarray(0, bytesRead).toString('utf8').split('\n')) {
      try {
        const v = JSON.parse(line) as { cwd?: unknown };
        if (typeof v.cwd === 'string' && v.cwd) return v.cwd;
      } catch { /* partial or not JSON */ }
    }
    return null;
  } finally {
    await fh.close();
  }
}

/** The first whole lines of a transcript, up to maxBytes (to read its working folder and origin). */
export async function readFirstLines(path: string, maxBytes = 65_536): Promise<string[]> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    const lines = text.split('\n');
    if (bytesRead === maxBytes) lines.pop();
    return lines.filter((l) => l.trim());
  } finally {
    await fh.close();
  }
}

/**
 * Whole lines of a file from `offset`, at most about `maxBytes` (search index, spec 6). Stops at
 * the last newline so a line still being written is read next time. `id` changes when the file is
 * replaced (inode and birth time), so the index can start it again.
 */
export async function readFrom(path: string, offset: number, maxBytes: number): Promise<{ lines: string[]; end: number; size: number; id: string }> {
  const fh = await open(path, 'r');
  try {
    const st = await fh.stat();
    const id = `${st.ino}:${Math.round(st.birthtimeMs)}`;
    if (offset >= st.size) return { lines: [], end: offset, size: st.size, id };
    const len = Math.min(maxBytes, st.size - offset);
    const buf = Buffer.alloc(len);
    const { bytesRead } = await fh.read(buf, 0, len, offset);
    let cut = buf.subarray(0, bytesRead).lastIndexOf(0x0a);
    // One line longer than maxBytes: read it whole rather than stall on it.
    if (cut < 0 && bytesRead === len && offset + len < st.size) {
      const more = await readFrom(path, offset, maxBytes * 4);
      return more;
    }
    if (cut < 0) return { lines: [], end: offset, size: st.size, id };
    const text = buf.subarray(0, cut).toString('utf8');
    return { lines: text.split('\n'), end: offset + cut + 1, size: st.size, id };
  } finally {
    await fh.close();
  }
}

/** A subagent's transcript, next to its session's (Uso by subagent, spec 6). */
export interface SubagentFile extends TranscriptFile {
  agentId: string;
  agentType: string | null;
  /** From the .meta.json: what launched it and how it ended. */
  toolUseId: string | null;
  description: string | null;
  spawnDepth: number | null;
  model: string | null;
  finished: boolean;
}

/** What `agent-<id>.meta.json` says, tolerating missing or odd fields. */
async function subagentMeta(dir: string, agentId: string): Promise<Pick<SubagentFile, 'agentType' | 'toolUseId' | 'description' | 'spawnDepth' | 'model' | 'finished'>> {
  const none = { agentType: null, toolUseId: null, description: null, spawnDepth: null, model: null, finished: false };
  try {
    const m = JSON.parse(await readFile(join(dir, `agent-${agentId}.meta.json`), 'utf8')) as Record<string, unknown>;
    const str = (x: unknown, n = 100) => (typeof x === 'string' && x.length > 0 && x.length <= n ? x : null);
    const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    return {
      agentType: str(m.agentType),
      toolUseId: str(m.toolUseId, 200),
      description: str(m.description, 200),
      spawnDepth: num(m.spawnDepth),
      model: str(m.model, 100),
      finished: m.finished === true,
    };
  } catch { return none; }
}

/** The subagent files in one `<sessionId>/subagents` folder. */
async function subagentFilesIn(dir: string, slug: string, sessionId: string): Promise<SubagentFile[]> {
  let names: string[];
  try { names = await readdir(dir); } catch { return []; }
  const out: SubagentFile[] = [];
  for (const n of names) {
    const m = /^agent-([A-Za-z0-9]{1,80})\.jsonl$/.exec(n);
    if (!m) continue;
    const path = join(dir, n);
    try {
      const st = await stat(path);
      if (!st.isFile()) continue;
      out.push({ slug, sessionId, path, size: st.size, mtimeMs: st.mtimeMs, agentId: m[1]!, ...(await subagentMeta(dir, m[1]!)) });
    } catch { /* gone */ }
  }
  return out;
}

/** Subagent transcripts: <project>/<sessionId>/subagents/agent-<id>.jsonl, with the kind of agent from its .meta.json. */
export async function listSubagents(claudeHome: string): Promise<SubagentFile[]> {
  const root = join(claudeHome, 'projects');
  let slugs: string[];
  try { slugs = await readdir(root); } catch { return []; }
  const out: SubagentFile[] = [];
  for (const slug of slugs) {
    let ids: string[];
    try { ids = await readdir(join(root, slug)); } catch { continue; }
    for (const sessionId of ids) {
      if (!SESSION_ID.test(sessionId)) continue;
      out.push(...(await subagentFilesIn(join(root, slug, sessionId, 'subagents'), slug, sessionId)));
    }
  }
  return out;
}

/** The subagent transcripts of one session: its folder only, no walk over every project. */
export async function listSubagentsOf(claudeHome: string, sessionId: string): Promise<SubagentFile[]> {
  if (!SESSION_ID.test(sessionId)) return [];
  const root = join(claudeHome, 'projects');
  let slugs: string[];
  try { slugs = await readdir(root); } catch { return []; }
  const out: SubagentFile[] = [];
  for (const slug of slugs) out.push(...(await subagentFilesIn(join(root, slug, sessionId, 'subagents'), slug, sessionId)));
  return out;
}
