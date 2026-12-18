import { useRef, useState } from 'preact/hooks';
import { folderTrustAsk } from '../folder-trust.ts';
import { appState, t } from '../store.ts';
import { Button, Dialog } from '../design/primitives.tsx';
import { api } from '../api.ts';
import { showToast } from '../toast.ts';
import type { FolderTrustGroups, FolderTrustView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

const GROUPS: [keyof FolderTrustGroups, Key][] = [
  ['commands', 'folderTrust.groupCommands'], ['mcp', 'folderTrust.groupMcp'], ['permissions', 'folderTrust.groupPermissions'],
  ['env', 'folderTrust.groupEnv'], ['plugins', 'folderTrust.groupPlugins'], ['other', 'folderTrust.groupOther'],
];
const UNREADABLE: Record<string, Key> = {
  link: 'folderTrust.unreadableLink', broken: 'folderTrust.unreadableBroken', 'not-object': 'folderTrust.unreadableBroken',
  'too-big': 'folderTrust.unreadableTooBig', denied: 'folderTrust.unreadableDenied', 'not-a-file': 'folderTrust.unreadableOther',
};
const LOST: Record<string, Key> = { commands: 'folderTrust.lostCommands', skills: 'folderTrust.lostSkills', agents: 'folderTrust.lostAgents' };

/** A file's path as the dialog shows it: from the folder when it is inside it. */
const shortPath = (file: string, folder: string) => (file.startsWith(`${folder}/`) ? file.slice(folder.length + 1) : file);

/** What each file brings, grouped in plain words; the commands literally, as the server cut them. */
function Findings({ view }: { view: FolderTrustView }) {
  const tr = t.value;
  return (
    <div class="ft-files">
      {view.files.map((f) => (
        <div key={f.file} class="ft-file">
          <span class="mono ds-mono ft-path">{shortPath(f.file, view.folder)}</span>
          {f.unreadable ? <p class="meta ds-meta">{tr(UNREADABLE[f.unreadable] ?? 'folderTrust.unreadableOther')}</p> : GROUPS.filter(([g]) => f.groups[g].length).map(([g, label]) => (
            <div key={g} class="ft-group">
              <span class="ft-label">{tr(label)}</span>
              <ul class="ft-list">{f.groups[g].map((line, i) => <li key={i} class="mono ds-mono">{line}</li>)}</ul>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** «a, b y c» in the person's language. */
const listOf = (items: string[], and: string) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${and} ${items[items.length - 1]}`);

/**
 * «¿Confías en este proyecto?», for someone who does not know what a hook is: what
 * happens and why it is asked, in plain words; the technical list folded under «Ver qué trae». Esc or
 * Cancelar closes it and nothing is made; the safe choice has the focus, so Enter never trusts by
 * accident. From a session's notice or Ajustes (`review`) the same words: the answer counts from the
 * next start.
 */
export function FolderTrustDialog() {
  const ask = folderTrustAsk.value;
  const cancel = useRef<HTMLButtonElement>(null);
  if (!ask) return null;
  const tr = t.value;
  const { view } = ask;
  const lost = view.notLoaded.map((k) => LOST[k]).filter((k): k is Key => !!k).map((k) => tr(k));
  return (
    <Dialog
      alert
      size="wide"
      class="ft-modal"
      title={tr('folderTrust.title')}
      describedBy="ft-intro ft-why"
      onClose={() => ask.resolve(null)}
      initialFocus={() => cancel.current}
      actions={<>
        <Button type="button" ref={cancel} onClick={() => ask.resolve(null)}>{tr('life.cancel')}</Button>
        <Button type="button" onClick={() => ask.resolve('without')}>{tr('folderTrust.without')}</Button>
        <Button variant="primary" type="button" onClick={() => ask.resolve('trust')}>{tr('folderTrust.trust')}</Button>
      </>}
    >
      <p id="ft-intro">{tr('folderTrust.intro')}</p>
      <p id="ft-why">{tr('folderTrust.why')}</p>
      <p class="meta ds-meta">{tr('folderTrust.withoutHint')}</p>
      <p class="meta ds-meta">{tr('folderTrust.folder')}: <span class="mono ds-mono">{view.folder}</span></p>
      <details class="ft-details">
        <summary>{tr('folderTrust.details')}</summary>
        <Findings view={view} />
        <p class="meta ds-meta">{tr('folderTrust.scriptsLimit')}</p>
        {lost.length > 0 && <p class="meta ds-meta">{tr('folderTrust.withoutLost', { list: listOf(lost, tr('folderTrust.listAnd')) })}</p>}
      </details>
    </Dialog>
  );
}

/**
 * Once, after the update that brings folder trust: the projects already used whose current settings
 * Battuta cannot prove already ran. It says why it appears now; «Sí, confío en todos» or «Preguntarme
 * en cada uno».
 */
export function FolderTrustReview() {
  const list = appState.value?.folderTrustReview ?? [];
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLButtonElement>(null);
  const open = list.length > 0 && !folderTrustAsk.value;
  if (!open) return null;
  const tr = t.value;
  const answer = async (action: 'all' | 'one-by-one') => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api.folderTrust.review(action);
      if (r.changed.length) showToast(tr('folderTrust.reviewChanged', { n: r.changed.length }));
      else if (action === 'one-by-one') showToast(tr('folderTrust.reviewOneHint'));
      if (appState.value) appState.value = { ...appState.value, folderTrustReview: [] };
    } catch {
      showToast(tr('folderTrust.failed'));
    } finally { setBusy(false); }
  };
  return (
    <Dialog
      alert
      size="wide"
      class="ft-modal"
      title={list.length === 1 ? tr('folderTrust.reviewTitleOne') : tr('folderTrust.reviewTitle', { n: list.length })}
      describedBy="ft-review-body ft-review-what"
      onClose={() => {}}
      initialFocus={() => first.current}
      actions={<>
        <Button type="button" ref={first} disabled={busy} onClick={() => void answer('one-by-one')}>{tr('folderTrust.reviewOne')}</Button>
        <Button variant="primary" type="button" disabled={busy} onClick={() => void answer('all')}>{tr('folderTrust.reviewAll')}</Button>
      </>}
    >
      <p id="ft-review-body">{tr('folderTrust.reviewBody')}</p>
      <p id="ft-review-what">{tr('folderTrust.reviewWhat')}</p>
      <ul class="ft-list">{list.map((f) => <li key={f} class="mono ds-mono">{f}</li>)}</ul>
    </Dialog>
  );
}
