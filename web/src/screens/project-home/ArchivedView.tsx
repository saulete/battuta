import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { ProjectView, SessionSummary } from '../../../../src/shared/api.ts';
import { api } from '../../api.ts';
import { askConfirm } from '../../confirm.ts';
import { draftSaved } from '../../draft-actions.ts';
import { deleteFailed } from '../../fail-text.ts';
import { dropDraft } from '../../catalog.ts';
import { Button, Input, ListRow, Sheet } from '../../design/primitives.tsx';
import { forgetKeptTabsFor } from '../../panels/FilesPanel.tsx';
import { appState, now, openSession, t } from '../../store.ts';
import { loadSessions } from '../../sessions.ts';
import { showToast } from '../../toast.ts';
import { officeKey } from '../../modules.ts';
import { deleteCopyNote } from '../../components/SessionActions.tsx';

/** Deleting a session, asked once and said if it fails: the archived list and the summary share it. */
export function confirmDeleteSession(s: SessionSummary): void {
  const tr = t.value;
  askConfirm({
    title: tr('projects.deleteTitle', { name: s.name }),
    body: tr(officeKey('projects.deleteBody', 'projects.deleteBodyOffice')) + deleteCopyNote(s),
    action: tr('projects.deleteAction'),
    danger: true,
    onYes: async () => {
      if (!(await draftSaved(s.id))) return;
      try {
        await api.removeSession(s.id);
      } catch (e) {
        showToast(deleteFailed(e));
        return;
      }
      forgetKeptTabsFor('session', s.id);
      dropDraft(s.id);
      await loadSessions();
      showToast(tr('projects.deletedToast', { name: s.name }));
    },
  });
}

function dayName(at: number): string {
  const recent = now.value - at < 6 * 864e5;
  return new Intl.DateTimeFormat(appState.value?.lang ?? 'es', recent ? { weekday: 'long' } : { day: 'numeric', month: 'short' })
    .format(at)
    .replace(/\.$/, '');
}

/** The archived sessions of a project, with their way back and their delete. */
export function ArchivedView({ p, list, onBack }: {
  p: ProjectView;
  list: SessionSummary[];
  onBack: () => void;
}): VNode {
  const tr = t.value;
  const [q, setQ] = useState('');
  const shown = list.filter((s) => !q || s.name.toLowerCase().includes(q.toLowerCase()));

  return (
    <div class="bt-project-subpage">
      <div class="titles">
        <button type="button" class="crumb" onClick={onBack}>
          {p.name} /
        </button>
        <h2 class="ds-title">{tr('life.archived', { n: list.length })}</h2>
        <span class="ds-meta">{tr('projects.archivedHint')}</span>
      </div>
      <Input
        class="projects-search"
        aria-label={tr('projects.archivedSearch', { name: p.name })}
        placeholder={tr('projects.archivedSearch', { name: p.name })}
        value={q}
        onInput={(e) => setQ((e.target as HTMLInputElement).value)}
      />
      <Sheet elevated={false} padded={false}>
        {shown.map((s) => (
          <ListRow
            key={s.id}
            leading={<span class="bt-new-dot" aria-hidden="true" />}
            title={
              <button type="button" class="bt-row-title-btn" onClick={() => openSession(s.id, { from: { kind: 'project', id: p.id } })}>
                {s.name}
              </button>
            }
            subtitle={tr('projects.archivedOn', { day: dayName(s.closedAt ?? s.updatedAt) })}
            trailing={
              <>
                <Button
                  size="sm"
                  onClick={() =>
                    void api
                      .reopen(s.id)
                      .then(() => openSession(s.id, { from: { kind: 'project', id: p.id } }), () => showToast(tr('files.failed', { detail: '' })))
                  }
                >
                  {tr('life.reopen')}
                </Button>
                <Button variant="danger" size="sm" onClick={() => confirmDeleteSession(s)}>
                  {tr('life.delete')}
                </Button>
              </>
            }
          />
        ))}
        {shown.length === 0 ? <p class="ds-meta bt-project-empty-pad">{tr('projects.noArchived')}</p> : null}
      </Sheet>
    </div>
  );
}
