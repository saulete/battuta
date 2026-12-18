import { signal } from '@preact/signals';

/**
 * The rail while a session's work canvas is open: folded, so the page never shows four columns
 * (rail, list, canvas, chat), and back to what ui.json says once it closes. Only the view: the fold
 * and the width saved stay as they are.
 */

/** A work canvas is on screen beside its chat (a computer; a phone has no rail). Set by `WorkspaceSplit`. */
export const workCanvasOpen = signal(false);
/** «Desplegar» pressed while the canvas is open: unfolded for that canvas only, never saved. */
const railPeek = signal(false);

/** Called by `WorkspaceSplit` when its canvas opens or closes; closed, the peek is over. */
export function setWorkCanvasOpen(open: boolean): void {
  workCanvasOpen.value = open;
  if (!open) railPeek.value = false;
}

/** Whether the rail is drawn folded: what is saved, or folded while a canvas is open (unless peeked). */
export function railShownCollapsed(saved: boolean): boolean {
  return workCanvasOpen.value ? !railPeek.value : saved;
}

/** The rail's own button: with a canvas open it only peeks; otherwise it saves the fold, as always. */
export function toggleRail(saved: boolean, save: (collapsed: boolean) => void): void {
  if (workCanvasOpen.value) {
    railPeek.value = !railPeek.value;
    return;
  }
  save(!saved);
}
