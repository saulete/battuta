import { useEffect, useRef } from 'preact/hooks';
import type { RefObject } from 'preact';
import { OVERLAYS, focusMayLeave } from './overlay.ts';

/**
 * A view enlarged over the page (Ficheros' «Ampliar», the reader's): while `wide`, Esc shrinks it
 * and the focus stays inside `root`.
 *
 * Esc on the document, after the target: an editor's own Esc (closing its completion list, its
 * search, extra cursors) comes first and marks it handled; dialogs, menus and a picture in large take
 * theirs before (window, capture), and the overlay check covers the rest. Before the window, so in a
 * session it never also stops the turn. Focus that leaves the view comes back in: at its first
 * control, or its last one when it left backwards (Shift+Tab); an overlay or a toast (its Deshacer)
 * may take it.
 */
export function useExpandedView(root: RefObject<HTMLElement | null>, wide: boolean, shrink: () => void): void {
  const shrinkRef = useRef(shrink);
  shrinkRef.current = shrink;
  useEffect(() => {
    if (!wide) return;
    // Another overlay over the view (the view itself may be a dialog: it does not count).
    const otherOverlay = () => [...document.querySelectorAll(OVERLAYS)].some((el) => el !== root.current);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || otherOverlay()) return;
      e.preventDefault();
      shrinkRef.current();
    };
    const keep = (e: FocusEvent) => {
      const box = root.current;
      const to = e.target as Element;
      if (!box || box.contains(to) || otherOverlay() || focusMayLeave(to)) return;
      const all = [...box.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((x) => x.offsetParent !== null || x === document.activeElement);
      const before = !!(to.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING);
      (before ? all[0] : all.at(-1))?.focus();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('focusin', keep);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', keep);
    };
  }, [wide]);
}
