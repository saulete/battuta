import { useState } from 'preact/hooks';
import { t, appState, go } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { showToast, showToastActions, type ToastAction } from '../toast.ts';
import { gitFailed, syncFailureOf } from '../fail-text.ts';
import { isOn, officeKey } from '../modules.ts';
import { showUntrusted } from './RepoTrust.tsx';

export type Author = { name: string; email: string };

/** Whether gh is there and signed in (Estado's check): only then is «Usar mi cuenta de GitHub» offered. */
export const ghSignedIn = (): boolean => !!appState.value?.checks.find((c) => c.id === 'gh')?.ok;

/** What gh proposes, or null (said in a toast): nothing is written. */
export async function askGithubAuthor(): Promise<Author | null> {
  const a = await api.githubAuthor().catch(() => null);
  if (!a) showToast(t.value('git.github.none'));
  return a;
}

/**
 * «Usar mi cuenta de GitHub» where Battuta asks for the commit author: the GitHub user and its private
 * address (`ID+user@users.noreply.github.com`), so the real email is never published. It only fills
 * what the person then saves (or types in the terminal), and they can change it. Not shown without gh
 * signed in.
 */
export function GithubAuthorButton({ onAuthor, small }: { onAuthor: (a: Author) => void; small?: boolean }) {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  if (!ghSignedIn()) return null;
  const use = async () => {
    setBusy(true);
    try { const a = await askGithubAuthor(); if (a) onAuthor(a); } finally { setBusy(false); }
  };
  return (
    <Button variant="ghost" size={small ? 'sm' : 'md'} tip={tr('git.github.hint')} disabled={busy} onClick={() => void use()}>
      {tr('git.github.use')}
    </Button>
  );
}

async function copyAuthorCommand(): Promise<void> {
  const command = t.value('status.gitAuthorCommand');
  try { await navigator.clipboard.writeText(command); showToast(t.value('status.copied')); } catch { showToast(command); }
}

/**
 * The no-identity notice: said in words, with where to set the author. With gh signed in, «Usar mi
 * cuenta de GitHub» takes the person there with the proposal ready (Estado's terminal with the command
 * typed, or Ajustes › Servidor's form, where they fill it with one more press and save).
 */
export function showNoIdentity(): void {
  const tr = t.value;
  const server = !!appState.value?.capabilities?.server;
  const actions: ToastAction[] = ghSignedIn()
    ? [{ label: tr('git.github.use'), run: () => (server ? go('settings', 'server') : go('status', 'github-author')) }]
    : server ? [{ label: tr('status.actSetAuthorServer'), run: () => go('settings', 'server') }]
      // Without the developer tools Estado has neither its line nor a terminal: the command, to take away.
      : !isOn('vcs') ? [{ label: tr('status.actCopyCommand'), run: () => copyAuthorCommand() }]
        : [{ label: tr('status.actSetAuthor'), run: () => go('status', 'gitAuthor') }];
  showToastActions(tr(server ? 'git.noIdentity' : officeKey('git.noIdentity', 'git.noIdentityOffice')), actions);
}

/**
 * Where a session can take over what the panel cannot do: bring in the remote's commits with a merge.
 * In a session's panel, its own session; elsewhere, a new one on the project.
 */
export interface SyncWays { /** The repository it was in, and what to do again once trusted: the notice offers the trust itself. */ untrusted?: { repo: string; again?: () => void }; askSession?: { name: string; ask: () => void }; newSession?: () => void }

/**
 * A git write that failed: the no-identity notice with its way out; the remote ahead or both sides
 * with their own commits with «Pedir a … que lo junte» (or a new session); or the reason in words.
 */
export function notifyGitFailed(e: unknown, ways: SyncWays = {}): void {
  if (e instanceof ApiError && e.message === 'no-identity') { showNoIdentity(); return; }
  if (ways.untrusted && e instanceof ApiError && e.message === 'repo-untrusted') { showUntrusted(ways.untrusted.repo, ways.untrusted.again); return; }
  const sync = syncFailureOf(e);
  if (sync === 'remote-ahead' || sync === 'diverged') {
    const tr = t.value;
    const actions: ToastAction[] = ways.askSession
      ? [{ label: tr('git.sync.askMerge', { name: ways.askSession.name }), run: ways.askSession.ask }]
      : ways.newSession ? [{ label: tr('git.newSessionForThis'), run: ways.newSession }] : [];
    if (actions.length) { showToastActions(gitFailed(e), actions); return; }
  }
  showToast(gitFailed(e));
}

/** The command Estado types in its terminal for an author: the person runs it (Enter) or changes it first. */
export const authorCommand = (a: Author): string => `git config --global user.name "${a.name}"; git config --global user.email "${a.email}"`;
