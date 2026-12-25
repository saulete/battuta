import { useEffect, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { t, go } from '../store.ts';
import { Button, Input } from '../design/primitives.tsx';
import { api } from '../api.ts';
import { deleteFailed } from '../fail-text.ts';
import { dropDraft } from '../catalog.ts';
import { draftSaved } from '../draft-actions.ts';
import { isBusy, projects } from '../sessions.ts';
import { isOn, officeKey, technicalOn } from '../modules.ts';
import { inWorktree } from '../format.ts';
import { showToast } from '../toast.ts';
import { askConfirm } from '../confirm.ts';
import { forgetKeptTabsFor } from '../panels/FilesPanel.tsx';
import { keepFormNow } from '../automation.ts';
import type { SessionSummary } from '../../../src/shared/api.ts';

/**
 * The close notice: with Worktrees on, what happens to its worktree; off, the same said in plain
 * words when the session already works in one (made before the module was turned off), and nothing
 * about it otherwise.
 */
export const closeConfirmBodyKey = (s: { cwd: string; projectPath: string }): 'life.confirmCloseBodyLong' | 'life.confirmCloseBodyLongOffice' | 'life.confirmCloseBodyLongOfficeCopy' =>
  isOn('worktrees') ? 'life.confirmCloseBodyLong' : inWorktree(s) ? 'life.confirmCloseBodyLongOfficeCopy' : 'life.confirmCloseBodyLongOffice';

/**
 * Without the developer tools, deleting a session that works in its copy says what happens to the
 * files too: the conversation goes, the copy with something still to save does not.
 */
export const deleteCopyNote = (s: { cwd: string; projectPath: string }): string =>
  !technicalOn() && inWorktree(s) ? ` ${t.value('life.deleteKeepsCopyOffice')}` : '';

/** Closing a stopped session offers Deshacer; a working one confirms first. */
export function closeSession(s: SessionSummary): void {
  const tr = t.value;
  const doClose = async () => {
    // Saved first: closing joins the queue after it, and a later save would undo that.
    if (!(await draftSaved(s.id))) return;
    // The «Automatizar» form as it is now, kept before the close: a session that only waited for its
    // first message is kept by the server when its form holds the person's changes.
    await keepFormNow(s.id).catch(() => {});
    const r = await api.closeSession(s.id);
    // A waiting session the server removed has nothing to reopen: no «Deshacer» then.
    if (r?.removed) showToast(tr('life.closedToastName', { name: s.name }));
    else showToast(tr('life.closedToastName', { name: s.name }), async () => { await api.reopen(s.id); });
  };
  if (isBusy(s)) askConfirm({ title: tr('life.confirmCloseTitleName', { name: s.name }), body: tr(closeConfirmBodyKey(s)), action: tr('life.closeSession'), danger: true, onYes: doClose });
  else void doClose();
}

/** Archiving closes too: a working session confirms first, like Cerrar (spec 8). */
export function archiveSession(s: SessionSummary): void {
  const tr = t.value;
  const doArchive = async () => { if (!(await draftSaved(s.id))) return; await api.archive(s.id); showToast(tr('life.archivedToastName', { name: s.name }), async () => { await api.unarchive(s.id); }); };
  if (isBusy(s)) askConfirm({ title: tr('life.confirmArchiveTitle', { name: s.name }), body: tr('life.confirmArchiveBody'), action: tr('life.archive'), danger: true, onYes: doArchive });
  else void doArchive();
}

export function deleteSession(s: SessionSummary): void {
  const tr = t.value;
  const body = tr(officeKey('life.confirmDeleteBodyLong', 'life.confirmDeleteBodyLongOffice')) + deleteCopyNote(s) + (s.queue.length ? ` ${tr('life.confirmDeleteQueue', { n: s.queue.length })}` : '');
  const project = projects.value.find((p) => p.path === s.projectPath);
  askConfirm({
    title: tr('life.confirmDeleteTitleName', { name: s.name }), body, action: tr('life.delete').replace('…', ''), danger: true,
    onYes: async () => {
      // Saved first, so the trash keeps what was typed last; nothing pending after.
      if (!(await draftSaved(s.id))) return;
      // Refused or failed: nothing moved, and the notice says why.
      try { await api.removeSession(s.id); } catch (e) { showToast(deleteFailed(e)); return; }
      forgetKeptTabsFor('session', s.id);
      dropDraft(s.id);
      showToast(tr('life.deletedToast', { name: s.name }));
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
