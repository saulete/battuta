import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { until } from './until.ts';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { claudeTool } from './claude-tool.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * The control room drawn (issue 189): each tile with its dot, name, project, whom it answers to or
 * how many answer to it, how long it has worked or waited, what it does now and its cost; the one
 * that waits carries its question to answer there, with the same component as Te toca, and a short
 * box sends a message to the session through today's route. An outside session has no box. With a
 * project chosen, «× project» goes back to all and a link opens its page. Drawn in jsdom.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/sessions/*': () => ({}) });
const { appState, now } = await import('../web/src/store.ts');
const { sessions, projects, externalLive } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ControlRoom } = await import('../web/src/components/ControlRoom.tsx');
const box = document.createElement('div');
document.body.append(box);

const MIN = 60_000;
const NOW = 1_700_000_000_000;
const shop: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 1, lastActivity: NOW };
const at = (id: string, s: Partial<SessionSummary> = {}) => summaryOf({ id, name: id, projectPath: '/w/tienda', cwd: '/w/tienda', createdAt: 1, lastTurnAt: NOW - 100 * MIN, ...s });
const asking = (id: string, minutes: number, s: Partial<SessionSummary> = {}) => at(id, {
  state: 'requires_action',
  asks: [{ id: `a-${id}`, ask: 'permission', ...claudeTool('Bash', { command: 'npm test' }), toolName: 'Bash', rule: 'Bash(npm test)', acceptEdits: false, createdAt: NOW - minutes * MIN }],
  ...s,
});
const opened: string[] = [];
async function draw(project: ProjectView | null = null, lang: 'es' | 'en' = 'es') {
  appState.value = stateOf({ lang });
  now.value = NOW;
  projects.value = [shop];
  await act(async () => { render(h(ControlRoom, { project, onOpen: (kind: string, id: string) => { opened.push(`${kind}:${id}`); } }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const tile = (name: string) => [...box.querySelectorAll<HTMLElement>('.bt-room-tile')].find((x) => text(x.querySelector('.bt-room-tile-name')) === name)!;
beforeEach(() => { externalLive.value = []; opened.length = 0; server.calls.length = 0; });

test('a team: its coordinator\'s own tile on top, each child indented under it; a working tile says how long, what it does and its cost', async () => {
  sessions.value = [
    at('jefa', { state: 'running', busySince: NOW - 41 * MIN }),
    at('textos', { parentId: 'jefa', state: 'running', busySince: NOW - 14 * MIN, totalCostUsd: 0.31, activity: { id: 't1', ...claudeTool('Edit', { file_path: '/w/tienda/src/es.json', old_string: 'a', new_string: 'b' }) } }),
    at('pruebas', { parentId: 'jefa', state: 'running', busySince: NOW - 9 * MIN }),
    at('suelta', { state: 'running', busySince: NOW - 5 * MIN }),
  ];
  await draw();
  const team = box.querySelector('.bt-room-team')!;
  assert.equal(team.querySelector('.bt-room-group-title'), null, 'its coordinator\'s own tile heads the tree: no title over it');
  assert.deepEqual([...team.querySelectorAll('.bt-room-tile-name')].map((x) => text(x)), ['jefa', 'textos', 'pruebas'], 'the coordinator first, then its tree');
  assert.ok(team.querySelector('.bt-room-children > li')!.querySelector('.bt-room-kids'), 'its children, indented under it');
  const t = tile('textos');
  assert.ok(t.querySelector('.bt-room-dot'), 'its dot');
  assert.ok(tile('textos').closest('.bt-room-kids'), 'under its coordinator, in the nested list');
  assert.doesNotMatch(text(t.querySelector('.bt-room-tile-sub')), /tienda|responde a/, 'in its team: neither its project (the same) nor whom it answers to (the title)');
  assert.match(text(t.querySelector('.bt-room-tile-time')), /14 min/);
  assert.match(text(t.querySelector('.bt-room-lines')), /es\.json/, 'what it does');
  assert.match(text(t.querySelector('.bt-room-cost')), /0[,.]31/);
  assert.match(text(tile('jefa')), /2 le responden/);
  assert.equal(tile('suelta').querySelector('.bt-room-tile-sub'), null, 'in its project\'s column: no need to repeat it');
  assert.equal(tile('suelta').closest('.bt-room-team'), null, 'a team of one, out of the frame');
  await act(async () => { tile('textos').querySelector<HTMLButtonElement>('.bt-room-tile-name')!.click(); });
  assert.deepEqual(opened, ['session:textos'], 'the tile opens its session');
});

test('the one that waits: first, amber, with its question answered there and the box to answer in words', async () => {
  sessions.value = [at('trabaja', { state: 'running', busySince: NOW - 5 * MIN }), asking('pide', 6)];
  await draw();
  const names = [...box.querySelectorAll('.bt-room-tile-name')].map((x) => text(x));
  assert.deepEqual(names, ['pide', 'trabaja'], 'what waits first');
  const t = tile('pide');
  assert.ok(t.classList.contains('is-waiting'));
  assert.match(text(t.querySelector('.bt-room-tile-time')), /te espera 6 min/);
  assert.match(text(t), /npm test/, 'what it asks');
  const allow = [...t.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Permitir una vez')!;
  assert.ok(allow, 'the same answers as Te toca');
  await act(async () => { allow.click(); });
  await settle();
  assert.equal(server.to('POST /api/sessions/pide/asks/a-pide').length, 1, 'answered through today\'s route');
  const field = t.querySelector<HTMLInputElement>('input.bt-room-box-input')!;
  assert.equal(field.getAttribute('placeholder'), 'O contesta con tus palabras…');
  assert.equal(field.getAttribute('aria-label'), 'Mensaje para pide', 'the name is the label, never the placeholder');
});

test('a request without a rule does not offer «Permitir siempre»', async () => {
  sessions.value = [at('sin-regla', {
    state: 'requires_action',
    asks: [{ id: 'a-sin-regla', ask: 'permission', ...claudeTool('Bash', { command: 'node scripts/test.ts' }), toolName: 'Bash', rule: null, acceptEdits: false, createdAt: NOW }],
  })];
  await draw();
  const labels = [...tile('sin-regla').querySelectorAll<HTMLButtonElement>('button')].map((b) => text(b));
  assert.ok(labels.includes('Permitir una vez'));
  assert.ok(labels.includes('Denegar'));
  assert.equal(labels.includes('Permitir siempre'), false, 'the card offers only what the request admits');
});

test('a session that has just answered keeps its tile until it is read: «1 sesión para ver», when it ended, and its box', async () => {
  sessions.value = [at('acabo', { unseen: true, lastTurnOk: true, lastTurnAt: NOW - 2 * MIN })];
  await draw();
  const t = tile('acabo');
  assert.match(text(box.querySelector('.bt-room-head')), /1 sesión para ver/);
  assert.match(text(t.querySelector('.bt-room-tile-time')), /acabó hace 2 min/);
  assert.equal(t.classList.contains('is-waiting'), false, 'a calm tile, not the amber of one that blocks you');
  assert.ok(t.querySelector('form'), 'the box, to answer it');
  sessions.value = [at('acabo', { unseen: false, lastTurnOk: true, lastTurnAt: NOW - 2 * MIN })];
  await draw();
  assert.equal(tile('acabo'), undefined, 'read, it goes');
});

test('the short box sends a message to the session, as its own box does, and empties', async () => {
  sessions.value = [at('trabaja', { state: 'running', busySince: NOW - 5 * MIN })];
  await draw();
  const t = tile('trabaja');
  const field = t.querySelector<HTMLInputElement>('input.bt-room-box-input')!;
  assert.equal(field.getAttribute('aria-label'), 'Mensaje para trabaja');
  assert.equal(field.getAttribute('placeholder'), 'Escribe…', 'a line, no more');
  await act(async () => { field.value = 'revisa el caso nuevo'; field.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { t.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  const sent = server.to('POST /api/sessions/trabaja/messages');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0]!.body, { text: 'revisa el caso nuevo', mode: 'now' });
  assert.equal(t.querySelector<HTMLInputElement>('input.bt-room-box-input')!.value, '', 'emptied');
});

test('an outside session: its state in words, no box; the head counts what waits and what works', async () => {
  sessions.value = [asking('pide', 2), at('trabaja', { state: 'running', busySince: NOW - MIN })];
  externalLive.value = [{ id: 'x1', pid: 1, status: 'busy', cwd: '/w/tienda', name: 'en el IDE', entrypoint: 'claude-vscode', pending: null }] as never;
  await draw();
  const t = tile('en el IDE');
  assert.match(text(t), /trabaja en el IDE/);
  assert.equal(t.querySelector('form'), null, 'no box: it is answered where it lives');
  const head = text(box.querySelector('.bt-room-head'));
  assert.match(head, /Sesiones/);
  assert.match(head, /1 sesión te espera/);
  assert.match(head, /2 trabajando/);
});

test('a project chosen: its tiles grouped by coordinator, «× project» back to all, a link to its page', async () => {
  sessions.value = [
    at('jefa', { state: 'running', busySince: NOW - 41 * MIN }),
    at('textos', { parentId: 'jefa', state: 'running', busySince: NOW - 14 * MIN }),
    at('otra', { projectPath: '/w/blog', cwd: '/w/blog', state: 'running', busySince: NOW - MIN }),
  ];
  await draw(shop);
  assert.deepEqual([...box.querySelectorAll('.bt-room-tile-name')].map((x) => text(x)), ['jefa', 'textos']);
  assert.ok(tile('textos').closest('.bt-room-kids'), 'its child, indented under its coordinator\'s tile');
  const chip = box.querySelector<HTMLButtonElement>('.bt-room-chip')!;
  assert.match(text(chip), /tienda/);
  assert.equal(box.querySelector<HTMLAnchorElement>('a.bt-room-open-project')!.getAttribute('href'), '#/project/p1');
  await act(async () => { chip.click(); });
  assert.equal(location.hash, '#/sessions');
  // The keyboard goes to the room's title on the next frame: waited for here, or that frame lands in a
  // later test and takes its focus.
  await until(() => document.activeElement?.matches('.bt-room-title, .bt-room-strip-head') === true, 'the focus on the room\'s title');
});

test('no box where the session cannot be written to (finishing outside Battuta, or open there too); a failed send says so', async () => {
  sessions.value = [
    at('huerfana', { state: 'orphan', busySince: NOW - 5 * MIN }),
    at('fuera-tambien', { state: 'running', busySince: NOW - 4 * MIN, alsoOutside: true }),
    at('trabaja', { state: 'running', busySince: NOW - 3 * MIN }),
  ];
  await draw();
  assert.equal(tile('huerfana').querySelector('form'), null);
  assert.equal(tile('fuera-tambien').querySelector('form'), null);
  server.routes['POST /api/sessions/trabaja/messages'] = () => new Response(JSON.stringify({ error: 'stopping' }), { status: 409, headers: { 'content-type': 'application/json' } });
  const field = tile('trabaja').querySelector<HTMLInputElement>('input.bt-room-box-input')!;
  await act(async () => { field.value = 'hola'; field.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { tile('trabaja').querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.match(text(tile('trabaja').querySelector('[role="alert"]')), /va a reiniciar/, 'the box\'s own words, never a raw code');
  assert.equal(tile('trabaja').querySelector<HTMLInputElement>('input.bt-room-box-input')!.value, 'hola', 'what was written stays');
  delete server.routes['POST /api/sessions/trabaja/messages'];
});

test('«Ver el chat» on a plan opens the session the room\'s way; after answering, the focus goes to the tile\'s name', async () => {
  sessions.value = [
    at('plan', { state: 'requires_action', asks: [{ id: 'a-plan', ask: 'plan', toolName: 'ExitPlanMode', input: { plan: 'Hacer A y B' }, rule: null, acceptEdits: false, createdAt: NOW - MIN }] }),
    asking('espera', 2),
  ];
  await draw();
  const revise = [...tile('plan').querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Ver el chat')!;
  await act(async () => { revise.click(); });
  assert.deepEqual(opened, ['session:plan'], 'through the room, which keeps its project and its way back');
  const allow = [...tile('espera').querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Permitir una vez')!;
  allow.focus();
  await act(async () => { allow.click(); });
  // The focus moves once the answer is back and the tile drawn again: waited for, not a fixed number of turns.
  await until(async () => { await act(async () => { await settle(); }); return document.activeElement === tile('espera').querySelector('.bt-room-tile-name'); }, 'the focus on the tile\'s name');
  assert.equal(document.activeElement, tile('espera').querySelector('.bt-room-tile-name'), 'never left on the page');
});

test('the headings go in order: the room h2, a project\'s column h3 and its tiles h4; with a project chosen the tiles are h3; a team whose coordinator is elsewhere takes a title above them', async () => {
  sessions.value = [at('jefa', { state: 'running', busySince: NOW - 41 * MIN }), at('textos', { parentId: 'jefa', state: 'running', busySince: NOW - 14 * MIN }), at('suelta', { state: 'running', busySince: NOW - MIN })];
  const levels = (n: string) => tile(n).querySelector('.bt-room-tile-title')!.tagName;
  await draw();
  assert.equal(box.querySelector('.bt-room-col-title')!.tagName, 'H3');
  assert.equal(box.querySelector('.bt-room-group-title'), null, 'the coordinator\'s own tile heads its tree: no title over it');
  assert.deepEqual(['jefa', 'textos', 'suelta'].map(levels), ['H4', 'H4', 'H4']);
  await draw(shop);
  assert.equal(box.querySelector('.bt-room-col-title'), null, 'its project already has the head and the chip');
  assert.deepEqual(['jefa', 'textos', 'suelta'].map(levels), ['H3', 'H3', 'H3']);
  // Its coordinator in another project: its team takes a title, one level above the tiles.
  sessions.value = [at('jefa-blog', { projectPath: '/w/blog', cwd: '/w/blog' }), at('aqui', { parentId: 'jefa-blog', state: 'running', busySince: NOW - 3 * MIN })];
  await draw();
  assert.equal(box.querySelector('.bt-room-group-title')!.tagName, 'H4');
  assert.equal(levels('aqui'), 'H5');
});

test('the board: a column per project, its name and its own counts; the project where something waits goes first', async () => {
  projects.value = [shop, { ...shop, id: 'p2', path: '/w/blog', name: 'blog' }];
  sessions.value = [
    at('tienda-1', { state: 'running', busySince: NOW - 5 * MIN }),
    asking('blog-espera', 2, { projectPath: '/w/blog' }),
  ];
  await draw();
  const cols = [...box.querySelectorAll<HTMLElement>('.bt-room-col')];
  assert.equal(cols.length, 2);
  assert.equal(text(cols[0]!.querySelector('.bt-room-col-title')!), 'blog', 'what waits first');
  assert.match(text(cols[0]!.querySelector('.bt-room-col-counts')!), /^1 sesión te espera$/, 'only what it has counts');
  assert.equal(text(cols[1]!.querySelector('.bt-room-col-title')!), 'tienda');
  assert.deepEqual([...cols[1]!.querySelectorAll('.bt-room-tile-name')].map((x) => text(x)), ['tienda-1'], 'each tile in one column only');
});

test('a tile\'s lines: the last things its session did, from one request when the room opens, then the live events; gone when the room goes', async () => {
  const { roomTails, roomChatEvent } = await import('../web/src/room-tails.ts');
  server.routes['GET /api/session-tails'] = () => ({ seq: 5, tails: { trabaja: [
    { kind: 'user', id: 'u1', text: 'arregla el pago', origin: 'human' },
    { kind: 'tool', id: 't1', ...claudeTool('Read', { file_path: '/w/tienda/src/pago.ts' }), running: false, result: { text: 'ok', isError: false } },
    { kind: 'tool', id: 't2', ...claudeTool('Bash', { command: 'npm test' }), running: false, result: { text: 'FAIL pago.test.ts\nmore', isError: true } },
  ] } });
  sessions.value = [at('trabaja', { state: 'running', busySince: NOW - 3 * MIN })];
  await draw();
  assert.deepEqual(server.calls.filter((c) => c.path === '/api/session-tails').map((c) => c.query.get('ids')), ['trabaja'], 'one request, for the tiles on screen');
  const lines = () => [...tile('trabaja').querySelectorAll('.bt-room-line')].map((x) => text(x));
  assert.equal(lines().length, 3);
  assert.match(lines()[0]!, /arregla el pago/);
  assert.match(lines()[1]!, /src\/pago\.ts/, 'the file, relative to the session');
  assert.ok(tile('trabaja').querySelectorAll('.bt-room-line')[2]!.classList.contains('is-error'), 'a failed call in red, with its first line');
  assert.match(lines()[2]!, /FAIL pago\.test\.ts/);
  await act(async () => { roomChatEvent('trabaja', { type: 'assistant', messageId: 'm1', blocks: [{ kind: 'text', text: 'Ya pasa.' }] } as never, 6); });
  assert.match(lines().at(-1)!, /Dice.*Ya pasa\./, 'a live event adds its line');
  await act(async () => { render(null, box); });
  assert.deepEqual(roomTails.value, {}, 'nothing kept once the room goes');
  delete server.routes['GET /api/session-tails'];
});

test('the waiting tile, short: one single-choice question as its options to choose; «Permitir siempre» small, only with a rule', async () => {
  sessions.value = [
    at('duda', { state: 'requires_action', asks: [{ id: 'a-duda', ask: 'question', toolName: 'AskUserQuestion', input: { questions: [{ question: '¿Qué base?', options: [{ label: 'SQLite', description: 'local' }, { label: 'Postgres' }] }] }, rule: null, acceptEdits: false, createdAt: NOW - MIN }] }),
    asking('pide', 2),
    asking('sin-regla', 3, { asks: [{ id: 'a-sr', ask: 'permission', ...claudeTool('Bash', { command: 'rm -rf dist' }), toolName: 'Bash', rule: null, acceptEdits: false, createdAt: NOW - 3 * MIN }] }),
  ];
  await draw();
  const buttons = (name: string) => [...tile(name).querySelectorAll<HTMLButtonElement>('button')];
  const sqlite = buttons('duda').find((b) => text(b) === 'SQLite')!;
  assert.equal(sqlite.getAttribute('data-tip'), 'local', 'its description, on hover');
  assert.ok(buttons('duda').some((b) => text(b) === 'Ver el chat'));
  await act(async () => { sqlite.click(); });
  await settle();
  const sent = server.to('POST /api/sessions/duda/asks/a-duda');
  assert.equal(sent.length, 1, 'choosing answers');
  assert.deepEqual((sent[0]!.body as { answers: unknown }).answers, { '¿Qué base?': ['SQLite'] });
  const always = buttons('pide').find((b) => text(b) === 'Permitir siempre')!;
  assert.ok(always.classList.contains('ds-btn--link') && always.classList.contains('ds-btn--sm'), 'a small link, not a third button');
  assert.equal(buttons('sin-regla').find((b) => text(b) === 'Permitir siempre'), undefined);
  assert.match(text(tile('sin-regla').querySelector('.ask-input code')), /rm -rf dist/);
});

test('an idle coordinator with a child working: its own tile, first in its team, its name opens it; grey, never counted', async () => {
  sessions.value = [at('jefa-parada'), at('trabaja', { parentId: 'jefa-parada', state: 'running', busySince: NOW - 4 * MIN })];
  await draw();
  const team = box.querySelector('.bt-room-team')!;
  assert.deepEqual([...team.querySelectorAll('.bt-room-tile-name')].map((x) => text(x)), ['jefa-parada', 'trabaja']);
  const t = tile('jefa-parada');
  assert.match(text(t.querySelector('.bt-room-tile-time')), /espera a 1/, 'it waits for the one below, as its row says');
  assert.ok(!t.querySelector('.bt-room-dot')!.className.includes('accent'), 'a grey dot: it does not work');
  assert.ok(!t.querySelector('.bt-room-dot')!.classList.contains('is-ring'));
  assert.match(text(box.querySelector('.bt-room-head')), /1 trabaja/, 'only the child counts');
  await act(async () => { t.querySelector<HTMLButtonElement>('.bt-room-tile-name')!.click(); });
  assert.deepEqual(opened, ['session:jefa-parada']);
});

test('the coordinator of another project: its team says its name in a title, which opens its session', async () => {
  sessions.value = [
    at('jefa-blog', { projectPath: '/w/blog', cwd: '/w/blog' }),
    at('aqui', { parentId: 'jefa-blog', state: 'running', busySince: NOW - 3 * MIN }),
  ];
  projects.value = [shop, { ...shop, id: 'p2', path: '/w/blog', name: 'blog' }];
  await draw();
  const name = () => box.querySelector<HTMLButtonElement>('.bt-room-group-title button.bt-room-group-name')!;
  assert.equal(text(name()), 'jefa-blog', 'its tile is in its own column: the title names it here');
  assert.equal(name().getAttribute('aria-label'), 'Abrir jefa-blog');
  assert.match(text(box.querySelector('.bt-room-group-title')), /^jefa-blog · coordinadora y las que le responden$/);
  await act(async () => { name().click(); });
  assert.deepEqual(opened, ['session:jefa-blog']);
});

test('a child in another project: in its own project\'s column, in its coordinator\'s team', async () => {
  sessions.value = [
    at('jefa', { state: 'running', busySince: NOW - 20 * MIN }),
    at('blog-hija', { parentId: 'jefa', projectPath: '/w/blog', cwd: '/w/blog', state: 'running', busySince: NOW - 4 * MIN }),
  ];
  projects.value = [shop, { ...shop, id: 'p2', path: '/w/blog', name: 'blog' }];
  appState.value = stateOf({ lang: 'es' });
  now.value = NOW;
  await act(async () => { render(h(ControlRoom, { project: null, onOpen: () => {} }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const cols = [...box.querySelectorAll<HTMLElement>('.bt-room-col')];
  assert.deepEqual(cols.map((c) => text(c.querySelector('.bt-room-col-title')!)), ['tienda', 'blog'], 'each in its project, the coordinator\'s first');
  assert.deepEqual([...cols[0]!.querySelectorAll('.bt-room-tile-name')].map((x) => text(x)), ['jefa'], 'the coordinator, alone in its column');
  const team = cols[1]!.querySelector('.bt-room-team')!;
  assert.match(text(team.querySelector('.bt-room-group-title')!), /jefa · coordinadora y las que le responden/, 'the team is titled where its member is');
  assert.deepEqual([...team.querySelectorAll('.bt-room-tile-name')].map((x) => text(x)), ['blog-hija']);
  assert.equal(tile('blog-hija').querySelector('.bt-room-tile-sub'), null, 'its column is its project: nothing to repeat');
});

test('nothing active: it says so; in English too', async () => {
  sessions.value = [at('quieta')];
  await draw();
  assert.match(text(box), /Nada te espera ni trabaja ahora/);
  sessions.value = [at('trabaja', { state: 'running', busySince: NOW - MIN })];
  await draw(null, 'en');
  assert.match(text(box.querySelector('.bt-room-head')), /Sessions/);
  assert.match(text(box.querySelector('.bt-room-head')), /1 working/);
});
