import { useEffect, useState } from 'preact/hooks';
import { matchesName, nameRank } from '../../src/shared/text-match.ts';
import type { DeliverableRow } from '../../src/shared/api.ts';
import type { TaskView } from '../../src/shared/tasks.ts';
import { api } from './api.ts';
import { deliverablesQuery, rowName, withName } from './deliverables.ts';
import { isOn } from './modules.ts';
import { loadRecipes, recipesView } from './recipes.ts';
import { routinesView } from './routines.ts';
import { projects, projectName } from './sessions.ts';
import { go, t } from './store.ts';
import { openTask, tasksModel } from './tasks.ts';

/**
 * What ⌘K and Buscar find by its name: tasks, routines and flows, recipes and deliverables, each only
 * with its module on. The first three are lists the page already has; the deliverables are asked of the
 * server, which knows which projects this person sees.
 */
export const NAMED_KINDS = ['tasks', 'routines', 'recipes', 'deliverables'] as const;
export type NamedKind = (typeof NAMED_KINDS)[number];

export interface Named {
  kind: NamedKind;
  key: string;
  name: string;
  /** Its project's folder, for the filters; null: of none. */
  project: string | null;
  /** When it last moved, for the time filter; null: it has no time of its own. */
  at: number | null;
  /** Its project and, a task, its state. */
  note: string;
  open: () => void;
}

const DELIVERABLES_WAIT_MS = 200;
const noteOf = (...parts: (string | null | undefined)[]): string => parts.filter(Boolean).join(' · ');
const place = (path: string | null | undefined): string | null => (path ? projectName(path) : null);
/** Those named so, the ones that start with it first; otherwise in the order they came. */
const named = <T>(list: readonly T[], q: string, nameOf: (x: T) => string): T[] =>
  list.filter((x) => matchesName(nameOf(x), q)).sort((a, b) => nameRank(nameOf(a), q) - nameRank(nameOf(b), q));

const taskNamed = (task: TaskView): Named => ({
  kind: 'tasks', key: `t-${task.id}`, name: task.text, project: task.project, at: task.doneAt ?? task.placedAt,
  note: noteOf(place(task.project), t.value(`tasks.stage.${task.stage}`)), open: () => openTask(task.id),
});

const deliverableNamed = (row: DeliverableRow): Named => ({
  kind: 'deliverables', key: `e-${row.id}`, name: rowName(row), project: row.projectPath, at: row.at,
  note: noteOf(place(row.projectPath), row.routineName ?? row.sessionName), open: () => go('deliverables', undefined, undefined, { doc: row.id }),
});

/** What the page already knows with that name: tasks (open, then done), routines and flows, recipes. */
export function namedHere(q: string): Named[] {
  const out: Named[] = [];
  if (isOn('tasks')) for (const list of [tasksModel.value?.open, tasksModel.value?.done]) out.push(...named(list ?? [], q, (x) => x.text).map(taskNamed));
  if (isOn('routines')) {
    out.push(...named(routinesView.value.routines, q, (r) => r.name).map((r): Named => ({
      kind: 'routines', key: `r-${r.id}`, name: r.name, project: r.projectPath, at: r.runs[0]?.at ?? r.createdAt,
      note: noteOf(place(r.projectPath)), open: () => go(r.kind === 'flow' ? 'flows' : 'routines', `r-${r.id}`),
    })));
  }
  if (isOn('recipes')) {
    // One of the kit that has a copy is the copy's row, as launching it is.
    const list = (recipesView.value?.recipes ?? []).filter((r) => r.replaced !== 'copy');
    out.push(...named(list, q, (r) => `${r.title} ${r.name}`).map((r): Named => {
      const project = r.layerKind === 'project' ? r.project?.path ?? null : null;
      const id = project && projects.value.find((p) => p.path === project)?.id;
      return { kind: 'recipes', key: `c-${r.layer}-${r.name}`, name: r.title, project, at: null, note: noteOf(place(project)), open: () => go('recipes', r.name, undefined, id ? { project: id } : undefined) };
    }));
  }
  return out;
}

/**
 * Everything named so, the deliverables a moment after typing stops. `project`: only of that one;
 * `limit`: how many deliverables are asked for; `old`: also the done tasks the page did not load.
 */
export function useNamed(q: string, { on = true, limit, project = '', old = false }: { on?: boolean; limit: number; project?: string; old?: boolean }): Named[] {
  const text = q.trim();
  const recipes = on && isOn('recipes');
  const files = on && isOn('deliverables') && text.length >= 2;
  const oldTasks = on && old && isOn('tasks') && text.length >= 2 && (tasksModel.value?.doneCount ?? 0) > (tasksModel.value?.done.length ?? 0);
  // With the search they answer: shown only while the box still says it.
  const asking = `${project}\n${text}`;
  const [rows, setRows] = useState<{ of: string; list: Named[] }>({ of: '', list: [] });
  const [tasks, setTasks] = useState<{ of: string; list: Named[] }>({ of: '', list: [] });
  useEffect(() => { if (recipes) void loadRecipes().catch(() => {}); }, [recipes]);
  useEffect(() => {
    if (!files && !oldTasks) return;
    const ac = new AbortController();
    const keep = (set: typeof setRows) => (list: Named[]) => { if (!ac.signal.aborted) set({ of: asking, list }); };
    const timer = setTimeout(() => {
      if (files) void api.deliverables(withName(deliverablesQuery('all', project || null, 'all', limit, true, false, true), text), ac.signal)
        .then((v) => [...v.delivered, ...v.suggested.slice(0, limit)].map(deliverableNamed), () => []).then(keep(setRows));
      if (oldTasks) void api.searchOldTasks(text, { stage: 'done', ...(project ? { project } : {}) }, ac.signal)
        .then((v) => v.items.filter((x) => matchesName(x.text, text)).map(taskNamed), () => []).then(keep(setTasks));
    }, DELIVERABLES_WAIT_MS);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [asking, files, oldTasks, limit]);
  if (!on || !text) return [];
  const here = namedHere(text).filter((x) => !project || x.project === project);
  const lastTask = here.filter((x) => x.kind === 'tasks').length;
  const more = oldTasks && tasks.of === asking ? tasks.list.filter((x) => !here.some((y) => y.key === x.key)) : [];
  return [...here.slice(0, lastTask), ...more, ...here.slice(lastTask), ...(files && rows.of === asking ? rows.list : [])];
}
