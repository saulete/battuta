import { signal } from '@preact/signals';

/**
 * Whether the user has clicked, touched, pressed a key or scrolled with the wheel in this page since
 * it loaded (spec 4). On boot the page never changes anything because of its address,
 * and the site that opened the tab could also change that address later without anyone touching the
 * page. So what a screen would do by itself when it opens or is left (refresh the cloud routines,
 * look for a new version, mark a chat as seen, look at the checks again, open a terminal) waits for
 * this; until then the screen offers its button.
 *
 * `isTrusted` is not checked on purpose: only this page's own scripts can send it events (its
 * content policy allows scripts from itself only, and `cross-origin-opener-policy: same-origin`
 * cuts the opener off), and the page never sends itself these.
 */
export const userActed = signal(false);

const TYPES = ['pointerdown', 'keydown', 'wheel'] as const;
const mark = () => {
  userActed.value = true;
  for (const type of TYPES) window.removeEventListener(type, mark, true);
};
// On the window and in the capture phase: a component that stops an event cannot hide it. Passive,
// so listening to the wheel never holds up scrolling.
for (const type of TYPES) window.addEventListener(type, mark, { capture: true, passive: true });
