/**
 * What the page shows after trying the one-time code in its address. Another site can open the
 * page with a made-up code (spec 4), so a bad code never replaces a page that has a session: it
 * loads as usual and only says that the link did not work.
 */
export function bootScreen(login: 'signed-in' | 'bad-code' | 'no-code', hasSession: boolean): 'bad-code' | 'signed-out' | 'load' | 'load-stale-link' {
  if (!hasSession) return login === 'bad-code' ? 'bad-code' : 'signed-out';
  return login === 'bad-code' ? 'load-stale-link' : 'load';
}

/** Where the page keeps its session (api.ts). */
export const SESSION_KEY = 'battuta.session';

/**
 * A locked window that learns another tab of the same browser has signed in (spec 4): an installed
 * Battuta window shares localStorage with the browser's tabs in Chrome and Edge, but the one-time
 * link of `battuta open` lands in a tab. When that tab stores its session, the locked window reloads
 * and enters with it. A window already in use never reloads, nor on a sign-out (empty value).
 */
export function reloadOnSignIn(win: Window, isLocked: () => boolean, reload: () => void): void {
  win.addEventListener('storage', (e: StorageEvent) => {
    if (e.key === SESSION_KEY && e.newValue && isLocked()) reload();
  });
}
