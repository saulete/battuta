import { test, before, after } from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';
import { until } from './until.ts';
import type { FakeStep } from '../src/engine/fake.ts';

/**
 * The one card of a page's new sources (spec 6, «Páginas»), in one style: a session makes a panel of
 * two sources of one program and a web source with a key, and the chat shows one card with each
 * approval once, what each source reads, the key's field and «No» and «Permitir». Checked by axe-core.
 */
export const PANEL_ASK = 'Haz el panel de la estrella';
const program = 'const [sub, since] = process.argv.slice(2);\nconsole.log(JSON.stringify({ rows: [{ sub, since }] }));\n';
const script = (sub: string, label: string, says: string) => ({
  id: sub, kind: 'script', label, system: 'Google', says, run: { command: ['node', 'scripts/estrella.mjs', sub, '{{today-30d}}'] }, rows: { at: 'rows' },
});
export const PANEL_TURN: FakeStep[] = [
  { battutaTool: { name: 'create_page', input: { path: 'estrella.page.json', recipe: {
    template: 'panel', title: 'Estrella', time_zone: 'Europe/Madrid',
    sources: [
      script('ga-dia', 'Visitas', 'Lee las visitas de cada día de tu web en Google Analytics.'),
      script('gsc-dia', 'Clics', 'Lee los clics de Google de cada día en Search Console.'),
      { id: 'facturas', kind: 'http', label: 'Facturas', system: 'Holded', says: 'Lee las facturas emitidas en Holded.', request: { url: 'https://api.holded.com/api/invoicing/v1/documents/invoice', headers: { key: '{{secret:holded}}' } }, rows: { at: 'items' } },
    ],
    tabs: [{ id: 'resumen', title: 'Resumen', blocks: [] }],
  } } } },
];

let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y({ turns: { [PANEL_ASK]: PANEL_TURN } }); });
after(async () => { await axe?.close(); });

test('the one card of a page\'s new sources passes axe in one style', { skip }, async () => {
  await axe.view(1280, 860, false, 'light');
  const cwd = String(await axe.evaluate(`fetch('/api/sessions/${axe.ids.openFlowId}', { headers: { 'x-battuta-session': localStorage.getItem('battuta.session') } }).then((r) => r.json()).then((v) => v.summary.cwd)`));
  // The program the sources run, in the project, as the session would have written it.
  await mkdir(join(cwd, 'scripts'), { recursive: true });
  await writeFile(join(cwd, 'scripts', 'estrella.mjs'), program);
  const made = await axe.post('/api/sessions', { cwd, text: PANEL_ASK, permissionMode: 'default' });
  assert.equal(made.status, 201);
  const { id } = (await made.json()) as { id: string };
  // The card waits on the server before the screen is checked.
  await until(async () => String(await axe.evaluate(`fetch('/api/sessions/${id}', { headers: { 'x-battuta-session': localStorage.getItem('battuta.session') } }).then((r) => r.json()).then((v) => (v.summary.asks[0]?.sources ?? []).length)`)) === '2', 'the card with the program and the web origin', 20_000);
  await axe.go(`session/${id}`);
  await until(async () => (await axe.evaluate('document.querySelectorAll(".ask-source-group").length')) === 2, 'drawn: one group per approval', 20_000)
    .catch(async (e: Error) => { throw new Error(`${e.message}: ${String(await axe.evaluate('location.hash + " " + (document.querySelector("section.bt-session-pane")?.innerText.slice(0, 800) ?? "")'))}`); });
  assert.equal(await axe.evaluate('document.querySelectorAll(".ask-source-list li").length'), 3, 'what each of the three sources reads');
  const shots = await axe.check([`session/${id}`]);
  assert.equal(axe.report(shots), '');
});
