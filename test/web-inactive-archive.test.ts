import './web-dom.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, failure, settle, summaryOf, text } from './web-dom.ts';

/** The batch dialog in the page (issue 282): what it counts, what it explains and what it says when the request is cut. */
const DAY = 86_400_000;
const at = Date.now();
let archiveFails = false;
fakeServer({
  'POST /api/sessions/inactive/plan': {
    days: 7, now: at,
    sessions: [{ id: 'quieta', name: 'Quieta', projectPath: '/w/demo', status: 'open', lastActivity: at - 8 * DAY, worktree: null }],
    worktrees: [],
  },
  'POST /api/sessions/inactive/archive': () => (archiveFails ? failure(500, 'archive-failed') : { archived: ['quieta'], skipped: 0 }),
});

const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { sessions } = await import('../web/src/sessions.ts');
const { t, now } = await import('../web/src/store.ts');
const { toast } = await import('../web/src/toast.ts');
const { InactiveArchiveButton } = await import('../web/src/components/InactiveArchive.tsx');

sessions.value = [
  summaryOf({ id: 'quieta', name: 'Quieta', createdAt: at - 20 * DAY, lastTurnAt: at - 8 * DAY }),
  summaryOf({ id: 'sin-ver', name: 'Sin ver', unseen: true, createdAt: at - 20 * DAY, lastTurnAt: at - 8 * DAY }),
  summaryOf({ id: 'para-luego', name: 'Para luego', unansweredSince: at - 8 * DAY, createdAt: at - 20 * DAY, lastTurnAt: at - 8 * DAY }),
];
now.value = at;
const box = document.createElement('div');
document.body.append(box);
const button = (label: string) => [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === label);
const draw = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
};

test('the dialog counts only what is inactive, says the days and warns that a cut batch resumes at the start', async () => {
  archiveFails = false;
  toast.value = null;
  await act(async () => { render(h(InactiveArchiveButton, { days: 7 }), box); });
  await draw();
  const open = button(t.value('inactive.sessionsButton', { n: 1 }));
  assert.ok(open, 'the unseen result and the one kept for later are not counted');
  await act(async () => { open!.click(); });
  await draw();
  assert.match(text(box), /sin actividad desde hace 7 días\./, 'the wait says «días»');
  assert.doesNotMatch(text(box), /desde hace 7\./);

  archiveFails = true;
  const confirm = button(t.value('inactive.confirm', { n: 1 }));
  assert.ok(confirm);
  await act(async () => { confirm!.click(); });
  await draw();
  const shown = toast.peek();
  assert.ok(shown);
  assert.equal(shown.alert, true);
  assert.match(shown.text, /Battuta se reinició a mitad/);
  assert.match(shown.text, /al volver a arrancar/);
  assert.notEqual(shown.text, t.value('inactive.failed'), 'the notice does not say they could not be archived');
  await act(async () => { render(null, box); });
  toast.value = null;
});
