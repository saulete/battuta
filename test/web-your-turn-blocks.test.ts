import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, button, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ComponentChild } from 'preact';
import type { AskView, RoutineView, RunView } from '../src/shared/api.ts';

/**
 * Te toca in three groups of the Bandeja list (spec 6): «Te esperan» (only the person unblocks it),
 * «Para ver» (a result ready) and «Para luego» (set aside). Drawn in jsdom against a fake server,
 * Spanish fixed; made-up sessions and routines only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, now } = await import('../web/src/store.ts');
const { sessions, counts, projects, externalLive, projectCounts, insideProject } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { InboxWorkspace } = await import('../web/src/inbox/index.ts');
const { NavRail } = await import('../web/src/shell/NavRail.tsx');
const { Projects } = await import('../web/src/screens/Projects.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
async function draw(node: ComponentChild = h(InboxWorkspace, {})) {
  await act(async () => { render(null, box); });
  await act(async () => { render(node, box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
async function clear() { await act(async () => { render(null, box); }); }
async function settled() { for (let i = 0; i < 3; i++) await act(async () => { await settle(); }); }

const NOW = new Date(2026, 10, 13, 9, 0, 0).getTime();
const SEVEN = new Date(2026, 10, 13, 7, 0, 0).getTime();
const perm = (id: string, at: number) => ({ id, ask: 'permission', toolName: 'Bash', input: { command: 'npm test', description: 'Pasar las pruebas' }, createdAt: at }) as unknown as AskView;
const routine = { id: 'r1', name: 'Informe diario', projectPath: '/w/demo', kind: 'script', command: ['true'], schedule: '0 7 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [] } as unknown as RoutineView;
const run = (id: string, at: number, over: Partial<RunView> = {}): RunView => ({ id, routineId: 'r1', at, status: 'ok', recovered: false, seen: false, files: [{ path: 'informes/informe-2026-11-13.md', at: at + 1000 }], ...over });

function world() {
  now.value = NOW;
  location.hash = '#/your-turn';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  projects.value = [{ id: 'p1', path: '/w/demo', name: 'demo' } as (typeof projects.value)[number]];
  sessions.value = [
    summaryOf({ id: 'pide', name: 'pide-permiso', state: 'requires_action', asks: [perm('a1', NOW - 50_000)], updatedAt: NOW - 50_000 }),
    summaryOf({ id: 'fallo', name: 'se-rompio', unseen: true, lastTurnOk: false, lastTurnAt: NOW - 40_000, updatedAt: NOW - 40_000, lastText: 'No he podido compilar.' }),
    summaryOf({ id: 'acabo', name: 'ya-acabo', unseen: true, lastTurnOk: true, lastTurnAt: NOW - 30_000, updatedAt: NOW - 30_000, lastText: 'Listo: tres ficheros cambiados.' }),
    summaryOf({ id: 'aparte', name: 'la-aparte', unansweredSince: NOW - 20_000, lastTurnOk: true, lastTurnAt: NOW - 21_000, lastText: '¿Lo subo?' }),
  ];
  routinesView.value = { routines: [{ ...routine, runs: [run('run1', SEVEN), run('run2', SEVEN - 86_400_000, { later: true })] }], scheduled: [], proposals: [], attention: [run('run1', SEVEN)], later: [run('run2', SEVEN - 86_400_000, { later: true })] };
  server.routes['GET /api/sessions/*'] = (c: { path: string }) => {
    const id = c.path.split('/').pop()!;
    return { summary: sessions.value.find((s) => s.id === id) ?? summaryOf({ id }), items: [], seq: 1 };
  };
}
const block = (name: 'waiting' | 'see' | 'later') =>
  box.querySelector(`[aria-label="${name === 'waiting' ? tr('yourTurn.blockWaiting') : name === 'see' ? tr('yourTurn.blockSee') : tr('yourTurn.blockLater')}"]`);
const rowsIn = (name: 'waiting' | 'see' | 'later') => [...(block(name)?.querySelectorAll('.ds-row') ?? [])];
const titlesIn = (name: 'waiting' | 'see' | 'later') => rowsIn(name).map((c) => text(c.querySelector('.ds-row-title')));
const rowOf = (name: 'waiting' | 'see' | 'later', has: string) => rowsIn(name).find((c) => text(c).includes(has))!;

test('three groups in order, each with its heading; every row in its place', async () => {
  world();
  await draw();
  const order = [block('waiting'), block('see'), block('later')];
  assert.ok(order.every(Boolean), 'the three groups');
  assert.ok(order[0]!.compareDocumentPosition(order[1]!) & Node.DOCUMENT_POSITION_FOLLOWING);
  assert.ok(order[1]!.compareDocumentPosition(order[2]!) & Node.DOCUMENT_POSITION_FOLLOWING);
  // A heading per group, named for screen readers, with how many rows it holds.
  for (const [name, key] of [['waiting', 'yourTurn.blockWaiting'], ['see', 'yourTurn.blockSee'], ['later', 'yourTurn.blockLater']] as const) {
    const sec = block(name)!;
    assert.ok(text(sec.querySelector('.ds-group-heading-title')).startsWith(tr(key)));
    assert.equal(text(sec.querySelector('.ds-group-heading-title')).split(' · ').pop(), String(rowsIn(name).length));
  }
  assert.deepEqual(titlesIn('waiting'), ['pide-permiso', 'se-rompio'], 'a permission and a failed turn, oldest first');
  assert.deepEqual(titlesIn('see'), ['ya-acabo', 'Informe diario'], 'a turn that ended well, then what a routine left, newest first');
  assert.deepEqual(titlesIn('later'), ['la-aparte', 'Informe diario'], 'a chat left without an answer and a run set aside');
  assert.equal(box.querySelector('.unanswered'), null, 'no «Vistas sin contestar» any more');
  // The number: what asks the person to act; «Para ver» has its own; «Para luego» none.
  assert.equal(counts.value.yourTurn, 2);
  assert.equal(counts.value.toSee, 2);
  // What waits for the person cannot be set aside from its row.
  assert.equal(rowsIn('waiting').flatMap((c) => [...c.querySelectorAll('button')]).filter((b) => text(b) === tr('card.later')).length, 0);
  await clear();
});

test('«Abrir» opens what a routine left and takes it out of «Para ver»; «Para luego» sets it aside, with Deshacer', async () => {
  world();
  server.routes['POST /api/runs/run1/seen'] = () => undefined;
  server.routes['POST /api/runs/run1/later'] = () => undefined;
  await draw();
  server.calls.length = 0;
  await act(async () => { (rowOf('see', 'Informe diario') as HTMLButtonElement).click(); });
  await settled();
  await act(async () => { button(box.querySelector('.bt-turn-detail')!, tr('card.openLeft')).click(); });
  await settled();
  assert.deepEqual(server.calls.find((c) => c.path === '/api/runs/run1/seen')?.body, { seen: true });
  assert.equal(location.hash, '#/project/p1/files', 'the file, in Ficheros');
  world();
  await draw();
  server.calls.length = 0;
  await act(async () => { (rowOf('see', 'Informe diario') as HTMLButtonElement).click(); });
  await settled();
  await act(async () => { button(box.querySelector('.bt-turn-detail')!, tr('card.later')).click(); });
  await settled();
  assert.deepEqual(server.calls.find((c) => c.path === '/api/runs/run1/later')?.body, { later: true });
  // Deshacer: back to «Para ver», unseen.
  server.calls.length = 0;
  await act(async () => { await toast.value!.undo!(); });
  assert.deepEqual(server.calls.map((c) => [c.path, c.body]), [['/api/runs/run1/later', { later: false }], ['/api/runs/run1/seen', { seen: false }]]);
  toast.value = null;
  await clear();
});

test('«Para luego» on a finished turn, in its sheet, puts it aside; «Ya está» takes things out of «Para luego»', async () => {
  world();
  server.routes['POST /api/sessions/acabo/seen'] = { before: null, unanswered: null };
  server.routes['POST /api/sessions/aparte/unanswered/done'] = { before: NOW - 20_000 };
  server.routes['POST /api/runs/run2/later'] = () => undefined;
  await draw();
  server.calls.length = 0;
  await act(async () => { (rowOf('see', 'ya-acabo') as HTMLButtonElement).click(); });
  await settled();
  assert.ok(box.querySelector('.bt-session-turn'), 'the turn opens its sheet');
  await act(async () => { [...box.querySelectorAll('button')].find((b) => text(b) === tr('card.later'))!.click(); });
  await settled();
  assert.deepEqual(server.calls.find((c) => c.path === '/api/sessions/acabo/seen')?.body, { left: true });
  assert.equal(location.hash, '#/your-turn', 'it does not leave the Bandeja');
  // A chat already in «Para luego»: its «Ya está» ends it.
  world();
  await draw();
  server.calls.length = 0;
  await act(async () => { (rowOf('later', 'la-aparte') as HTMLButtonElement).click(); });
  await settled();
  await act(async () => { [...box.querySelectorAll('button')].find((b) => text(b) === tr('card.done'))!.click(); });
  await settled();
  assert.ok(server.calls.some((c) => c.path === '/api/sessions/aparte/unanswered/done'));
  // A run set aside: «Ya está» in its detail.
  await act(async () => { (rowOf('later', 'Informe diario') as HTMLButtonElement).click(); });
  await settled();
  await act(async () => { button(box.querySelector('.bt-turn-detail')!, tr('card.done')).click(); });
  await settled();
  assert.deepEqual(server.calls.find((c) => c.path === '/api/runs/run2/later')?.body, { later: false });
  toast.value = null;
  await clear();
});

test('J and K go through the three groups in order, opening each row; Enter opens the selected one', async () => {
  world();
  await draw();
  const press = async (key: string) => { await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); }); await settled(); };
  const at = () => ({ hash: location.hash, detail: text(box.querySelector('.bt-session-turn') ?? box.querySelector('.bt-turn-detail')) });
  await press('j');
  assert.equal(at().hash, '#/your-turn');
  assert.match(at().detail, /pide-permiso/, 'the permission');
  await press('j');
  assert.match(at().detail, /se-rompio/, 'the failed turn');
  await press('j');
  assert.match(at().detail, /ya-acabo/, 'the turn that ended well');
  await press('j');
  assert.equal(at().hash, '#/your-turn');
  assert.match(at().detail, /Informe diario/, 'the run to see');
  await press('j');
  assert.match(at().detail, /la-aparte/, 'the chat left without an answer');
  await press('j');
  assert.match(at().detail, /Informe diario/, 'the run set aside');
  await press('j');
  assert.match(at().detail, /Informe diario/, 'stays on the last');
  await press('k');
  assert.match(at().detail, /la-aparte/);
  await press('Enter');
  assert.match(at().detail, /la-aparte/);
  await clear();
});

test('one-letter shortcuts off (WCAG 2.1.4): no letter or number acts and no row is selected', async () => {
  world();
  appState.value = { ...appState.value!, ui: { ...appState.value!.ui, keys: { letters: false } } };
  await draw();
  const press = async (key: string) => { await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); }); };
  const before = server.calls.length;
  for (const key of ['a', 'd', '1', 'j', 'Enter']) await press(key);
  assert.equal(server.calls.length, before, 'nothing answered');
  assert.equal(location.hash, '#/your-turn', 'nothing opened');
  assert.equal(box.querySelector('.bt-session-turn'), null);
  assert.equal(box.querySelector('.bt-inbox-row--kbd'), null);
  appState.value = { ...appState.value!, ui: { ...appState.value!.ui, keys: { letters: true } } };
  await settled();
  await press('j');
  await settled();
  assert.match(text(box.querySelector('.bt-session-turn')), /pide-permiso/, 'back on, the first row opens its sheet');
  await clear();
});

test('«Para ver» lists every result; nothing waiting: no group for it, and the number is not urgent', async () => {
  now.value = NOW;
  location.hash = '#/your-turn';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  projects.value = [{ id: 'p1', path: '/w/demo', name: 'demo' } as (typeof projects.value)[number]];
  sessions.value = Array.from({ length: 12 }, (_, i) => summaryOf({ id: `ok${i}`, name: `acabo-${i}`, unseen: true, lastTurnOk: true, lastTurnAt: NOW - i * 1000, updatedAt: NOW - i * 1000 }));
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [], later: [] };
  await draw();
  assert.equal(block('waiting'), null);
  assert.equal(block('later'), null);
  assert.equal(rowsIn('see').length, 10, 'ten, and «Ver 2 más»');
  assert.equal(text(rowsIn('see')[0]!.querySelector('.ds-row-title')), 'acabo-0', 'newest first');
  assert.ok([...block('see')!.querySelectorAll('button')].some((b) => text(b) === tr('yourTurn.showMore', { n: 2 })));
  assert.equal(counts.value.yourTurn, 0, 'nothing asks the person to act');
  assert.equal(counts.value.toSee, 12);
  assert.equal(text(block('see')!.querySelector('.ds-group-heading-title')).split(' · ').pop(), '12', '«Para ver» says how many, itself');
  // The title in the Bandeja: nothing to act on, no number; nor in the rail.
  const title = box.querySelector('.bt-inbox-pane .ds-col-title')!;
  assert.equal(title.querySelector('.ds-col-count'), null);
  await draw(h('div', {}, h(InboxWorkspace, {}), h(NavRail, { collapsed: false, onToggle: () => {} })));
  const inboxItem = () => box.querySelector<HTMLButtonElement>('.bt-rail-item')!;
  assert.equal(inboxItem().getAttribute('aria-label'), tr('shell.inbox'), 'nothing waits: no number');
  assert.ok(inboxItem().querySelector('.bt-rail-icon-dot--accent'), 'not urgent: accent');
  // Something waits: urgent.
  sessions.value = [...sessions.value, summaryOf({ id: 'pide', name: 'pide', state: 'requires_action', asks: [perm('a9', NOW)], updatedAt: NOW })];
  await settled();
  assert.equal(inboxItem().getAttribute('aria-label'), tr('rail.yourTurnN', { n: 1 }));
  assert.equal(inboxItem().querySelector('.bt-rail-count')?.textContent, '1');
  await clear();
});

test('the numbers say the same thing: «Te esperan», the bell and the project count what asks the person to act; the title says it nowhere', async () => {
  world();
  // An IDE session that asks: in «Te esperan», read only, never counted, and the heading says so.
  externalLive.value = [{ id: 'ide1', pid: 1, status: 'waiting', cwd: '/w/demo', name: 'en-el-ide', entrypoint: 'claude-vscode', pending: null }];
  await draw();
  assert.ok(rowOf('waiting', 'en-el-ide'), 'shown');
  assert.equal(text(rowOf('waiting', 'en-el-ide').querySelector('.ds-type-label')), 'Ver', 'read only is «Ver», as a turn to look at');
  assert.equal(rowsIn('waiting').length, 3);
  const head = block('waiting')!.querySelector('.ds-group-heading')!;
  assert.equal(text(head.querySelector('.ds-group-heading-title')).split(' · ').pop(), '2', 'the IDE row is not counted');
  assert.match(text(head), new RegExp(tr('yourTurn.readOnlyN', { n: 1 }).replace('+', '\\+')), 'it says what it leaves out');
  assert.equal(counts.value.yourTurn, 2);
  assert.equal(projectCounts('/w/demo').yourTurn, 2, 'its project, the same');
  const tab = () => box.querySelector('.bt-inbox-pane .ds-col-title')!;
  assert.equal(tab().querySelector('.ds-col-count'), null, 'the number once, in «Te esperan»');
  assert.equal(text(tab()), 'Te toca');
  // Nothing waiting, two to see: the title has no number; «Para ver» says 2.
  externalLive.value = [];
  sessions.value = sessions.value.filter((s) => s.id === 'acabo' || s.id === 'aparte');
  await settled();
  assert.equal(block('waiting'), null);
  assert.equal(tab().querySelector('.ds-col-count'), null);
  assert.equal(text(block('see')!.querySelector('.ds-group-heading-title')).split(' · ').pop(), '2');
  await clear();
});

test('a project’s numbers count a scheduled message that gave up and a trusted-repository decision', async () => {
  world();
  sessions.value = sessions.value.filter((s) => s.id === 'acabo');
  routinesView.value = { routines: [], scheduled: [{ id: 'm1', sessionId: 'acabo', text: 'hola', at: NOW - 1000, createdAt: NOW - 2000, attempts: 3 }], proposals: [], attention: [], later: [] };
  const { repoTrustPending } = await import('../web/src/routines.ts');
  repoTrustPending.value = [{ projectPath: '/w/demo', routines: [{ id: 'r1', name: 'Informe diario' }] } as unknown as (typeof repoTrustPending.value)[number]];
  assert.deepEqual(projectCounts('/w/demo'), { active: 1, yourTurn: 2, toSee: 1 });
  assert.equal(counts.value.yourTurn, 2, 'and the bell');
  repoTrustPending.value = [];
  await clear();
});

test('a project’s number in Proyectos: urgent only with something in «Te esperan»', async () => {
  world();
  sessions.value = sessions.value.filter((s) => s.id === 'acabo');
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [], later: [] };
  projects.value = [{ id: 'p1', path: '/w/demo', name: 'demo', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: NOW } as (typeof projects.value)[number]];
  assert.deepEqual(projectCounts('/w/demo'), { active: 1, yourTurn: 0, toSee: 1 });
  await draw(h(Projects, {}));
  const card = () => [...box.querySelectorAll('.pcard-head')].find((x) => text(x).includes('demo'))!;
  assert.ok(card().querySelector('.count'), 'only to see: neutral');
  assert.equal(card().querySelector('.badge'), null);
  sessions.value = [...sessions.value, summaryOf({ id: 'pide', name: 'pide', state: 'requires_action', asks: [perm('a9', NOW)], updatedAt: NOW })];
  await settled();
  assert.equal(projectCounts('/w/demo').yourTurn, 1);
  assert.ok(card().querySelector('.badge'), 'something waits: urgent');
  await clear();
});

test('each row says on the right what the person does; «Te esperan» goes by it, and only what stops a session is bold', async () => {
  world();
  // A routine that failed hours ago: older than the permission, but below it.
  routinesView.value = { ...routinesView.value, attention: [...routinesView.value.attention, run('run3', SEVEN - 3_600_000, { status: 'failed' })] };
  await draw();
  assert.deepEqual(titlesIn('waiting'), ['pide-permiso', 'Informe diario', 'se-rompio'], 'answer first; then what to fix, the oldest first');
  const label = (block: 'waiting' | 'see' | 'later', has: string) => text(rowOf(block, has).querySelector('.ds-type-label'));
  assert.equal(label('waiting', 'pide-permiso'), tr('inbox.action.answer'));
  assert.equal(label('waiting', 'se-rompio'), tr('inbox.action.fix'));
  assert.equal(label('waiting', 'Informe diario'), tr('inbox.action.fix'));
  assert.equal(label('see', 'ya-acabo'), 'Ver', 'a turn that ended well is to look at, not «Entregable»');
  assert.equal(label('later', 'la-aparte'), 'Ver');
  assert.deepEqual(rowsIn('waiting').filter((r) => r.classList.contains('is-unread')).map((r) => text(r.querySelector('.ds-row-title'))), ['pide-permiso']);
  assert.equal(rowsIn('see').filter((r) => r.classList.contains('is-unread')).length, 0, 'results are never bold');
  // The time is always beside the label.
  for (const r of [...rowsIn('waiting'), ...rowsIn('see')]) assert.ok(r.querySelector('.bt-inbox-side .ds-num'), 'its time in the column of times');
  await clear();
});

test('«Listo con todas» empties «Para ver» in one gesture: turns seen, a routine’s runs seen; Deshacer brings them back', async () => {
  world();
  routinesView.value = { ...routinesView.value, attention: [run('run1', SEVEN), run('run0', SEVEN - 3_600_000)] };
  server.routes['POST /api/sessions/acabo/seen'] = { before: NOW - 30_000, unanswered: null };
  server.routes['POST /api/sessions/acabo/seen/restore'] = () => undefined;
  server.routes['POST /api/runs/run1/seen'] = () => undefined;
  server.routes['POST /api/runs/run0/seen'] = () => undefined;
  await draw();
  assert.match(text(rowOf('see', 'Informe diario')), new RegExp(tr('yourTurn.routineTimes', { n: 2 })), 'one row for the routine, «×2»');
  server.calls.length = 0;
  await act(async () => { [...block('see')!.querySelectorAll('button')].find((b) => text(b) === tr('yourTurn.allDone'))!.click(); });
  await settled();
  assert.deepEqual(server.to('POST /api/sessions/acabo/seen').map((c) => c.body), [{}]);
  assert.deepEqual(server.calls.filter((c) => c.path.startsWith('/api/runs/')).map((c) => [c.path, c.body]).sort(), [['/api/runs/run0/seen', { seen: true }], ['/api/runs/run1/seen', { seen: true }]]);
  server.calls.length = 0;
  await act(async () => { await toast.value!.undo!(); });
  assert.ok(server.calls.some((c) => c.path === '/api/sessions/acabo/seen/restore'));
  assert.deepEqual(server.calls.filter((c) => c.path.startsWith('/api/runs/')).map((c) => c.body), [{ seen: false }, { seen: false }]);
  toast.value = null;
  await clear();
});

test('a routine that asks says so, and a recipe that could not start is not «a routine that failed»', async () => {
  world();
  routinesView.value = { ...routinesView.value, attention: [run('asks', SEVEN, { status: 'asked' }), run('rc', SEVEN, { status: 'failed', error: 'recipe-off', files: [] })] };
  await draw();
  const rows = rowsIn('waiting').filter((r) => text(r).includes('Informe diario'));
  assert.equal(rows.length, 2);
  const asks = rows.find((r) => text(r).includes(tr('card.kind.runAsked')))!;
  assert.equal(text(asks.querySelector('.ds-type-label')), tr('inbox.action.answer'), 'something that asks is answered');
  assert.equal(rowsIn('waiting')[0], asks, 'and goes first');
  assert.ok(rows.some((r) => text(r).includes(tr('card.kind.recipeNotStarted'))));
  assert.ok(!rows.some((r) => text(r).includes(tr('card.kind.runFailed'))));
  await clear();
});

test('the bell names the sessions that wait and says how many more things wait in the Bandeja; results are not in it', async () => {
  world();
  routinesView.value = { ...routinesView.value, scheduled: [{ id: 'm1', sessionId: 'acabo', text: 'hola', at: NOW - 1000, createdAt: NOW - 2000, attempts: 3 }] };
  const { Topbar } = await import('../web/src/shell/Topbar.tsx');
  await draw(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }));
  const bell = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? '').includes(tr('rail.yourTurn')))!;
  assert.match(text(bell), /3/, 'two sessions and a scheduled message that gave up');
  await act(async () => { bell.click(); });
  await settled();
  const pop = text(box.querySelector(`[role="dialog"][aria-label="${tr('rail.yourTurn')}"]`));
  assert.match(pop, /pide-permiso/);
  assert.match(pop, /se-rompio/);
  assert.doesNotMatch(pop, /ya-acabo/, 'a finished turn is to see, not in the bell');
  assert.match(pop, new RegExp(tr('shell.morePendingOne')));
  await clear();
});

test('an outside session belongs to a project by its folder, with either separator, never by a longer name', () => {
  assert.equal(insideProject('/w/demo', '/w/demo'), true);
  assert.equal(insideProject('/w/demo', '/w/demo/sub'), true);
  assert.equal(insideProject('C:\\w\\demo', 'C:\\w\\demo\\sub'), true);
  assert.equal(insideProject('/w/demo', '/w/demo2'), false);
});

test('a newer published version waits in «Avisos», at the foot, never in «Para ver» and never counted', async () => {
  const { release } = await import('../web/src/release.ts');
  world();
  sessions.value = sessions.value.filter((s) => s.id === 'acabo');
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [], later: [] };
  release.value = {
    mode: 'app', enabled: true, off: null, canSwitch: true, running: '0.3.0', checkedAt: NOW, checking: false, result: 'found', failedHere: null, damaged: null, dismissed: null,
    available: { version: '0.3.1', date: '2026-11-13T08:00:00.000Z', notes: { es: 'Novedades', en: 'News' }, url: 'https://github.com/saulete/battuta/releases/tag/v0.3.1', action: 'notify' },
  };
  const { ReleaseNotesDialog } = await import('../web/src/components/ReleaseTurnCard.tsx');
  await act(async () => { render(null, box); });
  await act(async () => { render(h('div', {}, h(InboxWorkspace, {}), h(ReleaseNotesDialog, {})), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const notices = () => [...(box.querySelector(`[aria-label="${tr('yourTurn.blockNotices')}"]`)?.querySelectorAll('.ds-row') ?? [])];
  assert.equal(rowsIn('see').length, 1, 'only the finished session is to see');
  const rows = notices();
  assert.equal(rows.length, 1);
  assert.match(text(rows[0]!), /Battuta 0\.3\.1 disponible/);
  assert.ok(block('see')!.compareDocumentPosition(rows[0]!) & Node.DOCUMENT_POSITION_FOLLOWING, 'after the work');
  assert.equal(counts.value.toSee, 1, 'only the finished session counts');
  // Enter or A with the notes open never reach the rows behind.
  location.hash = '#/your-turn';
  await act(async () => { (rows[0] as HTMLButtonElement).click(); });
  await settled();
  const notes = [...box.querySelectorAll('button')].find((b) => text(b) === tr('release.notes'))!;
  await act(async () => { notes.click(); });
  assert.ok(box.querySelector('[role="dialog"][aria-modal="true"]'));
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })); });
  assert.equal(location.hash, '#/your-turn', 'nothing opened behind');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  // Only the version's row: nothing counts, no offer of notifications.
  sessions.value = [];
  await settled();
  assert.equal(notices().length, 1);
  assert.equal(counts.value.toSee, 0);
  // Hidden by this person: gone from Te toca.
  release.value = { ...release.value, dismissed: '0.3.1' };
  await settled();
  assert.equal(notices().length, 0);
  release.value = null;
  await clear();
});

test('parked worktrees and the offer of notifications are «Avisos», with their heading, not rows of «Para luego»', async () => {
  const { parkedWorktrees } = await import('../web/src/sessions.ts');
  world();
  appState.value = { ...appState.value!, notifications: 'ask' };
  parkedWorktrees.value = [{ path: '/w/demo/.wt/a', repo: '/w/demo', branch: 'rama-a', stoppedSince: NOW - 1000 } as unknown as (typeof parkedWorktrees.value)[number]];
  await draw();
  const notices = box.querySelector(`[aria-label="${tr('yourTurn.blockNotices')}"]`)!;
  assert.ok(notices, 'its own group');
  assert.ok(text(notices.querySelector('.ds-group-heading-title')).startsWith(tr('yourTurn.blockNotices')));
  assert.equal(notices.querySelectorAll('.ds-row').length, 2);
  assert.ok(text(notices).includes(tr('inbox.notifyOfferTitle')));
  assert.equal(rowsIn('later').length, 2, '«Para luego» keeps only what was set aside');
  assert.equal(counts.value.yourTurn, 2, 'and they never count');
  parkedWorktrees.value = [];
  appState.value = { ...appState.value!, notifications: 'off' };
  await clear();
});

test('a turn the model refused waits with the failed ones, in its own words, never a bare «Falló»', async () => {
  world();
  sessions.value = [summaryOf({ id: 'neg', name: 'se-nego', unseen: true, lastTurnOk: false, lastTurnRefused: true, lastTurnAt: NOW - 10_000, updatedAt: NOW - 10_000, lastText: 'No puedo con eso.' })];
  await draw();
  const row = rowOf('waiting', 'se-nego');
  assert.ok(row, 'not done: it waits for the person');
  assert.ok(text(row).includes(tr('card.kind.refused')), text(row));
  assert.ok(!text(row).includes(tr('card.kind.failed')));
  await clear();
});

test('the IDE permission card says the permission sentence', async () => {
  const { askPhrase } = await import('../web/src/components/AskCard.tsx');
  world();
  const pending = { name: 'Write', input: { file_path: '/w/demo/notas.md', content: 'hola' } };
  externalLive.value = [{ id: 'ide1', pid: 1, status: 'waiting', cwd: '/w/demo', name: 'en-el-ide', entrypoint: 'claude-vscode', pending }];
  await draw();
  const sentence = askPhrase({ ask: 'permission', toolName: pending.name, input: pending.input }, '/w/demo');
  assert.ok(sentence && sentence !== tr('card.kind.ide'), sentence);
  const row = rowOf('waiting', 'en-el-ide');
  assert.ok(text(row).includes(sentence), `the sentence of what it asks: ${text(row)}`);
  assert.ok(text(row).includes(tr('card.kind.ide')), 'and that it is answered in the IDE');
  // A file outside its folder: by its name, never a path of the system (its detail says it whole).
  const away = { name: 'Write', input: { file_path: '/private/var/folders/x9/T/notas.md', content: 'hola' }, toolCall: { kind: 'edit' as const, title: 'Write', locations: [{ path: '/private/var/folders/x9/T/notas.md' }] } };
  externalLive.value = [{ ...externalLive.value[0]!, pending: away }];
  await settled();
  const awayRow = text(rowOf('waiting', 'en-el-ide'));
  assert.ok(awayRow.includes(`notas.md (${tr('ask.outsideMark')})`), `said to be outside, never passing for a file inside: ${awayRow}`);
  assert.doesNotMatch(awayRow, /\/private|\/var\//, 'never the system\'s path');
  // Hoy, with this one first (no other session waits), says the same.
  const kept = sessions.value;
  sessions.value = [];
  const { TodayCover } = await import('../web/src/inbox/today/TodayCover.tsx');
  const today = document.createElement('div');
  document.body.append(today);
  await act(async () => { render(h(TodayCover, { onActivate: () => {}, onOpenGuide: () => {} }), today); });
  await settled();
  const first = text(today.querySelector('.bt-today-first'));
  assert.ok(first.includes(`notas.md (${tr('ask.outsideMark')})`), first);
  assert.doesNotMatch(first, /\/private|\/var\//);
  await act(async () => { render(null, today); });
  today.remove();
  sessions.value = kept;
  // Without what it asks known: that it asks, in the IDE.
  externalLive.value = [{ ...externalLive.value[0]!, pending: null }];
  await settled();
  assert.ok(text(rowOf('waiting', 'en-el-ide')).includes(tr('outside.askedInIde')));
  externalLive.value = [];
  await clear();
});
