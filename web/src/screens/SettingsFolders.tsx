import { useEffect, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { Button, EmptyNotice, Input, Select } from '../design/primitives.tsx';
import { api } from '../api.ts';
import { projects } from '../sessions.ts';
import { showToast } from '../toast.ts';
import { askConfirm } from '../confirm.ts';
import type { FoldersView, RemoteEntryView } from '../../../src/shared/api.ts';

/** Ajustes › Carpetas conectadas: connections, a read-only look at the remote and «Traer». */
export function ConnectedFoldersSection() {
  const tr = t.value;
  const [view, setView] = useState<FoldersView | null>(null);
  const [name, setName] = useState('');
  const [remote, setRemote] = useState('');
  const [busy, setBusy] = useState(false);
  const [listing, setListing] = useState<{ id: string; entries: RemoteEntryView[] } | null>(null);
  const [project, setProject] = useState('');
  const [dest, setDest] = useState('');
  const [file, setFile] = useState('');
  const [remoteDest, setRemoteDest] = useState('');
  const load = () => api.folders().then(setView, () => setView(null));
  useEffect(() => { void load(); }, []);
  if (!view) return null;
  const projectPath = project || projects.value[0]?.path || '';
  const add = async () => {
    if (busy || !name.trim() || !remote.trim()) return;
    setBusy(true);
    try {
      await api.addFolder(name.trim(), remote.trim());
      setName('');
      setRemote('');
      setListing(null);
      await load();
      showToast(tr('settings.connectedFoldersAdded'));
    } catch {
      showToast(tr('settings.connectedFoldersFailed'));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: string) => {
    try {
      await api.removeFolder(id);
      if (listing?.id === id) setListing(null);
      await load();
    } catch {
      showToast(tr('settings.connectedFoldersFailed'));
    }
  };
  const test = async (id: string) => {
    try {
      setListing({ id, entries: (await api.listFolder(id)).entries });
    } catch {
      showToast(tr('settings.connectedFoldersFailed'));
    }
  };
  const doSend = async () => {
    if (!listing || !projectPath || !file.trim()) return;
    try {
      const r = await api.uploadFolder(listing.id, file.trim(), projectPath, remoteDest.trim());
      showToast(tr('settings.connectedFoldersSent', { path: r.path }));
    } catch {
      showToast(tr('settings.connectedFoldersSendFailed'));
    }
  };
  const send = () => {
    if (!listing || !projectPath || !file.trim()) return;
    askConfirm({
      title: tr('settings.connectedFoldersConfirmTitle'),
      body: tr('settings.connectedFoldersConfirmBody', { file: file.trim() }),
      action: tr('settings.connectedFoldersConfirm'),
      danger: true,
      onYes: () => { void doSend(); },
    });
  };
  const bring = async (entry: RemoteEntryView) => {
    if (!listing || !projectPath || !dest.trim()) return;
    try {
      const r = await api.fetchFolder(listing.id, entry.path, projectPath, dest.trim());
      showToast(tr('settings.connectedFoldersBrought', { path: r.path }));
    } catch {
      showToast(tr('settings.connectedFoldersBringFailed'));
    }
  };
  const bringDir = async (entry: RemoteEntryView) => {
    if (!listing || !projectPath || !dest.trim()) return;
    try {
      const r = await api.fetchFolderDir(listing.id, entry.path, projectPath, dest.trim());
      showToast(tr('settings.connectedFoldersBroughtFolder', { path: r.path }));
    } catch {
      showToast(tr('settings.connectedFoldersBringFailed'));
    }
  };
  return (
    <section class="st-section">
      <span class="meta">{tr('settings.connectedFoldersIntro')}</span>
      {!view.rclone.ok && (
        <p class="error" role="alert">
          {tr('settings.connectedFoldersRcloneMissing')}{' '}
          <a href="https://rclone.org/downloads/" target="_blank" rel="noreferrer">{tr('settings.connectedFoldersInstall')}</a>
        </p>
      )}
      <div class="st-line">
        <Input value={name} placeholder={tr('settings.connectedFoldersName')} aria-label={tr('settings.connectedFoldersName')} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        <Input class="mono st-grow" value={remote} placeholder={tr('settings.connectedFoldersRemote')} aria-label={tr('settings.connectedFoldersRemote')} onInput={(e) => setRemote((e.target as HTMLInputElement).value)} />
        <Button type="button" disabled={busy || !name.trim() || !remote.trim()} onClick={() => void add()}>{tr('settings.connectedFoldersAdd')}</Button>
      </div>
      <span class="meta">{tr('settings.connectedFoldersRemoteHint')}</span>
      {view.connections.length === 0 ? <EmptyNotice>{tr('settings.connectedFoldersEmpty')}</EmptyNotice> : (
        <div class="panel st-list">
          {view.connections.map((c) => (
            <div key={c.id} class="st-row">
              <span class="st-grow">{c.name} <span class="meta mono">{c.remote}</span></span>
              <Button variant="link" type="button" onClick={() => void test(c.id)}>{tr('settings.connectedFoldersTest')}</Button>
              <Button variant="link" type="button" onClick={() => void remove(c.id)}>{tr('settings.connectedFoldersRemove')}</Button>
            </div>
          ))}
        </div>
      )}
      {listing && (
        <div class="panel st-list">
          <span class="meta">{tr('settings.connectedFoldersEntries')}</span>
          <div class="st-line">
            <Select value={projectPath} aria-label={tr('settings.connectedFoldersProject')} onChange={(e) => setProject((e.target as HTMLSelectElement).value)}>
              {projects.value.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}
            </Select>
            <Input class="mono st-grow" value={dest} placeholder={tr('settings.connectedFoldersDest')} aria-label={tr('settings.connectedFoldersDest')} onInput={(e) => setDest((e.target as HTMLInputElement).value)} />
          </div>
          <span class="meta">{projects.value.length ? tr('settings.connectedFoldersDestHint') : tr('settings.connectedFoldersNoProjects')}</span>
          {listing.entries.map((e) => (
            <div key={e.path} class="st-row">
              <span class="st-grow mono">{e.path}{e.isDir ? '/' : ''}</span>
              {!e.isDir && (
                <Button variant="link" type="button" disabled={!projectPath || !dest.trim()} onClick={() => void bring(e)}>{tr('settings.connectedFoldersBring')}</Button>
              )}
              {e.isDir && (
                <Button variant="link" type="button" disabled={!projectPath || !dest.trim()} onClick={() => void bringDir(e)}>{tr('settings.connectedFoldersBringFolder')}</Button>
              )}
              <span class="meta">{e.isDir ? tr('settings.connectedFoldersFolder') : `${e.size} B`}</span>
            </div>
          ))}
          <div class="st-line">
            <Input class="mono st-grow" value={file} placeholder={tr('settings.connectedFoldersFile')} aria-label={tr('settings.connectedFoldersFile')} onInput={(e) => setFile((e.target as HTMLInputElement).value)} />
            <Input class="mono" value={remoteDest} placeholder={tr('settings.connectedFoldersRemoteDest')} aria-label={tr('settings.connectedFoldersRemoteDest')} onInput={(e) => setRemoteDest((e.target as HTMLInputElement).value)} />
            <Button type="button" disabled={!projectPath || !file.trim()} onClick={send}>{tr('settings.connectedFoldersSend')}</Button>
          </div>
          <span class="meta">{tr('settings.connectedFoldersSendHint')}</span>
        </div>
      )}
    </section>
  );
}
