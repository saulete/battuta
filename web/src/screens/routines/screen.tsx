import { useEffect, useRef, useState } from 'preact/hooks';
import { t, appState, go, routeId, routeQuery, routeRest } from '../../store.ts';
import { sessions, projects, projectName, projectPathOf } from '../../sessions.ts';
import { cloudError, shownCloud } from '../../usage.ts';
import { routinesView, loadRoutines, entries, routineFilter, byFilter, entryProject, focusedRun, type Entry, type RoutineFilter } from '../../routines.ts';
import { RoutineRow, dayGroups } from './row.tsx';
import { AutomatePage, useAutomateHead } from '../automate-head.tsx';
import { AutomateHome, PhoneAsk, TabLead } from '../automate-home/index.ts';
import { RoutinesCalendar } from '../RoutinesCalendar.tsx';
import { ActionMenu, Button, ColumnSearch, FilterChip, FilterPopover, GroupHeading, MasterDetail, useMedia, type ActionMenuItem } from '../../design/primitives.tsx';
import { NARROW_QUERY } from '../../design/layout.ts';
import { CloudState, refreshCloud, useCloudRefresh } from '../routines-cloud.tsx';
import { isOn } from '../../modules.ts';
import { Detail } from './detail.tsx';
import { templateAtAddress, TemplateDetail, Templates, useTemplateFocus } from './templates.tsx';
import { HowTo } from './parts.tsx';
import { NewPiece } from '../automate-new.tsx';

const FILTERS: RoutineFilter[] = ['all', 'scheduled', 'session', 'local', 'cloud'];

/**
 * Rutinas' search, with Recetas' rule (the words as typed, any case, inside one of them): its name, its
 * order or command, and its project.
 */
function entryMatches(e: Entry, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  const project = entryProject(e);
  const words = e.cls === 'local' ? [e.routine.name, e.routine.prompt ?? '', (e.routine.command ?? []).join(' ')]
    : e.cls === 'scheduled' ? [e.scheduled.text]
      // Its id only when it is what the row shows (no name): never a hidden match.
      : e.cls === 'cloud' ? [e.cloud.name || e.cloud.id]
        : [e.cron.prompt];
  return [...words, project ? projectName(project) : ''].some((w) => w.toLowerCase().includes(s));
}

/** The calendar's address within Rutinas: a row's key never is this. */
const CALENDAR = 'calendar';

/** «Nueva rutina» (spec 6): its own address, #/routines/new (reserved, as «calendar»). */
const NEW = 'new';

/** Rutinas, or the new canvas at its address: two screens, so neither keeps the other's state. */
export function Routines() {
  return routeId.value === NEW ? <NewPiece kind="routine" /> : <RoutinesList />;
}

function RoutinesList() {
  const tr = t.value;
  const automate = useAutomateHead();
  // «Nube» chosen before Claude Code was turned off: read as «Todas», since that filter is gone.
  const filter = routineFilter.value === 'cloud' && appState.value?.claudeCode?.on === false ? 'all' : routineFilter.value;
  const setFilter = (f: RoutineFilter) => { routineFilter.value = f; };
  // The words searched: kept while the calendar is open (it is not filtered by them), there on return.
  const [q, setQ] = useState('');
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    void loadRoutines().catch(() => {});
    const i = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(i);
  }, []);
  useCloudRefresh();
  // A link to a routine with steps (`#/routines/r-<id>`, from a card or a document) opens it in
  // Flujos: the two are one list of routines underneath, and its sheet is the same. `replace` keeps
  // «atrás» at the step it was, not one more.
  const flowAt = routeId.value?.startsWith('r-')
    ? routinesView.value.routines.find((r) => `r-${r.id}` === routeId.value && r.kind === 'flow')
    : undefined;
  useEffect(() => {
    if (!flowAt) return;
    const params: Record<string, string> = {};
    for (const [k, v] of routeQuery.value) params[k] = v;
    go('flows', routeId.value!, undefined, params, { replace: true });
  }, [flowAt?.id]);
  // Claude Code turned off: its cloud routines are neither listed nor offered.
  const claudeOff = appState.value?.claudeCode?.on === false;
  // The cloud's routines (Claude Code's) at the top only once there are some, or something to say about them.
  const cloudShown = !claudeOff && (shownCloud.value.routines.length > 0 || !!cloudError.value);
  const allEntries = entries(routinesView.value, sessions.value, now, shownCloud.value.routines);
  const all = allEntries
    // Rutinas has its own tab for the routines with steps: they are not listed here (the calendar
    // shows both, and Te toca keeps their runs).
    .filter((e) => e.cls !== 'local' || e.routine.kind !== 'flow');
  // One project's routines: its id in the address, `#/routines?project=<id>`,
  // and with a row chosen `#/routines/r-<id>?project=<id>`. The address keeps what it says even while
  // the projects (a scan) have not arrived: the filter starts working when they do. The cloud ones do
  // not say their project, so they stay out while one is chosen.
  const wanted = routeQuery.value.get('project');
  const project = projectPathOf(wanted);
  const ofProject = (path: string | null) => (path ? all.filter((e) => entryProject(e) === path) : all);
  const scoped = ofProject(project);
  const shown = byFilter(scoped, filter);
  // The search narrows the list only: the row chosen stays chosen (and its detail open) while hidden.
  const listed = q.trim() ? shown.filter((e) => entryMatches(e, q)) : shown;
  const gs = dayGroups(listed, now);
  const selKey = routeId.value;
  // The selector speaks the address's language, the project's id, and only lists those whose project
  // is known: it is not drawn before then, so it cannot say a project it cannot name.
  const places = [...new Set(all.map(entryProject).filter(Boolean))]
    .map((path) => ({ path, id: projects.value.find((p) => p.path === path)?.id ?? null, name: projectName(path) }))
    .flatMap((p) => (p.id ? [{ path: p.path, id: p.id, name: p.name }] : []))
    .sort((a, b) => a.name.localeCompare(b.name));
  // A chosen project with nothing to run has no place of its own: it is offered all the same, to unchoose it.
  const choices = project && wanted && !places.some((p) => p.path === project) ? [{ path: project, id: wanted, name: projectName(project) }, ...places] : places;
  // Choosing a project, or all of them, rewrites the address; a chosen row keeps its place while it is
  // still listed, and the empty list's button does the same.
  const pickProject = (id: string) => {
    const key = selKey && selKey !== CALENDAR && ofProject(projectPathOf(id)).some((e) => e.key === selKey) ? selKey : undefined;
    go('routines', key, undefined, { project: id });
  };
  // A run opened from the calendar is shown while its routine is: another row, another address or
  // leaving Rutinas lets it go.
  useEffect(() => { const f = focusedRun.value; if (f && selKey !== `r-${f.routineId}`) focusedRun.value = null; }, [selKey]);
  useEffect(() => () => { focusedRun.value = null; }, []);
  // The calendar has its own address, #/routines/calendar, opened from «···». It is a view of
  // everything, so a chosen project leaves it to the list.
  const calendarOn = isOn('calendar') && project === null;
  const inCalendar = calendarOn && selKey === CALENDAR;
  // The row the address names, if it is one: with a project, it is not swapped for another in silence.
  const picked = all.find((e) => e.key === selKey) ?? null;
  const outside = picked && project !== null && !scoped.includes(picked) ? picked : null;
  // The last row opened: back on the list with no row in the address («Volver» on a phone), it stays
  // the chosen one, so the row marked and the row that takes the focus are the same. Wider, no row in
  // the address is Automatizar's home, and no row is marked.
  const narrow = useMedia(NARROW_QUERY);
  const lastOpened = useRef<string | null>(null);
  if (picked && shown.includes(picked)) lastOpened.current = picked.key;
  const kept = narrow && !selKey ? shown.find((e) => e.key === lastOpened.current) ?? null : null;
  // Entering Rutinas marks no row: the detail is the home until one is chosen (or the address names one).
  const selected = outside ? null : picked && shown.includes(picked) ? picked : kept;
  // A row keeps the project in the address, resolved or not, so both survive a reload.
  const open = (e: Entry) => { focusedRun.value = null; go('routines', e.key, undefined, { project: wanted }); };
  // «Nueva rutina» (spec 6): the empty canvas, in the project chosen here if there is one.
  const newRoutine = () => go('routines', NEW, undefined, { project: wanted });
  const busy = shownCloud.value.busy;
  const projectChoice = choices.length > 1 || (wanted !== null && choices.length > 0);
  const filterCount = (filter !== 'all' ? 1 : 0) + (wanted !== null ? 1 : 0);
  const chosenName = wanted !== null ? choices.find((p) => p.id === wanted)?.name ?? (project ? projectName(project) : wanted) : null;
  // Between the list and the calendar the column's head is drawn again: the focus goes on to the
  // search (back on the list) or to «‹ Lista» (in the calendar), never lost to the page.
  const refocus = useRef<'search' | 'calendar' | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (refocus.current === 'search' && !inCalendar && searchRef.current) { refocus.current = null; searchRef.current.focus(); }
    if (refocus.current === 'calendar' && inCalendar) refocus.current = null;
  });
  const toCalendar = () => { refocus.current = 'calendar'; go('routines', CALENDAR, undefined, { project: wanted }); };
  const toList = () => { refocus.current = 'search'; go('routines', undefined, undefined, { project: wanted }); };
  // «···» starts with the form, written by hand with nothing spent; then the calendar (a view of
  // everything: not with a project chosen, nor offered inside it) and, with cloud routines, their refresh.
  const extras: ActionMenuItem[] = [
    ...(calendarOn && !inCalendar && allEntries.length > 0 ? [{ label: tr('routines.seeCalendar'), icon: 'clock' as const, onClick: toCalendar }] : []),
    // The cloud is Claude Code's: with it turned off, neither its entry nor its line.
    ...(cloudShown ? [{ label: tr(busy ? 'cloud.refreshing' : 'cloud.refresh'), icon: 'history' as const, disabled: busy, server: true, onClick: refreshCloud }] : []),
  ];
  const more: ActionMenuItem[] = [
    // In the project chosen here, as «✦ Nueva rutina» (the form reads it from the address).
    { label: tr('routines.createByHand'), icon: 'pencil', onClick: () => go('routines', NEW, undefined, { project: wanted, tab: 'edit' }) },
    ...extras.map((item, i) => (i === 0 ? { ...item, sep: true } : item)),
  ];
  const actions = (
    <>
      {all.length > 0 && (
        <FilterPopover
          label={tr('automate.filters')}
          count={filterCount}
          clearLabel={tr('automate.filtersClear')}
          closeLabel={tr('automate.filtersClose')}
          onClear={() => { setFilter('all'); if (wanted !== null) pickProject(''); }}
        >
          <fieldset class="ds-filter-group rt-filter2">
            <legend>{tr('routines.filterLabel')}</legend>
            {/* Each with how many it holds: the same rule as the list (byFilter), on what the project leaves in. */}
            {FILTERS.filter((f) => !(claudeOff && f === 'cloud')).map((f) => {
              const n = byFilter(scoped, f).length;
              return (
                <label key={f} class="ds-filter-option">
                  <input type="radio" name="rt-filter" data-filter={f} checked={filter === f} aria-label={tr('routines.filterCount', { name: tr(`routines.filter.${f}`), n })} onChange={() => setFilter(f)} />
                  <span>{tr(`routines.filter.${f}`)}</span>
                  <span class="ds-meta ds-tnum rt-count" aria-hidden="true">{n}</span>
                </label>
              );
            })}
          </fieldset>
          {projectChoice && (
            <fieldset class="ds-filter-group rt-project-choice">
              <legend>{tr('routines.projectLabel')}</legend>
              <label class="ds-filter-option">
                <input type="radio" name="rt-project" value="" checked={wanted === null} onChange={() => pickProject('')} />
                <span>{tr('routines.projectAll')}</span>
              </label>
              {choices.map((p) => (
                <label key={p.id} class="ds-filter-option">
                  <input type="radio" name="rt-project" value={p.id} checked={wanted === p.id} onChange={() => pickProject(p.id)} />
                  <span>{p.name}</span>
                </label>
              ))}
            </fieldset>
          )}
        </FilterPopover>
      )}
      <ActionMenu label={tr('automate.moreActions')} items={more} />
    </>
  );
  // Under the tabs: the search (not in the calendar, which words do not filter), then «✦ Nueva rutina».
  const tools = (
    <>
      {!inCalendar && <ColumnSearch value={q} placeholder={tr('routines.search')} onInput={setQ} inputRef={searchRef} />}
      <Button variant="primary" size="sm" ai onClick={newRoutine}>{tr('routines.new.title')}</Button>
    </>
  );
  // The column's head: Automatizar's title and tabs with Filtros and «···», the tools, the filters on and the cloud's state.
  const head = {
    ...automate,
    actions,
    tools,
    chips: filterCount > 0 ? (
      <>
        {filter !== 'all' && <FilterChip label={tr(`routines.filter.${filter}`)} removeLabel={tr('automate.chipRemove', { name: tr(`routines.filter.${filter}`) })} onRemove={() => setFilter('all')} />}
        {chosenName !== null && <FilterChip label={chosenName} removeLabel={tr('automate.chipRemove', { name: chosenName })} onRemove={() => pickProject('')} />}
      </>
    ) : undefined,
    notices: cloudShown ? <CloudState /> : undefined,
  };
  const foot = (
    <div class="rt-foot">
      <p class="meta">{tr('routines.onlyRunning')}</p>
      {/* At the end while there are none: few use them, and a first look need not start with them. */}
      {!claudeOff && !cloudShown && <p class="meta rt-cloud-foot">{tr('cloud.footer')} · {/* It stays here while it updates, so the focus does not jump; with cloud routines it moves to the top. */}<Button variant="link" type="button" ariaBusy={busy} onClick={() => { if (!busy) void refreshCloud(); }}>{tr(busy ? 'cloud.refreshing' : 'cloud.update')}</Button></p>}
    </div>
  );
  // «Usar» on an included one: its form takes the detail's place, also with no routine yet.
  const template = templateAtAddress();
  useTemplateFocus(template);
  // The calendar is a page of its own, its tools on top.
  if (inCalendar) {
    return (
      <AutomatePage head={head} class="rt-screen">
        <RoutinesCalendar filter={filter} onList={toList} focusList={refocus.current === 'calendar'} />
        {foot}
      </AutomatePage>
    );
  }
  // A phone shows one pane: the detail when the address names a row, else the list.
  const pane = template || (selKey && (outside || (picked && shown.includes(picked)))) ? 'detail' : 'list';
  const rowOrHome = selected ? <Detail e={selected} /> : <AutomateHome tab="routines" />;
  return (
    <MasterDetail
      class="rt-screen"
      listLabel={tr('routines.title')}
      head={head}
      pane={pane}
      onBack={() => go('routines', undefined, undefined, { project: wanted })}
      backLabel={tr('automate.backTo', { name: tr('routines.title') })}
      list={(
        <>
          {!q.trim() && <PhoneAsk examples="rt-templates-title" />}
          {!q.trim() && <TabLead tab="routines" />}
          <div class="rt-list">
            {/* None yet, or none of the project chosen: said; the included ones follow and how one is made is below. */}
            {scoped.length === 0 && (
              <div class="rt-empty rt-filter-empty">
                <h2 class="rt-empty-title">{tr(all.length === 0 ? 'routines.emptyTitle' : 'routines.noneInProject', { name: project ? projectName(project) : '' })}</h2>
                {all.length === 0 && <p class="meta">{tr('routines.whatIs')}</p>}
                {all.length > 0 && shownCloud.value.routines.length > 0 && <p class="meta">{tr('routines.cloudNoProject')}</p>}
                {all.length > 0 && <Button size="sm" onClick={() => pickProject('')}>{tr('routines.projectAll')}</Button>}
              </div>
            )}
            {/* A filter with nothing in it: what it is and how one is made. */}
            {scoped.length > 0 && filter !== 'all' && shown.length === 0 && (
              <div class="rt-empty rt-filter-empty" role="status">
                <p class="meta">{tr(`routines.emptyFilter.${filter}`)}</p>
                {filter === 'local' && <Button size="sm" onClick={newRoutine}>{tr('routines.new.title')}</Button>}
              </div>
            )}
            {/* Words that match nothing (the filter left some): said, never an empty list. */}
            {shown.length > 0 && listed.length === 0 && (
              <div class="rt-empty rt-filter-empty" role="status">
                <p class="meta">{tr('routines.noMatch', { q: q.trim() })}</p>
              </div>
            )}
            {gs.map((g) => (
              <section key={g.key} class="rt-lgroup" aria-labelledby={`rt-group-${g.key}`}>
                <GroupHeading id={`rt-group-${g.key}`} label={tr(`routines.groupName.${g.key}`)} count={g.items.length} />
                {g.items.map((e) => <RoutineRow key={e.key} e={e} now={now} selected={e.key === selected?.key} onPick={() => open(e)} />)}
              </section>
            ))}
            <Templates />
          </div>
          <HowTo />
          {foot}
        </>
      )}
      detail={outside ? (
        // The address names a row the project leaves out: said, never swapped for another.
        <div class="rt-detail2">
          <span class="meta">{tr(outside.cls === 'cloud' ? 'routines.cloudNoProject' : 'routines.notInProject', { name: projectName(project!) })}</span>
          <div class="actions"><Button size="sm" onClick={() => pickProject('')}>{tr('routines.projectAll')}</Button></div>
        </div>
      ) : template ? <TemplateDetail x={template} /> : rowOrHome}
      bareDetail={!outside && !template}
    />
  );
}

/**
 * The addresses of the old builder's screens (spec 6, piece 3), where each one goes now: a new routine
 * with its chat (`#/routines/new?chat=1`) is a new session with «Automatizar» open; a routine's change
 * (`#/routines/r-<id>/change`) is that routine's detail, where «Pedir un cambio» is. Opening an address
 * never touches a session's draft. Null: not one of them.
 */
export function oldRoutineAddress(): string | null {
  if (routeId.value === NEW && routeQuery.value.get('chat') === '1') {
    // Its project and any other parameter go with it: the project is the new session's own segment.
    const q = new URLSearchParams();
    for (const [k, v] of routeQuery.value) if (k !== 'chat' && k !== 'project' && v) q.set(k, v);
    q.set('automate', 'routine');
    const project = routeQuery.value.get('project');
    return `#/new${project ? `/${encodeURIComponent(project)}` : ''}?${q.toString()}`;
  }
  if (routeRest.value === 'change' && routeId.value?.startsWith('r-')) return `#/routines/${encodeURIComponent(routeId.value)}`;
  return null;
}

/** Rutinas; an old builder's address goes where it lives now, in place of itself in the history. */
export function RoutinesScreen() {
  const to = oldRoutineAddress();
  useEffect(() => { if (to) location.replace(to); }, [to]);
  if (to) return null;
  return <Routines />;
}
