import { useEffect, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { Button, Input } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { FolderPicker } from '../components/FolderPicker.tsx';
import { sizeLabel } from '../panels/FileViews.tsx';
import { showToast } from '../toast.ts';
import { restoreView } from '../backup.ts';
import type { KeyAgainView, RestoreProblemCode, RestoreSummaryView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

/** Why a copy could not be restored, as a sentence. */
const PROBLEM: Record<RestoreProblemCode, Key> = {
  'not-a-copy': 'restore.problem.notACopy', newer: 'restore.problem.newer', 'wrong-password': 'restore.problem.wrongPassword',
  damaged: 'restore.problem.damaged', unsafe: 'restore.problem.unsafe', 'no-room': 'restore.problem.noRoom', 'not-found': 'restore.problem.notFound', failed: 'restore.problem.failed',
};

type Copy = { name: string; size: number; at: number };

/** What happens to the saved keys, before confirming and once it is done: a copy never brings them. */
const keysNote = (onServer: boolean): string => [t.value('restore.keys'), ...(onServer ? [t.value('restore.keysServer')] : [])].join(' ');

/** The connections that need their key again and why, by name; nothing when none does. */
function KeysAgain({ keys }: { keys: KeyAgainView[] }) {
  const tr = t.value;
  if (!keys.length) return null;
  return (
    <>
      <p>{tr('restore.keysAgain')}</p>
      <ul class="st-list">
        {keys.map((k) => <li key={k.scope}>{tr(`restore.again.${k.kind}`, { name: k.name })}: {tr(`restore.again.${k.why}`)}</li>)}
      </ul>
    </>
  );
}

function Summary({ s, onServer }: { s: RestoreSummaryView; onServer: boolean }) {
  const tr = t.value;
  const when = (at: number) => new Date(at).toLocaleString();
  return (
    <div class="st-section" role="group" aria-label={tr('restore.summaryLabel')}>
      <span>{tr('restore.summaryWhen', { when: when(s.copyAt), version: s.battutaVersion, size: sizeLabel(s.bytes) })}</span>
      <ul class="st-list meta">
        <li>{tr('restore.countProjects', { copy: s.brings.projects, now: s.now.projects })}</li>
        <li>{tr('restore.countSessions', { copy: s.brings.sessions, now: s.now.sessions })}</li>
        <li>{tr('restore.countRoutines', { copy: s.brings.routines, now: s.now.routines })}</li>
        <li>{tr('restore.countDeliverables', { copy: s.brings.deliverables, now: s.now.deliverables })}</li>
        <li>{tr('restore.countFiles', { skills: s.brings.libraryFiles, history: s.brings.historyFiles })}</li>
        <li>{tr('restore.countConversations', { write: s.conversations.toWrite, existing: s.conversations.existing, noProject: s.conversations.noProject })}</li>
      </ul>
      {s.notIncluded.includes('opencode-conversations') && <p class="init-warn" role="note">{tr('backup.notIncludedOpencode')}</p>}
      {s.notIncluded.includes('store') && <p class="init-warn" role="note">{tr('backup.notIncludedStore')}</p>}
      <span class="meta">{tr('restore.replaces')}</span>
      <span class="meta">{keysNote(onServer)}</span>
      <KeysAgain keys={s.keys} />
    </div>
  );
}

/**
 * Restaurar, inside Ajustes › Copia de seguridad: choose a copy, type its password, check it
 * whole, see what it brings and what it replaces, and confirm; Battuta applies it when it restarts.
 */
export function RestoreBlock({ copies, onServer, folder }: { copies: Copy[]; onServer: boolean; folder: string | null }) {
  const tr = t.value;
  const v = restoreView.value;
  const [chosen, setChosen] = useState<{ name: string; folder?: string } | null>(null);
  const [pw, setPw] = useState('');
  const [other, setOther] = useState<{ folder: string; copies: Copy[] } | null>(null);
  const [picking, setPicking] = useState(false);
  const [err, setErr] = useState<Key | null>(null);
  useEffect(() => { void api.backup.restoreView().then((x) => { restoreView.value = x; }).catch(() => {}); }, []);
  if (!v) return null;

  const check = async () => {
    if (!chosen || !pw) return;
    setErr(null);
    try { restoreView.value = await api.backup.restoreCheck({ ...chosen, password: pw }); setPw(''); } catch (e) { setErr(e instanceof ApiError && e.message === 'busy' ? 'restore.busy' : 'restore.problem.notFound'); }
  };
  const confirm = async () => {
    try {
      const r = await api.backup.restoreConfirm();
      restoreView.value = r;
      if (r.restart) await api.prepareRestart(r.restart);
    } catch { showToast(tr('backup.failed')); }
  };
  const cancel = async () => { restoreView.value = await api.backup.restoreCancel(); setChosen(null); setPw(''); };
  const lookIn = async (dir: string) => {
    setErr(null);
    try { setOther({ folder: dir, copies: (await api.backup.folderCopies(dir)).copies }); } catch { setErr('backup.folderForbidden'); }
  };
  const list = (items: Copy[], dir?: string) => (
    <ul class="st-list" aria-label={tr('restore.listLabel')}>
      {items.map((c) => (
        <li key={`${dir ?? ''}${c.name}`} class="st-line">
          <span class="st-grow">{new Date(c.at).toLocaleString()} · {sizeLabel(c.size)}</span>
          <Button type="button" ariaLabel={tr('restore.chooseOne', { when: new Date(c.at).toLocaleString() })} ariaPressed={chosen?.name === c.name && chosen.folder === dir} onClick={() => { setChosen(dir ? { name: c.name, folder: dir } : { name: c.name }); setErr(null); }}>{tr('restore.choose')}</Button>
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <span class="lbl st-sub">{tr('restore.title')}</span>
      {v.done && (
        <div class="init-warn" role="status">
          <p>{tr('restore.done', { when: new Date(v.done.copyAt).toLocaleString() })}</p>
          <p>{tr('restore.doneConversations', { written: v.done.conversations.written, existing: v.done.conversations.existing, noProject: v.done.conversations.noProject })}</p>
          {(v.done.conversations.failed ?? 0) > 0 && <p>{tr('restore.doneFailed', { n: v.done.conversations.failed ?? 0 })}</p>}
          <p>{keysNote(onServer)}</p>
          <KeysAgain keys={v.done.keys} />
          <Button type="button" onClick={() => void api.backup.restoreSeen().then((x) => { restoreView.value = x; })}>{tr('restore.seen')}</Button>
        </div>
      )}
      {v.phase === 'pending' ? (
        <>
          <p role="status">{tr('restore.pending')}</p>
          <div class="st-line"><Button type="button" onClick={() => void cancel()}>{tr('restore.cancel')}</Button></div>
        </>
      ) : v.phase === 'ready' ? (
        <>
          <Summary s={v.summary} onServer={onServer} />
          <p class="init-warn" role="note"><strong>{tr('backup.warning')}</strong> {tr('restore.confirmWarning')}</p>
          <div class="st-line">
            <Button variant="primary" type="button" onClick={() => void confirm()}>{tr('restore.confirm')}</Button>
            <Button type="button" onClick={() => void cancel()}>{tr('restore.cancel')}</Button>
          </div>
        </>
      ) : (
        <>
          <span class="meta">{tr(onServer ? 'restore.introServer' : 'restore.intro')}</span>
          {copies.length > 0 ? list(copies) : <span class="meta">{tr(folder ? 'restore.noCopies' : 'backup.needFolder')}</span>}
          {!onServer && (
            <div class="st-line"><Button type="button" ariaHaspopup="dialog" onClick={() => setPicking(true)}>{tr('restore.otherFolder')}</Button></div>
          )}
          {other && (other.copies.length ? list(other.copies, other.folder) : <span class="meta">{tr('restore.noCopiesThere')}</span>)}
          {chosen && (
            <div class="st-line">
              <label class="st-label" for="restore-pw">{tr('restore.password')}</label>
              <Input id="restore-pw" class="st-grow" type="password" autocomplete="current-password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} onKeyDown={(e) => { if (e.key === 'Enter') void check(); }} />
              <Button variant="primary" type="button" disabled={!pw || v.phase === 'checking'} onClick={() => void check()}>{tr('restore.check')}</Button>
            </div>
          )}
          <p class="meta" role="status" aria-live="polite">{v.phase === 'checking' ? tr('restore.checking') : ''}</p>
          {v.phase === 'failed' && <p class="error" role="alert">{tr(PROBLEM[v.code])}</p>}
          {err && <p class="error" role="alert">{tr(err)}</p>}
        </>
      )}
      {picking && (
        <div onClick={(e) => e.stopPropagation()}>
          <FolderPicker start={folder} onClose={() => setPicking(false)} onPick={(p) => { setPicking(false); void lookIn(p); }} />
        </div>
      )}
    </>
  );
}
