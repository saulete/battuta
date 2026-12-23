import type { VNode } from 'preact';
import { useState } from 'preact/hooks';
import { t } from '../store.ts';
import { Checkbox, Input } from '../design/primitives.tsx';
import { norm } from '../text-match.ts';
import { DELIVERABLES_PROJECTS_MAX } from '../../../src/shared/api.ts';

/** From this many projects to choose from (more than 8), the filter has a search box. */
const PROJECT_SEARCH_FROM = 9;

/** «Proyecto» in the filters: a box per project, with a search box when there are many. */
export function ProjectChoices({
  choices,
  chosen,
  onToggle,
}: {
  choices: readonly { id: string; name: string }[];
  chosen: readonly string[];
  onToggle: (id: string) => void;
}): VNode {
  const tr = t.value;
  const [search, setSearch] = useState('');
  const words = norm(search.trim());
  const shown = words ? choices.filter((p) => norm(p.name).includes(words)) : choices;
  // As many as the server takes: the rest cannot be ticked until one is unticked.
  const full = chosen.length >= DELIVERABLES_PROJECTS_MAX;
  return (
    <fieldset class="ds-filter-group">
      <legend>{tr('deliverables.projectLabel')}</legend>
      {choices.length >= PROJECT_SEARCH_FROM ? (
        <Input
          type="search"
          class="ds-filter-search"
          aria-label={tr('deliverables.projectSearch')}
          placeholder={tr('deliverables.projectSearch')}
          value={search}
          onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
        />
      ) : null}
      {full ? <p class="ds-meta">{tr('deliverables.projectCap', { n: DELIVERABLES_PROJECTS_MAX })}</p> : null}
      {shown.map((p) => {
        const on = chosen.includes(p.id);
        return (
          <label key={p.id} class="ds-filter-option">
            <Checkbox checked={on} disabled={full && !on} onChange={() => onToggle(p.id)} />
            <span title={p.name}>{p.name}</span>
          </label>
        );
      })}
      {!shown.length ? <p class="ds-meta">{tr('deliverables.projectNone')}</p> : null}
    </fieldset>
  );
}
