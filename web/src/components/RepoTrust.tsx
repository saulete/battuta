import { useEffect, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { showToast } from '../toast.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import type { RepoRunnerView, RepoTrustStateView } from '../../../src/shared/api.ts';

/** What a repository brings that git would run on Battuta's writes, folded: the technical list. */
export function RepoTrustDetail({ items }: { items: RepoRunnerView[] }) {
  const tr = t.value;
  return (
    <details class="git-trust-detail">
      <summary>{tr('git.trust.detail')}</summary>
      {items.length === 0
        ? <p class="meta">{tr('git.trust.nothing')}</p>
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
      <p class="meta">{tr(state.unchecked ? 'git.trust.unchecked' : 'routines.repoTrust.formNote')}</p>
      {!state.unchecked && (
        <>
          <RepoTrustDetail items={state.items} />
          <div class="actions"><RepoTrustButton primary={false} trust={() => api.trustRepoOf(projectPath, state.fingerprint)} onDone={() => setTick((n) => n + 1)} /></div>
        </>
      )}
    </div>
  );
}

/** «Confiar en este repositorio»: the one answer, wherever it is asked (the Git panel, Te toca, a routine's form). */
interface TrustAction { (): PromiseLike<unknown> }
export function RepoTrustButton({ trust, onDone, primary = true }: { trust: TrustAction; onDone: () => void; primary?: boolean }) {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try { await trust(); }
    catch (e) { showToast(tr(e instanceof ApiError && e.message === 'changed' ? 'git.trust.changed' : 'git.failed', { detail: e instanceof ApiError ? e.message : '' })); }
    finally { setBusy(false); onDone(); }
  };
  return <Button variant={primary ? 'primary' : undefined} type="button" disabled={busy} onClick={() => void go()}>{tr('git.trust.yes')}</Button>;
}
