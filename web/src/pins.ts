import { appState, t } from './store.ts';
import { api, ApiError } from './api.ts';
import { showToast } from './toast.ts';
import { waitsForUser, type StateFacts } from './session-order.ts';
import type { SessionSummary } from '../../src/shared/api.ts';
import type { MenuEntry } from './components/Menu.tsx';

/** At most this many pinned sessions; the server refuses past it too. */
export const MAX_PINS = 50;

export const pinsOf = (): string[] => appState.value?.ui.pins ?? [];
export const isPinned = (id: string): boolean => pinsOf().includes(id);
/** A session that can be pinned: open, and not a routine's run. */
export const canPin = (s: Pick<SessionSummary, 'status' | 'origin'>): boolean => s.status === 'open' && s.origin !== 'routine';

/** Alt+Mayús+P: by the key, not the letter, which on a Mac with Alt is «∏». */
export const isPinKey = (e: Pick<KeyboardEvent, 'altKey' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'code'>): boolean =>
  e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyP';

type Ordered = Pick<SessionSummary, 'id' | 'status' | 'asks' | 'unseen' | 'interrupted' | 'lastTurnOk'>;
/**
 * The project page's order of its roots, the rail's rule: what waits first, then the
 * pinned ones in the order they were pinned; `rest` breaks the ties (the usual order).
 */
export function byWaitThenPin<T extends Ordered>(rest: (a: T, b: T) => number, facts: (s: T) => StateFacts = () => ({})): (a: T, b: T) => number {
  const at = (s: T) => { const i = pinsOf().indexOf(s.id); return i < 0 ? Number.MAX_SAFE_INTEGER : i; };
  return (a, b) => {
    const wa = waitsForUser(a, facts(a)), wb = waitsForUser(b, facts(b));
    if (wa !== wb) return wa ? -1 : 1;
    if (!wa && at(a) !== at(b)) return at(a) - at(b);
    return rest(a, b);
  };
}

/** The entry of a session's «⋯»: pin or unpin; off with its reason once 50 are pinned. */
export function pinEntry(s: Pick<SessionSummary, 'id' | 'name' | 'status' | 'origin'>): MenuEntry {
  const tr = t.value;
  if (isPinned(s.id)) return { label: tr('pins.unpin'), run: () => togglePin(s) };
  if (pinsOf().length >= MAX_PINS) return { label: tr('pins.pin'), off: true, tip: tr('pins.full', { n: MAX_PINS }) };
  return { label: tr('pins.pin'), run: () => togglePin(s) };
}

/**
 * Pins or unpins a session: drawn at once, then asked of the server, which applies it to
 * what is saved. A refusal undoes only this one (another tab may have changed others meanwhile) and
 * says why. Said in a toast either way.
 */
export function togglePin(s: Pick<SessionSummary, 'id' | 'name' | 'status' | 'origin'>): void {
  const tr = t.value;
  const on = isPinned(s.id);
  if (!on && !canPin(s)) { showToast(tr('pins.notPinnable')); return; }
  if (!on && pinsOf().length >= MAX_PINS) { showToast(tr('pins.full', { n: MAX_PINS })); return; }
  const set = (pins: string[]) => { const st = appState.value; if (st) appState.value = { ...st, ui: { ...st.ui, pins } }; };
  set(on ? pinsOf().filter((x) => x !== s.id) : [...pinsOf(), s.id]);
  void api.pin(on ? 'unpin' : 'pin', s.id).then(
    () => showToast(tr(on ? 'pins.unpinned' : 'pins.pinned', { name: s.name })),
    (e: unknown) => {
      set(on ? (isPinned(s.id) ? pinsOf() : [...pinsOf(), s.id]) : pinsOf().filter((x) => x !== s.id));
      const why = e instanceof ApiError ? e.message : '';
      showToast(tr(why === 'too-many' ? 'pins.full' : why === 'not-pinnable' ? 'pins.notPinnable' : 'pins.failed', { n: MAX_PINS }));
    },
  );
}
