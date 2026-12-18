import './web-dom.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, failure, EMPTY_STATE_ROUTES, settle, stateOf, text, button } from './web-dom.ts';
import type { AskView, DeliverableRow } from '../src/shared/api.ts';

/**
 * A page's source that calls a connector (spec 6, «Páginas»): the card that approves it, for someone
 * who is not technical (what it reads first, the call folded), the row it leaves in Ajustes ›
 * Permisos, and «Poner al día ahora» on a page that has one.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { AskCard } = await import('../web/src/components/AskCard.tsx');
const { rulePlain } = await import('../web/src/screens/SettingsModels.tsx');
const { PageView } = await import('../web/src/components/PageView.tsx');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const box = document.createElement('div');
document.body.append(box);

const ga = { kind: 'connector' as const, id: 'analytics', tool: 'run_report', sources: [{ label: 'Web', says: 'Lee las visitas de cada día de tu web en Google Analytics.', system: 'Google Analytics' }], detail: { property_id: '123', date_ranges: [{ start_date: '2026-09-17', end_date: '2026-12-15' }] } };
const program = {
  kind: 'script' as const, id: 'scripts/estrella.sh', tool: 'sh scripts/estrella.sh', anyArgs: true,
  sources: [{ label: 'Visitas', says: 'Lee las visitas de cada día.', system: 'Google' }, { label: 'Clics', says: 'Lee los clics de Google de cada día.', system: 'Google' }],
  detail: { command: ['sh', 'scripts/estrella.sh', 'ga-dia', '30'], env: { G_KEY: '{{secret:google}}' }, code: { file: 'scripts/estrella.sh', text: '#!/bin/sh\ncurl -H "key: $G_KEY"' } },
  secrets: [{ name: 'google', kept: false }],
};
const holded = { kind: 'http' as const, id: 'https://api.holded.com', tool: 'GET', sources: [{ label: 'Facturas', says: 'Lee las facturas emitidas en Holded.', system: 'Holded' }], detail: { method: 'GET', url: 'https://api.holded.com/api/invoicing/v1/documents/invoice' } };
const card = (sources: NonNullable<AskView['sources']>, id = 'a1'): AskView => ({
  id, ask: 'permission', toolName: 'mcp__battuta__create_page', rule: null, acceptEdits: false, createdAt: 1,
  input: { sources: sources.map((x) => ({ program: x.id, runs: x.tool, reads: x.sources.map((n) => n.label) })) },
  toolCall: { kind: 'other', title: sources.map((x) => `${x.id} · ${x.tool}`).join(', ') }, sources,
});

test('a page\'s new sources are one card: what each reads first, each approval once in plain words, its call folded, one «Permitir» and one «No»', async () => {
  appState.value = stateOf({ lang: 'es' });
  server.routes['POST /api/pages/source-secret'] = () => undefined;
  await act(async () => { render(h(AskCard, { sessionId: 's1', cwd: '/w', ask: card([program, ga, holded]) }), box); });
  const all = text(box);
  assert.match(all, /Quiere leer 4 fuentes para un panel/);
  const visits = all.indexOf('Lee las visitas de cada día.');
  const from = all.indexOf('De Google. Ejecutará en este ordenador (o servidor) el programa sh scripts/estrella.sh, con cualquier argumento: lo que el programa haga con ellos.');
  assert.ok(visits >= 0 && from > visits && from > all.indexOf('Lee los clics'), `what it reads, then where from: ${all}`);
  assert.equal(all.split('sh scripts/estrella.sh, con cualquier argumento').length, 2, 'the program its two sources run appears once');
  assert.match(all, /De Google Analytics, con tu conector «analytics»: run_report, con cualquier argumento\./);
  assert.match(all, /De Holded, en api\.holded\.com: cualquier dirección suya, solo para leer\./);
  const folds = [...box.querySelectorAll('details.tech-detail')];
  assert.equal(folds.length, 3);
  assert.ok(folds.every((f) => !f.hasAttribute('open')), 'the calls are folded');
  assert.match(text(folds[0]!), /sh scripts\/estrella\.sh ga-dia 30[\s\S]*G_KEY=\{\{secret:google\}\}[\s\S]*curl/);
  assert.deepEqual([...box.querySelectorAll('button')].map(text).filter((x) => x !== 'Detalles técnicos'), ['No', 'Permitir']);
  assert.doesNotMatch(all, /Permitir siempre/);
  const field = box.querySelector<HTMLInputElement>('input[type="password"]')!;
  assert.equal(text(box.querySelector(`label[for="${field.id}"]`)), 'Clave «google»');
  assert.match(all, /solo se da a los programas de paneles que apruebes/);
  const allow = button(box, 'Permitir') as HTMLButtonElement;
  assert.equal(allow.disabled, true, 'not without its key');
  await act(async () => { field.value = 'k-9'; field.dispatchEvent(new Event('input', { bubbles: true })); });
  const before = server.calls.length;
  await act(async () => { allow.click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  const after = server.calls.slice(before).filter((c) => c.method === 'POST');
  assert.deepEqual(after[0]!.body, { name: 'google', origin: 'script', value: 'k-9' }, 'kept for programs, before the answer');
  assert.match(JSON.stringify(after.at(-1)!.body), /"allow"/);
  assert.doesNotMatch(JSON.stringify(after.slice(1)), /k-9/, 'the key never goes with the answer');
  render(null, box);
});

test('one source is named on its card; «No» answers for them all; a web origin\'s key is kept for that origin', async () => {
  appState.value = stateOf({ lang: 'es' });
  server.routes['POST /api/pages/source-secret'] = () => undefined;
  await act(async () => { render(h(AskCard, { sessionId: 's1', cwd: '/w', ask: card([ga], 'a2') }), box); });
  assert.match(text(box), /Quiere leer «Web» para un panel/);
  const before = server.calls.length;
  await act(async () => { button(box, 'No').click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.match(JSON.stringify(server.calls.slice(before).filter((c) => c.method === 'POST').at(-1)!.body), /"deny"/);
  render(null, box);
  const keyed = { ...holded, tool: 'POST /api/query', secrets: [{ name: 'holded', kept: false }] };
  await act(async () => { render(h(AskCard, { sessionId: 's1', cwd: '/w', ask: card([keyed], 'a3') }), box); });
  assert.match(text(box), /De Holded, en api\.holded\.com: POST \/api\/query\./);
  assert.match(text(box), /solo para api\.holded\.com/);
  const field = box.querySelector<HTMLInputElement>('input[type="password"]')!;
  await act(async () => { field.value = 'k-1'; field.dispatchEvent(new Event('input', { bubbles: true })); });
  const at = server.calls.length;
  await act(async () => { button(box, 'Permitir').click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.deepEqual(server.calls.slice(at).find((c) => c.path === '/api/pages/source-secret')!.body, { name: 'holded', origin: 'https://api.holded.com', value: 'k-1' });
  render(null, box);
  appState.value = stateOf({ lang: 'en' });
  await act(async () => { render(h(AskCard, { sessionId: 's1', cwd: '/w', ask: card([program, ga], 'a4') }), box); });
  assert.match(text(box), /Wants to read 3 sources for a dashboard[\s\S]*It will run the program sh scripts\/estrella\.sh on this computer \(or server\), with any arguments: whatever the program does with them\./);
  assert.deepEqual([...box.querySelectorAll('.actions button')].map(text), ['No', 'Allow']);
  render(null, box);
});

test('a key that cannot be kept says so in plain words, never the server\'s code', async () => {
  appState.value = stateOf({ lang: 'es' });
  const keyed = { ...holded, tool: 'POST /api/query', secrets: [{ name: 'holded', kept: false }] };
  for (const [error, said] of [['internal', 'No se ha podido guardar la clave. Prueba otra vez.'], ['secrets-env', /Aquí las claves las pone quien administra Battuta/]] as const) {
    server.routes['POST /api/pages/source-secret'] = () => failure(error === 'internal' ? 500 : 409, error);
    await act(async () => { render(h(AskCard, { sessionId: 's1', cwd: '/w', ask: card([keyed], `k-${error}`) }), box); });
    const field = box.querySelector<HTMLInputElement>('input[type="password"]')!;
    await act(async () => { field.value = 'k-1'; field.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { button(box, 'Permitir').click(); });
    for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
    if (typeof said === 'string') assert.equal(toast.value?.text, said);
    else assert.match(toast.value?.text ?? '', said);
    assert.doesNotMatch(toast.value?.text ?? '', /internal|secrets-env/);
    render(null, box);
  }
});

test('a command that is not code of the project says it runs exactly as written, never «any argument»', async () => {
  appState.value = stateOf({ lang: 'es' });
  const exact = { kind: 'script' as const, id: 'app.db', tool: 'sqlite3 -json app.db select * from t', sources: [{ label: 'Pedidos', says: 'Lee los pedidos de la base.' }], detail: { command: ['sqlite3', '-json', 'app.db', 'select * from t'] } };
  await act(async () => { render(h(AskCard, { sessionId: 's1', cwd: '/w', ask: card([exact], 'a5') }), box); });
  assert.match(text(box), /Ejecutará en este ordenador \(o servidor\) esta orden, tal cual: sqlite3 -json app\.db select \* from t\. Si la orden, los ficheros que nombra o el código de su carpeta cambian, te lo volverá a preguntar; lo que cambie dentro de node_modules o de un entorno de Python, y lo que cargue de fuera de esa carpeta, no se vigila\./);
  assert.doesNotMatch(text(box), /cualquier argumento/);
  render(null, box);
});

test('an approved source is a row of Ajustes › Permisos in plain words', () => {
  appState.value = stateOf({ lang: 'es' });
  assert.equal(rulePlain('page-source:analytics:run_report'), 'Un panel lee run_report de analytics');
  assert.equal(rulePlain('page-source:analytics:run_report', undefined, { connector: 'Google Analytics', tool: 'Runs a report' }), 'Un panel lee run_report de Google Analytics');
  assert.equal(rulePlain('page-source-web:GET@https://api.holded.com'), 'Un panel lee cualquier dirección de api.holded.com');
  assert.equal(rulePlain('page-source-web:POST /api/query@https://api.holded.com'), 'Un panel lee /api/query de api.holded.com');
  assert.equal(rulePlain('page-source-web:GET /api/invoicing/v1/documents/invoice@https://api.holded.com'), 'Un panel lee /api/invoicing/v1/documents/invoice de api.holded.com', 'one kept before');
  assert.equal(rulePlain('page-source-script:sh scripts/estrella.sh'), 'Un panel ejecuta sh scripts/estrella.sh');
  assert.equal(rulePlain('page-source-script:python3 scripts/erp.py {{year_start}}'), 'Un panel ejecuta python3 scripts/erp.py {{year_start}}');
  appState.value = stateOf({ lang: 'en' });
  assert.equal(rulePlain('page-source:analytics:run_report'), 'A dashboard reads run_report from analytics');
});

const row: DeliverableRow = {
  id: 'p1', marked: true, path: '/w/tienda/web.page.json', rel: 'web.page.json', kind: 'file', at: 1, caption: null, origin: 'session', sessionId: 's1', sessionName: 'S',
  handedOut: null, routineId: null, routineName: null, projectPath: '/w/tienda', exists: true, kept: true, notKept: null, state: null,
  open: { kind: 'deliverable', id: 'p1', path: '/w/tienda/web.page.json' },
};
const page = (kind: 'connector' | 'file') => ({
  battuta_page: 2,
  recipe: { template: 'otra', title: 'Web', tabs: [], sources: [kind === 'file' ? { id: 'v', kind, file: 'v.csv' } : { id: 'web', kind, label: 'Web', says: 'x', call: { connector: 'analytics', tool: 'run_report' } }] },
  data: { sources: {} },
});

test('a page with a source that calls out offers «Poner al día ahora», which asks every source now; one of files does not', async () => {
  appState.value = stateOf({ lang: 'es' });
  server.routes['GET /api/panel/deliverable/*'] = new Response(JSON.stringify(page('connector')));
  server.routes['POST /api/deliverables/page-refresh'] = (c: { body: { force?: boolean } }) => (c.body.force ? { state: 'refreshed', problems: { web: { error: 'timeout' } } } : { state: 'fresh' });
  await act(async () => { render(h(PageView, { row, open: row.open!, newest: true }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const before = server.to('POST /api/deliverables/page-refresh').length;
  assert.equal((server.to('POST /api/deliverables/page-refresh')[0]!.body as { force?: boolean }).force, undefined, 'opened: by its age');
  await act(async () => { button(box, 'Poner al día ahora').click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const asked = server.to('POST /api/deliverables/page-refresh');
  assert.equal(asked.length, before + 1);
  assert.deepEqual(asked.at(-1)!.body, { id: 'p1', force: true });
  render(null, box);
  server.routes['GET /api/panel/deliverable/*'] = new Response(JSON.stringify(page('file')));
  await act(async () => { render(h(PageView, { row, open: row.open!, newest: true }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.equal([...box.querySelectorAll('button')].some((b) => text(b) === 'Poner al día ahora'), false);
  render(null, box);
});
