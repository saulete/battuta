import { useState } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import { Button, ListRow, Sheet, StatusBadge } from '../../design/primitives.tsx';
import { go, t } from '../../store.ts';
import { NewDashboardDialog } from './NewDashboardDialog.tsx';
import { fileLine, freshness, useDashboards } from './data.ts';

interface ProjectDashboardsProps {
  project: { id: string; path: string };
  fold: { open: boolean; onToggle: () => void };
}

/**
 * «Paneles» on a project's summary: its five newest panels and the way to all of them in Paneles
 * (filtered by this project). With none yet there is no card, only «Nuevo panel». Folded, nothing is
 * asked.
 */
export function ProjectDashboards({ project, fold }: ProjectDashboardsProps): VNode | null {
  return fold.open ? <OpenDashboards project={project} fold={fold} /> : <DashboardsSheet project={project} fold={fold}>{null}</DashboardsSheet>;
}

function DashboardsSheet({ project, fold, children }: ProjectDashboardsProps & { children: ComponentChildren }): VNode {
  const tr = t.value;
  return (
    <Sheet
      title={tr('dashboards.projectSheet')}
      fold={fold}
      actions={<Button variant="ghost" size="sm" onClick={() => go('dashboards', undefined, undefined, { project: project.id })}>{tr('dashboards.projectSeeAll')}</Button>}
      elevated={false}
      padded={false}
    >
      {children}
    </Sheet>
  );
}

function OpenDashboards({ project, fold }: ProjectDashboardsProps): VNode | null {
  const tr = t.value;
  const [creating, setCreating] = useState(false);
  const { items } = useDashboards();
  if (!items) return null;
  const mine = items.filter((d) => d.row.projectPath === project.path).slice(0, 5);
  if (!mine.length) {
    return (
      <>
        <Button variant="ghost" size="sm" icon="plus" ai onClick={() => setCreating(true)}>{tr('dashboards.new.button')}</Button>
        {creating ? <NewDashboardDialog projectPath={project.path} onClose={() => setCreating(false)} /> : null}
      </>
    );
  }
  return (
    <DashboardsSheet project={project} fold={fold}>
      {mine.map((d) => (
        <ListRow
          key={d.row.id}
          title={d.title}
          subtitle={fileLine(d) ?? undefined}
          meta={d.sourceFound === false ? undefined : freshness(d) ?? undefined}
          badge={d.sourceFound === false ? <StatusBadge tone="amber">{tr('dashboards.row.sourceGone')}</StatusBadge> : undefined}
          onClick={() => go('dashboards', d.row.id, undefined, { project: project.id })}
        />
      ))}
    </DashboardsSheet>
  );
}
