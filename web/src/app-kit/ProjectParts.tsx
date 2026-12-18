import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { PROJECT_PANELS, type ProjectPanel, type ProjectView } from '../../../src/shared/api.ts';
import { isPanelOpen, toggleProjectPanel } from '../ui-prefs.ts';
import { AppPart } from './guard.tsx';
import { shownApps } from './shown.ts';
import type { AppPage } from './list.ts';

const remembered = (id: string): id is ProjectPanel => (PROJECT_PANELS as readonly string[]).includes(id);

/**
 * The apps' parts on a project's summary (`AppPage.projectPart`), each in its own sheet. A part whose
 * app is one of the project panels the person's preferences know is folded per project, as the core's;
 * another one folds for this visit.
 */
export function AppProjectParts({ project }: { project: ProjectView }): VNode {
  return <>{shownApps().filter((a) => a.projectPart).map((a) => <AppPart key={a.id} app={a.id} what="projectPart"><OnePart app={a} project={project} /></AppPart>)}</>;
}

function OnePart({ app, project }: { app: AppPage; project: ProjectView }): VNode | null {
  const [open, setOpen] = useState(true);
  const Part = app.projectPart;
  if (!Part) return null;
  const id = app.id;
  const fold = remembered(id)
    ? { open: isPanelOpen(project.id, id), onToggle: () => toggleProjectPanel(project.id, id) }
    : { open, onToggle: () => setOpen((x) => !x) };
  return <Part project={project} fold={fold} />;
}
