import { useEffect, useState } from 'preact/hooks';
import { officeKey } from '../modules.ts';
import { t } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { askConfirm } from '../confirm.ts';
import { showToast, showToastActions } from '../toast.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import type { RepoRunnerView, RepoTrustStateView } from '../../../src/shared/api.ts';

/** What a repository brings that git would run on Battuta's writes, folded: the technical list. */
export function RepoTrustDetail({ items }: { items: RepoRunnerView[] }) {
  const tr = t.value;
  return (
    <details class="git-trust-detail">
      <summary>{tr('git.trust.detail')}</summary>
      {items.length === 0
        ? <p class="meta">{tr(officeKey('git.trust.nothing', 'git.trust.nothingOffice'))}</p>
        : <ul>{items.map((i) => <li key={`${i.kind}:${i.name}`}><span class="meta">{tr(`git.trust.kind.${i.kind}` as Key)}</span> <span class="mono">{i.name}</span>{i.detail ? <span class="mono meta"> · {i.detail}</span> : null}</li>)}</ul>}
    </details>
  );
}

/**
 * A routine's form, «Dónde: un worktree nuevo»: when its repository has no trust yet,
 * says the run could not make its worktree, with the same yes. Saving stays allowed (Te toca names it).
 */
export function WorktreeTrustNote({ projectPath, on }: { projectPath: string; on: boolean }) {
  const tr = t.value;
  const [state, setState] = useState<RepoTrustStateView | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!on || !projectPath) { setState(null); return; }
    let live = true;
    void api.repoTrustState(projectPath).then((s) => { if (live) setState(s); }, () => { if (live) setState(null); });
    return () => { live = false; };
  }, [on, projectPath, tick]);
  if (!on || !state || state.trusted) return null;
  return (
    <div class="rn-trust-note" role="status">
      <p class="meta">{tr(state.unchecked ? officeKey('git.trust.unchecked', 'git.trust.uncheckedOffice') : 'routines.repoTrust.formNote')}</p>
      {!state.unchecked && (
        <>
          <RepoTrustDetail items={state.items} />
          <div class="actions"><RepoTrustButton primary={false} trust={() => api.trustRepoOf(projectPath, state.fingerprint)} onDone={() => setTick((n) => n + 1)} /></div>
        </>
      )}
    </div>
  );
}

/** A yes that was not kept: what it brings changed since it was shown, or git's own words. */
function trustFailed(e: unknown): void {
  showToast(t.value(e instanceof ApiError && e.message === 'changed' ? officeKey('git.trust.changed', 'git.trust.changedOffice') : 'git.failed', { detail: e instanceof ApiError ? e.message : '' }));
}

/**
 * A write refused for want of trust, where the panel's button is not at hand (the end of a turn, Te
 * toca, a task): the notice offers it itself. The same question as there, with the same words on what
 * the repository brings and the same answer; only a yes in it trusts. `again` is what was refused, which
 * asks its own question as always.
 */
export function showUntrusted(repo: string, again?: () => void): void {
  showToastActions(t.value(officeKey('git.trust.refusedHere', 'git.trust.refusedOffice')), [{ label: t.value('git.trust.review'), run: () => askRepoTrust(repo, again) }]);
}

async function askRepoTrust(repo: string, again?: () => void): Promise<void> {
  const tr = t.value;
  let s: RepoTrustStateView;
  try { s = await api.repoTrustState(repo); } catch (e) { trustFailed(e); return; }
  if (s.trusted) { again?.(); return; }
  if (s.unchecked) { showToast(tr(officeKey('git.trust.unchecked', 'git.trust.uncheckedOffice'))); return; }
  askConfirm({
    title: tr(officeKey('git.trust.askTitle', 'git.trust.askTitleOffice')),
    body: tr(officeKey('git.trust.body', 'git.trust.bodyOffice')),
    detail: <RepoTrustDetail items={s.items} />,
    action: tr(officeKey('git.trust.yes', 'git.trust.yesOffice')),
    onYes: async () => {
      try { await api.trustRepoOf(repo, s.fingerprint); } catch (e) { trustFailed(e); return; }
      again?.();
    },
  });
}

/** «Confiar en este repositorio»: the one answer, wherever it is asked (the Git panel, Te toca, a routine's form). */
interface TrustAction { (): PromiseLike<unknown> }
export function RepoTrustButton({ trust, onDone, primary = true }: { trust: TrustAction; onDone: () => void; primary?: boolean }) {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try { await trust(); }
    catch (e) { trustFailed(e); }
    finally { setBusy(false); onDone(); }
  };
  return <Button variant={primary ? 'primary' : undefined} type="button" disabled={busy} onClick={() => void go()}>{tr(officeKey('git.trust.yes', 'git.trust.yesOffice'))}</Button>;
}
