import type { VNode } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { SessionSummary } from '../../../src/shared/api.ts';
import { INACTIVE_DAYS_CHOICES } from '../../../src/shared/session-archive.ts';
import { countOf, FIRST_VIEW, isFilter, SessionList, type ListView } from '../components/session-list/index.ts';
import { Field, Page, Select } from '../design/primitives.tsx';
import { leaveAllSessions, returnedPlace, forgetPlace } from '../all-sessions-place.ts';
import { parkedWorktrees, placeName, projects, sessions } from '../sessions.ts';
import { go, routeId, route, routeQuery, t } from '../store.ts';

/** The words typed go to the address after a pause: a browser takes only so many changes of it. */
const TYPED_MS = 300;

/** The panel every page scrolls in (store.ts puts it at its top for each new one). */
const scroller = (): HTMLElement | null => document.querySelector<HTMLElement>('main .screen');

/**
 * «Todas las sesiones» (`#/sessions/all`): those of every project, whatever their state, with the
 * project, the filter and the search in the address (`?project=&only=&days=&q=`), so a reload, a link
 * and «atrás» keep them. Opening one notes where the page was (all-sessions-place.ts).
 */
export function AllSessionsScreen(): VNode {
  const tr = t.value;
  const query = routeQuery.value;
  const project = projects.value.find((p) => p.id === query.get('project')) ?? null;
  const only = query.get('only');
  const days = Number(query.get('days'));
  const typed = query.get('q') ?? '';
  const [back] = useState(returnedPlace);
  const [restored, setRestored] = useState(false);
  const [q, setQ] = useState(typed);
  const [shown, setShown] = useState(back?.shown ?? FIRST_VIEW.shown);
  const view: ListView = {
    q, shown,
    only: isFilter(only) ? only : FIRST_VIEW.only,
    days: (INACTIVE_DAYS_CHOICES as readonly number[]).includes(days) ? days : FIRST_VIEW.days,
  };

  // The address changed by itself (a link, «atrás»): the box follows it.
  const written = useRef(typed);
  useEffect(() => {
    if (typed === written.current) return;
    written.current = typed;
    setQ(typed);
  }, [typed]);

  const write = (next: Partial<ListView> & { project?: string | null } = {}) => {
    if (route.value !== 'sessions' || routeId.value !== 'all') return;
    const v = { ...view, ...next };
    written.current = v.q.trim();
    go('sessions', 'all', undefined, {
      project: next.project === undefined ? project?.id : next.project,
      only: v.only === FIRST_VIEW.only ? null : v.only,
      days: v.days === FIRST_VIEW.days ? null : String(v.days),
      q: v.q.trim(),
    }, { replace: true });
  };
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const onView = (patch: Partial<ListView>) => {
    if (patch.shown !== undefined) setShown(patch.shown);
    if (patch.q !== undefined) {
      setQ(patch.q);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => write({ q: patch.q! }), TYPED_MS);
    }
    if (patch.only !== undefined || patch.days !== undefined) write(patch);
  };

  // Back from a session, once its rows are drawn: the page where it was.
  const list = sessions.value.filter((s) => !project || s.projectPath === project.path);
  const ready = list.length > 0;
  useLayoutEffect(() => {
    if (!back || !ready || restored) return;
    const panel = scroller();
    if (panel) panel.scrollTop = back.top;
    forgetPlace();
    setRestored(true);
  }, [ready]);

  const open = (s: SessionSummary) => {
    clearTimeout(timer.current);
    write();
    leaveAllSessions(s.id, { id: s.id, shown, top: scroller()?.scrollTop ?? 0 });
  };

  const paths = new Set(sessions.value.map((s) => s.projectPath));
  const choices = projects.value.filter((p) => paths.has(p.path)).map((p) => ({ id: p.id, name: placeName(p) })).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Page
      title={tr('sessions.list.count', { n: countOf(list.length) })}
      subtitle={tr(project ? 'sessions.list.hintProject' : 'sessions.list.hint')}
      back={{ label: tr('sessions.title'), href: '#/sessions' }}
    >
      <SessionList
        all={list}
        view={view}
        onView={onView}
        searchLabel={tr('sessions.list.search')}
        place={(
          <Field label={tr('sessions.list.project')} hideLabel class="bt-sl-place">
            <Select value={project?.id ?? ''} onChange={(e) => { setShown(FIRST_VIEW.shown); write({ project: (e.target as HTMLSelectElement).value || null }); }}>
              <option value="">{tr('sessions.list.allProjects')}</option>
              {choices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
        )}
        withProject
        projectPath={project?.path}
        worktrees={parkedWorktrees.value}
        onOpen={open}
        backTo={restored ? undefined : back?.id}
      />
    </Page>
  );
}
