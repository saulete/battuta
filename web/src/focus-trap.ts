import { useEffect, useRef } from 'preact/hooks';
import type { RefObject } from 'preact';

/**
 * A modal dialog keeps the focus and gives it back (WCAG 2.4.3, CONTRIBUTING «Accessibility»):
 * while it is open, Tab and Shift+Tab go round its own stops and a focus left outside comes back
 * in; once it closes, the focus goes back to what opened it, or to the screen if that is gone.
 * One trap acts at a time (the newest: a confirmation over a dialog), and none acts while the focus
 * is in another modal with its own trap, or on a toast's «Deshacer».
 */

/** What Tab can stop on. `[contenteditable]` too, so an editor inside is a stop and keeps its own Tab. */
const STOPS = [
  'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])', 'select:not([disabled])', 'textarea:not([disabled])',
  'a[href]', '[contenteditable]:not([contenteditable="false"])', '[tabindex]:not([tabindex="-1"])',
  // A folded block's own handle («Ver qué trae»): the browser stops on it.
  'details > summary',
].join(', ');

/** Inside a folded block, except its own handle: the browser does not stop there until it opens. */
function folded(el: HTMLElement): boolean {
  for (let d = el.parentElement?.closest('details'); d; d = d.parentElement?.closest('details')) {
    if (!d.open && !d.querySelector(':scope > summary')?.contains(el)) return true;
  }
  return false;
}

/** The stops of a box, in page order: not hidden, inert or folded, and drawn where the browser can tell. */
export function stopsOf(box: HTMLElement): HTMLElement[] {
  return [...box.querySelectorAll<HTMLElement>(STOPS)].filter((el) => !el.closest('[hidden], [inert]') && !folded(el) && (el.checkVisibility?.() ?? true));
}

/** Whether the focus can go back to it: still in the page, not off, not hidden. */
const canTake = (el: Element | null): el is HTMLElement =>
  el instanceof HTMLElement && el !== document.body && el.isConnected && !(el as HTMLButtonElement).disabled && !el.closest('[hidden], [inert]');

/**
 * What opened the dialog. A choice in a menu («⋯ › Borrar el proyecto») is gone once the menu
 * closes: the menu's button, beside it, stands for it.
 */
function openerOf(at: Element | null): Element | null {
  // A menu's choice, or one of a floating panel (the header's git pill), stands for its button.
  const menu = at?.closest('[role="menu"], .ds-popover[role="dialog"]');
  return menu?.closest('.menu-anchor, .pill-wrap, .ds-popover-wrap')?.querySelector(':scope > [aria-haspopup], :scope > button') ?? at;
}

/**
 * The last thing that had the focus, as an opener, taken when it got it: a menu that closes as
 * its choice opens a dialog may be gone, and the focus with it, before the dialog is drawn.
 */
let lastOpener: Element | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (e) => { lastOpener = openerOf(e.target as Element); }, true);
  // Left on purpose (a click on nothing, Esc out of a field): it is not an opener any more. A menu
  // item that goes away with its menu is not «left», so it still stands for the menu's button.
  document.addEventListener('focusout', (e) => { if ((e.target as Element).isConnected && !e.relatedTarget) lastOpener = null; }, true);
}

/** The open traps, oldest first: only the last one acts. */
const open: HTMLElement[] = [];

/**
 * Keeps the focus in `ref`'s box while `active`. The component still chooses where the focus starts
 * (its «Cancelar», its search box); if it chooses nothing, the first stop. `fallback`: where the focus
 * goes when what opened the dialog is gone (otherwise the screen, `main.main`). `restore: false` for
 * a dialog that sends the focus somewhere itself when it closes.
 */
export function useModalFocus(ref: RefObject<HTMLElement | null>, o: { active?: boolean; fallback?: () => HTMLElement | null; restore?: boolean; /** Where the focus starts; the first stop if it returns nothing. */ start?: () => HTMLElement | null } = {}): void {
  const active = o.active ?? true;
  // The opener is taken while drawing the open dialog, before any effect of the component moves
  // the focus into it.
  const opener = useRef<Element | null>(null);
  const was = useRef(false);
  if (active && !was.current) opener.current = document.activeElement && document.activeElement !== document.body ? openerOf(document.activeElement) : lastOpener;
  was.current = active;
  const fallback = useRef(o.fallback);
  fallback.current = o.fallback;
  const restore = o.restore ?? true;

  useEffect(() => {
    const box = ref.current;
    if (!active || !box) return;
    open.push(box);
    const start = setTimeout(() => {
      if (box.contains(document.activeElement)) return;
      (o.start?.() ?? stopsOf(box)[0])?.focus();
    }, 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.defaultPrevented || open[open.length - 1] !== box) return;
      const at = document.activeElement;
      // A toast's «Deshacer» stays reachable; another modal with its own trap keeps its focus.
      if (at?.closest('.toast')) return;
      const modal = at?.closest('[aria-modal="true"]');
      if (modal && modal !== box && !box.contains(modal) && !modal.contains(box)) return;
      const all = stopsOf(box);
      if (!all.length) return;
      const first = all[0]!;
      const last = all[all.length - 1]!;
      // Inside and not at an edge: the browser's own Tab (an editor keeps its Tab as well).
      if (at && box.contains(at) && !(e.shiftKey ? at === first : at === last)) return;
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      clearTimeout(start);
      window.removeEventListener('keydown', onKey, true);
      const i = open.lastIndexOf(box);
      if (i >= 0) open.splice(i, 1);
      if (!restore) return;
      const back = opener.current;
      // After the page has drawn what closing did; only if the focus was left in the dialog or
      // nowhere (a choice that went to another screen keeps its own focus).
      setTimeout(() => {
        const now = document.activeElement;
        // The screen counts as nowhere: another dialog closing in the same moment may have left it there.
        const screen = document.querySelector('main.bt-sheet-frame, main.main');
        if (now && now !== document.body && now !== screen && now.isConnected && !box.contains(now)) return;
        const target = canTake(back) && !box.contains(back) ? back : fallback.current?.() ?? document.querySelector<HTMLElement>('main.bt-sheet-frame, main.main');
        target?.focus();
      }, 0);
    };
  }, [active]);
}
