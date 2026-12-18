import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { button, failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { AutomationView } from '../src/shared/api.ts';

/**
 * «Pedir un cambio» from Rutinas (spec 6, piece 2): another draft open in that session is named
 * before it is replaced, and «no» leaves it; the folder's trust answer goes with the request (never a
 * loop); and the tab shows the routine, never the old draft's form.
 */
const server = fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState, t, routeId, route, routeQuery } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Routines } = await import('../web/src/screens/routines/index.ts');
const { confirmState, resetConfirms } = await import('../web/src/confirm.ts');
const { folderTrustAsk } = await import('../web/src/folder-trust.ts');
const { automationDrafts, automationViews } = await import('../web/src/automation.ts');
const { draftOfAutomation } = await import('../web/src/builder/routine-builder.ts');
const tr = t.value;
appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: { profile: 'office', start: 'office', on: ['routines'], ask: false } });

const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); };
const r = { id: 'r1', name: 'Resumen semanal', projectPath: '/w/notas', kind: 'ai' as const, prompt: 'Resume la semana.', schedule: '0 9 * * 1', missed: 'once' as const, notify: 'files' as const, paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [] };
const routineView: AutomationView = {
  sessionId: 'sc',
  draft: { form: { projectPath: '/w/notas', name: 'Resumen semanal', kind: 'text', prompt: 'Resume la semana.', schedule: '0 9 * * 1', notify: 'files', missed: 'once', where: 'main' }, proposal: null, savedAt: 5, trials: [] },
  creations: [{ kind: 'routine', id: 'r1', name: 'Resumen semanal' }],
};
server.routes['GET /api/routines'] = { routines: [r], scheduled: [], proposals: [], attention: [] };
server.routes['GET /api/sessions/sc/automation'] = routineView;

async function open() {
  route.value = 'routines';
  routeId.value = 'r-r1';
  // The routine's Ajustes, where its ✦ door is now: the tab itself is tested in web-routine-settings.
  routeQuery.value = new URLSearchParams('tab=settings');
  await act(async () => { render(h(Routines, {}), box); });
  await flush();
}
const changes = () => server.to('POST /api/routines/r1/change').map((c) => c.body as { replace?: boolean; folderTrust?: string });
/** The routine's ✦ door, in Ajustes. */
async function aiButton(): Promise<HTMLButtonElement> {
  return button(box, tr('routines.settings.improve'));
}

afterEach(async () => {
  await act(async () => { render(null, box); });
  resetConfirms();
  server.calls.length = 0;
  automationDrafts.value = {};
  automationViews.value = {};
});

test('another draft open there is named before it is replaced; «no» touches nothing', async () => {
  // A stale form in this browser, from the draft that was open there.
  automationDrafts.value = { sc: { ...draftOfAutomation(null, '/w/notas'), name: 'Otra cosa', prompt: 'lo que había' } };
  server.routes['POST /api/routines/r1/change'] = failure(409, 'draft-open', { mine: 'Otra cosa', theirs: 'Resumen semanal' });
  await open();
  await act(async () => { (await aiButton()).click(); });
  await flush();
  assert.equal(confirmState.value?.title, tr('builder.automate.replaceTitle'));
  assert.match(String(confirmState.value?.body), /Otra cosa/);
  assert.match(String(confirmState.value?.body), /Resumen semanal/);
  await act(async () => { const c = confirmState.value!; confirmState.value = null; c.onNo?.(); });
  await flush();
  assert.deepEqual(changes(), [{}], 'asked once, never replaced');
  assert.equal(automationDrafts.value.sc?.name, 'Otra cosa', 'and its form stays as it was');
  assert.notEqual(location.hash, '#/session/sc');
});

test('«sí» replaces it, and the tab shows the routine, not the old draft', async () => {
  automationDrafts.value = { sc: { ...draftOfAutomation(null, '/w/notas'), name: 'Otra cosa', prompt: 'lo que había' } };
  let calls = 0;
  server.routes['POST /api/routines/r1/change'] = () => (++calls === 1 ? failure(409, 'draft-open', { mine: 'Otra cosa', theirs: 'Resumen semanal' }) : { sessionId: 'sc' });
  await open();
  await act(async () => { (await aiButton()).click(); });
  await flush();
  await act(async () => { const c = confirmState.value!; confirmState.value = null; await c.onYes(); });
  await flush();
  assert.deepEqual(changes(), [{}, { replace: true }]);
  assert.equal(automationDrafts.value.sc?.name, 'Resumen semanal', 'the routine in the form');
  assert.equal(automationDrafts.value.sc?.prompt, 'Resume la semana.');
  assert.equal(location.hash, '#/session/sc?from=routines%3Ar-r1');
});

test('a folder that needs trust asks once, and «abrir sin sus ajustes» goes with the request: no loop', async () => {
  const view = { folder: '/w/notas', trusted: false, decided: false, files: [{ path: '.claude/settings.json', hash: 'h1', runs: ['hooks'] }] };
  let calls = 0;
  server.routes['POST /api/routines/r1/change'] = () => (++calls === 1 ? failure(409, 'folder-trust', { trust: view }) : { sessionId: 'sc' });
  await open();
  await act(async () => { (await aiButton()).click(); });
  await flush();
  assert.ok(folderTrustAsk.value, 'the trust dialog');
  await act(async () => { folderTrustAsk.value!.resolve('without'); });
  await flush();
  assert.deepEqual(changes(), [{}, { folderTrust: 'without' }], 'the answer goes with it, once');
  assert.equal(location.hash, '#/session/sc?from=routines%3Ar-r1');
});

test('one «Mejorarla con IA» in Ajustes: no inline form and no separate «Pedir un cambio»; it never says it spends, since it never does', async () => {
  await open();
  await aiButton();
  const labels = [...box.querySelectorAll('button')].map((x) => x.textContent ?? '');
  assert.equal(labels.filter((x) => x === tr('routines.settings.improve')).length, 1, 'one «Mejorarla con IA»');
  assert.equal(labels.includes(tr('automate.canvas.editWithAi')), false, 'no second «Editar con IA» in the header');
  assert.equal(labels.includes(tr('routines.askChange')), false, 'no «Pedir un cambio»');
  assert.doesNotMatch(box.textContent ?? '', /tiene coste/, 'nothing said about spending');
  await act(async () => { (await aiButton()).click(); });
  await flush();
  assert.equal(changes().length, 1, 'it opens the session with its form');
  assert.equal(box.querySelector('form.rt-edit'), null, 'never a form in Rutinas');
});

test('a double click on «Mejorarla con IA» opens one session: the button is off while it goes', async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  server.routes['POST /api/routines/r1/change'] = async () => { await held; return { sessionId: 'sc' }; };
  await open();
  const b = await aiButton();
  await act(async () => { b.click(); });
  await act(async () => { b.click(); });
  assert.equal(b.hasAttribute('disabled'), true, 'off while its request goes');
  release();
  await flush();
  assert.equal(changes().length, 1, 'one request, one session');
});

test('a routine whose folder is gone or forbidden says what to do, and «Crear una nueva en otro proyecto» opens a new session there', async () => {
  for (const reason of ['gone', 'forbidden'] as const) {
    server.routes['POST /api/routines/r1/change'] = failure(409, 'routine-folder', { reason, path: '/w/notas', kind: 'ai' });
    await open();
    await act(async () => { (await aiButton()).click(); });
    await flush();
    const asked = confirmState.value;
    assert.ok(asked, `a notice, not a toast (${reason})`);
    assert.equal(asked.title, tr('routines.folderOut.title'));
    assert.match(asked.body, /\/w\/notas/, 'the folder named');
    assert.match(asked.body, new RegExp(tr(reason === 'gone' ? 'routines.folderOut.gone' : 'routines.folderOut.forbidden', { path: '/w/notas' }).slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(asked.action, tr('routines.folderOut.newElsewhere'));
    await act(async () => { const c = confirmState.value!; confirmState.value = null; await c.onYes(); });
    await flush();
    assert.match(location.hash, /^#\/routines\/new/, 'the empty canvas, where the person picks the project');
    await act(async () => { render(null, box); });
    location.hash = '#/routines/r-r1?tab=settings';
  }
});

test('a script routine whose folder is gone says its order is made again in the new folder', async () => {
  server.routes['POST /api/routines/r1/change'] = failure(409, 'routine-folder', { reason: 'gone', path: '/w/notas', kind: 'script' });
  await open();
  await act(async () => { (await aiButton()).click(); });
  await flush();
  const asked = confirmState.value;
  assert.ok(asked);
  assert.ok(asked.body.includes(tr('routines.folderOut.script')), 'the script line');
  // «no» leaves everything as it was.
  await act(async () => { const c = confirmState.value!; confirmState.value = null; c.onNo?.(); });
  await flush();
  assert.equal(location.hash.startsWith('#/new'), false);
});

test('a paused routine says it is paused in its small line, never an hour it will not run at', async () => {
  server.routes['GET /api/routines'] = { routines: [{ ...r, paused: true, next: null, upcoming: Date.now() + 864e5 }], scheduled: [], proposals: [], attention: [] };
  try {
    await open();
    const row = box.querySelector('.rt-item');
    assert.ok(row, 'its row');
    assert.ok(text(row!.querySelector('.rt-item-facts')!).startsWith(tr('routines.groupName.paused')), 'paused, then its project');
  } finally { server.routes['GET /api/routines'] = { routines: [r], scheduled: [], proposals: [], attention: [] }; }
});

test('«Cómo se crea una rutina» names what is there today: no «Convertir en rutina» or «Rutina» button', async () => {
  const { makeT } = await import('../src/shared/i18n/t.ts');
  await open();
  await act(async () => { (box.querySelector('.rt-how-toggle') as HTMLButtonElement).click(); });
  assert.ok(text(box.querySelector('.rt-how-text')).includes(tr('session.automateMenu')), 'it names «Automatizar»');
  for (const lang of ['es', 'en'] as const) {
    const all = ['howLead', 'howOr', 'howEnd'].map((k) => makeT(lang)(`routines.${k}` as never)).join(' ');
    assert.doesNotMatch(all, lang === 'es' ? /Convertir en rutina|«Rutina»/ : /Turn into a routine|«Routine»/);
  }
});
