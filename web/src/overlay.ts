/**
 * Something open over the page that has its own Esc: a dialog, a menu, the composer's list, a picture
 * in large. One list for every «Esc does this when nothing else is open» (the session's stop of the
 * turn, Ficheros' «Reducir»), so one Esc never does two things.
 */
export const OVERLAYS = '.ds-dialog-back, [role="dialog"]:not(.files):not(.ds-dialog--dock), .menu, .composer-menu, .lightbox';

export const overlayOpen = (): boolean => !!document.querySelector(OVERLAYS);

/** Somewhere focus may go while a view covers the page: an overlay, or a toast's Deshacer. */
export const focusMayLeave = (el: Element | null): boolean => !!el?.closest(`${OVERLAYS}, .toast`);
