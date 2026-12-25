import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { ActionMenu, BannerBar, Button, EmptyNotice, EmptyPane, FilterChip, FilterPopover, ListRow, MasterDetail, StatusBadge, type ColumnHeadProps } from '../../design/primitives.tsx';
import { projectName, projects } from '../../sessions.ts';
import { go, routeId, routeQuery, t } from '../../store.ts';
import type { DashboardItem } from '../../../../src/shared/api.ts';
import { DashboardDetail } from './DashboardDetail.tsx';
import { NewDashboardDialog } from './NewDashboardDialog.tsx';
import { freshness, itemOf, sourceLine, useDashboards } from './data.ts';
import { removeDashboard } from './remove.ts';
import './dashboards.css';

/**
 * Paneles (spec 6): every panel of this person, of all their projects, newest first, with the
 * project filter in the address (`?project=<id>`); a panel opens beside the list (`#/dashboards/<id>`),
 * in the same PageView as Entregables. A row is the whole title, in up to two lines, and its data
 * below: where it reads from, and when it did or that the sheet is gone. Each row's «···» deletes it. Empty, it says what a panel is and
 * offers «Nuevo panel».
 */
export function DashboardsScreen(): VNode {
  const tr = t.value;
  const { items, failed, retry } = useDashboards();
  const [creating, setCreating] = useState(false);
  const selectedId = routeId.value;
  const projectId = routeQuery.value.get('project');
  const project = projectId ? projects.value.find((p) => p.id === projectId) ?? null : null;
  const shown = (items ?? []).filter((d) => !project || d.row.projectPath === project.path);
  const selected = items && selectedId ? itemOf(items, selectedId) : null;
  const gone = !!items && !!selectedId && !selected;
  const params = { project: project?.id ?? null };
  const open = (d: DashboardItem) => go('dashboards', d.row.id, undefined, params);
  const toList = () => go('dashboards', undefined, undefined, params);

  // Brought up to date on opening, a panel is a newer version: the address follows it.
  useEffect(() => {
    if (selected && selectedId && selected.row.id !== selectedId) go('dashboards', selected.row.id, undefined, params, { replace: true });
  }, [selected?.row.id, selectedId]);

  // The projects that have panels, by name: what the filter offers.
  const choices = [...new Set((items ?? []).map((d) => d.row.projectPath))]
    .map((path) => ({ path, id: projects.value.find((p) => p.path === path)?.id ?? null, name: projectName(path) }))
    .filter((c): c is { path: string; id: string; name: string } => !!c.id)
    .sort((a, b) => a.name.localeCompare(b.name));
  const setProject = (id: string | null) => go('dashboards', selected?.row.id, undefined, { project: id }, { replace: true });

  const newButton = <Button variant="primary" size="sm" ai onClick={() => setCreating(true)}>{tr('dashboards.new.button')}</Button>;
  const head: ColumnHeadProps = {
    title: tr('dashboards.title'),
    ...(items?.length ? { count: shown.length } : {}),
    tools: (
      <>
        {choices.length > 1 || project ? (
          <FilterPopover
            label={tr('dashboards.filter.label')}
            count={project ? 1 : 0}
            clearLabel={tr('deliverables.filtersClear')}
            closeLabel={tr('deliverables.filtersClose')}
            onClear={() => setProject(null)}
          >
            <fieldset class="ds-filter-group">
              <legend>{tr('dashboards.filter.label')}</legend>
              {[{ id: null, name: tr('dashboards.filter.all') }, ...choices].map((c) => (
                <label key={c.id ?? 'all'} class="ds-filter-option">
                  <input type="radio" name="bt-dash-project" checked={(project?.id ?? null) === c.id} onChange={() => setProject(c.id)} />
                  <span title={c.name}>{c.name}</span>
                </label>
              ))}
            </fieldset>
          </FilterPopover>
        ) : null}
        {newButton}
      </>
    ),
    ...(project ? {
      chips: <FilterChip label={project.name} removeLabel={tr('deliverables.chipRemove', { name: project.name })} onRemove={() => setProject(null)} />,
    } : {}),
    ...(gone || failed ? {
      notices: (
        <>
          {gone ? <BannerBar tone="neutral" role="status">{tr('dashboards.gone')}</BannerBar> : null}
          {failed ? <BannerBar tone="amber">{tr('dashboards.loadFailed')} <Button variant="link" type="button" onClick={retry}>{tr('deliverables.retry')}</Button></BannerBar> : null}
        </>
      ),
    } : {}),
  };

  const list = items === null
    ? (failed ? null : <EmptyNotice>{tr('dashboards.loading')}</EmptyNotice>)
    : items.length === 0
      ? <EmptyNotice>{tr('dashboards.empty.body')}</EmptyNotice>
      : shown.length === 0
        ? <EmptyNotice status action={<Button variant="link" type="button" onClick={() => setProject(null)}>{tr('dashboards.filter.all')}</Button>}>{tr('dashboards.empty.filtered')}</EmptyNotice>
        : (
          <ul class="bt-dash-list" aria-label={tr('dashboards.listLabel')}>
            {shown.map((d) => {
              const source = sourceLine(d);
              const state = d.sourceFound === false ? <StatusBadge tone="amber">{tr('dashboards.row.sourceGone')}</StatusBadge> : freshness(d);
              return (
                <li key={d.row.id} class="bt-dash-item">
                  <ListRow
                    selected={selected?.row.id === d.row.id}
                    wrapTitle
                    title={d.title}
                    subtitle={(
                      <span class="bt-dash-lines">
                        <span class="bt-dash-source" title={source}>{source}</span>
                        {/* Not drawn, but keeps the two lines' words apart for a screen reader (as ListRow does). */}
                        {' '}
                        {state}
                      </span>
                    )}
                    onClick={() => open(d)}
                  />
                  {/* Beside the row's button, never inside it: a control of its own, also on a phone. */}
                  <ActionMenu
                    class="bt-dash-more"
                    label={tr('dashboards.rowMore', { title: d.title })}
                    items={[
                      { label: tr('dashboards.seeInDeliverables'), icon: 'deliverables', onClick: () => go('deliverables', undefined, undefined, { doc: d.row.id }) },
                      { label: tr('dashboards.remove.button'), icon: 'trash', danger: true, sep: true, onClick: () => void removeDashboard(d).then((gone) => { if (gone && selected?.row.id === d.row.id) toList(); }) },
                    ]}
                  />
                </li>
              );
            })}
          </ul>
        );

  return (
    <>
      <MasterDetail
        class="bt-dash-screen"
        listLabel={tr('dashboards.listLabel')}
        head={head}
        list={list}
        pane={selected ? 'detail' : 'list'}
        bareDetail={!!selected}
        detail={selected ? <DashboardDetail item={selected} onBack={toList} /> : items && items.length === 0
          ? <EmptyPane icon="dashboards" title={tr('dashboards.empty.title')} action={newButton} />
          : <EmptyPane icon="dashboards" title={tr('dashboards.empty.pick')} />}
      />
      {creating ? <NewDashboardDialog projectPath={project?.path ?? null} onClose={() => setCreating(false)} /> : null}
    </>
  );
}
