import type { VNode } from 'preact';
import type { ProjectView } from '../../../../src/shared/api.ts';
import { AskExamples } from '../../components/AskExamples.tsx';
import { Button } from '../../design/primitives.tsx';
import { launchDraft } from '../../launch-draft.ts';
import { technicalOn } from '../../modules.ts';
import { useUpload } from '../../panels/files/upload.tsx';
import { appState, go, t } from '../../store.ts';
import { showToastActions } from '../../toast.ts';

/**
 * Under the box of a project nobody has worked in: examples written in that box (never sent) and
 * adding documents to its folder. It goes with the first session.
 */
export function ProjectStart({ p }: { p: ProjectView }): VNode {
  const tr = t.value;
  const upload = useUpload('project', p.id, (n) => {
    if (n > 0) showToastActions(tr(n === 1 ? 'projects.start.addedOne' : 'projects.start.addedN', { n }), [{ label: tr('projects.start.seeFiles'), run: () => go('project', p.id, 'files') }]);
  });
  // With no assistant the box itself says what is missing: nothing to ask for yet.
  const canAsk = appState.value?.ready?.length !== 0;
  return (
    <div class="bt-project-start">
      {canAsk ? (
        <>
          <p class="ds-meta">{tr('projects.none')}</p>
          <AskExamples
            ids={technicalOn() ? ['explain', 'bugs', 'folder'] : ['folder', 'letter', 'sheet']}
            onPick={(text) => { launchDraft.value = { projectId: p.id, text }; }}
          />
        </>
      ) : null}
      <Button variant="secondary" size="sm" icon="plus" onClick={() => upload.pick('')}>{tr('projects.start.addDocs')}</Button>
      {upload.input}
    </div>
  );
}
