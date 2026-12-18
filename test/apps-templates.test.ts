import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BattutaTool } from '../src/engine/engine.ts';
import { addTemplates, appOfTemplate, templateOf, templates } from '../src/shared/pages/templates/index.ts';
import type { AppState } from '../src/shared/api/state.ts';
import { startCore, until, type Core } from './app-kit/index.ts';
import { tempDir } from './helpers.ts';

/**
 * An installed app's page templates (docs/spec.md, «Aplicaciones»): its rules and its texts for the
 * sessions on the server, its pages its own (never Paneles'), offered only with its module on; one
 * whose name Battuta already has, or without its line and guide, and the app does not load. All
 * invented.
 */

const EXAMPLE = fileURLToPath(new URL('./fixtures/apps/example', import.meta.url));
const text = (out: unknown) => (typeof out === 'string' ? out : (out as { text: string }).text);

/** A plain project of the person with a session in it, and that session's create_page. */
async function pageTool(c: Core): Promise<BattutaTool> {
  const work = join(c.clones, 'tienda');
  await mkdir(work, { recursive: true });
  assert.equal((await c.post('/api/projects', { path: work })).ok, true);
  const before = c.engine.sessions.length;
  assert.equal((await c.post('/api/sessions', { cwd: work, text: 'Hola', permissionMode: 'default' })).status, 201);
  const s = await until(() => c.engine.sessions[before], 'the session started');
  return s.opts.tools!.find((t) => t.name === 'create_page')!;
}

const NOTES = {
  template: 'example-notes', title: 'Notas',
  tabs: [{ id: 'a', title: 'Primeras', blocks: [{ type: 'note', text: 'Hola' }, { type: 'note' }] }],
};

test('its template: offered with its line, guided, written as its own page and checked by its rules; Paneles never lists it', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await startCore(dir, { apps: [EXAMPLE], modulesOn: ['example'] });
  try {
    assert.equal(appOfTemplate('example-notes'), 'example', 'its app is the one that brought it, said by the core');
    assert.equal(templateOf('panel')?.app, 'dashboards');
    const tool = await pageTool(c);
    assert.match(tool.description, /`example-notes`: a page of notes of the example app\./);
    assert.match(text(await tool.run({ guide: 'example-notes' })), /\{ template: "example-notes"/);
    const out = text(await tool.run({ path: 'notas.page.json', recipe: NOTES }));
    assert.match(out, /tabs\[0\]\.blocks\[1\]\.text/, 'what its rules found wrong, at its place');
    const page = JSON.parse(await readFile(join(c.clones, 'tienda', 'notas.page.json'), 'utf8')) as { recipe: { template: string } };
    assert.equal(page.recipe.template, 'example-notes');
    assert.deepEqual(await (await c.get('/api/dashboards')).json(), { dashboards: [] }, 'not a panel of Paneles');

    // Its module off: its template is neither offered nor written.
    assert.equal((await c.post('/api/modules', { id: 'example', on: false })).ok, true);
    assert.match(text(await tool.run({ guide: 'example-notes' })), /there is no template «example-notes»/);
    assert.match(text(await tool.run({ path: 'otras.page.json', recipe: NOTES })), /must be one of/);
  } finally {
    await c.close();
    await cleanup();
  }
});

test('one app never takes another\'s template name; an app taking its own again replaces them', async () => {
  const { templates: example } = await import('./fixtures/apps/example/templates/index.ts');
  const one = { ...example[0]!, name: 'compartida' };
  assert.equal(addTemplates('app-a', [one]), null);
  assert.match(addTemplates('app-b', [{ ...one, columns: () => ['x'] }]) ?? '', /template «compartida» has the name of one Battuta already has/);
  assert.equal(appOfTemplate('compartida'), 'app-a', 'the first keeps it');
  assert.equal(addTemplates('app-a', [one]), null, 'its own again (another start in the same process)');
  assert.equal(templates().filter((t) => t.name === 'compartida').length, 1);
});

/** The example app copied, with its templates module changed. */
async function withTemplates(dir: string, name: string, change: (src: string) => string): Promise<string> {
  const folder = join(dir, name);
  await cp(EXAMPLE, folder, { recursive: true });
  const file = join(folder, 'templates', 'index.ts');
  // Its types from this core, wherever the copy is.
  const core = fileURLToPath(new URL('../src/core/apps/index.ts', import.meta.url));
  await writeFile(file, change((await readFile(file, 'utf8')).replace(/'(\.\.\/)+src\/core\/apps\/index\.ts'/, JSON.stringify(core))));
  return folder;
}

test('a template named like one Battuta has, or without its line and guide: the app does not load, and Estado says why', async () => {
  const { dir, cleanup } = await tempDir();
  for (const d of ['uno', 'dos']) await mkdir(join(dir, d));
  const taken = await withTemplates(dir, 'tomada', (s) => s.replaceAll("'example-notes'", "'panel'"));
  const c = await startCore(join(dir, 'uno'), { apps: [taken], modulesOn: ['example'] });
  try {
    const state = (await (await c.get('/api/state')).json()) as AppState;
    const app = state.apps?.installed.find((a) => a.id === 'example');
    assert.equal(app?.state, 'failed');
    assert.match(app?.problem ?? '', /template «panel» has the name of one Battuta already has/);
    assert.equal(templateOf('panel')?.app, 'dashboards', 'Paneles keeps its own');
  } finally { await c.close(); }
  const mute = await withTemplates(dir, 'muda', (s) => s.replace(/export const texts[\s\S]*$/, 'export const texts = {};\n'));
  const d = await startCore(join(dir, 'dos'), { apps: [mute], modulesOn: ['example'] });
  try {
    const state = (await (await d.get('/api/state')).json()) as AppState;
    assert.match(state.apps?.installed.find((a) => a.id === 'example')?.problem ?? '', /has no line and guide/);
  } finally {
    await d.close();
    await cleanup();
  }
});
