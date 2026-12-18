import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { buttons, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { DemoProjectView, ProjectView } from '../src/shared/api.ts';
import { MODULES } from '../src/shared/modules.ts';

/**
 * «Prueba esto» on the demo project's page: six buttons with text in the demo's language;
 * a recipe opens its form with the file in it, a message goes into the box unsent; «Cerrar» is kept
 * by the server; with Recetas off only the messages; never on another project. Made-up data.
 */
const tries: DemoProjectView['tries'] = [
  { id: 'minutes', files: ['notas-reunion.docx'] },
  { id: 'reply', files: ['bandeja/solicitud-cliente.docx'] },
  { id: 'due', files: ['vencimientos.xlsx'] },
  { id: 'contract', files: ['contrato-v1.docx', 'contrato-v2.docx'] },
  { id: 'sales', files: ['ventas.xlsx'] },
  { id: 'invoices', files: ['facturas'] },
];
const view = (over: Partial<DemoProjectView> = {}): DemoProjectView => ({ offer: 'answered', state: 'there', path: '/h/Battuta/demo-project', projectId: 'pd', sessions: 0, working: 0, routines: 0, lang: 'es', tries, ...over });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/demo-project': view(), 'POST /api/demo-project/tries': null });
const { appState, route, routeId } = await import('../web/src/store.ts');
const { recipePrefill, recipeProject } = await import('../web/src/recipes.ts');
const { launchDraft } = await import('../web/src/launch-draft.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { DemoTries } = await import('../web/src/components/DemoTries.tsx');

const built = MODULES.map((m) => m.id);
const demo: ProjectView = { id: 'pd', path: '/h/Battuta/demo-project', name: 'Proyecto demo', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 0, lastActivity: 0, demo: true };
/** A try's button by its accessible name: the title it is labelled by (the line describes it). */
const tryButton = (root: ParentNode, title: string): HTMLButtonElement => {
  const b = Array.from(root.querySelectorAll<HTMLButtonElement>('button.demo-try')).find((x) => text(document.getElementById(x.getAttribute('aria-labelledby') ?? '')) === title);
  assert.ok(b, `no try «${title}»`);
  assert.ok(document.getElementById(b.getAttribute('aria-describedby') ?? ''), 'described by its line');
  return b;
};
const box = document.createElement('div');
document.body.append(box);
async function show(p: ProjectView, lang: 'es' | 'en' = 'en', on = built): Promise<void> {
  appState.value = stateOf({ lang, modules: { profile: 'custom', start: 'office', on, ask: false } });
  await act(async () => { render(null, box); });
  await act(async () => { render(h(DemoTries, { project: p }), box); });
  for (let i = 0; i < 4; i++) await act(() => settle(10));
}
afterEach(async () => {
  await act(async () => { render(null, box); });
  server.routes['GET /api/demo-project'] = view();
  recipePrefill.value = null; recipeProject.value = null; launchDraft.value = null;
});

test('six tries in the demo\'s language, as a list of buttons under a heading; a recipe opens its form with the file in it', async () => {
  // The page is in English; the demo is Spanish, and so are its file names: the card follows the demo.
  await show(demo, 'en');
  const card = box.querySelector('section.demo-tries')!;
  assert.equal(text(card.querySelector('#demo-tries-title')), 'Prueba esto');
  assert.equal(card.getAttribute('aria-labelledby'), 'demo-tries-title');
  assert.equal(card.getAttribute('lang'), 'es', 'read in the demo\'s language');
  assert.match(text(card.querySelector('#demo-tries-close-hint')), /Dejar como nuevo/, 'how it comes back, on screen');
  const list = Array.from(card.querySelectorAll('ul > li > button')).map((b) => text(b.querySelector('.demo-try-title')));
  assert.deepEqual(list, ['Hacer el acta de la reunión', 'Contestar al cliente', 'Ver qué vence pronto', 'Comparar las dos versiones del contrato', 'Resumir las ventas del año', 'Pasar las facturas a un Excel']);
  await act(async () => { tryButton(card, 'Hacer el acta de la reunión').click(); });
  await act(() => settle(10));
  assert.deepEqual(recipePrefill.value, { name: 'kit-meeting-minutes', values: {}, picked: [{ path: 'notas-reunion.docx', folder: false }] });
  assert.equal(recipeProject.value, demo.path);
  assert.deepEqual([route.value, routeId.value], ['recipes', 'kit-meeting-minutes']);
  assert.equal(server.to('POST /api/sessions').length, 0, 'nothing launched');
});

test('«Contestar al cliente» fills the three required fields; «Ver qué vence pronto» puts the sheet in its field', async () => {
  await show(demo, 'es');
  await act(async () => { tryButton(box, 'Contestar al cliente').click(); });
  const pre = recipePrefill.value!;
  assert.equal(pre.name, 'kit-reply-email');
  assert.equal(pre.values.tone, 'formal');
  assert.equal(pre.values.email, 'Está en el adjunto.');
  assert.match(pre.values.answer ?? '', /agendas/);
  assert.deepEqual(pre.picked, [{ path: 'bandeja/solicitud-cliente.docx', folder: false }]);
  assert.match(pre.indications ?? '', /documento/, 'a document for Entregables, which the recipe alone would not make');
  await act(async () => { tryButton(box, 'Ver qué vence pronto').click(); });
  assert.deepEqual(recipePrefill.value, { name: 'kit-due-dates', values: { sheet: 'vencimientos.xlsx' }, picked: [] });
});

test('a message goes into the project\'s box, written and not sent', async () => {
  await show(demo, 'es');
  await act(async () => { tryButton(box, 'Comparar las dos versiones del contrato').click(); });
  assert.equal(launchDraft.value?.projectId, 'pd');
  assert.match(launchDraft.value?.text ?? '', /^Compara contrato-v1\.docx y contrato-v2\.docx: /);
  // The invoices (read_document reads their PDFs): a message with the folder, and the tool named.
  await act(async () => { tryButton(box, 'Pasar las facturas a un Excel').click(); });
  assert.match(launchDraft.value?.text ?? '', /^Pasa las facturas de la carpeta facturas a un Excel: /);
  assert.match(launchDraft.value?.text ?? '', /herramienta de Battuta para leer documentos/);
  assert.equal(server.to('POST /api/sessions').length, 0);
  assert.equal(recipePrefill.value, null);
  // The sales: the summary recipe with the sheet attached, one page, and what to look at.
  await act(async () => { tryButton(box, 'Resumir las ventas del año').click(); });
  assert.deepEqual(recipePrefill.peek()?.picked, [{ path: 'ventas.xlsx', folder: false }]);
  assert.equal(recipePrefill.peek()?.values.length, 'one-page');
  assert.match(recipePrefill.peek()?.values.focus ?? '', /tienda en línea/);
});

test('«Cerrar» is kept by the server and the card goes; with Recetas off only the messages; never on another project', async () => {
  await show(demo, 'es');
  const close = buttons(box).find((b) => b.getAttribute('aria-label') === 'Cerrar «Prueba esto»')!;
  assert.ok(close);
  server.routes['GET /api/demo-project'] = view({ tries: undefined });
  await act(async () => { close.click(); });
  for (let i = 0; i < 4; i++) await act(() => settle(10));
  assert.equal(server.to('POST /api/demo-project/tries').length, 1);
  assert.deepEqual(server.to('POST /api/demo-project/tries')[0]!.body, { closed: true });
  assert.equal(box.querySelector('.demo-tries'), null);

  server.routes['GET /api/demo-project'] = view();
  await show(demo, 'es', built.filter((m) => m !== 'recipes'));
  assert.deepEqual(Array.from(box.querySelectorAll('.demo-try-title')).map(text), ['Comparar las dos versiones del contrato', 'Pasar las facturas a un Excel']);

  await show({ ...demo, id: 'other', path: '/h/Proyectos/otro', demo: undefined }, 'es');
  assert.equal(box.querySelector('.demo-tries'), null);
  // An older demo with the English names: the server's files go into the message as they are.
  server.routes['GET /api/demo-project'] = view({ tries: [{ id: 'contract', files: ['contract-v1.docx', 'contract-v2.docx'] }] });
  await show(demo, 'es');
  await act(async () => { tryButton(box, 'Comparar las dos versiones del contrato').click(); });
  assert.match(launchDraft.value?.text ?? '', /contract-v1\.docx y contract-v2\.docx/);
});

test('the project\'s box takes the message once: written, focused, not sent', async () => {
  const { Composer } = await import('../web/src/components/composer/Composer.tsx');
  server.routes['GET /api/projects/pd/placement'] = { busyBy: null, existing: [], git: false };
  appState.value = stateOf({ lang: 'es', modules: { profile: 'custom', start: 'office', on: built, ask: false } });
  await act(async () => { render(h(Composer, { mode: 'launch', project: demo, fixedProject: true }), box); });
  for (let i = 0; i < 4; i++) await act(() => settle(10));
  // Another project's message is not this box's.
  launchDraft.value = { projectId: 'other', text: 'no' };
  await act(() => settle(10));
  const area = box.querySelector('textarea')!;
  assert.equal(area.value, '');
  launchDraft.value = { projectId: 'pd', text: 'Compara contrato-v1.docx y contrato-v2.docx.' };
  for (let i = 0; i < 4; i++) await act(() => settle(20));
  assert.equal(box.querySelector('textarea')!.value, 'Compara contrato-v1.docx y contrato-v2.docx.');
  // What the person had typed stays; the message goes after it.
  const typed = box.querySelector('textarea')!;
  await act(async () => { typed.value = 'Hola'; typed.dispatchEvent(new Event('input', { bubbles: true })); });
  launchDraft.value = { projectId: 'pd', text: 'Y esto.' };
  for (let i = 0; i < 4; i++) await act(() => settle(20));
  assert.equal(box.querySelector('textarea')!.value, 'Hola\n\nY esto.');
  assert.equal(document.activeElement, box.querySelector('textarea'));
  assert.equal(launchDraft.value, null, 'taken once');
  assert.equal(server.to('POST /api/sessions').length, 0, 'not sent');
});

test('the recipe\'s form opens with the values and the attachment, once; «Lanzar» is still the person\'s', async () => {
  const { Recipes } = await import('../web/src/screens/Recipes.tsx');
  const { recipesView } = await import('../web/src/recipes.ts');
  const { projects } = await import('../web/src/sessions.ts');
  const reply = { layer: 'battuta-kit', layerKind: 'builtin' as const, name: 'kit-reply-email', title: 'Responder un correo', description: 'Responde.', invocation: '/battuta:kit-reply-email', writable: false, enabled: true, hint: false, modelMayUse: false, needsFiles: false, problems: [], canLaunch: true,
    fields: [{ id: 'email', title: 'Correo recibido', required: true }, { id: 'answer', title: 'Qué quieres contestar', required: true }, { id: 'tone', title: 'Tono', required: true, options: ['formal', 'friendly'], optionLabels: ['Formal', 'Cercano'] }] };
  const bridge = { state: 'ok' as const, claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } };
  appState.value = stateOf({ lang: 'es', modules: { profile: 'custom', start: 'office', on: built, ask: false } });
  projects.value = [demo];
  recipesView.value = { recipes: [reply], proposals: [], bridge };
  server.routes['GET /api/recipes'] = recipesView.value;
  recipePrefill.value = { name: 'kit-reply-email', values: { email: 'Está en el adjunto.', answer: 'Que sí.', tone: 'formal' }, picked: [{ path: 'bandeja/solicitud-cliente.docx', folder: false }] };
  recipeProject.value = demo.path;
  routeId.value = 'kit-reply-email';
  await act(async () => { render(h(Recipes, {}), box); });
  for (let i = 0; i < 6; i++) await act(() => settle(10));
  const fields = Array.from(box.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('[id^="rc-"]')).map((x) => x.value);
  assert.ok(fields.includes('Está en el adjunto.'), fields.join(' | '));
  assert.ok(fields.includes('Que sí.'));
  assert.match(text(box.querySelector('.attach-chip')), /bandeja\/solicitud-cliente\.docx/);
  assert.equal(server.to('POST /api/recipes/launch').length, 0, 'not launched');
  // Leaving the screen lets go of them: the next time the form opens empty.
  await act(async () => { render(null, box); });
  assert.equal(recipePrefill.value, null);
  routeId.value = null;
  location.hash = '';
});
