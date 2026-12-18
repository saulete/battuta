import { signal } from '@preact/signals';
import type { CheckView } from '../../src/shared/api.ts';
import { checkAction, type StatusAction } from './status-actions.ts';

/** The last lines git printed while cloning (pushed by the server). */
export const cloneProgress = signal<string[]>([]);

export interface CloneGate {
  /** «Clonar» can be pressed. */
  canStart: boolean;
  /** The checks say git is missing (spec 6: «git no está instalado»; Clonar off). */
  noGit: boolean;
  /** What the git notice of Estado offers («Descargar git»), when git is missing. */
  gitAction: Extract<StatusAction, { kind: 'link' }> | null;
}

/**
 * Whether «Clonar» can start, from the page's checks and the box's fields. Checks not in yet hold
 * nothing back: the server still answers `git-missing` if git is not there.
 */
export function cloneGate(checks: readonly CheckView[] | undefined, f: { url: string; dest: string; busy: boolean }): CloneGate {
  const git = checks?.find((c) => c.id === 'git');
  const noGit = !!git && !git.ok;
  // The git line never depends on where Battuta runs; the author's command is not used for it.
  const a = noGit ? checkAction(git, { server: false, gitAuthorCommand: '' }) : null;
  return { canStart: !noGit && !f.busy && !!f.url.trim() && !!f.dest.trim(), noGit, gitAction: a?.kind === 'link' ? a : null };
}

/** What `watchForGit` listens on: the window, or a stand-in in tests. */
export interface FocusTarget {
  addEventListener(type: 'focus', fn: () => void): void;
  removeEventListener(type: 'focus', fn: () => void): void;
}

/**
 * While git is missing, each time the window gets the focus back (after installing it) `look`
 * has the checks looked at again. Returns the clean-up; with git, there is nothing to watch.
 */
export function watchForGit(noGit: boolean, target: FocusTarget, look: () => void): () => void {
  if (!noGit) return () => {};
  const fn = () => look();
  target.addEventListener('focus', fn);
  return () => target.removeEventListener('focus', fn);
}
