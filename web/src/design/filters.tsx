import { useCallback, useState } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import { DesignIcon } from './Icon.tsx';
import { Button, IconButton } from './buttons.tsx';
import { PopoverMenu } from './menus.tsx';

export interface FilterPopoverProps {
  /** The button's text and the popover's name («Filtros»). */
  label: string;
  /** Filters on now: «Filtros (n)», nothing when none. */
  count: number;
  /** «Quitar filtros», offered while any filter is on. */
  clearLabel: string;
  onClear: () => void;
  /** The close button's name (the sheet on a phone has no outside to click). */
  closeLabel: string;
  align?: 'left' | 'right';
  class?: string;
  children?: ComponentChildren;
}

/**
 * «Filtros (n) ▾»: a button that opens the filters of a list in a popover, and in a sheet from the
 * bottom below 900 px. Esc, a click outside or its close button shut it; the focus stays inside
 * while open and goes back to the button.
 */
export function FilterPopover({ label, count, clearLabel, onClear, closeLabel, align = 'right', class: cls, children }: FilterPopoverProps): VNode {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      {open ? <div class="ds-filter-backdrop" aria-hidden="true" onClick={close} /> : null}
      <PopoverMenu
        open={open}
        onClose={close}
        label={label}
        role="dialog"
        align={align}
        sheet
        class={['ds-filter-pop', cls ?? ''].filter(Boolean).join(' ')}
        trigger={
          <Button
            size="sm"
            class="ds-filter-trigger"
            iconRight="chevron-down"
            active={count > 0}
            ariaExpanded={open}
            ariaHaspopup="dialog"
            onClick={() => setOpen((v) => !v)}
          >
            {count > 0 ? `${label} (${count})` : label}
          </Button>
        }
      >
        <div class="ds-filter-pop-head">
          <span class="ds-filter-pop-title">{label}</span>
          <IconButton icon="close" label={closeLabel} onClick={close} />
        </div>
        <div class="ds-filter-pop-body">{children}</div>
        {count > 0 ? (
          <div class="ds-filter-pop-foot">
            <Button variant="ghost" size="sm" onClick={onClear}>{clearLabel}</Button>
          </div>
        ) : null}
      </PopoverMenu>
    </>
  );
}

export interface FilterChipProps {
  label: string;
  /** The × button's name («Quitar el filtro Documentos»). */
  removeLabel: string;
  onRemove: () => void;
}

/** A filter that is on, under the list's line of filters, with a × that takes it away. */
export function FilterChip({ label, removeLabel, onRemove }: FilterChipProps): VNode {
  return (
    <span class="ds-chip">
      <span class="ds-chip-label" title={label}>{label}</span>
      <button type="button" class="ds-chip-remove" aria-label={removeLabel} data-tip={removeLabel} onClick={onRemove}>
        <DesignIcon name="close" size={12} />
      </button>
    </span>
  );
}
