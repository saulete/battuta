import { useEffect, useState } from 'preact/hooks';
import { t, go } from '../store.ts';
import { Button, Checkbox, Field, Input } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { loadProjects } from '../sessions.ts';
import { showToast } from '../toast.ts';
import { isOn } from '../modules.ts';
import { folderNameOf } from '../../../src/shared/folder-name.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

type Place = { dir: string; realDir: string | null; exists: boolean; refused: 'bad-parent' | 'forbidden' | null; gitIdentity: boolean; insideRepo: boolean };
/** A 409 `exists`: the next free folder, and the one that is there when it is a real folder. */
type Taken = { folder: string; suggestion: string | null; existingPath: string | null };

const join = (dir: string, name: string) => `${dir.replace(/[\\/]+$/, '')}/${name}`;
/** Why «Iniciar git» did not run after creating it: the reasons of the project's own «Iniciar git». */
const GIT_WHY: Record<string, Key> = { 'no-identity': 'projects.newGitNoIdentity', 'git-missing': 'projects.newGitMissing', 'inside-repo': 'projects.newGitInsideRepo' };

/**
 * «Nuevo» (spec 6): any name, the folder made from it in the projects folder (in view
 * as it is typed), the project keeps the name. «Iniciar git» only with Control de versiones on.
 */
export function NewProjectBox({ onCancel }: { onCancel: () => void }) {
  const tr = t.value;
  const vcs = isOn('vcs');
  const [name, setName] = useState('');
  const [git, setGit] = useState(true);
  const [place, setPlace] = useState<Place | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Key | null>(null);
  const [taken, setTaken] = useState<Taken | null>(null);
  useEffect(() => { void api.newProjectPlace().then(setPlace, () => setPlace({ dir: '', realDir: null, exists: false, refused: 'bad-parent', gitIdentity: false, insideRepo: false })); }, []);
  const folder = folderNameOf(name);
  const usable = !!place && !place.refused && !!place.dir;
  // The real place, said only when links make it differ from the folder as set (a home through a link).
  const real = place?.realDir && place.realDir.replace(/[\\/]+$/, '') !== place.dir.replace(/[\\/]+$/, '') ? place.realDir : null;
  const opened = async (id: string) => { await loadProjects(); go('project', id); };
  const create = async (chosen?: string) => {
    if (!name.trim() || !folder || busy) return;
    setBusy(true);
    setError(null);
    try {
      const p = await api.newProject(name.trim(), { ...(vcs ? { git } : {}), ...(chosen ? { folder: chosen } : {}) });
      // The project is there either way; git is only said when it did not start.
      if (vcs && git && p.gitInit !== 'ok') showToast(tr('projects.newGitLater', { why: tr(GIT_WHY[p.gitInit ?? ''] ?? 'projects.newGitFailed') }));
      await opened(p.id);
    } catch (e) {
      const b = e instanceof ApiError ? e.body as { error?: string; suggestion?: string | null; existingPath?: string | null } | null : null;
      if (e instanceof ApiError && b?.error === 'exists') setTaken({ folder: chosen ?? folder, suggestion: b.suggestion ?? null, existingPath: b.existingPath ?? null });
      else if (e instanceof ApiError && e.message === 'bad-name') setError('projects.newBadName');
      else if (e instanceof ApiError && e.message === 'forbidden') setError('projects.newForbidden');
      else if (e instanceof ApiError && e.message === 'bad-parent') setError('projects.newBadParent');
      else setError('newSession.errorGeneric');
    } finally {
      setBusy(false);
    }
  };
  const openExisting = async (path: string) => {
    setBusy(true);
    try { await opened((await api.addProject(path)).id); } catch (e) { setError(e instanceof ApiError && e.message === 'forbidden' ? 'projects.forbidden' : 'newSession.errorGeneric'); } finally { setBusy(false); }
  };
  return (
    <>
      <Field label={tr('projects.newName')} error={error && !(name.trim() && !folder && error === 'projects.newBadName') ? tr(error) : place && !usable ? tr(place.refused === 'forbidden' ? 'projects.newForbidden' : 'projects.newBadParent') : undefined}>
        <Input value={name} maxLength={200} placeholder={tr('projects.newNameHint')} onInput={(e) => { setName((e.target as HTMLInputElement).value); setTaken(null); setError(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && usable && !taken) void create(); }} />
      </Field>
      {/* Where it goes, live: the projects folder and the name it takes (spec 6). */}
      {place && usable && !taken && (
        <span class="meta new-where" aria-live="polite">
          {name.trim() && !folder ? tr('projects.newBadName') : `${tr('projects.newWhere', { path: join(place.dir, folder ?? '…') })}${real ? ` ${tr('projects.newReal', { path: join(real, folder ?? '…') })}` : ''}`}
        </span>
      )}
      {place && usable && !place.exists && <span class="meta">{tr('projects.newMakesDir', { dir: place.dir })}</span>}
      {vcs && (
        <label class="new-git">
          <Checkbox checked={git} onChange={(e) => setGit((e.target as HTMLInputElement).checked)} />
          <span>{tr('projects.newGit')}</span>
        </label>
      )}
      {/* Said before, not after: the box stays as it is (the chosen option), the project is made without git. */}
      {/* Inside a repository git would refuse whoever signs, so that is the one thing said. */}
      {vcs && git && place && usable && (place.insideRepo || !place.gitIdentity) && <span class="meta new-git-note">{tr(place.insideRepo ? 'projects.newGitInsideRepoBefore' : 'projects.newGitNoAuthor')}</span>}
      {taken && place && (
        <div class="panel add-note" role="alert">
          <span class="meta">{tr('projects.newTaken', { path: join(place.dir, taken.folder) })}</span>
          {taken.suggestion && <Button variant="primary" type="button" disabled={busy} onClick={() => void create(taken.suggestion!)}>{tr('projects.newUse', { name: taken.suggestion })}</Button>}
          {taken.existingPath && <Button type="button" disabled={busy} onClick={() => void openExisting(taken.existingPath!)}>{tr('projects.newOpenExisting')}</Button>}
        </div>
      )}
      <div class="actions end">
        {/* Off while it is being made: closing the box does not stop it, so it would make and open it anyway. */}
        <Button type="button" disabled={busy} onClick={onCancel}>{tr('common.cancel')}</Button>
        <Button variant="primary" type="button" disabled={!usable || !name.trim() || !folder || busy || !!taken} onClick={() => void create()}>{tr(busy ? 'projects.newCreating' : 'projects.newCreate')}</Button>
      </div>
    </>
  );
}
