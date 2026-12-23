import { useCallback, useEffect, useId, useRef } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { useMenuKeys } from '../menu-keys.ts';
import { useFloating } from '../design/floating.ts';
import { showToast } from '../toast.ts';
import { DesignIcon, type IconName } from '../design/Icon.tsx';
import { MenuGroup, menuRuns } from '../design/primitives.tsx';

/** A menu that closes on a click outside or Esc (one Esc, one thing), and works with the keyboard (menu-keys.ts). */
/** `role`: a menu of items, or a dialog that holds other controls too (the model's menu: search, stars, effort). */
/** It floats in the page's top layer beside its button (floating.ts): a narrow bar neither clips it nor scrolls for it. */
export function Menu({ open, onClose, class: cls, children, label, role = 'menu' }: { open: boolean; onClose: () => void; class?: string; children: ComponentChildren; label: string; role?: 'menu' | 'dialog' }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (ref.current && !ref.current.parentElement?.contains(e.target as Node)) onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); onClose(); } };
    document.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('mousedown', away); window.removeEventListener('keydown', esc, true); };
  }, [open]);
  useMenuKeys(ref, open, onClose);
  // The button it hangs from: the first one beside it in its anchor.
  const anchor = useCallback(() => (ref.current?.parentElement?.querySelector(':scope > button') as HTMLElement | null) ?? ref.current?.parentElement ?? null, []);
  useFloating(anchor, ref, open, { side: 'bottom', align: 'end', onAway: onClose });
  if (!open) return null;
  // An option's tooltip opens beside the menu, never over the options under it.
  return <div ref={ref} class={`menu ${cls ?? ''}`} role={role} aria-label={label} data-tip-side="left">{children}</div>;
}

/**
 * One entry of a «···» menu: an action, with a line before it (`sep`), off (`off`), destructive
 * (`danger`). The rule of menus (design system): one line each, no words of explanation beside it;
 * what needs saying (why it is off, what it costs) is its `tip`, shown as its tooltip and read out
 * as its description.
 */
export interface MenuEntry {
  label: string; run?: () => void; off?: boolean; danger?: boolean; sep?: boolean; tip?: string;
  /** Its icon, before the words (the panels of a session folded into one button). */
  icon?: IconName;
  /** One of a set where one is chosen (`menuitemradio`): whether it is the chosen one. */
  checked?: boolean;
  /** A short fact at its right (a count). */
  state?: string;
  /** The caption of the group it opens («Esta sesión»): the group's name, never an option. */
  heading?: string;
  /** Its `tip` is also written under it on a touch screen, where no tooltip opens (what Cerrar, Archivar and Borrar do). */
  note?: boolean;
  /** At the menu's foot, always in sight: in a low window or on a phone only the entries above it scroll. */
  foot?: boolean;
}
export function MenuItems({ items, close }: { items: MenuEntry[]; close: () => void }) {
  const at = items.findIndex((m) => m.foot);
  if (at <= 0) return <MenuRuns items={items} close={close} />;
  return (
    <>
      <div class="menu-scroll"><MenuRuns items={items.slice(0, at)} close={close} /></div>
      <div class="menu-foot"><MenuRuns items={items.slice(at)} close={close} /></div>
    </>
  );
}
function MenuRuns({ items, close }: { items: MenuEntry[]; close: () => void }) {
  const base = useId();
  return (
    <>
      {menuRuns(items).map((run) => (
        <MenuGroup key={run.items[0]!.i} heading={run.heading} id={`${base}-g${run.items[0]!.i}`} line={run.items[0]!.m.sep && run.items[0]!.i > 0 ? <span class="menu-sep" /> : null}>
          {run.items.flatMap(({ m, i }) => [
            // Off, it keeps the focus (aria-disabled, not disabled), so its reason can be reached and heard.
            <button key={i} type="button" role={m.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={m.checked}
              class={`menu-item${m.danger ? ' danger' : ''}`} aria-disabled={m.off ? 'true' : undefined}
              data-tip={m.tip} aria-describedby={m.tip ? `${base}-${i}` : undefined}
              // Pressed while off, it says why (a phone has no tooltips to the touch).
              onClick={() => { if (m.off) { if (m.tip) showToast(m.tip); return; } close(); m.run?.(); }}>
              {m.icon ? <DesignIcon name={m.icon} size={14} /> : null}
              {m.label}
              {m.state ? <span class="menu-state">{m.state}</span> : null}
              {m.checked ? <DesignIcon name="check" size={14} class="menu-check" /> : null}
              {/* On a touch screen, where no tooltip opens, its phrase is written under it (heard once, as its description). */}
              {m.note && m.tip ? <span class="menu-note" aria-hidden="true">{m.tip}</span> : null}
            </button>,
            ...(m.tip ? [<span key={`t${i}`} id={`${base}-${i}`} hidden>{m.tip}</span>] : []),
          ])}
        </MenuGroup>
      ))}
    </>
  );
}
