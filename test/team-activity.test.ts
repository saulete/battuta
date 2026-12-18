import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildActivity } from '../src/core/activity.ts';
import { teamActivity } from '../src/core/team/record.ts';
import type { TeamActionView, TeamAnswerView } from '../src/shared/team.ts';

const answer = (extra: Partial<TeamAnswerView> = {}): TeamAnswerView => ({
  ask: 'a1', kind: 'permission', what: 'Bash · ls', option: 'always', by: { id: 'c1', name: 'Coord' }, bypass: false, at: 1_700_000_000_000, ...extra,
});

test('an answer becomes a Battuta event with its option, who and bypass', () => {
  const [e] = teamActivity('child-1', [answer(), answer({ ask: 'a2', kind: 'plan', option: 'build', at: 1_700_000_001_000 })]);
  assert.equal(e!.kind, 'team');
  assert.equal(e!.id, 'team:child-1:0');
  assert.equal((e as { option: string }).option, 'always');
  assert.deepEqual((e as { by: unknown }).by, { id: 'c1', name: 'Coord' });
  assert.equal((e as { bypass: boolean }).bypass, false);
  assert.equal(e!.actorId, 'session');
});

test('Activity merges the answers and counts the permission, without reading them from a transcript', () => {
  const extra = teamActivity('child-1', [answer()]);
  const view = buildActivity({
    sessionId: 'child-1', sessionRunning: false,
    main: { key: 'k', lines: [] }, subagents: [], revision: 'r1', extra,
  });
  const team = view.events.filter((e) => e.kind === 'team');
  assert.equal(team.length, 1);
  assert.equal(view.totals.permissions, 1);
  assert.equal(view.coverage.complete, true);
  assert.equal(view.revision, 'r1');
});

test('a close or an archive is a team event with who did it and the worktree it kept', () => {
  const action: TeamActionView = {
    action: 'archived', by: { id: 'c1', name: 'Coord' }, at: 1_700_000_002_000,
    worktree: { reason: 'unmerged', changed: 0, ahead: 2 },
  };
  const [e] = teamActivity('child-1', [], [action]);
  assert.equal(e!.kind, 'team');
  assert.equal(e!.id, 'team:child-1:action:0');
  assert.equal(e!.at, 1_700_000_002_000);
  assert.equal((e as { action: string }).action, 'archived');
  assert.deepEqual((e as { by: unknown }).by, { id: 'c1', name: 'Coord' });
  assert.deepEqual((e as { worktree?: unknown }).worktree, { reason: 'unmerged', changed: 0, ahead: 2 });
  assert.equal((e as { option?: string }).option, undefined, 'a close has no answered option');
});
