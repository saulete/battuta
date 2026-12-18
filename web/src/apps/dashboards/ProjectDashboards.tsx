import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { Button, EmptyNotice, ListRow, Sheet, StatusBadge } from '../../design/primitives.tsx';
import { go, t } from '../../store.ts';
import { NewDashboardDialog } from './NewDashboardDialog.tsx';
import { fileLine, freshness, useDashboards } from './data.ts';

/**
 * «Paneles» on a project's summary: its five newest panels, the way to all of them in Paneles
 * (filtered by this project) and «Nuevo panel» here. Folded, nothing is asked.
 */
export function ProjectDashboards({ project, fold }: { project: { id: string; path: string }; fold: { open: boolean; onToggle: () => void } }): VNode {
  const open = fold.open;
  const tr = t.value;
  const [creating, setCreating] = useState(false);
  return (
    <>
      <Sheet
        title={tr('dashboards.projectSheet')}
        fold={fold}
        actions={<Button variant="ghost" size="sm" onClick={() => go('dashboards', undefined, undefined, { project: project.id })}>{tr('dashboards.projectSeeAll')}</Button>}
        elevated={false}
        padded={false}
      >
        {open ? <Rows project={project} onNew={() => setCreating(true)} /> : null}
      </Sheet>
      {creating ? <NewDashboardDialog projectPath={project.path} onClose={() => setCreating(false)} /> : null}
    </>
  );
}

function Rows({ project, onNew }: { project: { id: string; path: string }; onNew: () => void }): VNode | null {
  const tr = t.value;
  const { items } = useDashboards();
  if (!items) return null;
  const mine = items.filter((d) => d.row.projectPath === project.path).slice(0, 5);
  if (!mine.length) {
    return <EmptyNotice action={<Button variant="link" type="button" ai onClick={onNew}>{tr('dashboards.new.button')}</Button>}>{tr('dashboards.projectEmpty')}</EmptyNotice>;
  }
  return (
    <>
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
    </>
  );
}
