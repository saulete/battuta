import { createContext, type ComponentChildren, type VNode } from 'preact';
import { useContext } from 'preact/hooks';
import { ColumnHead, EmptyPane, FilterChip, FilterPopover, type ColumnHeadProps } from '../design/primitives.tsx';
import { projects } from '../sessions.ts';
import { t } from '../store.ts';
import type { AutomateTab } from './AutomateScreen.tsx';

/**
 * What every Automatizar tab puts at the top of its list column: «Automatizar» and the tabs Rutinas /
 * Recetas / Skills (AutomateScreen gives it). Each tab adds its own Filtros and «···» beside the title,
 * and its search and create button under the tabs. Outside AutomateScreen there is none and a tab's
 * column has only its own tools.
 */
export type AutomateHead = Pick<ColumnHeadProps, 'title' | 'views'>;

export const AutomateHeadContext = createContext<AutomateHead | null>(null);

/** The tab's column head: Automatizar's title and tabs, with the tab's own actions, tools, chips and notices. */
export function useAutomateHead(own: Omit<ColumnHeadProps, 'title' | 'views'> = {}): ColumnHeadProps {
  const base = useContext(AutomateHeadContext);
  return { ...(base ?? {}), ...own };
}

/** Nothing chosen in a tab's list: what to choose and what it is. Creating is in the column, above. */
export function AutomateEmpty({ tab }: { tab: AutomateTab }): VNode {
  const tr = t.value;
  return <EmptyPane icon="automate" title={tr(`automate.empty.${tab}`)} body={tr(`automate.emptyBody.${tab}`)} />;
}

export interface ProjectFilterProps {
  /** The projects (their folders) the tab's own pieces belong to. */
  paths: string[];
  /** The project's id in the address (`?project=`), resolved or not. */
  wanted: string | null;
  /** Its name, to offer it (and say it in its chip) when it has nothing of its own. */
  wantedName: string;
  /** A name for its radios, unique in the page. */
  name: string;
  onPick: (id: string) => void;
}

/**
 * Recetas' and Skills' filter by project, the same as Rutinas': «Todos los proyectos» and each project
 * with pieces of its own (only those whose id is known), by name; the chosen one is offered to unchoose
 * it even with nothing. Null with nothing to choose. `chip`: the filter on, under the tools row.
 */
export function projectFilter({ paths, wanted, wantedName, name, onPick }: ProjectFilterProps): { filter: VNode | null; chip: VNode | null } {
  const tr = t.value;
  const known = [...new Set(paths)]
    .flatMap((path) => { const p = projects.value.find((x) => x.path === path); return p ? [{ id: p.id, name: p.name }] : []; })
    .sort((a, b) => a.name.localeCompare(b.name));
  const choices = wanted && !known.some((p) => p.id === wanted) ? [{ id: wanted, name: wantedName }, ...known] : known;
  const chip = wanted ? <FilterChip label={wantedName} removeLabel={tr('automate.chipRemove', { name: wantedName })} onRemove={() => onPick('')} /> : null;
  if (!choices.length) return { filter: null, chip };
  const filter = (
    <FilterPopover
      label={tr('automate.filters')}
      count={wanted ? 1 : 0}
      clearLabel={tr('automate.filtersClear')}
      closeLabel={tr('automate.filtersClose')}
      onClear={() => onPick('')}
    >
      <fieldset class="ds-filter-group">
        <legend>{tr('routines.projectLabel')}</legend>
        <label class="ds-filter-option">
          <input type="radio" name={name} value="" checked={!wanted} onChange={() => onPick('')} />
          <span>{tr('routines.projectAll')}</span>
        </label>
        {choices.map((p) => (
          <label key={p.id} class="ds-filter-option">
            <input type="radio" name={name} value={p.id} checked={wanted === p.id} onChange={() => onPick(p.id)} />
            <span>{p.name}</span>
          </label>
        ))}
      </fieldset>
    </FilterPopover>
  );
  return { filter, chip };
}

/** The ⓘ's name of a group in Automatizar's lists («Qué es Tuyas»). */
export const groupInfoLabel = (name: string): string => t.value('automate.groupInfo', { name });

/** A tab with no list to choose from (none yet, the calendar, still loading): the same head, then a page that scrolls. */
export function AutomatePage({ head, class: cls, busy, children }: { head: ColumnHeadProps; class?: string; busy?: boolean; children?: ComponentChildren }): VNode {
  return (
    <div class="bt-automate-page">
      <ColumnHead {...head} />
      <div class={['bt-automate-scroll', cls ?? ''].filter(Boolean).join(' ')} aria-busy={busy}>
        {children}
      </div>
    </div>
  );
}
