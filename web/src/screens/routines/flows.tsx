import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { go, routeId, routeQuery, t } from '../../store.ts';
import { projectName, projectPathOf, projects, sessions } from '../../sessions.ts';
import { entryProject, entryTitle, entries, loadRoutines, routinesView, type Entry } from '../../routines.ts';
import { Button, ColumnSearch, GroupHeading, MasterDetail } from '../../design/primitives.tsx';
import { projectFilter, useAutomateHead } from '../automate-head.tsx';
import { AutomateHome, PhoneAsk, TabLead } from '../automate-home/index.ts';
import { Detail } from './detail.tsx';
import { IncludedFlows } from './included-flows.tsx';
import { NewPiece } from '../automate-new.tsx';
import { dayGroups, RoutineRow } from './row.tsx';

/** The search in Flujos: its name, or its project, as the row shows them. */
function matches(e: Entry, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  const project = entryProject(e);
  return [entryTitle(e), project ? projectName(project) : ''].some((w) => w.toLowerCase().includes(s));
}

/**
 * Automatizar › Flujos: the routines with steps, apart from Rutinas and by days as they are.
 * A flow is a routine underneath: the same row and the same sheet of today; Rutinas lists only the
 * routines that are not flows, and the calendar shows both. «Nuevo flujo» (`#/flows/new`) opens a
 * session with the flow's drawing beside the chat; the session still decides whether the work needs
 * steps, and proposes a plain routine when it does not.
 */
export function FlowsScreen(): VNode {
  return routeId.value === 'new' ? <NewPiece kind="flow" /> : <FlowsList />;
}

function FlowsList(): VNode {
  const tr = t.value;
  const automate = useAutomateHead();
  const [q, setQ] = useState('');
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    void loadRoutines().catch(() => {});
    const i = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(i);
  }, []);
  // Only the local routines with steps: a flow has no cloud row, no scheduled message and no cron of
  // a session, so those classes of entry never belong here.
  const all = entries(routinesView.value, sessions.value, now).filter((e) => e.cls === 'local' && e.routine.kind === 'flow');
  const wanted = routeQuery.value.get('project');
  const project = projectPathOf(wanted);
  const scoped = project ? all.filter((e) => entryProject(e) === project) : all;
  const listed = q.trim() ? scoped.filter((e) => matches(e, q)) : scoped;
  const gs = dayGroups(listed, now);
  const picked = all.find((e) => e.key === routeId.value) ?? null;
  // Choosing a project keeps the flow in the address when it is one of its own; another one goes
  // back to the list, never a detail its filter hides.
  const pickProject = (id: string) => {
    const path = projectPathOf(id);
    const key = picked && (!id || entryProject(picked) === path) ? picked.key : undefined;
    go('flows', key, undefined, { project: id });
  };
  const choices = [...new Set(all.map(entryProject).filter(Boolean))]
    .map((path) => ({ path, id: projects.value.find((p) => p.path === path)?.id ?? null, name: projectName(path) }))
    .flatMap((p) => (p.id ? [{ path: p.path, id: p.id, name: p.name }] : []));
  const chosenName = wanted !== null ? choices.find((p) => p.id === wanted)?.name ?? (project ? projectName(project) : wanted) : null;
  const projectsFilter = projectFilter({
    paths: all.map(entryProject),
    wanted,
    wantedName: chosenName ?? '',
    name: 'fl-project',
    onPick: pickProject,
  });
  const newFlow = () => go('flows', 'new', undefined, { project: wanted });
  const head = {
    ...automate,
    actions: projectsFilter.filter,
    tools: (
      <>
        <ColumnSearch value={q} placeholder={tr('flows.search')} onInput={setQ} />
        <Button variant="primary" size="sm" ai onClick={newFlow}>{tr('flows.new')}</Button>
      </>
    ),
    chips: projectsFilter.chip,
  };
  const pane = routeId.value && picked ? 'detail' : 'list';
  return (
    <MasterDetail
      class="rt-screen"
      listLabel={tr('flows.title')}
      head={head}
      pane={pane}
      onBack={() => go('flows', undefined, undefined, { project: wanted })}
      backLabel={tr('automate.backTo', { name: tr('flows.title') })}
      list={(
        <>
          {!q.trim() && <PhoneAsk examples="fl-included-title" />}
          {!q.trim() && <TabLead tab="flows" />}
          <div class="rt-list">
            {/* None yet, or none of the project chosen: said, and the included ones follow. */}
            {scoped.length === 0 && (
              <div class="rt-empty rt-filter-empty">
                <h2 class="rt-empty-title">{tr(all.length === 0 ? 'flows.emptyTitle' : 'flows.noneInProject', { name: project ? projectName(project) : '' })}</h2>
                {all.length === 0 ? <p class="meta">{tr('flows.whatIs')}</p> : <Button size="sm" onClick={() => pickProject('')}>{tr('routines.projectAll')}</Button>}
              </div>
            )}
            {/* Words that match nothing (the filter left some): said, never an empty list. */}
            {scoped.length > 0 && listed.length === 0 && (
              <div class="rt-empty rt-filter-empty" role="status">
                <p class="meta">{tr('routines.noMatch', { q: q.trim() })}</p>
              </div>
            )}
            {gs.map((g) => (
              <section key={g.key} class="rt-lgroup" aria-labelledby={`fl-group-${g.key}`}>
                <GroupHeading id={`fl-group-${g.key}`} label={tr(`routines.groupName.${g.key}`)} count={g.items.length} />
                {g.items.map((e) => <RoutineRow key={e.key} e={e} now={now} selected={e.key === picked?.key} onPick={() => go('flows', e.key, undefined, { project: wanted })} />)}
              </section>
            ))}
            <IncludedFlows />
          </div>
        </>
      )}
      detail={picked ? <Detail e={picked} /> : <AutomateHome tab="flows" />}
      bareDetail
    />
  );
}
