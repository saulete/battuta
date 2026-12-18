import { useEffect, useState } from 'preact/hooks';
import { NARROW_MAX } from '../breakpoints.ts';

/** Whether the window is at most `max` pixels wide, followed as it changes (no reload needed). */
export function useBelow(max: number): boolean {
  const query = `(max-width: ${max}px)`;
  const [below, setBelow] = useState(() => (typeof matchMedia === 'function' ? matchMedia(query).matches : false));
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(query);
    const on = () => setBelow(m.matches);
    on();
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, [query]);
  return below;
}

/** Below this width a session's panels become tabs of its bar (`WorkTabs`). */
export const useNarrow = (): boolean => useBelow(NARROW_MAX);
