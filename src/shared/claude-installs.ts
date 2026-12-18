import type { T } from './i18n/t.ts';

/** One copy of Claude Code found on this computer: its path and version (null: it did not answer). */
export interface ClaudeInstall { path: string; version: string | null }

/**
 * The installs besides the one Battuta uses: every one found but that path. With the copy the
 * SDK ships in use, all of them (old or broken ones that gave way to it).
 */
export function otherInstalls(c: { path: string | null; installs?: readonly ClaudeInstall[] | undefined }): ClaudeInstall[] {
  return (c.installs ?? []).filter((x) => x.path !== c.path);
}

/** Said in one line, in Estado, the guide and `battuta doctor`; null when there are none. */
export function otherInstallsLine(others: readonly ClaudeInstall[], t: T): string | null {
  if (!others.length) return null;
  const list = others.map((x) => t('status.claudeInstall', { path: x.path, version: x.version ?? t('status.claudeInstallSilent') })).join(', ');
  return t('status.claudeOthers', { list });
}
