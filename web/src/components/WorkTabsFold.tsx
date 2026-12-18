import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { DesignIcon } from '../design/Icon.tsx';
import { PopoverMenu, type WorkTabOption } from '../design/primitives.tsx';
import { MenuItems } from './Menu.tsx';

/**
 * The work tabs folded into one button, for a header with no room for them (a pane squeezed by a
 * canvas or a split window): the open panel's icon and a chevron, opening a menu with every panel
 * (the open one checked, a count beside one that has it, an off one saying why). By keyboard like
 * any menu: ↓ ↑ Inicio Fin, Intro opens, Esc closes and gives the focus back to the button.
 */
export function WorkTabsFold<T extends string = string>({
  label,
  tabs,
  active,
  onSelect,
  class: cls,
  closeOn = '',
}: {
  label: string;
  tabs: readonly WorkTabOption<T>[];
  active: T | null;
  onSelect: (tab: T) => void;
  class?: string;
  /** When it changes (the header's fit moved), an open menu closes in that same render. */
  closeOn?: string;
}): VNode {
  // Open for one `closeOn`: another one closes it at once, with no effect running late.
  const [openFor, setOpenFor] = useState<string | null>(null);
  const open = openFor === closeOn;
  const setOpen = (next: boolean | ((cur: boolean) => boolean)) => {
    const v = typeof next === 'function' ? next(open) : next;
    setOpenFor(v ? closeOn : null);
  };
  const current = tabs.find((t) => t.id === active);
  const name = current ? `${label}: ${current.label}` : label;
  const dot = tabs.some((t) => (t.badge ?? 0) > 0);
  return (
    <PopoverMenu
      open={open}
      onClose={() => setOpen(false)}
      label={label}
      align="right"
      class="ds-work-tabs-menu"
      trigger={
        <button
          type="button"
          class={['ds-work-tabs-fold', cls ?? ''].filter(Boolean).join(' ')}
          aria-label={name}
          data-tip={name}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <DesignIcon name={current?.icon ?? 'menu'} size={14} />
          {dot ? <span class="ds-work-tab-dot" aria-hidden="true" /> : null}
          <DesignIcon name="chevron-down" size={11} class="ds-pill-caret" />
        </button>
      }
    >
      <MenuItems
        items={tabs.map((t) => ({
          label: t.label,
          icon: t.icon,
          checked: t.id === active,
          ...(t.badge ? { state: String(t.badge) } : {}),
          ...(t.disabled ? { off: true, ...(t.disabledReason ? { tip: t.disabledReason } : {}) } : {}),
          run: () => onSelect(t.id),
        }))}
        close={() => setOpen(false)}
      />
    </PopoverMenu>
  );
}
