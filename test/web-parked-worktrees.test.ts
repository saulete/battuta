import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, buttons, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { WorktreeView } from '../web/src/api.ts';

/**
 * Parked worktrees: shown in Te toca, folded, never counted; how long each has been
 * stopped, in words; those of over a week in another colour; another tool's only on the project page.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, now } = await import('../web/src/store.ts');
const { sessions, parkedWorktrees, counts, projectCounts, projects } = await import('../web/src/sessions.ts');
const { stoppedText, isOldParked } = await import('../web/src/worktree-facts.ts');
const { makeT } = await import('../src/shared/i18n/t.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { InboxWorkspace } = await import('../web/src/inbox/index.ts');
const { WorktreeRow } = await import('../web/src/components/WorktreeCard.tsx');
appState.value = stateOf({ lang: 'es' });
location.hash = '#/your-turn';
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
async function draw(node: Parameters<typeof render>[0]) {
  await act(async () => { render(node, box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
async function clear() { await act(async () => { render(null, box); }); }

const HOUR = 3600_000;
const DAY = 24 * HOUR;
// Friday 6 November 2026, at noon (local time).
const NOW = new Date(2026, 10, 6, 12, 0, 0).getTime();
const wt = (over: Partial<WorktreeView>): WorktreeView => ({
  path: '/w/demo/.claude/worktrees/x', repo: '/w/demo', branch: 'worktree-x', locked: false, clean: false, merged: false, parked: true,
  trashedUntil: null, canMergeHere: false, mainProtected: false, changed: 2, ahead: 0, owner: 'ours', stoppedSince: NOW - 2 * HOUR,
  mergeBlock: { reason: 'uncommitted' }, stashes: 0, session: null, mainDirty: 0, ...over,
});

test('how long a worktree has been stopped, in words: within a day, yesterday, this week, then the date', () => {
  for (const lang of ['es', 'en'] as const) {
    const tt = makeT(lang);
    const say = (at: number | null) => stoppedText(tt, lang, at, NOW);
    if (lang === 'es') {
      assert.equal(say(NOW - 2 * HOUR), 'parado desde hace 2 h');
      assert.equal(say(NOW - 5_000), 'parado desde hace 1 min', 'never «0 s»');
      assert.equal(say(NOW - 30 * HOUR), 'parado desde ayer');
      assert.equal(say(new Date(2026, 10, 2, 10).getTime()), 'parado desde el lunes');
      assert.equal(say(new Date(2026, 10, 3, 10).getTime() - 7 * DAY), 'parado desde el 27 oct');
    } else {
      assert.equal(say(NOW - 2 * HOUR), 'stopped 2 hr ago');
      assert.equal(say(new Date(2026, 10, 2, 10).getTime()), 'stopped since Monday');
    }
    assert.equal(say(null), null, 'not known: nothing said');
  }
  assert.equal(isOldParked({ parked: true, stoppedSince: NOW - 8 * DAY }, NOW), true);
  assert.equal(isOldParked({ parked: true, stoppedSince: NOW - 6 * DAY }, NOW), false);
  assert.equal(isOldParked({ parked: true, stoppedSince: null }, NOW), false);
});

test('parked worktrees add nothing to Te toca\'s number nor to their project\'s; their row opens the detail', async () => {
  now.value = NOW;
  projects.value = [{ id: 'p1', path: '/w/demo', name: 'demo' } as (typeof projects.value)[number]];
  sessions.value = [];
  parkedWorktrees.value = [
    wt({ path: '/w/demo/.claude/worktrees/fresh', branch: 'worktree-fresh' }),
    wt({ path: '/w/demo/.claude/worktrees/old', branch: 'worktree-old', stoppedSince: NOW - 10 * DAY, clean: true, changed: 0, ahead: 3 }),
  ];
  assert.equal(counts.value.yourTurn, 0);
  assert.equal(projectCounts('/w/demo').yourTurn, 0);
  sessions.value = [summaryOf({ id: 's1', unseen: true })];
  assert.equal(counts.value.toSee, 1, 'a finished session still counts, as one to see');
  assert.equal(projectCounts('/w/demo').toSee, 1);
  sessions.value = [];

  await draw(h(InboxWorkspace, {}));
  assert.equal(box.querySelector(`[aria-label="${tr('yourTurn.blockWaiting')}"]`), null, 'parked worktrees are not a waiting card');
  assert.equal(box.querySelector(`[aria-label="${tr('yourTurn.blockSee')}"]`), null, 'nor a result');
  const row = [...box.querySelectorAll<HTMLButtonElement>('.bt-inbox-turn .ds-row')].find((b) =>
    text(b).includes('2 worktrees parados'),
  )!;
  assert.ok(row, text(box));
  assert.ok(!text(box).includes('llevan días'), 'the fixed phrase is gone');
  await act(async () => { row.click(); });
  const detail = box.querySelector('.bt-turn-detail')!;
  assert.ok(detail, 'its own detail in the right panel');
  const head = text(detail.querySelector('.ds-sheet-head'));
  assert.ok(head.includes('2 worktrees parados'), head);
  assert.ok(head.includes('1 desde hace más de una semana'), head);
  const items = [...detail.querySelectorAll('.bt-turn-wt-item')];
  assert.equal(items.length, 2);
  assert.match(text(items[0]), /parado desde hace 2 h · ficheros sin commit/);
  assert.equal(items[0]!.classList.contains('is-old'), false);
  assert.match(text(items[1]), /parado desde el 27 oct · commits fuera de main/);
  assert.equal(items[1]!.classList.contains('is-old'), true, 'over a week: the subdued warning tone');
  await clear();
  parkedWorktrees.value = [];
});

test('a worktree in the trash with changes or commits outside main says it will not be removed', async () => {
  now.value = NOW;
  sessions.value = [];
  const until = NOW + 7 * DAY;
  await draw(h(WorktreeRow, { w: wt({ trashedUntil: until, clean: false, merged: false, changed: 2, ahead: 0, parked: false }), size: null, onChange: () => {} }));
  assert.match(text(box), /tiene 2 ficheros sin commit: no se quitará/);
  assert.ok(buttons(box).some((b) => text(b) === tr('worktree.restore')));
  await draw(h(WorktreeRow, { w: wt({ trashedUntil: until, clean: false, merged: false, changed: 1, ahead: 0, parked: false }), size: null, onChange: () => {} }));
  assert.match(text(box), /tiene 1 fichero sin commit: no se quitará/);
  await draw(h(WorktreeRow, { w: wt({ trashedUntil: until, clean: true, merged: false, changed: 0, ahead: 2, parked: false }), size: null, onChange: () => {} }));
  assert.match(text(box), /tiene 2 commits fuera de main: no se quitará/);
  await draw(h(WorktreeRow, { w: wt({ trashedUntil: until, clean: true, merged: false, changed: 0, ahead: 0, parked: false }), size: null, onChange: () => {} }));
  assert.match(text(box), /no está juntado en main: no se quitará/);
  assert.doesNotMatch(text(box), /0 commits/);
  await draw(h(WorktreeRow, { w: wt({ trashedUntil: until, clean: true, merged: true, changed: 0, ahead: 0, parked: false }), size: null, onChange: () => {} }));
  assert.doesNotMatch(text(box), /no se quitará/);
  await clear();
});

test('the project page row: Battuta\'s says how long it is stopped and keeps its trash; another tool\'s has no actions', async () => {
  now.value = NOW;
  sessions.value = [];
  await draw(h(WorktreeRow, { w: wt({ stoppedSince: new Date(2026, 10, 2, 10).getTime() }), size: null, onChange: () => {} }));
  assert.match(text(box), /Parado desde el lunes · 2 ficheros sin commit/);
  assert.ok(buttons(box).some((b) => text(b) === tr('worktree.toTrash')));
  await draw(h(WorktreeRow, { w: wt({ owner: 'unknown' }), size: null, onChange: () => {} }));
  assert.ok(buttons(box).some((b) => text(b) === tr('worktree.toTrash')), 'one it cannot tell keeps its trash');
  await draw(h(WorktreeRow, { w: wt({ owner: 'foreign', parked: false, stoppedSince: null }), size: null, onChange: () => {} }));
  assert.equal(text(box.querySelector('.wt-item > .meta')), 'De otra herramienta · 2 ficheros sin commit');
  assert.equal(buttons(box).length, 0, 'no trash, no merge: Battuta leaves it alone');
  await clear();
});
