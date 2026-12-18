import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { runFull, withoutSecrets } from './exec.ts';
import { writeFileAtomic } from './library-files.ts';

/**
 * What OpenCode keeps of a session, erased (a project erased for good by its app): with its own command,
 * `opencode session delete <id>` (the session and its child sessions), run in Battuta's folders of
 * OpenCode for this person and in the session's folder; then its log, without the lines that name
 * the session or the folder (its own delete writes one too, so the log goes last).
 *
 * What OpenCode keeps elsewhere and does not tie to a session in a way Battuta can read (long tool
 * outputs and terminal outputs kept apart, its snapshots, the pages its base freed) is not touched:
 * the screen says so. Battuta never writes OpenCode's base by hand.
 */
export interface OpencodeEraseDeps {
  /** OpenCode's program as Battuta runs it; null when it is not there (never downloaded). */
  program: () => Promise<{ command: string; args: string[] } | null>;
  /** Battuta's folders of OpenCode for this person (its XDG folders). */
  dirs: () => Promise<{ config: string; data: string; state: string; cache: string; tmp: string; home: string }>;
  timeoutMs?: number;
}

const SESSION = /^[A-Za-z0-9_-]{1,120}$/;

/** Every log file of OpenCode without the lines that name any of `needles`. */
async function cleanLogs(dataDir: string, needles: string[]): Promise<boolean> {
  const dir = join(dataDir, 'opencode', 'log');
  const st = await lstat(dir).catch(() => null);
  if (!st?.isDirectory()) return true;
  let ok = true;
  for (const n of await readdir(dir).catch(() => [] as string[])) {
    const file = join(dir, n);
    const f = await lstat(file).catch(() => null);
    if (!f?.isFile()) continue;
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text === null) { ok = false; continue; }
    const lines = text.split('\n');
    const kept = lines.filter((l) => !needles.some((x) => l.includes(x)));
    if (kept.length === lines.length) continue;
    // A line written meanwhile by a running OpenCode: tried on the next erase rather than lost.
    const now = await stat(file).catch(() => null);
    if (!now || now.size !== f.size) { ok = false; continue; }
    try { await writeFileAtomic(file, kept.join('\n'), f.mode & 0o777); } catch { ok = false; }
  }
  return ok;
}

/** OpenCode's environment for its own command: Battuta's folders of it, never the person's own OpenCode. */
function envOf(dirs: Awaited<ReturnType<OpencodeEraseDeps['dirs']>>): NodeJS.ProcessEnv {
  return {
    ...withoutSecrets(),
    XDG_CONFIG_HOME: dirs.config, XDG_DATA_HOME: dirs.data, XDG_STATE_HOME: dirs.state, XDG_CACHE_HOME: dirs.cache,
    TMPDIR: dirs.tmp, TEMP: dirs.tmp, TMP: dirs.tmp, OPENCODE_TEST_HOME: dirs.home,
    OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1',
  };
}

/** One session of OpenCode. What could not be erased, as `opencode:<place>`. */
export async function eraseOpencodeSession(d: OpencodeEraseDeps, s: { assistantSessionId: string | null; cwd: string }): Promise<string[]> {
  // A session that never got its own id from OpenCode has nothing there.
  if (!s.assistantSessionId || !SESSION.test(s.assistantSessionId)) return [];
  const left: string[] = [];
  const program = await d.program().catch(() => null);
  const dirs = await d.dirs();
  if (!program) left.push('opencode:session');
  else {
    const cwd = await stat(s.cwd).then((x) => (x.isDirectory() ? s.cwd : dirs.home), () => dirs.home);
    const r = await runFull(program.command, [...program.args, 'session', 'delete', '--standalone', s.assistantSessionId], { cwd, env: envOf(dirs), timeoutMs: d.timeoutMs ?? 60_000 });
    if (r.code !== 0) left.push('opencode:session');
  }
  if (!(await cleanLogs(dirs.data, [s.assistantSessionId]))) left.push('opencode:log');
  return left;
}

/** What OpenCode's log says of a folder. */
export async function eraseOpencodeFolder(d: OpencodeEraseDeps, folder: string): Promise<string[]> {
  const dirs = await d.dirs();
  return (await cleanLogs(dirs.data, [folder])) ? [] : ['opencode:log'];
}
