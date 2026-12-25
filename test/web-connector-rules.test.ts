import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, button, buttons, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ConnectorToolView, ConnectorView, ConnectorsView } from '../src/shared/connectors.ts';

/**
 * Ajustes › Conectores, the two screens that say and undo what a connector is allowed to do: the
 * «Permitir siempre» rule a tool carries (and «Quitar regla»), and «Quitar conector» with the key it
 * cannot recover, the rules and the projects it loses, the way out that deletes nothing, and its
 * undo. Also the name in the person's words and where its key travels.
 */

const tool = (o: Partial<ConnectorToolView> & { name: string }): ConnectorToolView => ({
  description: '', parameters: '{}', readOnly: false, decision: 'ask', approved: false, ...o,
});

const connector = (o: Partial<ConnectorView> & { name: string }): ConnectorView => ({
  kind: 'remote', source: 'added', auth: 'none', enclosed: false, enclosedNetwork: true,
  onInProject: null, mode: 'ask', running: false, tools: [], ...o,
});

const viewOf = (connectors: ConnectorView[]): ConnectorsView => ({
  catalog: [],
  connectors,
  enclosure: { available: true },
});

const crm = connector({
  name: 'crm', url: 'https://crm.example/mcp', auth: 'key',
  key: { header: 'Authorization', prefix: 'Bearer ' },
  keys: [{ field: 'header:Authorization', set: true }],
  scope: { all: true, projects: [], off: [] },
  tools: [
    tool({ name: 'leer', description: 'Lee un registro.', readOnly: true, decision: 'yes' }),
    tool({ name: 'crear', description: 'Crea un registro.', approved: true, always: [{ id: 'r-1', project: '/w/app' }] }),
  ],
});

let current = viewOf([crm]);
let removed: { view: ConnectorsView; undo?: string } | null = null;

const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/connectors': () => current,
  'POST /api/connectors': () => ({ name: 'svc-2', view: current }),
  'POST /api/connectors/crm/remove': () => removed ?? current,
  'POST /api/connector-undo/u-1': () => current,
  'POST /api/connectors/*': () => ({ view: current }),
  'POST /api/permissions/*': () => ({}),
});

const { appState, routeQuery } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ConnectorsSection } = await import('../web/src/screens/SettingsConnectors.tsx');
const { t } = await import('../web/src/store.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { toast } = await import('../web/src/toast.ts');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

const rounds = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await settle(); }); };
const show = async (name = 'crm', technical = true) => {
  appState.value = stateOf({ modules: { profile: 'custom', start: 'development', on: technical ? ['settings', 'connectors', 'terminal'] : ['settings', 'connectors'], ask: false } });
  routeQuery.value = new URLSearchParams(name ? `name=${name}` : '');
  await act(async () => { render(h(ConnectorsSection, {}), box); });
  await rounds();
};
const row = (n: string) => [...box.querySelectorAll<HTMLElement>('.cn-tools tbody tr')].find((r) => text(r).includes(n))!;
const type = async (input: HTMLInputElement, value: string) => { await act(async () => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); }); await rounds(); };

afterEach(async () => {
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  current = viewOf([crm]);
  removed = null;
  confirmState.value = null;
  toast.value = null;
});

test('a rule allowed always in a project is said on its tool, also in «Preguntar», and «Quitar regla» can be undone', async () => {
  await show();
  const crear = row('crear');
  const perm = text(crear.querySelector('.cn-tool-perm')!);
  assert.ok(perm.includes(tr('connectors.toolAsk')), perm);
  assert.ok(perm.includes(tr('connectors.toolAlwaysInline', { project: 'app' })), 'the project it was approved in');
  assert.equal(text(row('leer')).includes(tr('connectors.toolAlwaysInline', { project: 'app' })), false, 'only the tool that was approved');

  const remove = buttons(crear).find((b) => text(b) === tr('connectors.toolAlwaysRemove'))!;
  assert.ok(remove, 'with a way to take it back here');
  await act(async () => { remove.click(); });
  await rounds();
  assert.equal(server.to('POST /api/permissions/r-1/remove').length, 1, 'the same removal as Ajustes › Permisos');
  assert.equal(toast.value?.text, tr('connectors.toolAlwaysRemoved'));
  // Its «Deshacer» puts the same rule back.
  await act(async () => { await toast.value!.undo!(); });
  await rounds();
  assert.equal(server.to('POST /api/permissions/r-1/restore').length, 1);
});

test('«Quitar conector» says what is lost, offers turning it off, and «Deshacer» brings it back', async () => {
  removed = { view: viewOf([]), undo: 'u-1' };
  await show();
  await act(async () => { button(box, tr('connectors.remove')).click(); });
  await rounds();
  const q = confirmState.value!;
  assert.equal(q.action, 'Quitar conector', 'the button does not say just «Quitar»');
  assert.equal(q.danger, true);
  assert.ok(q.body.includes(tr('connectors.removeKeys')), 'the key cannot be recovered, said');
  assert.ok(q.body.includes(tr('connectors.removeRules', { rules: tr('connectors.removeRulesOne') })), q.body);
  assert.ok(q.body.includes(tr('connectors.removeWhere', { where: tr('connectors.removeWhereAll') })), q.body);
  assert.equal(q.alternative?.label, tr('connectors.removeOff'));
  // The quiet way out deletes nothing: it turns it off in every project, and its undo puts back
  // where it was on.
  const was = crm.scope;
  await act(async () => { q.alternative!.run(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors/crm/edit').at(-1)!.body, { off: true });
  assert.equal(server.to('POST /api/connectors/crm/remove').length, 0);
  assert.equal(toast.value?.text, tr('connectors.removeOffDone'));
  await act(async () => { await toast.value!.undo!(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors/crm/edit').at(-1)!.body, { scope: was });
  // And a yes removes it, with its undo. Turning it off went back to the list; the connector is
  // still there, so its detail opens again.
  await show();
  await act(async () => { button(box, tr('connectors.remove')).click(); });
  await rounds();
  await act(async () => { const c = confirmState.value!; confirmState.value = null; await c.onYes(); });
  await rounds();
  assert.equal(server.to('POST /api/connectors/crm/remove').length, 1);
  assert.equal(toast.value?.text, tr('connectors.removed'));
  assert.ok(toast.value?.undo, 'with «Deshacer»');
  await act(async () => { await toast.value!.undo!(); });
  await rounds();
  assert.equal(server.to('POST /api/connector-undo/u-1').length, 1);
});

test('a remote without a key or a rule: the question does not say what is not there', async () => {
  current = viewOf([connector({ name: 'crm', url: 'https://crm.example/mcp', scope: { all: false, projects: [], off: [] } })]);
  await show();
  await act(async () => { button(box, tr('connectors.remove')).click(); });
  await rounds();
  const q = confirmState.value!;
  assert.equal(q.body.includes(tr('connectors.removeKeys')), false);
  assert.equal(q.body.includes(tr('connectors.removeAccount')), false);
  assert.ok(q.body.includes(tr('connectors.removeRules', { rules: tr('connectors.removeRulesNone') })), q.body);
  assert.ok(q.body.includes(tr('connectors.removeWhere', { where: tr('connectors.removeWhereNone') })), q.body);
});

test('a connector with an account says its account does not come back either', async () => {
  current = viewOf([connector({ name: 'crm', url: 'https://crm.example/mcp', auth: 'oauth', signedIn: true, scope: { all: true, projects: [], off: [] } })]);
  await show();
  await act(async () => { button(box, tr('connectors.remove')).click(); });
  await rounds();
  assert.ok(confirmState.value!.body.includes(tr('connectors.removeAccount')), confirmState.value!.body);
});

test('«Dirección»: the name is in words, its id is said under it, and a turned-off button says why', async () => {
  await show('');
  await act(async () => { button(box, tr('connectors.addOther')).click(); });
  await rounds();
  await act(async () => { button(box, tr('connectors.addUrl')).click(); });
  await rounds();
  const add = () => buttons(box).find((b) => text(b) === tr('connectors.addAction'))!;
  assert.equal(add().disabled, true);
  assert.ok(text(box).includes(tr('connectors.addWhyName')), 'why it cannot add yet');
  const [name, url] = [...box.querySelectorAll<HTMLInputElement>('.cn-form input')];
  await type(name!, 'Odoo de pruebas');
  assert.ok(text(box).includes(tr('connectors.addNameHint', { id: 'odoo-de-pruebas' })), 'the id its tools will be called');
  assert.ok(text(box).includes(tr('connectors.addWhyUrl')), 'and what the address needs');
  await type(url!, 'https://svc.example/mcp');
  assert.equal(add().disabled, false);
  await type(name!, '🙂');
  assert.ok(text(box).includes(tr('connectors.addNameHint', { id: 'conector' })), 'a name with no letters still has an id');
  await type(name!, 'Odoo de pruebas');
  await act(async () => { add().click(); });
  await rounds();
  assert.equal(toast.value?.text, tr('connectors.addedAs', { id: 'svc-2' }), 'the id the server chose, not the one guessed');
});

test('a kept key says where it travels, and «Cambiar cabecera» moves it with the key pasted again', async () => {
  await show();
  const all = text(box);
  assert.ok(all.includes('Authorization'), all);
  assert.ok(all.includes('Bearer'), 'the prefix in use is shown, never the value');
  assert.equal(all.includes('tok-'), false);
  await act(async () => { button(box, tr('connectors.keyChangeHeader')).click(); });
  await rounds();
  const header = box.querySelector<HTMLInputElement>('.cn-key-header input.mono')!;
  await type(header, 'X-API-Key');
  // The prefix was never touched: it follows the header, and `X-API-Key` goes without one.
  const key = box.querySelector<HTMLInputElement>('.cn-key-header input[type="password"]')!;
  await type(key, 'k-9');
  await act(async () => { button(box, tr('connectors.keySave')).click(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors/crm/edit').at(-1)!.body, { auth: 'key', key: { header: 'X-API-Key', prefix: '', value: 'k-9' } });
  // Back to `Authorization`, still untouched: `Bearer ` again.
  await act(async () => { button(box, tr('connectors.keyChangeHeader')).click(); });
  await rounds();
  const again = box.querySelector<HTMLInputElement>('.cn-key-header input.mono')!;
  await type(again, 'Authorization');
  const keyAgain = box.querySelector<HTMLInputElement>('.cn-key-header input[type="password"]')!;
  await type(keyAgain, 'k-10');
  await act(async () => { button(box, tr('connectors.keySave')).click(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors/crm/edit').at(-1)!.body, { auth: 'key', key: { header: 'Authorization', prefix: 'Bearer ', value: 'k-10' } });
});

test('«Permitir todo» is the connector\'s, not a rule of each tool: its rows do not offer «Quitar regla»', async () => {
  // What the server sends with «Permitir todo»: each tool says yes and carries no rule of its own.
  current = viewOf([connector({
    ...crm, mode: 'all',
    tools: crm.tools.map((x) => ({ ...x, approved: true, decision: 'yes' as const, always: undefined })),
  })]);
  await show();
  assert.equal(box.querySelector('.cn-always'), null, 'no rule mark on any tool');
  assert.equal(buttons(box).some((b) => text(b) === tr('connectors.toolAlwaysRemove')), false);
  const crear = row('crear');
  assert.equal(text(crear.querySelector('.cn-tool-perm')!), tr('connectors.toolYes'), 'the mode says it once');
});

test('the project\'s page counts a rule of that project only, not one of another', async () => {
  const { ConnectorsProjectPanel } = await import('../web/src/screens/connector-project-panel.tsx');
  current = viewOf([crm]);
  appState.value = stateOf({ modules: { profile: 'custom', start: 'development', on: ['settings', 'connectors', 'terminal'], ask: false } });
  const panel = document.createElement('div');
  try {
    await act(async () => { render(h(ConnectorsProjectPanel, { project: '/w/app' }), panel); });
    await rounds();
    assert.ok(text(panel).includes(tr('connectors.projectAlwaysOne')), text(panel));
    await act(async () => { render(null, panel); });
    await act(async () => { render(h(ConnectorsProjectPanel, { project: '/w/otro' }), panel); });
    await rounds();
    assert.equal(text(panel).includes(tr('connectors.projectAlwaysOne')), false, 'the rule of another project is not counted');
  } finally {
    await act(async () => { render(null, panel); });
  }
});

test('a tool the connector says nothing of: marking it asks first, sends what the screen showed, and only the person\'s chip says it', async () => {
  const quiet = connector({ name: 'crm', scope: { all: true, projects: [], off: [] }, tools: [
    tool({ name: 'usuarios', description: 'Active users.', mark: { state: 'none', print: 'p1' } }),
    tool({ name: 'eventos', description: 'Lists events.', mark: { state: 'none', print: 'p2' } }),
    tool({ name: 'borrar', description: 'Deletes.' }),
  ] });
  current = viewOf([quiet]);
  await show();
  const inRow = (n: string, key: Parameters<typeof tr>[0]) => buttons(row(n)).find((b) => text(b) === tr(key));
  assert.equal(inRow('borrar', 'connectors.marks.mark'), undefined, 'one that says it changes things has no mark to put');
  await act(async () => { inRow('usuarios', 'connectors.marks.mark')!.click(); });
  await rounds();
  assert.equal(server.to('POST /api/connectors/crm/reads').length, 0, 'nothing before the yes');
  assert.equal(confirmState.value!.title, tr('connectors.marks.askOne', { tool: 'usuarios' }));
  await act(async () => { await confirmState.value!.onYes(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors/crm/reads').at(-1)!.body, { tools: [{ tool: 'usuarios', print: 'p1' }], on: true });

  // All of them at once: only the ones that can be, each named in the question.
  confirmState.value = null;
  await act(async () => { button(box, tr('connectors.marks.all', { n: 2 })).click(); });
  await rounds();
  assert.ok(confirmState.value!.body.includes('usuarios, eventos'), confirmState.value!.body);
  await act(async () => { await confirmState.value!.onYes(); });
  await rounds();
  assert.deepEqual(server.to('POST /api/connectors/crm/reads').at(-1)!.body, { tools: [{ tool: 'usuarios', print: 'p1' }, { tool: 'eventos', print: 'p2' }], on: true });

  // Marked before and changed since, with none in force: the question says which, in both ways of marking.
  current = viewOf([{ ...quiet, tools: [
    tool({ name: 'usuarios', mark: { state: 'changed', print: 'p1' } }),
    tool({ name: 'eventos', mark: { state: 'none', print: 'p2' } }),
    tool({ name: 'paises', mark: { state: 'changed', print: 'p4' } }),
  ] }]);
  await act(async () => { render(null, box); });
  await show();
  confirmState.value = null;
  await act(async () => { button(box, tr('connectors.marks.all', { n: 3 })).click(); });
  await rounds();
  assert.ok(confirmState.value!.body.includes(tr('connectors.marks.changedMany', { list: 'usuarios, paises' })), confirmState.value!.body);
  confirmState.value = null;
  await act(async () => { inRow('usuarios', 'connectors.marks.mark')!.click(); });
  await rounds();
  assert.ok(confirmState.value!.body.includes(tr('connectors.marks.changedOne')), confirmState.value!.body);
  confirmState.value = null;
  await act(async () => { inRow('eventos', 'connectors.marks.mark')!.click(); });
  await rounds();
  assert.equal(confirmState.value!.body, tr('connectors.marks.bodyOne'), 'nothing to warn of');

  // Marked, and one that changed since.
  current = viewOf([{ ...quiet, tools: [
    tool({ name: 'usuarios', readOnly: true, decision: 'yes', mark: { state: 'on', print: 'p1' } }),
    tool({ name: 'eventos', mark: { state: 'changed', print: 'p3' } }),
  ] }]);
  await act(async () => { render(null, box); });
  await show();
  assert.ok(text(row('usuarios')).includes(tr('connectors.marks.yours')));
  assert.ok(text(row('usuarios').querySelector('.cn-tool-perm')!).includes(tr('connectors.toolYes')));
  assert.ok(text(row('eventos')).includes(tr('connectors.marks.changed')));
  assert.ok(text(row('eventos').querySelector('.cn-tool-perm')!).includes(tr('connectors.toolAsk')));
  assert.equal(text(box).includes(tr('connectors.marks.all', { n: 1 })), false, 'once one is marked, the rest is the person\'s choice');
  confirmState.value = null;
  await act(async () => { inRow('usuarios', 'connectors.marks.unmark')!.click(); });
  await rounds();
  assert.equal(confirmState.value, null, 'taking it away does not ask');
  assert.deepEqual(server.to('POST /api/connectors/crm/reads').at(-1)!.body, { tools: [{ tool: 'usuarios', print: 'p1' }], on: false });
});
