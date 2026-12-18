import type { ComponentChildren, VNode } from 'preact';
import type { Key } from '../../../src/shared/i18n/t.ts';
import type { DeliverableRow, RoutineView, RunView } from '../../../src/shared/api.ts';
import { CanvasBar, DetailHeader, PageTabs } from '../design/primitives.tsx';
import { go, route, routeId, routeQuery, t } from '../store.ts';
import './automate-canvas.css';

/**
 * The canvas of a piece of Automatizar (4B): its bar (`CanvasBar`, two rows) with the title, its
 * actions and the tabs that apply, and the body under it. The same piece for a routine, a recipe and
 * a skill, local or not; the screen decides what goes in each tab.
 */
export type CanvasTab = 'what' | 'vista' | 'runs' | 'edit' | 'settings';

export interface CanvasItem {
  kind: 'routine' | 'recipe' | 'skill' | 'agent';
  title: string;
  /** Small facts beside the title: its kind, its project, «Solo lectura». */
  meta?: ComponentChildren;
  readOnly: boolean;
  /** Only what applies: a tab that is not here is not drawn (never disabled). */
  tabs: readonly CanvasTab[];
  /** How many runs, for the tab's count; absent or zero, no count. */
  runs?: number;
}

export const CANVAS_TAB_LABEL: Record<CanvasTab, Key> = {
  what: 'flows.what.tab',
  vista: 'automate.canvas.vista',
  runs: 'automate.canvas.runs',
  edit: 'automate.canvas.edit',
  settings: 'automate.canvas.settings',
};

export function AutomateCanvas({ item, tab, onTab, actions, children }: {
  item: CanvasItem;
  tab: CanvasTab;
  onTab: (tab: CanvasTab) => void;
  /** The piece's actions at the right of its title: «Ejecutar ahora», «Lanzar», «···». */
  actions?: ComponentChildren;
  children?: ComponentChildren;
}): VNode {
  const tr = t.value;
  const tabs = item.tabs;
  const many = tabs.length > 1;
  return (
    <div class="ac-canvas">
      <CanvasBar
        rows="two"
        label={tr('automate.canvas.label', { name: item.title })}
        start={<DetailHeader title={item.title} meta={item.meta} />}
        end={actions}
        tabs={many ? (
          <PageTabs
            label={tr('automate.canvas.tabs')}
            value={tab}
            idPrefix="ac-tab"
            panelPrefix="ac-panel"
            options={tabs.map((value) => ({
              value,
              label: tr(CANVAS_TAB_LABEL[value]),
              ...(value === 'runs' && item.runs ? { count: item.runs } : {}),
            }))}
            onChange={(v) => onTab(v as CanvasTab)}
          />
        ) : null}
      />
      <div
        class="ac-body"
        id={many ? `ac-panel-${tab}` : undefined}
        role={many ? 'tabpanel' : undefined}
        aria-labelledby={many ? `ac-tab-${tab}` : undefined}
        tabIndex={0}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * The canvas tab the address asks for, when it is one of `tabs`: the tab lives in the address
 * (`#/routines/r-1?tab=runs`), so a reload, a link and «atrás» keep it. With no tab in the address,
 * or an unknown one, the piece opens on the first of its list: runs first for a routine (what one
 * comes to see), Vista for the pieces that still put it first. A routine's Ajustes replaced Vista
 * and Editar: the old `?tab=vista` and `?tab=edit` land there.
 */
export function canvasTabOf(tabs: readonly CanvasTab[]): CanvasTab {
  const asked = routeQuery.value.get('tab') as CanvasTab | null;
  if ((asked === 'vista' || asked === 'edit') && tabs.includes('settings') && !tabs.includes(asked)) return 'settings';
  return asked && tabs.includes(asked) ? asked : tabs[0] ?? 'vista';
}

/**
 * Writes what the canvas shows in the address, keeping the rest of its query (the project, a tab):
 * a tab change replaces the entry it is in; a document or a run opened from a list is pushed, so
 * «atrás» goes back to the list.
 */
export function canvasAddress(
  next: { tab?: CanvasTab; doc?: string | null; run?: string | null; file?: string | null },
  opts: { replace?: boolean } = {},
): void {
  const q: Record<string, string> = {};
  for (const [k, v] of routeQuery.value) if (!['tab', 'doc', 'run', 'file'].includes(k) && v) q[k] = v;
  if (next.tab) q.tab = next.tab;
  if (next.doc) q.doc = next.doc;
  if (next.run) q.run = next.run;
  if (next.file) q.file = next.file;
  go(route.value, routeId.value ?? undefined, undefined, q, opts);
}

/**
 * The deliverable row of a file a run left, or null when the file is not one of them (not a
 * deliverable, or Entregables is off): the showing of the same path inside the folder it ran in,
 * from the run until the next one, closest to this run. Rows come one per showing (not grouped by
 * path), so a file run yesterday is not taken for the one this run left.
 */
export function runFileRow(
  run: RunView,
  routine: RoutineView,
  rows: readonly DeliverableRow[],
  path: string,
): DeliverableRow | null {
  // The next run that ran: a skipped one is a row made while the one before still went, not the end
  // of this run's window (a document delivered after the skip belongs to this run).
  const next = routine.runs.filter((x) => x.at > run.at && x.status !== 'skipped').sort((a, b) => a.at - b.at)[0];
  const to = next?.at ?? Number.POSITIVE_INFINITY;
  const same = rows.filter((row) => row.rel === path
    && (!row.routineId || row.routineId === routine.id)
    && row.at >= run.at
    && row.at < to);
  if (!same.length) return null;
  return [...same].sort((a, b) => a.at - b.at)[0] ?? null;
}

/** The name a file shows with: its last segment, as the runs list does. */
export const fileBaseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
