import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RefObject, VNode } from 'preact';
import { Button, FilterChip } from '../design/primitives.tsx';
import { t } from '../store.ts';

/** One filter that is on, ready for its FilterChip: what it says and how it leaves. */
export interface TaskFilterChip {
  key: string;
  label: string;
  removeLabel: string;
  onRemove: () => void;
}

/**
 * The filters that are on, above the table: one FilterChip each and «Quitar todos». They only
 * summarise the selectors and the search, which stay the form that changes the filters. Removing a
 * chip keeps the keyboard in the row (the next chip, else the «Filtros» button), and a live region
 * says what left.
 */
export function TaskFilterChips({ chips, groupLabel, clearLabel, onClearAll, root }: {
  chips: TaskFilterChip[];
  groupLabel: string;
  clearLabel: string;
  onClearAll: () => void;
  /** The table's wrap: with no chip left, its «Filtros» button takes the focus. */
  root: RefObject<HTMLDivElement | null>;
}): VNode {
  const row = useRef<HTMLDivElement>(null);
  const pending = useRef<number | null>(null);
  const [said, setSaid] = useState<{ text: string; n: number } | null>(null);
  const tr = t.value;
  /** A new node for each message, so a screen reader says it again even when the words repeat. */
  const say = (text: string) => setSaid((s) => ({ text, n: (s?.n ?? 0) + 1 }));

  const remove = (index: number) => {
    const chip = chips[index]!;
    say(tr('tasks.chipRemoved', { name: chip.label }));
    // After the render, that index holds the chip that was next; the last one leaves its previous
    // neighbour. With none left, the «Filtros» button takes the focus: it opens the form that
    // replaces the summary, next to it, while the table region is below and further away.
    pending.current = index < chips.length - 1 ? index : index - 1;
    chip.onRemove();
  };

  useLayoutEffect(() => {
    const index = pending.current;
    if (index === null) return;
    pending.current = null;
    const buttons = row.current?.querySelectorAll<HTMLElement>('.ds-chip-remove') ?? [];
    if (index >= 0 && buttons[index]) { buttons[index].focus(); return; }
    root.current?.querySelector<HTMLElement>('.tk-table-tools .ds-filter-trigger')?.focus();
  });

  return (
    <>
      {chips.length ? (
        <div ref={row} class="ds-col-chips tk-active-chips" role="group" aria-label={groupLabel}>
          {chips.map((chip, index) => (
            <FilterChip
              key={chip.key}
              label={chip.label}
              removeLabel={chip.removeLabel}
              onRemove={() => remove(index)}
            />
          ))}
          <Button
            variant="ghost"
            size="sm"
            type="button"
            class="tk-chips-clear"
            onClick={() => {
              say(tr('tasks.chipsRemovedAll'));
              // As when the last chip goes: the «Filtros» button takes the focus.
              pending.current = -1;
              onClearAll();
            }}
          >
            {clearLabel}
          </Button>
        </div>
      ) : null}
      <p class="sr-only tk-chips-live" aria-live="polite">{said && <span key={said.n}>{said.text}</span>}</p>
    </>
  );
}
