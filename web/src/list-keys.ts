import { OVERLAYS } from './overlay.ts';

/**
 * When a list's one-letter keys (J, K, A, D, 1–9) stay still: the person is typing, or something
 * covers the page (a dialog, a menu, a popover, the copy viewer). The Bandeja, mail, Sesiones and
 * Tareas share it.
 */

const isFieldElement = (el: EventTarget | null): boolean => {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    el.isContentEditable ||
    !!el.closest('[contenteditable="true"], [contenteditable=""]')
  );
};

/** The key was typed in a field (or on a link): it is text, not a shortcut. */
export const isTypingEvent = (e: KeyboardEvent): boolean =>
  isFieldElement(e.target) ||
  isFieldElement(document.activeElement) ||
  (e.target instanceof HTMLElement && e.target.tagName === 'A');

/** A menu, popover or dialog inside a closed <details> is in the DOM, but it covers nothing. */
const coversPage = (el: Element): boolean => {
  const details = el.closest('details');
  return !details || details.open;
};

/** Something covers the page: its own keys win. A «···» menu left closed in its <details> does not. */
export const hasBlockingOverlay = (): boolean =>
  [...document.querySelectorAll(`${OVERLAYS}, [aria-modal="true"], [role="menu"], .ds-popover`)].some(coversPage);
