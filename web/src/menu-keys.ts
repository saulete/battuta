import { useEffect } from 'preact/hooks';
import type { RefObject } from 'preact';

/**
 * A menu (`role="menu"`) with the keyboard (WCAG 2.1.1, 4.1.2): opened, the focus goes to its first
 * item (unless something inside already took it, like the model menu's search box); ↓ and ↑ move
 * round the items, Inicio and Fin go to the first and the last; the focus leaving it closes it; and
 * once closed, a focus left nowhere goes back to the menu's button. Arrows typed in a field inside
 * stay the field's.
 */

/** The items of a menu that the arrows go through, in order. */
const ITEMS = '[role^="menuitem"]:not([disabled]), .menu-item:not([disabled])';
export const itemsOf = (menu: HTMLElement): HTMLElement[] =>
  [...menu.querySelectorAll<HTMLElement>(ITEMS)].filter((el) => !el.closest('[hidden], [inert]') && (el.checkVisibility?.() ?? true));

/** The button the menu hangs from: the first button beside it. */
const triggerOf = (menu: HTMLElement): HTMLElement | null => menu.parentElement?.querySelector<HTMLElement>(':scope > button') ?? null;

/**
 * Where the focus starts: a field that asks for it (the model search), or the first item. On a
 * touch screen, the first item: a field would open the on-screen keyboard every time.
 */
const touch = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const startOf = (menu: HTMLElement): HTMLElement | null => (touch() ? null : menu.querySelector<HTMLElement>('[autofocus]')) ?? itemsOf(menu)[0] ?? null;

const typingIn = (el: EventTarget | null) => el instanceof HTMLElement && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);

export function useMenuKeys(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void): void {
  // What it shows changed while open (a second step, «Otra fecha…»): a focus dropped with the old
  // content comes back to where the menu starts.
  useEffect(() => {
    const menu = ref.current;
    if (open && menu && (document.activeElement === document.body || !document.activeElement)) startOf(menu)?.focus();
  });
  useEffect(() => {
    const menu = ref.current;
    if (!open || !menu) return;
    const trigger = triggerOf(menu);
    const wrap = menu.parentElement;
    if (!menu.contains(document.activeElement)) startOf(menu)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) || typingIn(e.target)) return;
      const all = itemsOf(menu);
      if (!all.length) return;
      const at = all.indexOf(document.activeElement as HTMLElement);
      // On another control of the menu (a star, a switch): its own keys. From the model's effort, above
      // the list, Down goes on to the first model and Up to the last.
      if (at < 0 && menu.contains(document.activeElement) && !(document.activeElement as HTMLElement).closest('.model-effort')) return;
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1
        : e.key === 'ArrowDown' ? (at + 1) % all.length : (at <= 0 ? all.length - 1 : at - 1);
      e.preventDefault();
      all[next]!.focus();
    };
    // Out by Tab or by a click elsewhere: closed. To its own button it stays (a click on it toggles).
    const onOut = (e: FocusEvent) => {
      const to = e.relatedTarget as Node | null;
      if (to && !(wrap ?? menu).contains(to)) close();
    };
    // On the whole anchor: leaving by the menu's own button closes it too.
    const out = wrap ?? menu;
    menu.addEventListener('keydown', onKey);
    out.addEventListener('focusout', onOut);
    return () => {
      menu.removeEventListener('keydown', onKey);
      out.removeEventListener('focusout', onOut);
      // Not closed but turned into a dialog in the same place («Que responda a otra sesión…»): the
      // dialog holds the focus it gave itself (its search box); taking it back would leave it outside.
      if (menu.isConnected && menu.getAttribute('role') === 'dialog') return;
      // Closed with the focus in it (Esc, a choice): back to its button, unless the choice sent it
      // somewhere (a dialog, another screen) or the button went too.
      const now = document.activeElement;
      if ((!now || now === document.body || menu.contains(now)) && trigger?.isConnected) trigger.focus();
    };
  }, [open]);
}
