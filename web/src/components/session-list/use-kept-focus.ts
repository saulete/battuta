import type { RefObject } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';

/** The row's own button: what takes the focus when what had it goes. */
export const rowButton = (list: HTMLElement | null, id: string): HTMLElement | null =>
  [...(list?.querySelectorAll<HTMLElement>('[data-session]') ?? [])].find((row) => row.dataset.session === id)?.querySelector<HTMLElement>('.bt-sl-open') ?? null;

/**
 * The focus never falls to the page when what had it goes with an action: a button that became
 * another one leaves it on its row; a row that went, on the one now in its place; the bar, on the
 * list. Only then: a redraw with the focus anywhere else never moves it.
 */
export function useKeptFocus(root: RefObject<HTMLElement | null>, list: RefObject<HTMLElement | null>, ids: readonly string[]): (e: FocusEvent) => void {
  const last = useRef<{ el: HTMLElement; id: string | null; index: number } | null>(null);
  useLayoutEffect(() => {
    const was = last.current;
    if (!was || was.el.isConnected) return;
    last.current = null;
    const at = document.activeElement;
    if (at && at !== document.body) return;
    const id = was.id !== null && ids.includes(was.id) ? was.id : was.index >= 0 ? ids[Math.min(was.index, ids.length - 1)] : undefined;
    (id === undefined ? list.current ?? root.current?.querySelector<HTMLElement>('input') : rowButton(list.current, id))?.focus({ preventScroll: id === undefined });
  });
  return (e) => {
    const el = e.target as HTMLElement;
    const id = el.closest<HTMLElement>('[data-session]')?.dataset.session ?? null;
    last.current = { el, id, index: id === null ? -1 : ids.indexOf(id) };
  };
}
