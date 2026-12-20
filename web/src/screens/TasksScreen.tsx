import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { api, ApiError, errorCodeOf } from '../api.ts';
import { showToast } from '../toast.ts';
import { appState, routeId, routeQuery, t } from '../store.ts';
import { saveUiPrefs } from '../ui-prefs.ts';
import { loadTaskListPrefs, closeTask, openTask, rememberTaskListScroll, taskList, tasksLive } from '../tasks.ts';
import { projects } from '../sessions.ts';
import { BannerBar, Button, Field, Input, Page, SegmentedControl, Select } from '../design/primitives.tsx';
import { TaskPage } from './task-page/index.ts';
import { removeTaskWithUndo } from './task-remove.ts';
import { TaskBoard } from './TaskBoard.tsx';
import { TaskTable } from './TaskTable.tsx';
import { neighbourInStage, type StageMove, type WhenFilter } from './task-board.ts';
import { defaultTableFilters, projectFilterShown, TABLE_NO_PROJECT, type TableFilters, type TableOrder } from './task-table.ts';
import { TASK_TEXT_MAX, TASKS_OPEN_MAX, type TaskGroup, type TaskOldMatchesView, type TaskView, type TasksView } from '../../../src/shared/tasks.ts';
import './tasks.css';

type TasksMode = 'table' | 'board';
type StringSet = Set<string>;

/** Waits for a pause in typing before asking the server for old matches; a new text aborts the previous request. */
export const OLD_SEARCH_WAIT_MS = 250;

/** On a touch screen the keyboard would cover half the list: the box waits for a tap. */
const touch = (): boolean => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

/** Puts a task where it belongs now: open on top of its stage, or done on top of Hecha. */
function placed(v: TasksView, task: TaskView): TasksView {
  const wasDone = v.done.some((x) => x.id === task.id);
  const open = v.open.filter((x) => x.id !== task.id);
  const done = v.done.filter((x) => x.id !== task.id);
  const discarded = (v.discarded ?? []).filter((x) => x.id !== task.id);
  if (task.done) done.unshift(task);
  else open.unshift(task);
  return { open, done, doneCount: v.doneCount + (task.done ? (wasDone ? 0 : 1) : (wasDone ? -1 : 0)), discarded };
}

function without(v: TasksView, id: string): TasksView {
  const wasDone = v.done.some((x) => x.id === id);
  return { open: v.open.filter((x) => x.id !== id), done: v.done.filter((x) => x.id !== id), doneCount: v.doneCount - (wasDone ? 1 : 0), discarded: (v.discarded ?? []).filter((x) => x.id !== id) };
}

/** A task that leaves the board for the hidden discarded list. */
function discarded(v: TasksView, task: TaskView): TasksView {
  const rest = without(v, task.id);
  return { ...rest, discarded: [task, ...rest.discarded.filter((x) => x.id !== task.id)] };
}

/** Where the focus goes once the screen is drawn again: a card's control, the box, the table's first row, or a fold. */
type FocusTo = { id: string; what: string } | 'box' | 'table-first' | 'discarded-toggle' | 'done-toggle';

/**
 * Tareas (spec 6): the table (the main view) and the board by stage, «Cuándo» as their filter, and
 * the panel of a task. A main task is a card with its progress; its subtasks are cards in their own
 * stages, each with its session.
 */
export function TasksScreen(): VNode {
  const tr = t.value;
  const [view, setView] = useState<TasksView | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed' | 'unavailable'>('loading');
  const [note, setNote] = useState<string | null>(null);
  // A link from the cover («Primeros pasos») asks for the table and its project filter, whatever view
  // the person left; the next ordinary visit goes back to the saved one.
  const [mode, setMode] = useState<TasksMode>(() => (taskList.openTable.value ? 'table' : appState.value?.ui.tasks?.view === 'board' ? 'board' : 'table'));
  useEffect(() => { taskList.openTable.value = false; }, []);
  const [selected, setSelected] = useState<TaskView | null>(null);
  const [oldMatches, setOldMatches] = useState<(TaskOldMatchesView & { query: string }) | null>(null);
  const oldSearchSeq = useRef(0);
  const box = useRef<HTMLInputElement>(null);
  const board = useRef<HTMLDivElement>(null);
  const focusTo = useRef<FocusTo | null>(null);
  const lastTask = useRef<string | null>(null);
  const live = tasksLive.value;
  const wanted = routeId.value;
  // The filters and the order come from ui.json once per visit, before the list is read.
  loadTaskListPrefs();

  // The list survives the task page and any other screen: it lives in `tasks.ts`, not here.
  const draft = taskList.draft.value;
  const filter = taskList.when.value;
  const tableFilters = taskList.filters.value;
  const tableOrder = taskList.order.value;
  const createProject = taskList.createProject.value;
  const expanded = taskList.expanded.value;
  const showDiscarded = taskList.showDiscarded.value;
  const showDone = taskList.showDone.value;
  const openOld = taskList.openOld.value;
  const update = <T,>(sig: { value: T }, next: T | ((was: T) => T)) => {
    sig.value = typeof next === 'function' ? (next as (was: T) => T)(sig.value) : next;
  };
  const setDraft = (next: string | ((was: string) => string)) => update(taskList.draft, next);
  const setFilter = (next: WhenFilter | ((was: WhenFilter) => WhenFilter)) => update(taskList.when, next);
  const setCreateProject = (next: string | null) => { taskList.createProject.value = next; };
  const setExpanded = (next: StringSet | ((was: StringSet) => StringSet)) => update(taskList.expanded, next);
  const setShowDiscarded = (next: boolean | ((was: boolean) => boolean)) => update(taskList.showDiscarded, next);
  const setShowDone = (next: boolean | ((was: boolean) => boolean)) => update(taskList.showDone, next);
  const setOpenOld = (next: string | null) => { taskList.openOld.value = next; };

  /**
   * Each save carries only the field it changes; the server mixes it with what is saved. The search
   * (the visit's own) and a filter the table opens on its own never go to ui.json.
   */
  const setTableFilters = (next: TableFilters | ((was: TableFilters) => TableFilters), save = true) => {
    const was = taskList.filters.value;
    const value = typeof next === 'function' ? next(was) : next;
    taskList.filters.value = value;
    const changed = value.stage !== was.stage || value.project !== was.project || value.when !== was.when;
    if (save && changed) saveUiPrefs({ tasks: { filters: { stage: value.stage, project: value.project, when: value.when } } });
  };
  const setTableOrder = (next: TableOrder) => {
    if (taskList.order.value === next) return;
    taskList.order.value = next;
    saveUiPrefs({ tasks: { order: next } });
  };

  /** The view is this person's, kept in ui.json: a reload opens where they left it. */
  const chooseMode = (next: TasksMode) => {
    setMode(next);
    saveUiPrefs({ tasks: { view: next } });
  };

  const load = async () => {
    try {
      setView(await api.tasks());
      setState('ready');
    } catch (e) {
      setState(e instanceof ApiError && e.status === 503 ? 'unavailable' : 'failed');
    }
  };
  useEffect(() => { void load(); }, [live]);
  useEffect(() => { if (!touch()) box.current?.focus(); }, []);
  // The server searches the done and discarded tasks the list did not load, once typing pauses; a
  // new text or filter aborts the previous request and a late answer never replaces the latest.
  // The project sent is the one the table applies, never a saved one its select does not offer.
  const searchQuery = tableFilters.query.trim();
  const searchProject = projectFilterShown(tableFilters, view ? [...view.open, ...view.done, ...(view.discarded ?? [])] : []);
  useEffect(() => {
    const seq = ++oldSearchSeq.current;
    setOldMatches(null);
    if (!searchQuery) return;
    const ac = new AbortController();
    const timer = setTimeout(() => {
      if (ac.signal.aborted) return;
      void api.searchOldTasks(searchQuery, {
        ...(tableFilters.stage !== 'all' ? { stage: tableFilters.stage } : {}),
        ...(searchProject !== 'all' ? { project: searchProject } : {}),
        ...(tableFilters.when !== 'all' ? { when: tableFilters.when } : {}),
      }, ac.signal).then(
        (r) => { if (oldSearchSeq.current === seq && !ac.signal.aborted) setOldMatches({ query: searchQuery, ...r }); },
        () => {},
      );
    }, OLD_SEARCH_WAIT_MS);
    return () => {
      clearTimeout(timer);
      ac.abort();
      if (oldSearchSeq.current === seq) oldSearchSeq.current += 1;
    };
  }, [searchQuery, tableFilters.stage, searchProject, tableFilters.when]);
  // The address names the open task (`#/tasks/<id>`): a reload, a link and «atrás» open it, and one
  // that is gone leaves the list. The view keeps the panel that is open.
  useEffect(() => {
    if (!view) return;
    if (!wanted) {
      setSelected(null);
      return;
    }
    const found = [...view.open, ...view.done, ...(view.discarded ?? [])].find((x) => x.id === wanted);
    if (found) {
      setSelected(found);
      return;
    }
    let live = true;
    void api.task(wanted).then(
      (r) => { if (live) setSelected(r.task); },
      () => { if (live) closeTask(); },
    );
    return () => { live = false; };
  }, [wanted, view]);
  // The list's own scroll is saved before the address changes, not on every scroll: a scroll that
  // arrives while the task page is replacing it would be the page's, not the list's. Capture runs
  // before the router's own hashchange listener, so the list is still there.
  useEffect(() => {
    const save = () => { rememberTaskListScroll(); };
    window.addEventListener('hashchange', save, true);
    return () => window.removeEventListener('hashchange', save, true);
  }, []);
  useLayoutEffect(() => {
    if (wanted || state !== 'ready' || !view) return;
    const panel = document.querySelector<HTMLElement>('main .screen');
    if (panel && panel.scrollTop !== taskList.scrollTop) panel.scrollTop = taskList.scrollTop;
  }, [wanted, state, view, mode]);
  // Back from the task: the focus returns to its row's title, or to Tareas' h1 when a filter hides
  // it. Opening the page took the focus to its h1; the list was never a step of its own.
  useEffect(() => {
    if (wanted) { lastTask.current = wanted; return; }
    const id = lastTask.current;
    if (!id) return;
    lastTask.current = null;
    requestAnimationFrame(() => {
      const row = board.current?.querySelector<HTMLElement>(`[data-task="${id}"] [data-focus="title"]`);
      if (row) { row.focus({ preventScroll: true }); return; }
      const title = document.querySelector<HTMLElement>('.bt-tasks-page .ds-page-title');
      if (!title) return;
      if (!title.hasAttribute('tabindex')) title.setAttribute('tabindex', '-1');
      title.focus({ preventScroll: true });
    });
  }, [wanted, state, view, mode]);
  // After a move, a mark or «Quitar», the focus goes on from where it was, never to the page's start.
  useEffect(() => {
    const to = focusTo.current;
    if (!to) return;
    focusTo.current = null;
    // On a touch screen the box is never focused on its own: the keyboard would cover the list.
    const toBox = () => { if (!touch()) box.current?.focus(); };
    if (to === 'box') { toBox(); return; }
    if (to === 'done-toggle') { board.current?.querySelector<HTMLElement>('.tk-done-fold-toggle')?.focus(); return; }
    if (to === 'discarded-toggle') { board.current?.querySelector<HTMLElement>('.tk-discarded-toggle')?.focus(); return; }
    if (to === 'table-first') {
      const first = board.current?.querySelector<HTMLElement>('.tk-table-row .tk-open');
      if (first) { first.focus(); return; }
      const done = board.current?.querySelector<HTMLElement>('.tk-done-fold-toggle');
      if (done) { done.focus(); return; }
      const fold = board.current?.querySelector<HTMLElement>('.tk-discarded-toggle');
      if (fold) fold.focus(); else toBox();
      return;
    }
    // Task ids are the store's (letters, digits, `-` and `_`), safe inside the selector.
    const el = board.current?.querySelector<HTMLElement>(`[data-task="${to.id}"] [data-focus="${to.what}"]`);
    if (el) { el.focus(); return; }
    // The row left the list (Quitar, Descartar, a filter): the first row's title keeps the keyboard
    // in it; with no rows, the fold that now holds it; with neither, the box.
    const first = board.current?.querySelector<HTMLElement>('.tk-table-row .tk-open, .tk-col [data-task] .tk-open');
    if (first) { first.focus(); return; }
    const done = board.current?.querySelector<HTMLElement>('.tk-done-fold-toggle');
    if (done) { done.focus(); return; }
    const fold = board.current?.querySelector<HTMLElement>('.tk-discarded-toggle');
    if (fold) fold.focus(); else toBox();
  });
  /** What went wrong, in plain words; with the task's text when it was not saved, so it is never lost unseen. */
  const failed = (e: unknown, text?: string): string => {
    const code = errorCodeOf(e);
    const detail = e instanceof ApiError ? (e.body as { detail?: string } | null)?.detail : undefined;
    if (code === 'forbidden' && detail === 'project-not-allowed') return tr('tasks.projectNotAllowed');
    if (code === 'forbidden' && detail === 'project-system') return tr('tasks.projectSystem');
    if (code === 'restore-expired') return tr('tasks.restoreExpired');
    if (code === 'too-many') return tr('tasks.tooMany', { n: TASKS_OPEN_MAX });
    if (code === 'too-long') return tr('tasks.tooLong', { n: TASK_TEXT_MAX });
    if (code === 'store-unavailable') return tr('tasks.unavailable');
    return text ? tr('tasks.failedText', { text }) : tr('tasks.failed');
  };
  /** A text that could not be saved goes back to the box if it is empty; the note names it either way. */
  const keep = (text: string, e: unknown) => {
    setDraft((d) => d || text);
    setNote(failed(e, text));
  };

  /** The card next to this one in its column, for the focus once it leaves. */
  const neighbour = (task: TaskView): TaskView | null => {
    if (!view) return null;
    const source = task.stage === 'done' ? view.done : task.stage === 'discarded' ? view.discarded : view.open;
    return neighbourInStage(source, task, filter);
  };

  /** The row next to this one in the table, with the filter and the unfolded subtasks as they are. */
  const tableNeighbour = (task: TaskView): string | null => {
    const shown = [...(board.current?.querySelectorAll<HTMLElement>('.tk-table tbody:not([hidden]) > tr.tk-table-row') ?? [])];
    const i = shown.findIndex((row) => row.dataset.task === task.id);
    return i < 0 ? null : shown[i + 1]?.dataset.task ?? shown[i - 1]?.dataset.task ?? null;
  };

  /** The same row, in the open table only: the done fold that now holds the task is not its neighbour. */
  const openTableNeighbour = (task: TaskView): string | null => {
    const table = board.current?.querySelector<HTMLElement>('.tk-table');
    const shown = table ? [...table.querySelectorAll<HTMLElement>('tbody:not([hidden]) > tr.tk-table-row')] : [];
    const i = shown.findIndex((row) => row.dataset.task === task.id);
    return i < 0 ? null : shown[i + 1]?.dataset.task ?? shown[i - 1]?.dataset.task ?? null;
  };

  /** The project the next task falls in: the one filtered in Tareas, `?project=`, or none. */
  const knownProjects = projects.value.filter((p) => p.exists && !p.hidden);
  const routeProject = knownProjects.find((p) => p.id === routeQuery.value.get('project'))?.path ?? null;
  const filteredProject = tableFilters.project !== 'all' && tableFilters.project !== TABLE_NO_PROJECT
    ? tableFilters.project : null;
  const defaultProject = routeProject
    ?? (filteredProject && knownProjects.some((p) => p.path === filteredProject) ? filteredProject : '');
  const selectedProject = createProject === null
    ? defaultProject
    : createProject === '' || knownProjects.some((p) => p.path === createProject) ? createProject : defaultProject;

  const submit = async (e: Event) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    // Empty at once: the next one can be written while this one is saved.
    setDraft('');
    try {
      const task = await api.addTask(text, selectedProject ? { project: selectedProject } : undefined);
      setNote(null);
      // It falls in Sin ordenar; a filter that would hide it opens so it is seen, but that opening
      // is this visit's: the saved filters stay as the person left them.
      if (mode === 'table') setTableFilters(defaultTableFilters(), false);
      else if (filter !== 'all' && filter !== 'unsorted') setFilter('all');
      setView((v) => (v ? placed(v, task) : v));
    } catch (err) {
      keep(text, err);
    }
    box.current?.focus();
  };

  const schedule = async (task: TaskView, group: TaskGroup) => {
    if (task.group === group) return;
    try {
      const next = await api.changeTask(task.id, { group });
      setNote(null);
      // The filter follows the task, so scheduling while filtered does not make it vanish.
      if (mode === 'table') {
        setTableFilters((f) => (f.when === 'all' || f.when === group ? f : { ...f, when: group }));
      } else if (filter !== 'all' && filter !== group) {
        setFilter(group);
      }
      focusTo.current = { id: task.id, what: 'title' };
      setView((v) => (v ? placed(v, next) : v));
    } catch (err) {
      setNote(failed(err));
    }
  };

  /** A move between columns uses the transition the panel already offers, never a stage of its own. */
  const move = async (task: TaskView, to: StageMove) => {
    try {
      const next = to.via === 'deliver'
        ? await api.deliverTask(task.id)
        : to.via === 'accept'
          ? await api.acceptTask(task.id)
          : to.via === 'reopen'
            ? await api.reopenTask(task.id)
            : to.via === 'undo'
              ? await api.changeTask(task.id, { done: false })
              : await api.changeTask(task.id, { done: true });
      setNote(null);
      // Marking done or accepting takes the row to the Hechas fold: the focus goes on to its
      // neighbour in the table, as Descartar does, or to the fold when no open row is left.
      if (mode === 'table' && next.stage === 'done' && task.stage !== 'done') {
        const row = openTableNeighbour(task);
        focusTo.current = row ? { id: row, what: 'title' } : 'done-toggle';
      } else {
        focusTo.current = { id: task.id, what: 'title' };
      }
      setView((v) => (v ? placed(v, next) : v));
    } catch (err) {
      setNote(failed(err));
    }
  };

  /** «Parar la sesión»: the turn's own stop, never a stage written by the table. */
  const stopSession = async (task: TaskView) => {
    const sessionId = task.session?.id;
    if (!sessionId) return;
    try {
      await api.interrupt(sessionId);
      setNote(null);
      showToast(tr('session.stopped'));
    } catch (err) {
      setNote(failed(err));
    }
  };

  /** «Borrar» with its «Deshacer», the same from a row, a card and the task's page. */
  const removeWithUndo = (task: TaskView, gone: () => void) => removeTaskWithUndo(task, tr, {
    gone,
    // Deshacer brings back the exact row «Borrar» removed, with its project as it was.
    back: (back) => setView((v) => (v ? placed(v, back) : v)),
    lost: keep,
  });

  const remove = async (task: TaskView) => {
    const n = neighbour(task);
    // The table keeps the focus in it: the next row, or the first one when this one was the last.
    const nextRow = mode === 'table' ? tableNeighbour(task) : null;
    const keepFocus = mode === 'table' ? { id: nextRow ?? task.id, what: 'title' } : n ? { id: n.id, what: 'title' } : 'box';
    try {
      await removeWithUndo(task, () => {
        focusTo.current = keepFocus;
        setView((v) => (v ? without(v, task.id) : v));
      });
    } catch (err) {
      setNote(failed(err));
    }
  };

  const discard = async (task: TaskView) => {
    const n = neighbour(task);
    const nextRow = mode === 'table' ? tableNeighbour(task) : null;
    try {
      const next = await api.discardTask(task.id);
      setNote(null);
      focusTo.current = mode === 'table'
        ? (nextRow ? { id: nextRow, what: 'title' } : 'discarded-toggle')
        : n ? { id: n.id, what: 'title' } : 'discarded-toggle';
      setView((v) => (v ? discarded(v, next) : v));
      setSelected(null);
    } catch (err) {
      setNote(failed(err));
    }
  };

  /** Another task of the panel is opened by its address, like any other. */
  const open = view?.open ?? [];
  const count = open.length;
  const unavailable = state === 'unavailable';

  // The task's own page (`#/tasks/<id>`): the list is unmounted, and everything it kept is in `tasks.ts`.
  if (wanted && selected && selected.id === wanted) {
    return (
      <TaskPage
        task={selected}
        onClose={() => closeTask()}
        onOpenTask={(id) => openTask(id, { replace: true })}
        onChanged={(next) => {
          // A «Cuándo» changed in the page moves the filter that would hide it, as Programar does.
          if (selected.id === next.id && selected.group !== next.group) {
            if (mode === 'table') {
              setTableFilters((f) => (f.when === 'all' || f.when === next.group ? f : { ...f, when: next.group }));
            } else if (filter !== 'all' && filter !== next.group) {
              setFilter(next.group);
            }
          }
          setSelected(next);
          setView((v) => (v ? (next.stage === 'discarded' ? discarded(v, next) : placed(v, next)) : v));
          // A feature's progress and a slice's own row are read again: the loop writes both.
          void load();
        }}
        onRemove={() => removeWithUndo(selected, () => { setView((v) => (v ? without(v, selected.id) : v)); setSelected(null); void load(); })}
      />
    );
  }
  if (wanted) return <></>;

  // Tabla/Tablero, at the end of the line under the box (the table's or the board's).
  const viewSwitch = (
    <SegmentedControl<TasksMode>
      label={tr('tasks.viewLabel')}
      value={mode}
      size="sm"
      options={[
        { value: 'table', label: tr('tasks.viewTable') },
        { value: 'board', label: tr('tasks.viewBoard') },
      ]}
      onChange={chooseMode}
    />
  );
  return (
    <Page
      class="bt-tasks-page"
      title={tr('tasks.title')}
      subtitle={state === 'ready' ? (count === 1 ? tr('tasks.openOne') : tr('tasks.openN', { n: count })) : undefined}
    >

      <form class="tk-new" onSubmit={(e) => void submit(e)}>
        <div class="tk-new-line">
        <Field label={tr('tasks.boxLabel')} hideLabel hint={tr('tasks.boxHint')} class="tk-new-box">
          <Input
            ref={box}
            placeholder={tr('tasks.boxPlaceholder')}
            value={draft}
            maxLength={TASK_TEXT_MAX}
            autoComplete="off"
            enterKeyHint="done"
            disabled={unavailable}
            onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
          />
        </Field>
        <Field label={tr('tasks.createProject')} hideLabel class="tk-new-project">
          <Select
            value={selectedProject}
            disabled={unavailable}
            onChange={(e) => setCreateProject((e.target as HTMLSelectElement).value)}
          >
            <option value="">{tr('tasks.projectNone')}</option>
            {knownProjects.filter((p) => !p.app).map((p) => <option key={p.id} value={p.path}>{p.name}</option>)}
          </Select>
        </Field>
        </div>
        {note ? <BannerBar tone="red" role="alert">{note}</BannerBar> : null}
      </form>

      {unavailable ? <BannerBar tone="red" role="alert">{tr('tasks.unavailable')}</BannerBar> : null}
      {state === 'failed' ? (
        <BannerBar tone="red" role="alert" action={<Button variant="link" type="button" onClick={() => void load()}>{tr('tasks.retry')}</Button>}>
          {tr('tasks.loadFailed')}
        </BannerBar>
      ) : null}

      {state === 'ready' && view ? (
        mode === 'table' ? (
          <TaskTable
            view={view}
            filters={tableFilters}
            order={tableOrder}
            expanded={expanded}
            showDiscarded={showDiscarded}
            showDone={showDone}
            oldMatches={oldMatches && oldMatches.query === searchQuery ? oldMatches : null}
            showOld={!!searchQuery && openOld === searchQuery}
            onToggleOld={() => setOpenOld(searchQuery && openOld !== searchQuery ? searchQuery : null)}
            root={board}
            viewSwitch={viewSwitch}
            onFilters={setTableFilters}
            onClearFilters={() => {
              setTableFilters(defaultTableFilters());
              focusTo.current = 'table-first';
            }}
            onOrder={setTableOrder}
            onToggleExpand={(id) => setExpanded((prev) => {
              const next = new Set(prev);
              if (next.has(id)) next.delete(id); else next.add(id);
              return next;
            })}
            onExpandAll={(ids, expand) => setExpanded((prev) => {
              const next = new Set(prev);
              for (const id of ids) {
                if (expand) next.add(id); else next.delete(id);
              }
              return next;
            })}
            onToggleDiscarded={() => setShowDiscarded((x) => !x)}
            onToggleDone={() => setShowDone((x) => !x)}
            onOpen={(task) => openTask(task.id, { fromList: true })}
            onMove={(task, to) => void move(task, to)}
            onGroup={(task, group) => void schedule(task, group)}
            onRemove={(task) => void remove(task)}
            onDiscard={(task) => void discard(task)}
            onStopSession={(task) => void stopSession(task)}
          />
        ) : (
          <TaskBoard
            view={view}
            filter={filter}
            showDiscarded={showDiscarded}
            expanded={expanded}
            root={board}
            viewSwitch={viewSwitch}
            onFilter={setFilter}
            onToggleDiscarded={() => setShowDiscarded((x) => !x)}
            onToggleExpand={(task) => setExpanded((prev) => {
              const next = new Set(prev);
              if (next.has(task.id)) next.delete(task.id); else next.add(task.id);
              return next;
            })}
            onOpen={(task) => openTask(task.id, { fromList: true })}
            onGroup={(task, group) => void schedule(task, group)}
            onMove={(task, to) => void move(task, to)}
            onRemove={(task) => void remove(task)}
            onDiscard={(task) => void discard(task)}
            onStopSession={(task) => void stopSession(task)}
          />
        )
      ) : null}
    </Page>
  );
}
