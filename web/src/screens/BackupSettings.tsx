import { useEffect, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { Button, Checkbox, Input } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { FolderPicker } from '../components/FolderPicker.tsx';
import { TechDetail } from '../components/TechDetail.tsx';
import { sizeLabel } from '../panels/FileViews.tsx';
import { showToast } from '../toast.ts';
import { backupView, downloadCopy } from '../backup.ts';
import { RestoreBlock } from './RestoreBlock.tsx';
import { DATA_FOLDER_CHOICE, type BackupView, type CloudFolderView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';


/** What the server said no to, as a sentence: a code, never a path. */
const problemKey = (e: unknown): Key => {
  const m = e instanceof ApiError ? e.message : '';
  const known: Record<string, Key> = {
    'folder-missing': 'backup.folderMissing', 'folder-not-a-folder': 'backup.folderMissing', 'folder-not-writable': 'backup.folderNotWritable',
    'folder-slow': 'backup.folderSlow', 'folder-forbidden': 'backup.folderForbidden', 'folder-relative': 'backup.folderMissing',
    'folder-running': 'backup.alreadyRunning', 'no-folder': 'backup.needFolder', 'no-password': 'backup.needPassword', busy: 'backup.alreadyRunning', 'read-only': 'backup.passwordVariable',
  };
  return known[m] ?? 'backup.failed';
};

/** The reason of a failed copy, as a sentence. */
const lastErrorKey = (code: string): Key => {
  if (code === 'no-password') return 'backup.needPassword';
  if (code.startsWith('folder-')) return problemKey(new ApiError(400, code, null));
  if (code === 'ENOSPC') return 'backup.errorFull';
  return 'backup.errorOther';
};

const two = (n: number) => String(n).padStart(2, '0');

/** A call that answers with the new state. */
interface BackupCall { (): Promise<BackupView> }

/** Each part's name in Ajustes. */
const PART_KEYS: Record<string, Key> = {
  data: 'backup.part.data', history: 'backup.part.history', conversations: 'backup.part.conversations', deliverables: 'backup.part.deliverables',
  library: 'backup.part.library', routines: 'backup.part.routines', attachments: 'backup.part.attachments',
};

export function BackupSection() {
  const tr = t.value;
  const v = backupView.value;
  const [cloud, setCloud] = useState<CloudFolderView[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [err, setErr] = useState<Key | null>(null);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [pwErr, setPwErr] = useState<Key | null>(null);
  const [changing, setChanging] = useState(false);
  useEffect(() => { void api.backup.view().then((x) => { backupView.value = x; }).catch(() => {}); }, []);
  // The cloud folders are looked for and tested only while a folder is being chosen.
  const choosing = !!v && !v.onServer && (!v.folder || changing);
  useEffect(() => { if (choosing && !cloud) void api.backup.cloudFolders().then((r) => setCloud(r.folders)).catch(() => setCloud([])); }, [choosing]);
  // A copy that ends (here or in another tab) brings the list of copies again.
  useEffect(() => { if (v?.last) void api.backup.view().then((x) => { backupView.value = x; }).catch(() => {}); }, [v?.last?.at]);
  if (!v) return null;

  const act = async (f: BackupCall, ok?: Key) => {
    setErr(null);
    try { backupView.value = { ...(backupView.value ?? {}), ...(await f()) }; if (ok) showToast(tr(ok)); return true; } catch (e) { setErr(problemKey(e)); return false; }
  };
  const choose = async (folder: string) => { if (await act(() => api.backup.setFolder(folder), 'backup.folderSaved')) setChanging(false); };
  const savePassword = async () => {
    setPwErr(null);
    if (pw.length < 10) { setPwErr('backup.passwordShort'); return; }
    if (pw !== pw2) { setPwErr('backup.passwordDifferent'); return; }
    if (await act(() => api.backup.setPassword(pw), 'backup.passwordSaved')) { setPw(''); setPw2(''); }
  };
  const time = `${two(v.hour)}:${two(v.minute)}`;
  const last = v.last;
  const canCopy = !!v.folder && v.passwordSaved;

  return (
    <section class="st-section">
      <span class="meta">{tr('backup.intro')}</span>
      {v.storeBackups === 'admin' && <span class="meta">{tr('backup.storeAdmin')}</span>}

      <span class="lbl st-sub">{tr('backup.where')}</span>
      {v.onServer ? (
        <span class="meta">{tr('backup.serverWhere')}</span>
      ) : choosing ? (
        <>
          <span class="meta">{tr('backup.chooseIntro')}</span>
          {cloud === null && <span class="meta">{tr('backup.looking')}</span>}
          {cloud && cloud.length === 0 && <span class="meta">{tr('backup.noCloud')}</span>}
          {cloud && cloud.length > 0 && (
            <ul class="st-list" aria-label={tr('backup.cloudList')}>
              {cloud.map((c) => (
                <li key={c.path} class="st-line">
                  <span class="st-grow">
                    <strong>{c.label}</strong>
                    <span class="mono meta st-path"> {c.path}</span>
                  </span>
                  <Button type="button" onClick={() => void choose(c.path)}>{tr('backup.useThis')}</Button>
                </li>
              ))}
            </ul>
          )}
          <div class="st-line">
            <Button type="button" ariaHaspopup="dialog" onClick={() => setPicking(true)}>{tr('backup.otherFolder')}</Button>
            {changing && <Button variant="ghost" type="button" onClick={() => { setChanging(false); setErr(null); }}>{tr('backup.cancel')}</Button>}
          </div>
          <details>
            <summary class="meta">{tr('backup.dataFolderOption')}</summary>
            <p class="meta">{tr('backup.dataFolderWarning')}</p>
            <Button type="button" onClick={() => void choose(DATA_FOLDER_CHOICE)}>{tr('backup.useDataFolder')}</Button>
          </details>
        </>
      ) : (
        <>
          <span class="mono st-path">{v.folder}</span>
          {v.folderIsData && <p class="init-warn" role="note"><strong>{tr('backup.warning')}</strong> {tr('backup.dataFolderWarning')}</p>}
          <div class="st-line"><Button type="button" onClick={() => setChanging(true)}>{tr('backup.changeFolder')}</Button></div>
        </>
      )}
      {err && <p class="error" role="alert">{tr(err)}</p>}

      <span class="lbl st-sub">{tr('backup.password')}</span>
      {v.passwordFromVariable ? (
        <><span class="meta">{tr('backup.passwordVariable')}</span><TechDetail text={tr('backup.passwordVariableDetail')} /></>
      ) : (
        <>
          {v.passwordSaved && <span class="meta">{tr('backup.passwordIsSaved')}</span>}
          <div class="st-line">
            <label class="st-label" for="backup-pw">{tr(v.passwordSaved ? 'backup.newPassword' : 'backup.password')}</label>
            <Input id="backup-pw" class="st-grow" type="password" autocomplete="new-password" value={pw} aria-invalid={pwErr ? true : undefined} aria-describedby="backup-pw-note" onInput={(e) => { setPw((e.target as HTMLInputElement).value); setPwErr(null); }} />
          </div>
          <div class="st-line">
            <label class="st-label" for="backup-pw2">{tr('backup.passwordAgain')}</label>
            <Input id="backup-pw2" class="st-grow" type="password" autocomplete="new-password" value={pw2} aria-invalid={pwErr ? true : undefined} onInput={(e) => { setPw2((e.target as HTMLInputElement).value); setPwErr(null); }} />
            <Button type="button" disabled={!pw || !pw2} onClick={() => void savePassword()}>{tr('backup.savePassword')}</Button>
          </div>
          {pwErr && <p class="error" role="alert">{tr(pwErr)}</p>}
          <p id="backup-pw-note" class="init-warn" role="note"><strong>{tr('backup.warning')}</strong> {tr('backup.passwordWarning')}</p>
        </>
      )}

      <span class="lbl st-sub">{tr('backup.when')}</span>
      <label class="st-line">
        <Checkbox checked={v.daily} disabled={!canCopy} onChange={(e) => void act(() => api.backup.setSchedule({ daily: (e.target as HTMLInputElement).checked }))} />
        <span>{tr('backup.daily')}</span>
      </label>
      {!canCopy && <span class="meta">{tr(!v.folder ? 'backup.needFolder' : 'backup.needPassword')}</span>}
      <div class="st-line">
        <label class="st-label" for="backup-time">{tr('backup.time')}</label>
        <Input id="backup-time" type="time" value={time} onChange={(e) => {
          const [h, m] = (e.target as HTMLInputElement).value.split(':').map(Number);
          if (Number.isInteger(h) && Number.isInteger(m)) void act(() => api.backup.setSchedule({ hour: h, minute: m }));
        }} />
      </div>
      <div class="st-line">
        <label class="st-label" for="backup-days">{tr('backup.keepDaily')}</label>
        <Input id="backup-days" class="hist-days-input" type="number" min={1} max={60} value={v.keepDaily} onChange={(e) => { const n = Math.round(Number((e.target as HTMLInputElement).value)); if (n >= 1 && n <= 60) void act(() => api.backup.setSchedule({ keepDaily: n })); }} />
        <label class="st-label" for="backup-weeks">{tr('backup.keepWeekly')}</label>
        <Input id="backup-weeks" class="hist-days-input" type="number" min={0} max={52} value={v.keepWeekly} onChange={(e) => { const n = Math.round(Number((e.target as HTMLInputElement).value)); if (n >= 0 && n <= 52) void act(() => api.backup.setSchedule({ keepWeekly: n })); }} />
      </div>
      <span class="meta">{tr('backup.keepNote')}</span>

      <div class="st-line">
        <Button variant="primary" type="button" disabled={!canCopy || v.running} onClick={() => void act(() => api.backup.run(), 'backup.started')}>{tr(v.running ? 'backup.running' : 'backup.runNow')}</Button>
      </div>
      <p class="meta" role="status" aria-live="polite">
        {v.running ? tr('backup.running') : v.waiting ? tr('backup.waiting') : ''}
      </p>

      <span class="lbl st-sub">{tr('backup.last')}</span>
      {!last ? <span class="meta">{tr('backup.none')}</span> : last.ok ? (
        <>
          <span>{tr('backup.lastOk', { when: new Date(last.at).toLocaleString(), size: sizeLabel(last.size ?? 0) })}</span>
          {last.parts && (
            <ul class="st-list meta" aria-label={tr('backup.partsLabel')}>
              {v.parts.filter((p) => PART_KEYS[p] && (last.parts?.[p] ?? 0) > 0).map((p) => <li key={p}>{tr(PART_KEYS[p]!)}: {sizeLabel(last.parts![p]!)}</li>)}
            </ul>
          )}
          {last.notIncluded?.includes('opencode-conversations') && <p class="init-warn" role="note">{tr('backup.notIncludedOpencode')}</p>}
          {last.notIncluded?.includes('store') && <p class="init-warn" role="note">{tr('backup.notIncludedStore')}</p>}
          {last.madeBusy && <span class="meta">{tr('backup.madeBusy')}</span>}
          {v.big && <p class="init-warn" role="note">{tr('backup.big')}</p>}
        </>
      ) : (
        <p class="error" role="alert">{tr('backup.lastFailed', { when: new Date(last.at).toLocaleString(), why: tr(lastErrorKey(last.error ?? '')) })}</p>
      )}

      {v.onServer && v.copies && v.copies.length > 0 && (
        <>
          <span class="lbl st-sub">{tr('backup.copies')}</span>
          <ul class="st-list" aria-label={tr('backup.copies')}>
            {v.copies.map((c) => (
              <li key={c.name} class="st-line">
                <span class="st-grow">{new Date(c.at).toLocaleString()} · {sizeLabel(c.size)}</span>
                <Button type="button" ariaLabel={tr('backup.downloadOne', { when: new Date(c.at).toLocaleString() })} onClick={() => void downloadCopy(c.name).catch(() => showToast(tr('backup.failed')))}>{tr('backup.download')}</Button>
              </li>
            ))}
          </ul>
        </>
      )}

      <RestoreBlock copies={v.copies ?? []} onServer={v.onServer} folder={v.folder} />

      <span class="lbl st-sub">{tr('backup.reviewTitle')}</span>
      <span class="meta">{tr('backup.reviewHint')}</span>
      <div class="st-line">
        <Button type="button" onClick={() => void api.backup.rebuildDeliverables().then((r) => showToast(tr(r.added === 1 ? 'backup.reviewDoneOne' : 'backup.reviewDone', { n: r.added })), () => showToast(tr('backup.failed')))}>{tr('backup.review')}</Button>
      </div>

      {picking && (
        <div onClick={(e) => e.stopPropagation()}>
          <FolderPicker start={v.folder} onClose={() => setPicking(false)} onPick={(p) => { setPicking(false); void choose(p); }} />
        </div>
      )}
    </section>
  );
}
