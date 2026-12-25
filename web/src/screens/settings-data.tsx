import { useEffect, useState } from 'preact/hooks';
import { t, appState } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { showToast } from '../toast.ts';
import { askConfirm } from '../confirm.ts';
import { Button, EmptyNotice, Field, Input, SegmentedControl } from '../design/primitives.tsx';
import { isOn } from '../modules.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { failed, useGeneral } from './settings-general.ts';

/** Ajustes: the trash, and what «Avanzado» keeps of the data (the folders and the cleanup). */

export const showsCloneDir = (): boolean => isOn('vcs');

/** Ajustes › Datos: what was deleted, to bring it back. */
export function TrashList() {
  const tr = t.value;
  const l = appState.value?.lang ?? 'es';
  const [items, setItems] = useState<{ id: string; kind: 'session' | 'file'; name: string; expires: number; taken: boolean; outside: boolean; lost?: boolean; where?: string }[] | null>(null);
  /** The entry being restored: its button waits, so a second click never makes a second copy. */
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => api.trash().then(setItems, () => setItems([]));
  useEffect(() => { void load(); }, []);
  if (!items) return null;
  const once = (tid: string, run: typeof load) => {
    if (busy) return;
    setBusy(tid);
    void run().finally(() => setBusy(null));
  };
  // A file whose place is taken comes back only as a copy, next to it; a clash found on
  // «Restaurar» (something appeared meanwhile) shows the list again with that choice. A session
  // has no copy: its clash is a plain failure.
  const restore = (x: { id: string; kind: string }) => once(x.id, () => api.restoreTrash(x.id).then(load, (e: unknown) => {
    // Its place swapped for a link, or forbidden: said as such, nothing restored.
    const why = e instanceof ApiError ? (e.body as { error?: string } | null)?.error : undefined;
    if (why === 'place-changed' || why === 'forbidden') { showToast(tr(why === 'forbidden' ? 'trash.placeForbidden' : 'trash.placeChanged')); return load(); }
    // A session this version cannot read: it stays in the trash, as it was.
    if (why === 'record-unreadable') { showToast(tr('trash.recordUnreadable')); return load(); }
    if (x.kind === 'file' && e instanceof ApiError && e.status === 409) { showToast(tr('trash.takenNow')); return load(); }
    failed();
  }));
  const restoreCopy = (tid: string) => once(tid, () => api.restoreTrashCopy(tid).then((r) => { showToast(tr('trash.restoredAs', { path: r.path })); return load(); }, failed));
  return (
    <section class="st-section">
      <span class="meta ds-meta">{tr('trash.intro')}</span>
      {items.length === 0 ? <EmptyNotice class="ds-meta">{tr('trash.empty')}</EmptyNotice> : (
        <div class="panel ds-sheet ds-sheet--flat ds-sheet--unpadded st-list">
          {items.map((x) => (
            <div key={x.id} class="st-row">
              <span class="st-grow">{x.name}</span>
              {x.outside && <span class="meta ds-meta">{tr('outside.title')}</span>}
              {x.taken && <span class="meta ds-meta">{tr('trash.taken')}</span>}
              {/* Found in the trash with no entry: where it is, never a guessed «Restaurar», never purged. */}
              {x.lost ? <span class="meta ds-meta mono ds-mono">{tr('trash.lost', { where: x.where ?? '' })}</span>
                : <span class="meta ds-meta ds-num">{tr('trash.until', { when: new Intl.DateTimeFormat(l, { day: 'numeric', month: 'short' }).format(x.expires) })}</span>}
              {x.lost ? null : x.taken
                ? <Button size="sm" type="button" tip={tr('trash.takenHint')} disabled={busy !== null} onClick={() => restoreCopy(x.id)}>{tr('trash.restoreCopy')}</Button>
                : <Button size="sm" type="button" disabled={busy !== null} onClick={() => restore(x)}>{tr('trash.restore')}</Button>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** Ajustes › Avanzado › Limpieza: of finished worktrees, tried or real. */
export function Cleanup() {
  const tr = t.value;
  const [data, setData] = useState<{ mode: 'test' | 'real'; log: string[] } | null>(null);
  const [showLog, setShowLog] = useState(false);
  /** Chosen (also kept as it was, once seen here): Estado offers the real mode no more. */
  const chosen = () => { const s = appState.value; if (s?.cleanupOffer) { const { cleanupOffer: _, ...rest } = s; appState.value = rest; } };
  const load = () => api.cleanup().then(setData, () => {});
  const choose = (m: 'test' | 'real') => api.setCleanupMode(m).then(() => { chosen(); return load(); });
  useEffect(() => {
    void api.cleanup().then((d) => {
      setData(d);
      // Opened from Estado's offer: seeing the choice here answers it, whatever is kept.
      if (appState.value?.cleanupOffer) void choose(d.mode).catch(() => {});
    }, () => {});
  }, []);
  if (!data) return null;
  return (
    <section class="st-section">
      <div class="st-line">
        <SegmentedControl
          label={tr('worktree.cleanup')}
          size="sm"
          value={data.mode}
          options={[
            { value: 'test', label: tr('settings.modeTest') },
            { value: 'real', label: tr('settings.modeReal') },
          ]}
          onChange={(m) => (m === 'real' && data.mode !== 'real'
            // Switching to real mode is what starts removing: it confirms (spec 8).
            ? askConfirm({ title: tr('worktree.confirmRealTitle'), body: tr('worktree.confirmRealBody'), action: tr('worktree.modeRealShort'), danger: true, onYes: () => choose('real') })
            : void choose(m))}
        />
        <span class="meta ds-meta">{tr(data.mode === 'test' ? 'worktree.modeTest' : 'worktree.modeReal')}</span>
      </div>
      <span class="meta ds-meta">{tr('settings.cleanupRule')}</span>
      <Button variant="link" class="st-link" type="button" ariaExpanded={showLog} onClick={() => setShowLog(!showLog)}>{tr(showLog ? 'settings.hideLog' : 'settings.showLog')}</Button>
      {showLog && <pre class="code ds-mono st-log">{data.log.join('\n') || '—'}</pre>}
    </section>
  );
}

/** Ajustes › Avanzado › Carpetas: where Battuta clones and keeps its data (spec 6). */
export function Folders() {
  const tr = t.value;
  const [g, save] = useGeneral();
  const [clone, setClone] = useState<string | null>(null);
  const [err, setErr] = useState<Key | null>(null);
  if (!g) return null;
  const value = clone ?? g.cloneDir;
  // Refused when saved: a forbidden place, or not a full path, said under the field.
  const why = (e: unknown) => {
    const key: Key | null = e instanceof ApiError && e.status === 400 ? (e.message === 'forbidden' ? 'settings.cloneDirForbidden' : e.message === 'bad-folder' ? 'settings.cloneDirBad' : null) : null;
    setErr(key);
    return key !== null;
  };
  return (
    <section class="st-section">
      {showsCloneDir() && (
        <>
          <Field label={tr('status.cloneDir')} error={err ? tr(err) : undefined}>
            <div class="st-line">
              <Input class="mono ds-mono st-grow" value={value} onInput={(e) => { setClone((e.target as HTMLInputElement).value); setErr(null); }} />
              <Button size="sm" type="button" disabled={!value.trim() || value === g.cloneDir} onClick={() => { setErr(null); void save({ cloneDir: value.trim() }, why); }}>{tr('status.save')}</Button>
            </div>
          </Field>
          <span class="meta ds-meta">{tr('settings.cloneDirHint')}</span>
        </>
      )}
      <span class="lbl st-sub">{tr('status.dataDir')}</span>
      <span class="mono ds-mono st-path">{g.dataDir}</span>
      <span class="meta ds-meta">{tr('settings.dataDirHint')}</span>
    </section>
  );
}
