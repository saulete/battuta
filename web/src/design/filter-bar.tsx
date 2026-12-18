import type { VNode } from 'preact';
import { BannerBar } from './bars.tsx';
import { Field, Input, Select } from './fields.tsx';

export interface FilterBarItem {
  id: string;
  label: string;
  value: string;
  /** A drop-down's choices; a day (`type: 'date'`) has none. */
  options?: readonly { value: string; label: string }[];
  /** A day of the calendar (`YYYY-MM-DD`) instead of a drop-down: the two ends of a period of the person's own. */
  type?: 'date';
  min?: string;
  max?: string;
  onChange: (value: string) => void;
}

export interface FilterBarProps {
  /** Its name for a screen reader («Filtros del panel»). */
  label: string;
  filters: readonly FilterBarItem[];
  /** What the filters chosen cannot show together, said under them («Desde» after «Hasta»). */
  notice?: string;
  /** For a test to find it or a screen to place it; never to change its size or colour. */
  class?: string;
}

/**
 * The filters of a panel in one row above what they filter, each a named drop-down or a day; two per
 * row on a phone. A choice that makes no sense with another is said under them, never silently undone.
 */
export function FilterBar({ label, filters, notice, class: cls }: FilterBarProps): VNode {
  return (
    <div class={['ds-filter-bar', cls ?? ''].filter(Boolean).join(' ')} role="group" aria-label={label}>
      <div class="ds-filter-bar-row">
        {filters.map((f) => (
          <Field key={f.id} label={f.label} class="ds-filter-bar-field">
            {f.type === 'date'
              ? <Input type="date" value={f.value} min={f.min} max={f.max} onChange={(e) => f.onChange((e.currentTarget as HTMLInputElement).value)} />
              : (
                <Select value={f.value} onChange={(e) => f.onChange((e.currentTarget as HTMLSelectElement).value)}>
                  {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              )}
          </Field>
        ))}
      </div>
      {notice ? <BannerBar tone="amber" icon="alert" role="alert">{notice}</BannerBar> : null}
    </div>
  );
}
