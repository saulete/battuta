import type { ComponentChildren, RefObject, VNode } from 'preact';
import { useId } from 'preact/hooks';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { ActionMenu, Field, FilterPopover, IconButton, Input } from '../design/primitives.tsx';
import { t } from '../store.ts';
import type { WhenFilter } from './task-board.ts';
import { TASK_STAGE_ORDER } from './task-stages.ts';
import { TABLE_NO_PROJECT, TABLE_ORDERS, type TableFilters, type TableOrder } from './task-table.ts';

const WHENS = ['unsorted', 'today', 'next', 'someday'] as const;

export interface TaskTableToolsProps {
  filters: TableFilters;
  /** The project the table applies: a saved one the list does not offer shows as every project. */
  project: string;
  order: TableOrder;
  /** The projects some task names, by name, and whether a personal task is there. */
  choices: readonly { path: string; name: string }[];
  personal: boolean;
  searchBox: RefObject<HTMLInputElement | null>;
  onFilters: (filters: TableFilters) => void;
  onOrder: (order: TableOrder) => void;
  onClearSearch: (toTable: boolean) => void;
  /** «Expandir todas» or «Contraer todas», off with its reason when nothing visible has subtasks. */
  expand: { label: string; off: string | undefined; run: () => void };
  /** What the live regions say: the subtasks unfolded and how many rows a search leaves. */
  expandSaid: { text: string; n: number } | null;
  shown: number;
  /** Tabla/Tablero, at the end of the line. */
  viewSwitch?: ComponentChildren;
}

/** One group of the «Filtros» popover: its options as radios, the chosen one checked. */
function Group<T extends string>({ name, legend, value, options, onPick, kind }: {
  name: string; legend: string; value: T; options: readonly { value: T; label: string }[]; onPick: (v: T) => void; kind: string;
}): VNode {
  return (
    <fieldset class="ds-filter-group" data-filter={kind}>
      <legend>{legend}</legend>
      {options.map((o) => (
        <label key={o.value} class="ds-filter-option">
          <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onPick(o.value)} />
          <span>{o.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

/**
 * The table's one line (spec 6): Buscar · «Filtros» (project, state, when and the order, as in
 * Entregables and Automatizar) · «···» with «Expandir todas» · Tabla/Tablero. The chips of what is on
 * stay under it, in the table.
 */
export function TaskTableTools(p: TaskTableToolsProps): VNode {
  const tr = t.value;
  const name = useId();
  const { filters } = p;
  const on = (filters.stage !== 'all' ? 1 : 0) + (p.project !== 'all' ? 1 : 0) + (filters.when !== 'all' ? 1 : 0);
  const query = filters.query.trim();
  return (
    <div class="tk-table-tools" role="group" aria-label={tr('tasks.tableTools')}>
      <Field label={tr('tasks.searchLabel')} hideLabel class="tk-search-slot">
        <div class="tk-search-row">
          <Input
            ref={p.searchBox}
            type="search"
            value={filters.query}
            placeholder={tr('tasks.searchPlaceholder')}
            autoComplete="off"
            aria-keyshortcuts="/"
            onInput={(e) => p.onFilters({ ...filters, query: (e.target as HTMLInputElement).value })}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.preventDefault();
              e.stopPropagation();
              p.onClearSearch(true);
            }}
          />
          {filters.query ? (
            <IconButton icon="close" size="sm" class="tk-search-clear" label={tr('tasks.searchClear')} tip={tr('tasks.searchClearTip')} onClick={() => p.onClearSearch(false)} />
          ) : null}
        </div>
      </Field>
      <FilterPopover
        label={tr('tasks.filters')}
        count={on}
        // As «Quitar todos»: a saved project the list does not offer is not on, so it stays saved.
        clearLabel={tr('tasks.filtersClear')}
        closeLabel={tr('tasks.filtersClose')}
        onClear={() => p.onFilters({ ...filters, stage: 'all', project: p.project === 'all' ? filters.project : 'all', when: 'all' })}
      >
        <Group
          kind="project"
          name={`${name}-project`}
          legend={tr('tasks.filterProject')}
          value={p.project}
          onPick={(project) => p.onFilters({ ...filters, project })}
          options={[
            { value: 'all', label: tr('tasks.allProjects') },
            ...(p.personal ? [{ value: TABLE_NO_PROJECT, label: tr('tasks.projectNone') }] : []),
            ...p.choices.map((c) => ({ value: c.path, label: c.name })),
          ]}
        />
        <Group
          kind="stage"
          name={`${name}-stage`}
          legend={tr('tasks.filterStage')}
          value={filters.stage}
          onPick={(stage) => p.onFilters({ ...filters, stage })}
          options={[{ value: 'all' as const, label: tr('tasks.allStages') }, ...TASK_STAGE_ORDER.map((s) => ({ value: s, label: tr(`tasks.stage.${s}` as Key) }))]}
        />
        <Group<WhenFilter>
          kind="when"
          name={`${name}-when`}
          legend={tr('tasks.when')}
          value={filters.when}
          onPick={(when) => p.onFilters({ ...filters, when })}
          options={[{ value: 'all', label: tr('tasks.whenAll') }, ...WHENS.map((g) => ({ value: g, label: tr(`tasks.group.${g}` as Key) }))]}
        />
        <Group<TableOrder>
          kind="order"
          name={`${name}-order`}
          legend={tr('tasks.order')}
          value={p.order}
          onPick={p.onOrder}
          options={TABLE_ORDERS.map((o) => ({ value: o, label: tr(`tasks.orderBy.${o}` as Key) }))}
        />
      </FilterPopover>
      <ActionMenu
        label={tr('tasks.tableMore')}
        class="tk-table-more"
        items={[{ label: p.expand.label, disabled: !!p.expand.off, ...(p.expand.off ? { tip: p.expand.off } : {}), onClick: p.expand.run }]}
      />
      {p.viewSwitch}
      <p class="sr-only tk-expand-live" aria-live="polite">{p.expandSaid && <span key={p.expandSaid.n}>{p.expandSaid.text}</span>}</p>
      <p class={query ? 'ds-meta tk-search-count' : 'sr-only'} aria-live="polite">{tr('tasks.tableShown', { n: p.shown })}</p>
    </div>
  );
}
