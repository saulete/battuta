import { signal } from '@preact/signals';

/**
 * Whether a trial's card is where the person can see it, and bringing it there: a trial starts or
 * asks for a permission while the form above it may have been scrolled, or the panel shows another
 * tab. The same for a routine's, a recipe's and a skill's trial, wide or narrow.
 */

/** The attribute a trial's card carries: the id of the trial's session. */
export const TRIAL_CARD_ATTR = 'data-trial-session';

/**
 * The trials started from this page (its «Probar»), until their card came into view once. A trial
 * found already running (a reload, another device, the tab opened again) is not here, so its card
 * does not take the screen.
 */
export const trialsStartedHere = signal<ReadonlySet<string>>(new Set());
export function markTrialStarted(id: string): void { trialsStartedHere.value = new Set([...trialsStartedHere.value, id]); }
export function trialBrought(id: string): void {
  if (!trialsStartedHere.value.has(id)) return;
  const next = new Set(trialsStartedHere.value); next.delete(id); trialsStartedHere.value = next;
}

/** Whether a box clips its content: what overflows it is not seen. */
function clips(el: Element): boolean {
  const s = getComputedStyle(el);
  return [s.overflow, s.overflowX, s.overflowY].some((v) => v === 'auto' || v === 'scroll' || v === 'hidden' || v === 'clip');
}

/**
 * Whether an element is on screen: laid out (a hidden tab has no box), inside each box that scrolls
 * or clips it (the panel, the tab) and inside the window.
 */
export function inSight(el: Element | null): boolean {
  if (!el || !el.isConnected) return false;
  const r = el.getBoundingClientRect();
  if (!r.width && !r.height) return false;
  let top = r.top, bottom = r.bottom, left = r.left, right = r.right;
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    if (!clips(p)) continue;
    const c = p.getBoundingClientRect();
    top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom); left = Math.max(left, c.left); right = Math.min(right, c.right);
    if (bottom <= top || right <= left) return false;
  }
  const h = window.innerHeight || document.documentElement.clientHeight;
  const w = window.innerWidth || document.documentElement.clientWidth;
  return bottom > 0 && right > 0 && top < h && left < w;
}

/** Whether the card of the trial run by session `sessionId` is on screen. */
export function trialCardInSight(sessionId: string): boolean {
  return [...document.querySelectorAll(`[${TRIAL_CARD_ATTR}]`)].some((el) => el.getAttribute(TRIAL_CARD_ATTR) === sessionId && inSight(el));
}

/** Whether the person is typing: a field, a text box or editable text has the focus. */
export function typing(): boolean {
  const a = document.activeElement as HTMLElement | null;
  if (!a || a === document.body) return false;
  if (a.isContentEditable) return true;
  const tag = a.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  // A checkbox, a radio or a button takes no typing.
  return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes((a as HTMLInputElement).type);
}

/**
 * Brings a trial's card into view and gives it the focus, so a screen reader says it too. Nothing
 * moves (neither the focus nor the screen) while the person is typing (the field would go out of
 * sight) or is in a dialog or a menu; the browser notice of a permission then goes, as the card is
 * not in sight. With the focus already inside the card (the «Permitir» of an earlier permission),
 * the screen moves but the focus stays. Without animation when the person asks for less motion.
 */
export function bringIntoView(el: HTMLElement | null): void {
  if (!el || typing()) return;
  const a = document.activeElement;
  if (a && a !== document.body && a.closest('[role=dialog], [role=menu]')) return;
  const reduce = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView?.({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  if (!(a && el.contains(a))) el.focus({ preventScroll: true });
}
