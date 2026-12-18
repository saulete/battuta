import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { walkOpenTree } from '../web/src/coordination.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * Coordination data that arrives wrong: a cycle in «responde a» must not hang the rail or
 * the project's page, and a coordinator that is no longer on offer is «nobody» in the box, as the pill
 * already says. The tree is checked on its own; the box, drawn in jsdom against a fake server.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Composer } = await import('../web/src/components/composer/Composer.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
async function draw(node: Parameters<typeof render>[0]) {
  await act(async () => { render(node, box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
async function click(el: Element) { await act(async () => { (el as HTMLElement).click(); }); for (let i = 0; i < 2; i++) await act(async () => { await settle(); }); }

const node = (id: string, parentId: string | null) => ({ id, parentId });
const order = { roots: () => 0, children: () => 0 };

test('a cycle in «responde a» stops at the repeat and shows every session once, never looping', () => {
  const rows = walkOpenTree([node('a', 'b'), node('b', 'c'), node('c', 'a')], order);
  assert.deepEqual(rows.map((r) => r.row.id).sort(), ['a', 'b', 'c'], 'each once');
  for (const r of rows) assert.equal(r.answering, true, 'each answers to one of the others');
});

test('a session that answers to itself shows once and stops', () => {
  const rows = walkOpenTree([node('self', 'self')], order);
  assert.deepEqual(rows.map((r) => r.row.id), ['self']);
  assert.equal(rows[0]!.answering, true);
});

test('a tree without a cycle keeps the coordinator first and its answers under it', () => {
  const rows = walkOpenTree([node('kid', 'root'), node('root', null), node('grand', 'kid')], order);
  assert.deepEqual(rows.map((r) => [r.row.id, r.answering]), [['root', false], ['kid', true], ['grand', true]]);
});

test('a cycle next to a healthy tree still shows the healthy one, and the cycle\'s sessions once', () => {
  const rows = walkOpenTree([node('root', null), node('kid', 'root'), node('x', 'y'), node('y', 'x')], order);
  assert.deepEqual(rows.map((r) => r.row.id), ['root', 'kid', 'x', 'y']);
});

const project: ProjectView = { id: 'p1', path: '/w/demo', name: 'demo', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 1 };
const open = (id: string, name: string) => summaryOf({ id, name, status: 'open', state: 'idle' });

test('a coordinator that closed is «nobody» in the box: the pill and the menu check the same thing', async () => {
  sessions.value = [open('m1', 'coordinadora'), open('h1', 'hija')];
  await draw(h(Composer, { mode: 'launch', project, fixedProject: true }));
  // The box's «Responde a» starts at nobody; pick the one on offer.
  await click(button(box, tr('newSession.replyToNobody')));
  const pick = [...box.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((b) => text(b) === 'coordinadora')!;
  await click(pick);
  assert.match(text(box.querySelector('.bt-launch-context')), new RegExp(tr('newSession.replyToX', { name: 'coordinadora' })));

  // The coordinator closes meanwhile: the box says nobody, and the menu must say the same.
  sessions.value = [summaryOf({ id: 'm1', name: 'coordinadora', status: 'closed', state: 'closed' }), open('h1', 'hija')];
  await draw(h(Composer, { mode: 'launch', project, fixedProject: true }));
  assert.match(text(box.querySelector('.bt-launch-context')), new RegExp(tr('newSession.replyToNobody')));
  await click(button(box, tr('newSession.replyToNobody')));
  const nobody = [...box.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((b) => text(b) === tr('launch.nobody'))!;
  assert.equal(nobody.getAttribute('aria-checked'), 'true', 'the menu says what the pill says');
  const checked = [...box.querySelectorAll('[role="menuitemradio"][aria-checked="true"]')].map((b) => text(b));
  assert.deepEqual(checked, [tr('launch.nobody')], 'nothing else is checked');
});

test('Nueva sesión: «¿Qué necesitas?», «Empezar», and «Que responda a otra sesión» only when there is one', async () => {
  // The control, whatever it says (a draft may remember whom it answered to).
  const replyBtn = () => box.querySelector('.bt-reply-wrap') ?? [...box.querySelectorAll('button')].find((b) => text(b) === tr('newSession.replyToNobody'));
  sessions.value = [];
  await draw(h(Composer, { mode: 'launch', project: null }));
  assert.equal(box.querySelector('textarea')!.placeholder, '¿Qué necesitas? / para comandos, @ para ficheros');
  assert.equal(text(box.querySelector('.bt-create-btn')), 'Empezar');
  assert.equal(replyBtn(), undefined, 'no session open: nothing to answer to');
  await draw(h(Composer, { mode: 'launch', project, fixedProject: true }));
  assert.equal(replyBtn(), undefined, 'with a project, still none');
  sessions.value = [open('m1', 'coordinadora')];
  await draw(h(Composer, { mode: 'launch', project, fixedProject: true }));
  assert.ok(replyBtn(), 'one open: it can answer to it');
  await draw(h(Composer, { mode: 'launch', project: null }));
  assert.ok(replyBtn(), 'before a project too, off with its reason');
  await act(async () => { render(null, box); });
  sessions.value = [];
});
