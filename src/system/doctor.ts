import { readFile } from 'node:fs/promises';
import { UnreadableFileSchema } from './unreadable-file.ts';
import { join } from 'node:path';
import type { Check } from './checks.ts';
import { recentBrokenCopy } from './store.ts';
import type { Key, T } from '../shared/i18n/t.ts';
import { GIT_MAC_TOOLS } from '../shared/api.ts';
import { otherInstallsLine } from '../shared/claude-installs.ts';

/** Each check's fix, the same as Estado's: a new check without its own fix does not type-check. */
export const FIX_KEY: Record<Check['id'], Key> = {
  node: 'status.fixNode',
  claude: 'status.fixClaude',
  git: 'status.fixGit',
  gitAuthor: 'status.fixGitAuthor',
  gh: 'status.fixGh',
  terminal: 'status.fixTerminal',
  rclone: 'status.fixRclone',
  secrets: 'status.fixSecrets',
};

/** How long Estado and `battuta doctor` say sessions.json was set aside. */
const DAMAGE_SHOWN_MS = 7 * 864e5;

/**
 * sessions.json was set aside on a start of the last 7 days: what that start wrote in
 * it, or the newest `sessions.json.broken-<time>` (its save may not have landed).
 * When, and where the copy is; null when there is none. Read only.
 */
export async function sessionsDamage(home: string, now = Date.now()): Promise<{ copy: string; at: number } | null> {
  const file = join(home, 'sessions.json');
  let written: { copy: string; at: number } | null = null;
  try {
    const d = (JSON.parse(await readFile(file, 'utf8')) as { damaged?: { copy?: unknown; at?: unknown } }).damaged;
    if (d && typeof d.copy === 'string' && typeof d.at === 'number' && now - d.at < DAMAGE_SHOWN_MS) written = { copy: d.copy, at: d.at };
  } catch { /* unreadable or missing: the copies below still tell */ }
  const copy = await recentBrokenCopy(file, DAMAGE_SHOWN_MS, now);
  return [written, copy].filter((x) => x !== null).sort((a, b) => b.at - a.at)[0] ?? null;
}

/**
 * The folders Battuta, running in the background, could not read, from
 * `unreadable.json`. Not tried again from here: on a Mac the terminal has permissions of its own, and
 * reading a protected folder would ask for them. Null when there is no file (never started).
 */
export async function unreadableReport(home: string): Promise<{ path: string; since: number }[] | null> {
  let raw: unknown;
  try { raw = JSON.parse(await readFile(join(home, 'unreadable.json'), 'utf8')); } catch { return null; }
  const p = UnreadableFileSchema.safeParse(raw);
  return p.success ? p.data.folders.map((f) => ({ path: f.path, since: f.since })) : null;
}

/**
 * What `battuta doctor` prints: Estado's checks, then whether Battuta starts with the computer's
 * session (spec 6): «–» when it does not, neutral as in Estado, since nothing is broken; null
 * leaves the line out (in a container the platform starts Battuta). Not the Claude account: only a
 * running Battuta knows it. `ok` is false when a required check fails; the optional ones and the
 * autostart never make it fail. `damage`: sessions.json was set aside on a recent start,
 * said as Estado says it, without making it fail (Battuta runs).
 */
export function doctorReport(checks: Check[], autostart: boolean | null, t: T, damage: { copy: string; at: number } | null = null, unreadable: { path: string; since: number }[] | null = null, mac = process.platform === 'darwin', o: { /** Control de versiones on: git missing makes it fail (as in Estado). */ vcsOn?: boolean } = {}): { lines: string[]; ok: boolean } {
  // git on a Mac with only the system's stand-in: Apple's tools bring it.
  const fix = (c: Check) => (c.id === 'git' && c.detail === GIT_MAC_TOOLS ? t('status.fixGitMac') : t(FIX_KEY[c.id], { need: c.detail ?? '' }));
  const lines = checks.flatMap((c) => {
    const line = `${c.ok ? '✓' : '✗'} ${t(`status.${c.id}`)}${c.version ? ` ${c.version}` : ''}${c.ok ? '' : ` — ${fix(c)}`}`;
    // Claude Code installed more than once: which others there are.
    const others = c.ok && c.others ? otherInstallsLine(c.others, t) : null;
    return others ? [line, `  ${others}`] : [line];
  });
  if (autostart !== null) lines.push(`${autostart ? '✓' : '–'} ${t('status.autostart')} — ${t(autostart ? 'status.autostartOn' : 'status.autostartOff')}`);
  if (damage) lines.push(`✗ ${t('status.sessionsDamagedCli', { when: new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(damage.at), copy: damage.copy })}`);
  // A folder Battuta cannot read: said, with how to allow it; Battuta runs, so it does not fail.
  for (const f of unreadable ?? []) {
    lines.push(`✗ ${t('cli.unreadable', { path: f.path })} — ${t(mac ? 'cli.unreadableFixMac' : 'cli.unreadableFix')}`);
  }
  // The Office profile works without git: there it does not make the report fail.
  return { lines, ok: checks.every((c) => c.ok || !c.required || (c.id === 'git' && o.vcsOn === false)) };
}
