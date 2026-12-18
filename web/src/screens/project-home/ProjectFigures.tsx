import type { VNode } from 'preact';
import { t } from '../../store.ts';

export interface ProjectFiguresProps {
  /** Open sessions of the project, and of them how many wait for the person, with what. */
  active: number;
  waiting: number;
  permissions: number;
  questions: number;
  onSessions: () => void;
  /** New deliverables; null when Entregables is off. */
  newDeliverables: number | null;
  onDeliverables: () => void;
  /** The next routine to run, «none» when none is scheduled, null when Rutinas is off. */
  nextRoutine: { name: string; when: string } | 'none' | null;
  onRoutine: () => void;
}

/** The figures at the top of a project's summary: each one is pressed to see what it counts. */
export function ProjectFigures(p: ProjectFiguresProps): VNode {
  const tr = t.value;
  const what = [
    p.waiting ? tr(p.waiting === 1 ? 'projects.figures.waitingOne' : 'projects.figures.waitingN', { n: p.waiting }) : tr('projects.figures.nothingWaits'),
    p.permissions ? tr(p.permissions === 1 ? 'projects.figures.permissionsOne' : 'projects.figures.permissionsN', { n: p.permissions }) : '',
    p.questions ? tr(p.questions === 1 ? 'projects.figures.questionsOne' : 'projects.figures.questionsN', { n: p.questions }) : '',
  ].filter(Boolean);
  return (
    <div class="bt-project-figures" role="group" aria-label={tr('projects.figures.label')}>
      <button type="button" class={`bt-figure${p.waiting ? ' is-waiting' : ''}`} onClick={p.onSessions}>
        <span class="bt-figure-main ds-tnum">{tr(p.active === 1 ? 'projects.figures.activeOne' : 'projects.figures.activeN', { n: p.active })}</span>
        <span class="bt-figure-sub">{what.join(' · ')}</span>
      </button>
      {p.newDeliverables !== null ? (
        <button type="button" class="bt-figure" onClick={p.onDeliverables}>
          <span class="bt-figure-main ds-tnum">{p.newDeliverables}</span>
          <span class="bt-figure-sub">{tr('projects.figures.newDeliverables')}</span>
        </button>
      ) : null}
      {p.nextRoutine !== null ? (
        <button type="button" class="bt-figure" onClick={p.onRoutine}>
          <span class="bt-figure-main bt-figure-name">{p.nextRoutine === 'none' ? tr('projects.figures.noRoutine') : p.nextRoutine.name}</span>
          <span class="bt-figure-sub">
            {tr('projects.figures.nextRoutine')}
            {p.nextRoutine !== 'none' ? ` · ${p.nextRoutine.when}` : ''}
          </span>
        </button>
      ) : null}
    </div>
  );
}
