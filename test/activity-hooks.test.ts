import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldHooks, isImportantHook } from '../web/src/panels/activity-hooks.ts';
import type { ActivityEvent } from '../src/shared/activity.ts';

/**
 * The hook view: Battuta's own hooks off unless asked, quiet hooks
 * folded by (actor, event, name), and the diamonds left for what matters.
 */
type Hook = Extract<ActivityEvent, { kind: 'hook' }>;
const T0 = Date.parse('2026-11-12T11:00:00Z');
const hook = (id: string, at: number, o: Partial<Hook> = {}): Hook => ({
  id, kind: 'hook', actorId: 'session', at, hookEvent: 'PostToolUse', hookName: 'guard', status: 'ok', durationMs: 5, owner: 'project', turn: null, ...o,
});
const groupsOf = (events: ActivityEvent[]): Hook[] => events.filter((e): e is Hook => e.kind === 'hook' && !!e.hookGroup);

test('important hooks keep their mark; quiet ones of the same (event, name) fold into one group', () => {
  const events: ActivityEvent[] = [
    hook('q1', T0 + 1_000), hook('q2', T0 + 2_000), hook('q3', T0 + 3_000),
    hook('p1', T0 + 4_000, { hookEvent: 'PreToolUse' }),
    hook('s1', T0 + 5_000, { durationMs: 1_500 }),
    hook('b1', T0 + 6_000, { status: 'blocked' }),
  ];
  const out = foldHooks(events, { showBattuta: false });
  const marks = out.filter((e) => e.kind === 'hook' && !e.hookGroup);
  const groups = groupsOf(out);
  assert.equal(marks.length, 3, 'PreToolUse, slow and blocked keep their own diamond');
  assert.equal(groups.length, 1, 'the three quiet PostToolUse guard hooks are one group');
  assert.equal(groups[0]!.hookGroup!.count, 3);
  assert.equal(groups[0]!.durationMs, 15);
  assert.equal(groups[0]!.owner, 'project');
});

test("Battuta's hooks are hidden by default and come back with the switch", () => {
  const events: ActivityEvent[] = [
    hook('c1', T0 + 1_000, { hookEvent: 'Stop', hookName: 'callback', owner: 'battuta', command: 'callback' }),
    hook('c2', T0 + 2_000, { hookEvent: 'Stop', hookName: 'callback', owner: 'battuta', command: 'callback' }),
    hook('p1', T0 + 3_000, { hookEvent: 'Stop', hookName: 'stop.js', owner: 'plugin', command: 'node stop.js' }),
  ];
  const off = foldHooks(events, { showBattuta: false });
  assert.equal(off.length, 1, 'only the plugin hook is left');
  assert.equal(groupsOf(off)[0]!.hookGroup!.count, 1);
  const on = foldHooks(events, { showBattuta: true });
  const groups = groupsOf(on);
  assert.equal(groups.length, 2, 'Battuta and the plugin group apart');
  assert.equal(groups.find((g) => g.owner === 'battuta')!.hookGroup!.count, 2);
  assert.equal(groups.find((g) => g.owner === 'plugin')!.hookGroup!.count, 1);
});

test('isImportantHook follows the rule: not ok, a second or more, PreToolUse or PermissionRequest', () => {
  const important = (o: Partial<Hook>) => isImportantHook(hook('x', T0, o));
  assert.equal(important({}), false);
  assert.equal(important({ status: 'error' }), true);
  assert.equal(important({ durationMs: 999 }), false);
  assert.equal(important({ durationMs: 1_000 }), true);
  assert.equal(important({ hookEvent: 'PreToolUse' }), true);
  assert.equal(important({ hookEvent: 'PermissionRequest' }), true);
});
