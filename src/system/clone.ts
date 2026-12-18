import { spawn } from 'node:child_process';
import { lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { which, run, withoutSecrets } from './exec.ts';
import { gitBinary } from './git-bin.ts';
import { configEnv, gitNowhere } from './git-head.ts';
import { looksLikeKeyName } from '../shared/key-args.ts';

/** Where a clone may come from: https, ssh, or a local path (no options, no odd transports). */
export const CLONE_URL = /^(https:\/\/[^\s]+|ssh:\/\/[^\s]+|git@[A-Za-z0-9.-]+:[^\s]+|\/[^\s]*|[A-Za-z]:[\\/][^\s]*)$/;

export type CloneError = 'git-missing' | 'bad-url' | 'url-credentials' | 'bad-destination' | 'destination-busy' | 'destination-cloning' | 'failed';

/** Destinations being cloned right now: a second clone to the same place is refused («destination-cloning»). */
const cloning = new Set<string>();
/**
 * Whether an address carries a credential: a password in any, a user in an https one (a token often
 * goes there), or a key in its query (`?access_token=…`). git's arguments are readable by every user of
 * the machine while it runs, and the address stays in .git/config. ssh's user (`git@…`) is a name, not a
 * secret. Read as written, not parsed: an address `new URL` refuses (a mistyped port) still reaches git.
 */
export const credentialsInUrl = (url: string): boolean => {
  const scheme = /^(https|ssh):\/\//i.exec(url)?.[1]?.toLowerCase();
  if (!scheme) return false;
  const rest = url.slice(scheme.length + 3);
  const authority = rest.split(/[/?#]/, 1)[0] ?? '';
  const at = authority.lastIndexOf('@');
  if (at >= 0) {
    const [user = '', ...pass] = authority.slice(0, at).split(':');
    if (pass.join(':') !== '' || (scheme === 'https' && user !== '')) return true;
  }
  const query = /\?([^#]*)/.exec(rest)?.[1] ?? '';
  return query.split('&').some((pair) => {
    const name = pair.split('=', 1)[0] ?? '';
    try { return looksLikeKeyName(decodeURIComponent(name)); } catch { return looksLikeKeyName(name); }
  });
};

/**
 * «Clonar» (spec 6): git clone with live progress, no tokens. A half-done clone is removed.
 * The destination must not exist or be an empty folder.
 */
export async function clone(url: string, dest: string, onProgress: (line: string) => void, personConfig?: [string, string][], personGhDir?: string): Promise<{ ok: true } | { ok: false; error: CloneError; detail: string }> {
  if (!CLONE_URL.test(url) || url.startsWith('-')) return { ok: false, error: 'bad-url', detail: '' };
  // No tokens (spec 6): git's credential manager or ssh instead.
  if (credentialsInUrl(url)) return { ok: false, error: 'url-credentials', detail: '' };
  if (!isAbsolute(dest)) return { ok: false, error: 'bad-destination', detail: '' };
  // Checked and marked with no await in between: two clones to the same place that
  // arrive together cannot both pass. Normalized, so «/a/b» and «/a/b/» are the same destination.
  const target = resolve(dest);
  if (cloning.has(target)) return { ok: false, error: 'destination-cloning', detail: '' };
  cloning.add(target);
  try {
    const g = await gitBinary();
    if (!g) return { ok: false, error: 'git-missing', detail: '' };
    // Battuta makes the folder itself, never recursive (as «Iniciar git» does with .git): what a failed
    // clone removes is then ours by construction, never something another program made meanwhile.
    // The parent may be made too, and it stays.
    await mkdir(dirname(target), { recursive: true }).catch(() => {});
    let created = true;
    try { await mkdir(target); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return { ok: false, error: 'failed', detail: e instanceof Error ? e.message : String(e) };
      created = false;
      // lstat, not stat: a link (even a broken one) is something there, busy, never removed.
      const existing = await lstat(target).then((s) => s, () => null);
      if (!existing || !existing.isDirectory() || (await readdir(target)).length > 0) return { ok: false, error: 'destination-busy', detail: '' };
    }
    return await cloneInto(g, url, target, created, onProgress, personConfig, personGhDir);
  } finally {
    cloning.delete(target);
  }
}

async function cloneInto(g: string, url: string, dest: string, created: boolean, onProgress: (line: string) => void, personConfig?: [string, string][], personGhDir?: string): Promise<{ ok: true } | { ok: false; error: CloneError; detail: string }> {
  let tail = '';
  const args = ['clone', '--progress', '--', url, dest];
  const env: NodeJS.ProcessEnv = { ...withoutSecrets(), GIT_TERMINAL_PROMPT: '0' };
  if (personConfig) {
    // Several people: their config by environment, no process credentials, ssh or global config.
    for (const k of ['SSH_AUTH_SOCK', 'SSH_ASKPASS', 'GIT_SSH_COMMAND', 'GIT_SSH', 'GIT_ASKPASS', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete env[k];
    for (const k of Object.keys(env)) if (/^GIT_CONFIG_(COUNT|KEY_|VALUE_)/.test(k)) delete env[k];
    // By environment, not `-c`: a key may carry an «=» (url.<base>.insteadOf).
    Object.assign(env, configEnv(personConfig));
    env.GIT_CONFIG_GLOBAL = gitNowhere().file;
    env.GIT_CONFIG_NOSYSTEM = '1';
    if (personGhDir) env.GH_CONFIG_DIR = personGhDir;
  } else {
    env.GIT_SSH_COMMAND = process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes';
  }
  const code = await new Promise<number>((resolve) => {
    // Never a prompt (no terminal to answer it): no password prompt, ssh in batch mode; 30 min at most.
    const child = spawn(g, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env });
    const timer = setTimeout(() => child.kill(), 30 * 60_000);
    child.on('close', () => clearTimeout(timer));
    child.stderr!.on('data', (d: Buffer) => {
      const text = d.toString();
      tail = (tail + text).slice(-4000);
      for (const line of text.split(/[\r\n]+/)) if (line.trim()) onProgress(line.trim());
    });
    child.on('error', () => resolve(1));
    child.on('close', (c) => resolve(c ?? 1));
  });
  if (code === 0) return { ok: true };
  if (created) await rm(dest, { recursive: true, force: true });
  return { ok: false, error: 'failed', detail: tail.trim().split(/[\r\n]+/).slice(-6).join('\n') };
}

/** Your repos from `gh`, only if it is installed and signed in; otherwise null (no list). */
export async function ghRepos(): Promise<{ name: string; url: string }[] | null> {
  const gh = await which('gh');
  if (!gh) return null;
  if ((await run(gh, ['auth', 'status'])) === null) return null;
  const out = await run(gh, ['repo', 'list', '--limit', '100', '--json', 'nameWithOwner,url'], { timeoutMs: 20_000 });
  if (!out) return null;
  try {
    return (JSON.parse(out) as { nameWithOwner: string; url: string }[]).map((r) => ({ name: r.nameWithOwner, url: r.url }));
  } catch {
    return null;
  }
}
