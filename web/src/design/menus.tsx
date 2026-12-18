import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Fragment, type ComponentChildren, type VNode } from 'preact';
import { DesignIcon, type IconName } from './Icon.tsx';
import { lower, useFloating } from './floating.ts';
import { useMenuKeys } from '../menu-keys.ts';
import { useModalFocus } from '../focus-trap.ts';
import { showToast } from '../toast.ts';
import { useEscDismiss } from './dismiss.ts';
import { TipText } from './tooltip.tsx';
import { AiIcon } from './buttons.tsx';

export interface PopoverMenuProps {
  open: boolean;
  onClose: () => void;
  label: string;
  trigger: ComponentChildren;
  /** Which edge of the trigger it lines up with. */
  align?: 'left' | 'right';
  /** Where it opens when there is room (else the other way): below, or above (a composer, the phone's bar). */
  side?: 'top' | 'bottom';
  /** On a phone, a sheet from the bottom (its CSS draws it) instead of hanging from the trigger. */
  sheet?: boolean;
  role?: 'menu' | 'dialog';
  class?: string;
  children?: ComponentChildren;
}

/**
 * Accessible anchored menu or dialog popover with Esc, outside click, and keyboard focus management.
 * It floats in the page's top layer, placed where there is room (floating.ts).
 */
export function PopoverMenu({
  open,
  onClose,
  label,
  trigger,
  align = 'left',
  side = 'bottom',
  sheet = false,
  role = 'menu',
  class: cls,
  children,
}: PopoverMenuProps): VNode {
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    // The panel sits in the top layer but stays inside the wrapper in the page: one check covers both.
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
    };
  }, [open, onClose]);

  useEscDismiss(open, panelRef, onClose);
  useMenuKeys(panelRef, open && role === 'menu', onClose);
  useModalFocus(panelRef, { active: open && role === 'dialog' });
  const triggerEl = useCallback(
    () => (wrapRef.current?.querySelector(':scope > button, :scope > [aria-haspopup]') as HTMLElement | null) ?? wrapRef.current,
    [],
  );
  useFloating(triggerEl, panelRef, open, { side, align: align === 'right' ? 'end' : 'start', sheet, onAway: onClose });
  // The trigger names the panel it opens while it is there (aria-controls of a missing id says
  // nothing). Set on the element itself: a trigger component (Button) need not pass the prop on.
  useLayoutEffect(() => {
    const el = triggerEl();
    if (!el || el === wrapRef.current) return;
    if (open && !el.hasAttribute('aria-controls')) {
      el.setAttribute('aria-controls', panelId);
      return () => {
        if (el.getAttribute('aria-controls') === panelId) el.removeAttribute('aria-controls');
      };
    }
  }, [open, panelId]);

  return (
    <div ref={wrapRef} class="ds-popover-wrap">
      {trigger}
      {open ? (
        <div
          ref={panelRef}
          id={panelId}
          role={role}
          aria-label={label}
          aria-modal={role === 'dialog' ? 'true' : undefined}
          // A menu option's tooltip opens beside the menu, never over the options under it.
          data-tip-side={role === 'menu' ? 'left' : undefined}
          class={['ds-popover', cls ?? ''].filter(Boolean).join(' ')}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** One run of a menu's entries: a group under its caption, or entries that stand alone. */
export interface MenuRun<T> {
  heading?: string;
  /** Each entry with its place in the whole menu. */
  items: { m: T; i: number }[];
}

/**
 * A menu's entries in runs: a caption or a line starts a new one. A run with a caption is drawn as a
 * group (`role="group"`) named by it, so a screen reader says the group when the focus enters it.
 */
export function menuRuns<T extends { heading?: string; sep?: boolean }>(items: readonly T[]): MenuRun<T>[] {
  const runs: MenuRun<T>[] = [];
  items.forEach((m, i) => {
    const last = runs[runs.length - 1];
    if (!last || m.heading || m.sep) runs.push({ heading: m.heading, items: [{ m, i }] });
    else last.items.push({ m, i });
  });
  return runs;
}

/**
 * A run of a menu: its line, and its entries in a group named by its caption. The caption is not read
 * on its own (it is the group's name), and the arrows skip it.
 */
export function MenuGroup({ heading, id, line, children }: { heading?: string; id: string; line: VNode | null; children: ComponentChildren }): VNode {
  return (
    <>
      {line}
      {heading ? (
        <div role="group" class="ds-menu-group" aria-labelledby={id}>
          <div id={id} class="ds-menu-heading" aria-hidden="true">{heading}</div>
          {children}
        </div>
      ) : children}
    </>
  );
}

export interface ActionMenuItem {
  label: string;
  onClick: () => void;
  ariaLabel?: string;
  icon?: IconName;
  /** A group's caption above it («Programar»), never an option: the arrows skip it. */
  heading?: string;
  danger?: boolean;
  /** Starts a new group: a thin line above it. */
  sep?: boolean;
  disabled?: boolean;
  /** It asks Battuta to do something: it waits, greyed, while Battuta does not answer (app.css `[data-offline]`). */
  server?: boolean;
  /** It asks the AI for something or opens the Asistente: the accent and the ✦ (the AI rule). */
  ai?: boolean;
  /** What needs saying (why it is off, what it costs): its tooltip, never a second line (the rule of menus). */
  tip?: string;
}

export interface ActionMenuProps {
  label: string;
  items: readonly ActionMenuItem[];
  class?: string;
}

/** The secondary actions of a screen, together behind «···»; the primary ones stay visible. */
export function ActionMenu({ label, items, class: cls }: ActionMenuProps): VNode {
  const ref = useRef<HTMLDetailsElement>(null);
  const summaryRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [open, setOpen] = useState(false);
  // Closed with the focus in the menu (Esc, a choice): back to its button before the menu hides.
  const close = useCallback(() => {
    const at = document.activeElement;
    if (menuRef.current && at && menuRef.current.contains(at)) summaryRef.current?.focus();
    // Out of the top layer first: the closed <details> hides it at once, with no frame left over.
    if (menuRef.current) lower(menuRef.current);
    if (ref.current) ref.current.open = false;
    setOpen(false);
  }, []);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    document.addEventListener('mousedown', closeOutside);
    return () => document.removeEventListener('mousedown', closeOutside);
  }, [open]);
  useEscDismiss(open, menuRef, close);
  useMenuKeys(menuRef, open, close);
  useFloating(summaryRef, menuRef, open, { side: 'bottom', align: 'end', onAway: close });
  return (
    <details ref={ref} class={['ds-action', cls ?? ''].filter(Boolean).join(' ')} onToggle={() => setOpen(!!ref.current?.open)}>
      <summary ref={summaryRef} class="ds-btn ds-btn--ghost ds-btn--sm ds-action-trigger" aria-label={label} aria-haspopup="menu" aria-controls={menuId}>
        <DesignIcon name="more" size={14} />
      </summary>
      {/* An option's tooltip opens beside the menu, never over the options under it. */}
      <div ref={menuRef} id={menuId} class="ds-popover ds-action-menu" role="menu" aria-label={label} data-tip-side="left">
        {menuRuns(items).map((run) => (
          <MenuGroup key={`${run.heading ?? ''}-${run.items[0]!.m.label}`} heading={run.heading} id={`${menuId}-g-${run.items[0]!.i}`} line={run.items[0]!.m.sep && run.items[0]!.i > 0 ? <div role="separator" class="ds-menu-sep" /> : null}>
            {run.items.map(({ m: item, i }) => (
              <Fragment key={`${item.heading ?? ''}-${item.label}`}>
                {/* Off, it keeps the focus (aria-disabled), so its reason can be reached and heard. */}
                <button
                  type="button"
                  role="menuitem"
                  class={`ds-menu-item${item.danger ? ' ds-menu-item--danger' : ''}${item.server ? ' ds-menu-item--server' : ''}${item.ai ? ' ds-menu-item--ai' : ''}`}
                  aria-label={item.ariaLabel}
                  aria-disabled={item.disabled ? 'true' : undefined}
                  data-tip={item.tip}
                  aria-describedby={item.tip ? `${menuId}-tip-${i}` : undefined}
                  onClick={() => {
                    // Pressed while off, it says why (a phone has no tooltips to the touch).
                    if (item.disabled) {
                      if (item.tip) showToast(item.tip);
                      return;
                    }
                    close();
                    item.onClick();
                  }}
                >
                  {item.ai ? (<AiIcon icon={item.icon} size={14} />) : item.icon ? (<DesignIcon name={item.icon} size={14} />) : null}
                  <span>{item.label}</span>
                </button>
                {item.tip ? <TipText id={`${menuId}-tip-${i}`} text={item.tip} /> : null}
              </Fragment>
            ))}
          </MenuGroup>
        ))}
      </div>
    </details>
  );
}
