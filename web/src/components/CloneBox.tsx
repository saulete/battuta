import { useEffect, useState } from 'preact/hooks';
import { t, go, appState } from '../store.ts';
import { Button, Field, Input } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { loadProjects } from '../sessions.ts';
import { cloneProgress, cloneGate, watchForGit } from '../clone.ts';
import { userActed } from '../user-acted.ts';

/** The command to type in a terminal; a command, not text to translate. */
const GH_LOGIN = 'gh auth login';

/**
 * «Clonar» (spec 6): URL or one of your repos, destination in view, progress and errors inside,
 * no tokens. Lives in the «Añadir un proyecto» dialog, with its own Cancelar.
 */
export function CloneBox({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const tr = t.value;
  const [url, setUrl] = useState('');
  const [parent, setParent] = useState('');
  const [dest, setDest] = useState('');
  const [touched, setTouched] = useState(false);
  const [repos, setRepos] = useState<{ name: string; url: string }[] | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void api.ghRepos().then((r) => setRepos(r.repos), () => setRepos(null));
    void fetch('/api/clone/defaults', { headers: { 'x-battuta-session': localStorage.getItem('battuta.session') ?? '' } }).then((r) => r.json()).then((d: { dir: string }) => setParent(d.dir), () => {});
  }, []);
  // The destination follows the URL until the user edits it: <folder>/<repo name>.
  useEffect(() => {
    if (touched || !parent) return;
    const name = url.replace(/\.git$/, '').split(/[/:]/).filter(Boolean).pop() ?? '';
    setDest(name ? `${parent.replace(/[\\/]+$/, '')}/${name}` : '');
  }, [url, parent, touched]);
  // Spec 6: without git, Clonar is off and the box says how to get it. The checks are read on
  // every render, so when they change (git installed and looked at again) Clonar turns on alone.
  const gate = cloneGate(appState.value?.checks, { url, dest, busy });
  // While git is missing, coming back to the page (after installing it) has the checks looked at
  // again; not before the user has acted in it (a page just opened from a link gets the focus too).
  useEffect(() => watchForGit(gate.noGit, window, () => { if (userActed.value) void api.recheck().catch(() => {}); }), [gate.noGit]);
  const start = async () => {
    setBusy(true);
    setError(null);
    cloneProgress.value = [];
    try {
      await api.clone(url.trim(), dest.trim());
      const p = await api.addProject(dest.trim());
      await loadProjects();
      onDone();
      go('project', p.id);
    } catch (e) {
      const code = e instanceof ApiError ? e.message : 'failed';
      const known = ['git-missing', 'bad-url', 'url-credentials', 'bad-destination', 'destination-busy', 'destination-cloning', 'forbidden'];
      setError(known.includes(code) ? tr(`clone.errors.${code as 'bad-url'}`) : `${tr('clone.errors.failed')} ${code}`);
    } finally {
      setBusy(false);
    }
  };
  const last = cloneProgress.value[cloneProgress.value.length - 1] ?? '';
  const pct = /(\d{1,3})%/.exec(last)?.[1];
  return (
    <>
      <Field label={tr('clone.repo')}><Input list={repos && repos.length ? 'gh-repos' : undefined} value={url} placeholder={tr(repos && repos.length ? 'clone.repoHintGh' : 'clone.repoHint')} onInput={(e) => setUrl((e.target as HTMLInputElement).value)} /></Field>
      {/* Your gh repos as suggestions of the same field: no native list box that looks apart. */}
      {repos && repos.length > 0 && (
        <datalist id="gh-repos">
          {repos.map((r) => <option key={r.url} value={r.url}>{r.name}</option>)}
        </datalist>
      )}
      {/* Without git, a short line in view and the same button as its notice in Estado («Descargar git»), which goes to git's page. */}
      {gate.noGit && gate.gitAction && <div class="panel add-note" role="status"><span class="meta">{tr('clone.gitMissing')}</span><a class="ds-btn" href={gate.gitAction.href} target="_blank" rel="noopener noreferrer">{tr(gate.gitAction.label)}</a></div>}
      {/* «Iniciar sesión en gh» (mockup): Estado opens its terminal with the command typed. Not while git is missing: one thing at a time. */}
      {repos === null && !gate.noGit && <div class="panel add-note"><span class="meta">{tr('clone.ghHint')}</span><code class="code-chip">{GH_LOGIN}</code><Button type="button" onClick={() => go('status', 'gh')}>{tr('status.actGhLogin')}</Button></div>}
      <Field label={tr('clone.where')}><Input value={dest} placeholder={parent ? `${parent.replace(/[\\/]+$/, '')}/…` : ''} onInput={(e) => { setTouched(true); setDest((e.target as HTMLInputElement).value); }} /></Field>
      {busy && (
        <div class="panel add-progress" role="status">
          <span>{tr('clone.progress', { line: last || tr('clone.cloning') })}</span>
          <span class="bar"><span style={{ width: `${pct ?? 5}%` }} /></span>
        </div>
      )}
      {error && <pre class="error-box" role="alert">{error}</pre>}
      <span class="meta">{tr('clone.noTokens')}</span>
      <div class="actions end">
        <Button type="button" onClick={onCancel}>{tr('common.cancel')}</Button>
        <Button variant="primary" type="button" disabled={!gate.canStart} onClick={() => void start()}>{tr(busy ? 'clone.cloning' : 'clone.start')}</Button>
      </div>
    </>
  );
}
