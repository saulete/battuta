import { signal } from '@preact/signals';

/**
 * Whether Battuta runs in a window of its own, with no browser around it to give Atrás and
 * Adelante. Today that is only the app installed from the browser (the manifest's `display:
 * standalone`), on a computer (its title bar drawn by the app too: `window-controls-overlay`) or a
 * phone (iOS from the home screen says it with `navigator.standalone`). A tab, also the one the
 * packaged app and the server open, and a tab in full screen keep the browser's own keys.
 */
const QUERIES = ['(display-mode: standalone)', '(display-mode: window-controls-overlay)'] as const;

type Env = Pick<Window, 'matchMedia'> & { navigator: Partial<Navigator> & { standalone?: boolean } };

export function isStandalone(env: Env): boolean {
  if (typeof env.matchMedia === 'function' && QUERIES.some((q) => env.matchMedia(q).matches)) return true;
  return env.navigator.standalone === true;
}

/** Battuta in a window of its own, followed while the page lives (the window can change mode). */
export const standalone = signal(typeof window !== 'undefined' ? isStandalone(window) : false);

if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
  for (const q of QUERIES) window.matchMedia(q).addEventListener?.('change', () => { standalone.value = isStandalone(window); });
}
