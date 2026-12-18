import type { ActivityDelta, ActivityEvent, ActivityView } from './activity.ts';

/**
 * The order of a view's events: time, then id by code unit. Not localeCompare, which depends on the
 * locale of the server and of the browser: both sides must sort the same.
 */
export const byTimeThenId = (a: ActivityEvent, b: ActivityEvent): number =>
  a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Applies what changed (`ActivityDelta`) to the view the page holds. Null when the delta was made
 * for another revision: the page then asks for the whole view, so nothing is duplicated or lost.
 * Events are kept in the server's order (time, then id), so the result equals a whole new view;
 * the parts the delta left out did not change and are kept.
 */
export function applyActivityDelta(prev: ActivityView, d: ActivityDelta): ActivityView | null {
  if (prev.revision !== d.base) return null;
  const byId = new Map<string, ActivityEvent>();
  for (const e of prev.events) byId.set(e.id, e);
  for (const id of d.remove) byId.delete(id);
  for (const e of d.upsert) byId.set(e.id, e);
  const events = [...byId.values()].sort(byTimeThenId);
  const { delta: _delta, base: _base, upsert: _upsert, remove: _remove, actors, turns, signals, highlights, ...rest } = d;
  return {
    ...rest, events,
    actors: actors ?? prev.actors, turns: turns ?? prev.turns,
    signals: signals ?? prev.signals, highlights: highlights ?? prev.highlights,
  };
}
