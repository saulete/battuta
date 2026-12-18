import { useEffect } from 'preact/hooks';

/**
 * A narrow touch screen follows its visual viewport: when the on-screen keyboard takes part of the
 * window, the shell shrinks to the room left, so the box and the last message of the chat are not
 * left under the keyboard. A pinch zoom is not a keyboard and changes nothing.
 *
 * The page keeps its own 100dvh when both heights are the same; the height it sets here is taken
 * out as soon as the box goes, the keyboard closes or the person zooms in.
 */
export function useKeyboardViewport(active: boolean): void {
  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    const vv = window.visualViewport;
    const shell = document.querySelector<HTMLElement>('.bt-app-shell');
    if (!vv || !shell) return;
    let frame = 0;
    const fit = () => {
      frame = 0;
      if ((vv.scale ?? 1) > 1.01) {
        shell.style.height = '';
        return;
      }
      const room = Math.round(vv.height);
      shell.style.height = room < window.innerHeight - 1 ? `${room}px` : '';
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(fit);
    };
    fit();
    vv.addEventListener('resize', later);
    vv.addEventListener('scroll', later);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      vv.removeEventListener('resize', later);
      vv.removeEventListener('scroll', later);
      shell.style.height = '';
    };
  }, [active]);
}
