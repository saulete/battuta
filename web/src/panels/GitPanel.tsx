import { useEffect, useRef, useState } from 'preact/hooks';
import { t, appState, go, openInFiles } from '../store.ts';
import { Button, Checkbox, Dialog, Field, Input, Select, TextArea } from '../design/primitives.tsx';
import { SAFE_REF } from '../../../src/shared/git-ref.ts';
import { api, ApiError } from '../api.ts';
import { showToast } from '../toast.ts';
import { fileFailed } from '../fail-text.ts';
import { notifyGitFailed } from '../components/GithubAuthor.tsx';
import { askConfirm } from '../confirm.ts';
import { useSessionWorktree } from '../components/WorktreeCard.tsx';
import { offersMerge, outsideCount } from '../worktree-facts.ts';
import { mergeWorktree } from '../merge.ts';
import { MergeAction, NamedText } from '../components/MergeAction.tsx';
import { splitPath } from '../file-paths.ts';
import { GitInit } from './GitInit.tsx';
import { RepoTrustButton, RepoTrustDetail } from '../components/RepoTrust.tsx';
import type { Key } from '../../../src/shared/i18n/t.ts';
import type { SessionSummary } from '../../../src/shared/api.ts';

type Status = Awaited<ReturnType<typeof api.panel.status>>;
type Log = Awaited<ReturnType<typeof api.panel.log>>;

/** «hace 2 horas» in the page's language (spec 6). */
function ago(ms: number): string {
  const rtf = new Intl.RelativeTimeFormat(appState.value?.lang ?? 'es', { numeric: 'auto', style: 'short' });
  const s = (ms - Date.now()) / 1000;
  for (const [unit, n] of [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]] as const) if (Math.abs(s) >= n) return rtf.format(Math.round(s / n), unit);
  return rtf.format(Math.round(s), 'second');
}

const MAIN = /^(origin\/)?(main|master)$/;
/** The branch names of a commit, without «HEAD ->» nor tags. */
const refNames = (refs: string) => refs.split(',').map((r) => r.trim().replace(/^HEAD -> /, '')).filter((r) => r && r !== 'HEAD' && !r.startsWith('tag:'));
const markOf = (f: Status['files'][number]) => (f.untracked || f.index === 'A' ? 'A' : f.worktree === 'D' || f.index === 'D' ? 'D' : 'M');

/** A changed file's path: the folder may be cut, but the file name stays whole. */
function PathText({ path }: { path: string }) {
  const { dir, name } = splitPath(path);
  return (
    <span class="mono path git-path" title={path}>
      {dir ? <span class="git-path-dir">{dir}</span> : null}
      <span class="git-path-name">{name}</span>
    </span>
  );
}

/**
 * A repository its person does not trust yet: Battuta writes nothing in it from the panel
 * (nor merges, nor makes its routines' worktrees) until «Confiar en este repositorio». Said in words
 * anyone follows, with what it brings folded.
 */
function RepoTrust({ kind, id, runners, onDone }: { kind: string; id: string; runners: NonNullable<Status['runners']>; onDone: () => void }) {
  const tr = t.value;
  // What it brings could not be checked: nothing can be trusted, and nothing is written.
  if (runners.unchecked) return <div class="git-trust-line meta" role="status">{tr('git.trust.unchecked')}</div>;
  return (
    <div class="session-banner attn git-trust" role="status">
      <span class="banner-title"><strong>{tr('git.trust.title')}</strong></span>
      <span>{tr('git.trust.body')}</span>
      <RepoTrustDetail items={runners.items} />
      <div class="actions">
        <RepoTrustButton trust={() => api.panel.trustRepo(kind, id, runners.fingerprint, true)} onDone={onDone} />
      </div>
    </div>
  );
}

/**
 * Control de versiones (spec 6), as the mockup: where it works and how far from main, asking the
 * session for the commit or the merge, what is not committed, Traer · Actualizar · Subir, the commit
 * by hand folded, and the history with the branch's commits apart from main's.
 */
export function GitPanel({ kind, id, writable, roReason, session }: { kind: string; id: string; writable: boolean; roReason: Key | null; session?: SessionSummary }) {
  const tr = t.value;
  const [st, setSt] = useState<Status | null>(null);
  const [notRepo, setNotRepo] = useState(false);
  const [log, setLog] = useState<Log>([]);
  const [branches, setBranches] = useState<{ name: string; current: boolean }[]>([]);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState(false);
  const [asked, setAsked] = useState<string | null>(null);
  const [newBranchOpen, setNewBranchOpen] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [deleteTarget, setDeleteTarget] = useState('');
  const branchField = useRef<HTMLInputElement>(null);

  // A session in a worktree reads its state from the server, as the «Terminó» card does,
  // and reads it again when its uncommitted files or its history change.
  const inWorktree = kind === 'session' && !!session && session.cwd !== session.projectPath;
  const worktreeRefresh = `${st?.files.map((f) => `${f.path}:${f.index}${f.worktree}`).join('\n') ?? ''}\n${log[0]?.hash ?? ''}`;
  const wt = useSessionWorktree(session, inWorktree, worktreeRefresh);

  // The history only when HEAD or the branches move; nothing while the tab is hidden.
  const headKey = useRef('');
  /**
   * «Subir» with the repository's hooks, which goes on in the background: watched from its start (the
   * server's clock: from the answer when this tab started it, or from the status when it first saw it
   * going on), and said once when it ends.
   */
  const watching = useRef<number | null>(null);
  const load = async (full = false) => {
    try {
      const next = await api.panel.status(kind, id);
      setSt(next);
      setNotRepo(false);
      const p = next.push;
      if (p?.state === 'running' && watching.current === null) watching.current = p.since;
      if (p?.state === 'done' && watching.current !== null && p.at >= watching.current) { watching.current = null; pushEnded(p); }
      const key = `${next.branch}:${next.ahead}:${next.behind}`;
      if (full || key !== headKey.current) {
        headKey.current = key;
        setLog(await api.panel.log(kind, id));
        setBranches(await api.panel.branches(kind, id));
      }
    } catch { setNotRepo(true); }
  };
  useEffect(() => {
    // Another project or session: what was watched here is not its own.
    watching.current = null;
    void load(true);
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 5000);
    return () => clearInterval(timer);
  }, [kind, id]);

  /** Where a session can bring the remote's commits in: this panel's own, or a new one on the project. */
  const ways = () => ({
    ...(kind === 'session' && session ? { askSession: { name: session.name, ask: () => void ask('git.sync.askMergeText') } } : {}),
    ...(kind === 'project' ? { newSession: () => go('new', id) } : {}),
  });
  /** How a «Subir» with the repository's hooks ended: «Subido», or why not, in words. */
  function pushEnded(p: { ok: boolean; error?: string; detail?: string }) {
    if (p.ok) showToast(tr('worktree.pushedToast'));
    else notifyGitFailed(new ApiError(409, p.detail || p.error || '', { error: p.error, detail: p.detail }), ways());
  }
  const run = async (op: Parameters<typeof api.panel.git>[2], body: unknown = {}) => {
    setBusy(true);
    try {
      const r = await api.panel.git(kind, id, op, body);
      // A trusted repository's «Subir» goes on in the background, its pre-push hook first.
      // Watched from its own start (the server's clock): an earlier push's end is never taken for it.
      if (r?.started) { watching.current = r.since ?? 0; showToast(tr('git.pushing.started')); } else showToast(tr('git.done'));
    }
    // Not done in a repository its person does not trust, with no author, or with the
    // remote ahead: said in words, with a way out (its session, or a new one, brings the commits in).
    catch (e) { notifyGitFailed(e, ways()); }
    finally { setBusy(false); await load(true); }
  };
  // A folder without git offers «Iniciar git» where it may write.
  if (notRepo) return <GitInit kind={kind} id={id} writable={writable && kind !== 'outside'} onDone={() => void load(true)} />;
  if (!st) return null;
  const staged = st.files.filter((f) => f.index !== '.' && f.index !== '?');
  const changed = st.files.filter((f) => f.worktree !== '.' || f.untracked);
  // A branch that follows no remote one yet: «Subir» makes it on the remote (never forcing), when there is one.
  const unpublished = !st.upstream && !!st.branch && log.some((l) => l.hash);
  const pushTo = st.pushTo ?? null;
  const canPush = st.ahead > 0 || (unpublished && !!pushTo);
  const pushTitle = canPush ? undefined : unpublished ? tr('git.noRemote') : tr('git.nothingToPush');
  const confirmPush = () => askConfirm(unpublished
    ? { title: tr('git.confirmNewBranchTitle', { branch: st.branch ?? '' }), body: tr('git.confirmNewBranchBody', { branch: st.branch ?? '', remote: pushTo ?? '' }), action: tr('git.push'), onYes: () => run('push') }
    : { title: tr('git.confirmPushTitle'), body: tr('git.confirmPushBody', { upstream: st.upstream ?? 'origin' }), action: tr('git.push'), onYes: () => run('push') });
  const confirmDiscard = (paths: string[]) => askConfirm({ title: tr('git.confirmDiscardTitle'), body: tr('git.confirmDiscardBody', { n: paths.length }), action: tr('git.discard'), danger: true, onYes: () => run('discard', { paths }) });
  // The server checks merged only when deleting: listing every candidate keeps this panel fast.
  const deletable = branches.filter((b) => !b.current && b.name !== 'main' && b.name !== 'master');
  const deletePick = deletable.find((b) => b.name === deleteTarget)?.name ?? deletable[0]?.name ?? '';
  const branchProblem: Key | null = !newBranchName ? null : !SAFE_REF.test(newBranchName) ? 'git.newBranchInvalid' : branches.some((b) => b.name === newBranchName) ? 'git.newBranchExists' : null;
  const openNewBranch = () => { setNewBranchName(''); setNewBranchOpen(true); };
  const closeNewBranch = () => { setNewBranchOpen(false); setNewBranchName(''); };
  const createBranch = () => {
    if (!newBranchName || branchProblem || busy) return;
    const name = newBranchName;
    closeNewBranch();
    void run('switch', { name, create: true });
  };
  const confirmDeleteBranch = (name: string) => askConfirm({ title: tr('git.confirmDeleteBranchTitle', { branch: name }), body: tr('git.confirmDeleteBranchBody', { branch: name }), action: tr('git.deleteBranch'), danger: true, onYes: () => run('delete-branch', { name }) });
  // Commits of this branch that main does not have: the ones before the first commit main points at.
  const onMain = !!st.branch && MAIN.test(st.branch);
  const commits = log.filter((l) => l.hash);
  const firstMain = commits.findIndex((l) => refNames(l.refs).some((r) => MAIN.test(r)));
  const outside = outsideCount(wt, onMain || firstMain < 0 ? 0 : firstMain);
  const summary = [
    onMain ? tr('git.upToDateMain') : tr(outside === 1 ? 'git.outsideOne' : 'git.outsideN', { n: outside }),
    st.files.length ? tr(st.files.length === 1 ? 'git.uncommittedOne' : 'git.uncommittedN', { n: st.files.length }) : tr('git.clean'),
    ...(st.behind ? [tr(st.behind === 1 ? 'git.behindOne' : 'git.behindN', { n: st.behind })] : []),
    ...(st.ahead ? [tr('git.ahead', { n: st.ahead })] : []),
    ...(unpublished ? [tr(pushTo ? 'git.notPushed' : 'git.noRemoteShort')] : []),
  ].join(' · ');
  const ask = async (key: 'git.askCommitText' | 'git.sync.askMergeText') => {
    if (!session) return;
    setAsked(key);
    await api.sendMessage(session.id, tr(key), session.state === 'running' || session.state === 'requires_action' ? 'after' : 'now').then((r) => showToast(r?.notSaved ? tr('session.queuedNotSaved') : tr('git.askedToast', { name: session.name })), () => { setAsked(null); showToast(tr('session.sendFailed')); });
  };
  const route = kind === 'project' ? 'project' : kind === 'outside' ? 'outside' : 'session';
  const openChange = (path: string) => openInFiles(route, id, { path });
  const commitAt = (i: number) => (firstMain < 0 || onMain ? false : i < firstMain);
  return (
    <div class="git">
      {roReason && <div class="ro-notice">{tr('tabs.readOnly', { reason: tr(roReason) })}</div>}
      {writable && st.runners && !st.runners.trusted && <RepoTrust kind={kind} id={id} runners={st.runners} onDone={() => void load(true)} />}
      <div class="git-cols">
        <section class="git-left">
          <div class="panel git-summary">
            <span class="mono git-branch">{st.branch ?? tr('git.noBranch')}</span>
            <span>{summary}</span>
            {st.prUrl && <div class="actions"><a class="ds-btn" href={st.prUrl} target="_blank" rel="noopener noreferrer">{tr('git.openPr')}</a></div>}
            {/* «Subir» with the repository's own check first: it may take a while, and it is said. */}
            {st.push?.state === 'running' && <span class="meta git-pushing" role="status">{tr('git.pushing.running', { since: ago(st.push.since) })}</span>}
            <div class="actions">
              {kind === 'session' && session && (
                <>
                  <Button variant="primary" wrap class="git-ask-commit" type="button" tip={tr('git.askCommit', { name: session.name })} disabled={!writable || !st.files.length || asked === 'git.askCommitText'} onClick={() => void ask('git.askCommitText')}><NamedText>{tr('git.askCommit', { name: session.name })}</NamedText></Button>
                  {inWorktree && wt && wt.mergeBlock !== undefined
                    // The one button; its commit step is already the button beside it.
                    ? writable && wt.mergeBlock?.reason !== 'uncommitted' && <MergeAction w={wt} />
                    : offersMerge(onMain, inWorktree, wt) && <Button type="button" disabled={!writable || !wt} onClick={() => { if (wt) mergeWorktree(wt); }}>{tr('card.askMerge')}</Button>}
                </>
              )}
              {kind === 'project' && <Button variant="primary" type="button" onClick={() => go('new', id)}>{tr('git.newSessionForThis')}</Button>}
            </div>
          </div>
          <div class="git-files">
            <span class="lbl">{tr('git.uncommitted')}</span>
            {st.files.length === 0 && <span class="meta">{tr('git.noChanges')}</span>}
            {st.files.map((f) => {
              const m = markOf(f);
              return (
                <button type="button" key={f.path} class="row-item git-file" title={tr('git.seeChange')} onClick={() => openChange(f.path)}>
                  <PathText path={f.path} /><span class={`mono mark ${m === 'A' ? 'm-add' : m === 'D' ? 'm-del' : 'm-mod'}`}>{m}</span>
                </button>
              );
            })}
          </div>
          <div class="actions">
            <Button type="button" disabled={busy} tip={tr('git.fetchHint')} ariaLabel={tr('git.fetch')} onClick={() => void run('fetch')}>{tr('git.fetch')}</Button>
            <Button type="button" disabled={!writable || busy} tip={tr('git.pullHint')} ariaLabel={tr('git.pull')} onClick={() => void run('pull')}>{tr('git.pull')}</Button>
            <Button type="button" disabled={!writable || busy || st.push?.state === 'running'} tip={st.push?.state === 'running' ? tr('git.pushing.short') : tr('git.pushHint')} ariaLabel={tr('git.push')} offReason={!canPush ? pushTitle : undefined} onClick={confirmPush}>{tr('git.push')}</Button>
          </div>
          {writable && <Button variant="link" class="manual-toggle" type="button" tip={tr('git.manualHint')} ariaLabel={tr(manual ? 'git.hideManual' : 'git.manual')} aria-expanded={manual} onClick={() => setManual(!manual)}>{tr(manual ? 'git.hideManual' : 'git.manual')}</Button>}
          {writable && manual && (
            <div class="panel git-manual">
              {st.files.map((f) => {
                const isStaged = staged.includes(f);
                return (
                  <div key={f.path} class="manual-file">
                    <label class="manual-check">
                      <Checkbox checked={isStaged} disabled={busy} aria-label={tr(isStaged ? 'git.unstageFile' : 'git.stageFile', { path: f.path })} onChange={() => void run(isStaged ? 'unstage' : 'stage', { paths: [f.path] })} />
                      <PathText path={f.path} />
                    </label>
                    {!f.untracked && f.worktree !== '.' && changed.includes(f) && <Button variant="ghost" size="sm" type="button" onClick={() => confirmDiscard([f.path])}>{tr('git.discard')}</Button>}
                    {f.untracked && <Button variant="ghost" size="sm" type="button" onClick={() => askConfirm({ title: tr('git.confirmDeleteTitle', { name: f.path }), body: tr('git.confirmDeleteBody'), action: tr('git.delete'), danger: true, onYes: async () => {
                      // Refused or failed: nothing was done, and the notice says why.
                      let r: { id: string };
                      try { r = await api.panel.remove(kind, id, f.path); } catch (e) { showToast(fileFailed(e)); await load(); return; }
                      await load();
                      showToast(tr('git.deleted'), async () => { await api.panel.restore(kind, id, r.id); await load(); });
                    } })}>{tr('git.delete')}</Button>}
                  </div>
                );
              })}
              <Field label={tr('git.message')}>
                <TextArea rows={2} placeholder={tr('git.commitMessage')} value={msg} onInput={(e) => setMsg((e.target as HTMLTextAreaElement).value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && msg.trim() && staged.length) { e.preventDefault(); void run('commit', { message: msg }).then(() => setMsg('')); } }} />
              </Field>
              <div class="actions">
                <Button type="button" disabled={busy || !msg.trim() || !staged.length} onClick={() => void run('commit', { message: msg }).then(() => setMsg(''))}>{tr('git.doCommit')}</Button>
                <span class="spacer" />
                <label class="mini">
                  <span class="meta">{tr('git.branch')}</span>
                  <Select size="sm" disabled={busy} value={st.branch ?? ''} onChange={(e) => void run('switch', { name: (e.target as HTMLSelectElement).value, create: false })}>
                    {!st.branch && <option value="">{tr('git.noBranch')}</option>}
                    {branches.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
                  </Select>
                </label>
                <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={openNewBranch}>{tr('git.newBranch')}</Button>
                {deletable.length > 0 && (
                  <>
                    <label class="mini">
                      <span class="meta">{tr('git.deleteBranchPick')}</span>
                      <Select size="sm" disabled={busy} value={deletePick} aria-label={tr('git.deleteBranchPick')} onChange={(e) => setDeleteTarget((e.target as HTMLSelectElement).value)}>
                        {deletable.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
                      </Select>
                    </label>
                    <Button variant="ghost" size="sm" type="button" disabled={busy || !deletePick} onClick={() => confirmDeleteBranch(deletePick)}>{tr('git.deleteBranch')}</Button>
                  </>
                )}
              </div>
            </div>
          )}
          {newBranchOpen && (
            <Dialog
              title={tr('git.newBranch')}
              closeLabel={tr('common.close')}
              onClose={closeNewBranch}
              initialFocus={() => branchField.current}
              actions={<>
                <Button type="button" onClick={closeNewBranch}>{tr('common.cancel')}</Button>
                <Button variant="primary" type="button" disabled={!newBranchName || !!branchProblem || busy} onClick={createBranch}>{tr('git.createBranch')}</Button>
              </>}
            >
              <Field label={tr('git.newBranchName')} error={branchProblem ? tr(branchProblem) : undefined}>
                <Input
                  ref={branchField}
                  value={newBranchName}
                  autoComplete="off"
                  spellcheck={false}
                  onInput={(e) => setNewBranchName((e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); createBranch(); } }}
                />
              </Field>
            </Dialog>
          )}
        </section>
        <section class="git-history">
          <span class="lbl">{tr('git.historyTitle')}</span>
          {commits.map((l, i) => {
            const mine = commitAt(i);
            const ref = refNames(l.refs).find((r) => MAIN.test(r)) ?? refNames(l.refs)[0];
            return (
              <div key={l.hash} class="commit">
                <span class={`graph-cell${mine ? ' mine' : ''}`}><span class={`dot ${mine ? 'dot-running' : 'dot-idle square'}`} aria-hidden="true" /></span>
                <span class="commit-msg">{l.subject}{ref && <> <span class="cat">{ref}</span></>}</span>
                <span class="mono meta">{l.hash}</span>
                <span class="meta">{ago(l.at)}</span>
              </div>
            );
          })}
        </section>
      </div>
    </div>
  );
}
