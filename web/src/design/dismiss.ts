import { useEffect, useRef } from 'preact/hooks';

interface EscEntry {
  id: symbol;
  el: () => HTMLElement | null;
}

const escStack: EscEntry[] = [];

export function useEscDismiss(active: boolean, ref: { current: HTMLElement | null }, onClose: () => void, o: { inside?: boolean } = {}): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!active) return;
    const entry: EscEntry = { id: Symbol('esc'), el: () => ref.current };
    escStack.push(entry);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // A docked window that is not modal only takes Esc when the focus is inside it: the screen
      // under it keeps its own Esc (a selection, a reader, a menu).
      if (o.inside && !ref.current?.contains(document.activeElement)) return;
      const myIdx = escStack.indexOf(entry);
      if (myIdx < 0) return;
      const myEl = entry.el();
      const shadowed = escStack.some((other, idx) => {
        if (other === entry) return false;
        const otherEl = other.el();
        if (myEl && otherEl && myEl.contains(otherEl)) return true;
        return idx > myIdx && !(otherEl && myEl && otherEl.contains(myEl));
      });
      if (shadowed) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      closeRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      const idx = escStack.indexOf(entry);
      if (idx >= 0) escStack.splice(idx, 1);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [active]);
}
