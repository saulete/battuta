import { useEffect, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { t, go } from '../store.ts';
import { Button, Input } from '../design/primitives.tsx';
import { api } from '../api.ts';
import { deleteFailed } from '../fail-text.ts';
import { isBusy, projects } from '../sessions.ts';
import { isOn, officeKey, technicalOn } from '../modules.ts';
import { inWorktree } from '../format.ts';
import { showToast } from '../toast.ts';
import { askConfirm } from '../confirm.ts';
import { runLife, type LifeResult } from '../session-life.ts';
import type { SessionSummary } from '../../../src/shared/api.ts';

/**
 * The close notice: with Worktrees on, what happens to its worktree; off, the same said in plain
 * words when the session already works in one (made before the module was turned off), and nothing
 * about it otherwise.
 */
export const closeConfirmBodyKey = (s: { cwd: string; projectPath: string }): 'life.confirmCloseBodyLong' | 'life.confirmCloseBodyLongOffice' | 'life.confirmCloseBodyLongOfficeCopy' =>
  isOn('worktrees') ? 'life.confirmCloseBodyLong' : inWorktree(s) ? 'life.confirmCloseBodyLongOfficeCopy' : 'life.confirmCloseBodyLongOffice';

/**
 * Deleting a session that works in its copy says what happens to the files too: the conversation
 * goes, the copy with something still to save does not. With the developer tools, only of an open
 * one, which is closed first: that is when its worktree is looked at.
 */
export const deleteCopyNote = (s: { cwd: string; projectPath: string; status?: SessionSummary['status'] }): string =>
  !inWorktree(s) ? '' : !technicalOn() ? ` ${t.value('life.deleteKeepsCopyOffice')}` : s.status === 'open' ? ` ${t.value('life.deleteKeepsCopy')}` : '';

/** What was not done, in words. */
export function lifeFailed(r: Extract<LifeResult, { done: false }>, name: string): string {
  const tr = t.value;
  if (r.why === 'draft') return tr('session.draftNotSaved');
  if (r.why === 'closedOnly') return tr('life.deleteClosedOnly', { name });
  return deleteFailed(r.error);
}

/** Closing a stopped session offers Deshacer; a working one confirms first. */
export function closeSession(s: SessionSummary): void {
  const tr = t.value;
  const doClose = async () => {
    const r = await runLife('close', s.id);
    if (!r.done) { showToast(lifeFailed(r, s.name)); return; }
    // A waiting session the server removed has nothing to reopen: no «Deshacer» then.
    showToast(tr('life.closedToastName', { name: s.name }), r.removed ? undefined : async () => { await api.reopen(s.id); });
  };
  if (isBusy(s)) askConfirm({ title: tr('life.confirmCloseTitleName', { name: s.name }), body: tr(closeConfirmBodyKey(s)), action: tr('life.closeSession'), danger: true, onYes: doClose });
  else void doClose();
}

/** Archiving closes too: a working session confirms first, like Cerrar (spec 8). */
export function archiveSession(s: SessionSummary): void {
  const tr = t.value;
  const doArchive = async () => {
    const r = await runLife('archive', s.id);
    if (!r.done) { showToast(lifeFailed(r, s.name)); return; }
    showToast(tr('life.archivedToastName', { name: s.name }), async () => { await api.unarchive(s.id); });
  };
  if (isBusy(s)) askConfirm({ title: tr('life.confirmArchiveTitle', { name: s.name }), body: tr('life.confirmArchiveBody'), action: tr('life.archive'), danger: true, onYes: doArchive });
  else void doArchive();
}

/**
 * Borrar, asked once: an open one says that it is closed, and what is cut if it works. `stay`: asked
 * from a list, whoever does it stays there; from the session itself, its project opens.
 */
export function deleteSession(s: SessionSummary, { stay = false }: { stay?: boolean } = {}): void {
  const tr = t.value;
  const body = [
    s.status === 'open' ? tr(isBusy(s) ? 'life.confirmDeleteWorking' : 'life.confirmDeleteOpen') : '',
    tr(officeKey('life.confirmDeleteBodyLong', 'life.confirmDeleteBodyLongOffice')) + deleteCopyNote(s),
    s.queue.length ? s.queue.length === 1 ? tr('sessions.list.askQueueOne') : tr('life.confirmDeleteQueue', { n: s.queue.length }) : '',
  ].filter(Boolean).join(' ');
  const project = projects.value.find((p) => p.path === s.projectPath);
  askConfirm({
    title: tr('life.confirmDeleteTitleName', { name: s.name }), body, action: tr('life.delete').replace('…', ''), danger: true,
    onYes: async () => {
      const r = await runLife('delete', s.id);
      // Refused or failed: nothing moved (or only closed), and the notice says why.
      if (!r.done) { showToast(lifeFailed(r, s.name)); return; }
      showToast(tr('life.deletedToast', { name: s.name }));
      if (stay) return;
      if (project) go('project', project.id); else go('projects');
    },
  });
}

export function stopOrphan(s: SessionSummary): void {
  const tr = t.value;
  askConfirm({ title: tr('life.confirmStopTitleName', { name: s.name }), body: tr('life.confirmStopBodyLong'), action: tr('life.stopAndResume'), danger: true, onYes: async () => { await api.stopOrphan(s.id); } });
}

/** «Renombrar» from the menu: the session whose name is being edited. */
export const renaming = signal<string | null>(null);

/** The session's name, editable in place (Renombrar): a click on it, or the menu. */
export function SessionName({ s }: { s: SessionSummary }) {
  const tr = t.value;
  const editing = renaming.value === s.id;
  const [name, setName] = useState(s.name);
  useEffect(() => { if (editing) setName(s.name); }, [editing]);
  if (!editing) {
    return (
      <h1 class="session-name">
        {/* Its whole name in the tooltip (a long one is cut on a narrow header), and what a click does. */}
        <button type="button" class="name-btn" title={`${s.name}\n${tr('life.rename')}`} onClick={() => { renaming.value = s.id; }}>{s.name}</button>
      </h1>
    );
  }
  const done = () => { renaming.value = null; };
  const save = async () => { if (name.trim() && name.trim() !== s.name) await api.rename(s.id, name.trim()); done(); };
  return (
    <form class="rename" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <Input value={name} autoFocus aria-label={tr('life.rename')} onInput={(e) => setName((e.target as HTMLInputElement).value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); done(); } }} />
      <Button variant="primary" size="sm" type="submit">{tr('life.save')}</Button>
      <Button variant="ghost" size="sm" type="button" onClick={done}>{tr('life.cancel')}</Button>
    </form>
  );
}
