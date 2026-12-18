import type { ActivityEvent } from '../../../src/shared/activity.ts';

/**
 * How the Activity lanes fold hooks. Battuta's own Stop callback
 * is data, but it is not what you came to see: hidden unless the switch is on. Quiet hooks of the
 * same (actor, event, name) become one counted group; only what matters keeps its own diamond:
 * a hook that did not end well, one that took a second or more, or a PreToolUse/PermissionRequest.
 */
type Hook = Extract<ActivityEvent, { kind: 'hook' }>;

export const isImportantHook = (h: Hook): boolean =>
  (h.status ?? 'ok') !== 'ok' ||
  (h.durationMs ?? 0) >= 1000 ||
  h.hookEvent === 'PreToolUse' ||
  h.hookEvent === 'PermissionRequest';

export function foldHooks(events: ActivityEvent[], opts: { showBattuta: boolean }): ActivityEvent[] {
  const out: ActivityEvent[] = [];
  const groups = new Map<string, Hook[]>();
  for (const e of events) {
    if (e.kind !== 'hook') { out.push(e); continue; }
    if (!opts.showBattuta && e.owner === 'battuta') continue;
    if (isImportantHook(e) || e.hookGroup) { out.push(e); continue; }
    const key = `${e.actorId}|${e.hookEvent}|${e.hookName}`;
    const list = groups.get(key) ?? [];
    list.push(e);
    groups.set(key, list);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.at - b.at);
    const first = list[0]!;
    const total = list.reduce((n, h) => n + (h.durationMs ?? 0), 0);
    const owner = list.every((h) => h.owner === first.owner) ? first.owner : undefined;
    out.push({
      ...first,
      id: `hookgroup:${first.actorId}:${first.hookEvent}:${first.hookName}`,
      durationMs: total,
      toolUseId: undefined,
      hookGroup: { count: list.length, durationMs: total, ...(owner ? { owner } : {}) },
    } as ActivityEvent);
  }
  return out;
}
