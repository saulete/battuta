import { spawnSync } from 'node:child_process';
import { withoutSecrets } from './exec.ts';

/**
 * The system's language for a Battuta started with no LANG. The Finder, and launchd (the
 * autostart job at login, and an update's `launchctl kickstart`), give a process only what its plist
 * says, which never had LANG: Battuta, its sessions (of Claude Code and of OpenCode) and what they run
 * would speak no language. On macOS the system's own (`AppleLocale`) is taken, cleaned and only if that
 * locale is installed; otherwise `en_US.UTF-8`; never an invalid LANG. A LANG or LC_ALL already set is
 * left as it is, and so are other systems (a server or a container sets its own).
 */
export interface LocaleDeps {
  platform?: NodeJS.Platform;
  /** `defaults read -g AppleLocale`; null when it cannot be read. */
  appleLocale?: () => string | null;
  /** `locale -a`; null when it cannot be read. */
  installed?: () => string[] | null;
}

const FALLBACK = 'en_US.UTF-8';

/**
 * A locale for LANG out of an AppleLocale value (`es_ES`, `en_ES@rg=eszzzz`, `zh-Hans_CN`, `es_419`):
 * what follows `@` goes, dashes become underscores, a script (`Hans`) goes; `<language>_<REGION>.UTF-8`
 * when that is installed; with no valid region (`es_419`, `es`), one of the same language that is
 * installed (`es_ES.UTF-8` first, else the first in order); else the fallback when it is; else none.
 */
export function localeOf(raw: string, installed: readonly string[] | null): string | null {
  if (!installed) return null;
  const has = (l: string) => installed.some((x) => x === l || x.toLowerCase() === l.toLowerCase().replace('utf-8', 'utf8'));
  const parts = raw.trim().replace(/@.*/, '').replace(/-/g, '_').split('_').filter(Boolean);
  const language = parts[0] && /^[a-z]{2,3}$/.test(parts[0]) ? parts[0] : null;
  const region = parts.slice(1).find((p) => /^[A-Z]{2}$/.test(p));
  const wanted = language && region ? `${language}_${region}.UTF-8` : null;
  if (wanted && has(wanted)) return wanted;
  if (language && !region) {
    const same = installed.filter((x) => new RegExp(`^${language}_[A-Z]{2}\\.UTF-?8$`, 'i').test(x)).map((x) => x.replace(/\.utf-?8$/i, '.UTF-8')).sort();
    const own = `${language}_${language.toUpperCase()}.UTF-8`;
    if (same.length) return same.includes(own) ? own : same[0]!;
  }
  return has(FALLBACK) ? FALLBACK : null;
}

const read = (cmd: string, args: string[]): string | null => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 2000, env: withoutSecrets() });
  return r.status === 0 ? r.stdout : null;
};

/** Sets LANG in `env` (Battuta's own, before anything is started) when the system says one and none is set. */
export function systemLocale(env: Record<string, string | undefined>, d: LocaleDeps = {}): void {
  if ((d.platform ?? process.platform) !== 'darwin' || env.LANG || env.LC_ALL) return;
  const apple = (d.appleLocale ?? (() => read('/usr/bin/defaults', ['read', '-g', 'AppleLocale'])))() ?? '';
  const installed = (d.installed ?? (() => read('/usr/bin/locale', ['-a'])?.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) ?? null))();
  const lang = localeOf(apple, installed);
  if (lang) env.LANG = lang;
}
