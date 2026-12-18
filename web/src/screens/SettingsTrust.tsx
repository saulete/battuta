import { useEffect, useState } from 'preact/hooks';
import { api } from '../api.ts';
import { appState, t } from '../store.ts';
import { Button, EmptyNotice } from '../design/primitives.tsx';
import { showToast } from '../toast.ts';
import { reviewFolder } from '../folder-trust.ts';
import { isOn } from '../modules.ts';

type Row = { folder: string; trusted: boolean; at: number; files: string[] };
type RepoRow = { repo: string; folder: string; trusted: boolean; at: number };

/**
 * Ajustes › Proyectos de confianza: the two trusts, apart. First each folder with Claude Code settings
 * that run something, by its real path, what was answered and since when; «Volver a preguntar»
 * makes Battuta ask again, and one opened without its settings can be trusted from here (the same
 * dialog, with what it brings now). Then, with Control de versiones on, each repository whose git
 * programs were answered, with its own «Volver a preguntar»: one never takes the other.
 */
export function FolderTrustSection() {
  const tr = t.value;
  const [rows, setRows] = useState<Row[] | null>(null);
  const [repos, setRepos] = useState<RepoRow[]>([]);
  const load = () => api.folderTrust.list().then((v) => { setRows(v.folders); setRepos(v.repos ?? []); }, () => { setRows([]); setRepos([]); });
  useEffect(() => { void load(); }, []);
  if (!rows) return null;
  const date = (at: number) => new Date(at).toLocaleDateString(appState.value?.lang ?? 'es', { day: 'numeric', month: 'long', year: 'numeric' });
  const remove = async (folder: string) => {
    try { await api.folderTrust.remove(folder); await load(); } catch { showToast(tr('folderTrust.failed')); }
  };
  const removeRepo = async (repo: string) => {
    try { await api.folderTrust.removeRepo(repo); await load(); } catch { showToast(tr('folderTrust.failed')); }
  };
  return (
    <section class="st-section">
      {isOn('vcs') && <span class="label st-sub">{tr('folderTrust.settingsFoldersTitle')}</span>}
      <span class="meta">{tr('folderTrust.settingsIntro')}</span>
      {rows.length === 0 ? <EmptyNotice>{tr('folderTrust.settingsEmpty')}</EmptyNotice> : (
        <div class="panel st-list">
          {rows.map((r) => (
            <div key={r.folder} class="st-row">
              <span class="st-grow">
                <span class="mono">{r.folder}</span>{' '}
                <span class="meta">{tr(r.trusted ? 'folderTrust.settingsTrusted' : 'folderTrust.settingsUntrusted')} · {tr('folderTrust.settingsSince', { date: date(r.at) })}</span>
              </span>
              {!r.trusted && <Button variant="link" type="button" onClick={() => void reviewFolder(r.folder).then(load)}>{tr('folderTrust.noticeReview')}</Button>}
              <Button variant="link" type="button" onClick={() => void remove(r.folder)}>{tr('folderTrust.settingsRemove')}</Button>
            </div>
          ))}
        </div>
      )}
      {isOn('vcs') && (
        <>
          <span class="label st-sub">{tr('folderTrust.settingsReposTitle')}</span>
          <span class="meta">{tr('folderTrust.settingsReposIntro')}</span>
          {repos.length === 0 ? <EmptyNotice>{tr('folderTrust.settingsEmpty')}</EmptyNotice> : (
            <div class="panel st-list">
              {repos.map((r) => (
                <div key={r.repo} class="st-row">
                  <span class="st-grow">
                    <span class="mono">{r.folder}</span>{' '}
                    <span class="meta">{tr(r.trusted ? 'folderTrust.settingsRepoTrusted' : 'folderTrust.settingsRepoUntrusted')} · {tr('folderTrust.settingsSince', { date: date(r.at) })}</span>
                  </span>
                  <Button variant="link" type="button" onClick={() => void removeRepo(r.repo)}>{tr('folderTrust.settingsRemove')}</Button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
