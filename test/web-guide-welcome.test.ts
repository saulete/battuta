import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES, type Call, type Routes } from './web-dom.ts';
import { until } from './until.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { ProjectView } from '../src/shared/api.ts';

// The Guía launches from the standard box (the polish list, «Guía»): Mi Espacio chosen
// in the box's own project menu, no fixed «En Mi Espacio» badge, its suggestions around the box.

const DEV_MODULES = { profile: 'development' as const, start: 'development' as const, on: MODULES.map((m) => m.id), ask: false };

let server!: ReturnType<typeof fakeServer>;
function resetServer() {
  const routes: Routes = {
    ...EMPTY_STATE_ROUTES,
    'GET /api/projects/p-space/placement': { busyBy: null, existing: [], git: false },
    'GET /api/projects/p-work/placement': { busyBy: null, existing: [], git: false },
    'POST /api/sessions': { id: 'created-1' },
    'GET /api/sessions/created-1': (c: Call) => ({
      summary: summaryOf({ id: 'created-1', name: 'Nueva', projectPath: '/w/cliente', cwd: '/w/cliente' }),
      items: [],
      seq: 1,
      _q: c.path,
    }),
  };
  server = fakeServer(routes);
}
resetServer();

const { appState, t } = await import('../web/src/store.ts');
const { catalog } = await import('../web/src/catalog.ts');
const { defaults, setProviders } = await import('../web/src/models.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { GuideWelcome } = await import('../web/src/screens/GuideWelcome.tsx');
const { toast } = await import('../web/src/toast.ts');

const proj = (over: Partial<ProjectView>): ProjectView => ({
  id: 'p', path: '/w/p', name: 'P', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 1, ...over,
});
const space = proj({ id: 'p-space', path: '/w/mi-espacio', name: 'Mi Espacio', space: true });
const work = proj({ id: 'p-work', path: '/w/cliente', name: 'Cliente ACME' });

let box: HTMLDivElement;
let created: string[] = [];
beforeEach(() => {
  resetServer();
  created = [];
  box = document.createElement('div');
  document.body.append(box);
  catalog.value = { models: [{ value: 'default', displayName: 'Default', description: '', efforts: ['low', 'medium', 'high'], auto: true }], account: null };
  sessions.value = [];
  projects.value = [space, work];
  setProviders([]);
  defaults.value = { model: null, effort: null, ultracode: false, permissionMode: 'acceptEdits', allowBypass: false, favorites: [] };
  appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: DEV_MODULES, capabilities: { openLocal: true } });
});
afterEach(async () => {
  await act(async () => { render(null, box); });
  box.remove();
});

const flush = async (rounds = 4) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await settle(); });
};
const draw = async () => {
  await act(async () => { render(h(GuideWelcome, { onSessionCreated: (id: string) => created.push(id) }), box); });
  await flush();
};
const click = async (el: Element) => {
  await act(async () => { (el as HTMLElement).click(); });
  await flush();
};
const projectButton = () => box.querySelector<HTMLButtonElement>('.bt-launch-context button[aria-haspopup="menu"]')!;

describe('the Asistente on the standard box', () => {
  it('no fixed «En Mi Espacio» badge: the box\'s project menu says where, Mi Espacio first', async () => {
    const tr = t.value;
    await draw();
    assert.doesNotMatch(text(box), /En Mi Espacio/, 'no fixed badge');
    assert.equal(box.querySelector('select'), null, 'no select of its own');
    assert.ok(box.querySelector('.bt-composer-wrap .bt-launch-card'), 'the standard launch box');
    assert.equal(text(projectButton()), 'Mi Espacio');
    assert.equal(box.querySelector('textarea')!.placeholder, tr('guide.placeholder'), 'its own words in the box');
  });

  it('it launches in the project chosen in the box, with the box\'s selectors, and opens it as before', async () => {
    await draw();
    await click(projectButton());
    const acme = [...box.querySelectorAll('[role="menuitem"]')].find((b) => text(b).includes('Cliente ACME'))!;
    await click(acme);
    assert.equal(text(projectButton()), 'Cliente ACME');
    const ta = box.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => {
      ta.value = 'Prepara el acta';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
    await click(box.querySelector('.bt-create-btn')!);
    const body = server.to('POST /api/sessions').at(-1)?.body as Record<string, unknown>;
    assert.equal(body.cwd, '/w/cliente');
    assert.equal(body.text, 'Prepara el acta');
    assert.equal(body.permissionMode, 'acceptEdits', 'the permissions the box shows');
    assert.deepEqual(created, ['created-1']);
  });

  it('a suggestion fills the box and puts the caret there', async () => {
    const tr = t.value;
    await draw();
    const card = [...box.querySelectorAll<HTMLButtonElement>('.bt-guide-card')].find((b) => text(b).includes(tr('guide.cardDocTitle')))!;
    await click(card);
    const ta = box.querySelector<HTMLTextAreaElement>('textarea')!;
    assert.equal(ta.value, tr('guide.cardDocPrompt'));
    assert.equal(document.activeElement, ta);
  });

  it('without Mi Espacio: «Crear Mi Espacio» chooses it in the box and leaves the focus in the text', async () => {
    const tr = t.value;
    projects.value = [work];
    server.routes['POST /api/first-time'] = { ...space, firstTime: { ask: false, parent: '/w', parentHasContent: false } };
    server.routes['GET /api/projects'] = [space, work];
    await draw();
    assert.equal(text(projectButton()), tr('launch.chooseProject'), 'nothing chosen yet');
    const create = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b).includes(tr('guide.createMySpace')))!;
    await act(async () => { create.focus(); });
    await click(create);
    assert.equal(server.to('POST /api/first-time').length, 1);
    assert.equal(text(projectButton()), 'Mi Espacio', 'the box goes there now');
    await until(async () => { await flush(1); return document.activeElement === box.querySelector('textarea'); }, 'the focus in the box, not dropped with the button that went away');
  });

  it('without Mi Espacio, a parent that cannot be used is named as it is', async () => {
    const tr = t.value;
    projects.value = [work];
    const parent = '/w/Battuta-workspace';
    appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: DEV_MODULES, capabilities: { openLocal: true }, firstTime: { ask: false, parent, parentHasContent: false } });
    server.routes['POST /api/first-time'] = () => failure(409, 'bad-parent');
    await draw();
    const create = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b).includes(tr('guide.createMySpace')))!;
    await click(create);
    assert.equal(toast.value?.text, tr('firstTime.badParent', { folder: parent }));
    assert.ok(toast.value?.text.includes(parent), toast.value?.text);
  });

  it('no assistant ready: the box\'s notice, once', async () => {
    const tr = t.value;
    appState.value = stateOf({ lang: 'es', ready: [], modules: DEV_MODULES });
    await draw();
    const said = text(box).split(tr('launch.noAssistant')).length - 1;
    assert.equal(said, 1, 'one notice');
    assert.ok(box.querySelector('.bt-launch-none'), 'the common one');
  });
});
