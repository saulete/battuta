import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, symlink, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { Library } from '../src/core/library.ts';
import { Recipes, RecipeError, type LaunchInput } from '../src/core/recipes.ts';
import type { Routine } from '../src/core/routines.ts';
import { tempDir } from './helpers.ts';

/** A path as a regular expression matches it: every metacharacter, the backslash of Windows included. */
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const skill = (name: string, description: string, extra = '') => `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\nDo ${name}.\n`;
let ids = 0;

async function setup(dir0: string) {
  const dir = await realpath(dir0);
  const shop = join(dir, 'shop');
  const other = join(dir, 'other');
  await mkdir(join(shop, '.claude', 'skills', 'deploy'), { recursive: true });
  await writeFile(join(shop, '.claude', 'skills', 'deploy', 'SKILL.md'), skill('deploy', 'Deploys the shop', 'disable-model-invocation: true\n'));
  await mkdir(join(shop, '.claude', 'skills', 'plain'), { recursive: true });
  await writeFile(join(shop, '.claude', 'skills', 'plain', 'SKILL.md'), skill('plain', 'A normal skill'));
  await mkdir(join(shop, 'contratos'), { recursive: true });
  await writeFile(join(shop, 'contratos', 'acme.pdf'), 'pdf');
  await mkdir(join(shop, '.git'), { recursive: true });
  await writeFile(join(shop, '.git', 'config'), 'x');
  await mkdir(join(dir, 'secrets'), { recursive: true });
  await writeFile(join(dir, 'secrets', 'key'), 'k');
  await symlink(join(dir, 'secrets'), join(shop, 'claves'));
  await mkdir(other, { recursive: true });
  const uploads = join(dir, 'home', 'attachments', 'new');
  await mkdir(join(uploads, 'sub'), { recursive: true });
  await writeFile(join(uploads, 'nota-1234.txt'), 'n');
  await writeFile(join(uploads, 'sub', 'x.txt'), 'n');
  const lib = new Library({
    dir: join(dir, 'home', 'library'), historyDir: join(dir, 'home', 'library-history'), workDir: join(dir, 'home', 'tmp'), forbidden: [join(dir, 'secrets')],
    claudeSkillsDir: join(dir, 'claude', 'skills'), projects: async () => [{ path: shop, name: 'Tienda' }, { path: other, name: 'Otro' }], newId: () => `id${++ids}`,
  });
  await lib.init();
  await lib.save({ name: 'informe', description: 'Weekly report', instructions: 'Write it.', recipe: { title: 'Informe semanal', fields: [], needsFiles: false, modelMayUse: false } });
  await lib.save({ name: 'revisar-contrato', description: 'Reviews a contract', instructions: 'Review it.', recipe: { fields: [{ id: 'cliente', title: 'Cliente' }, { id: 'tipo', title: 'Tipo', options: ['Arrendamiento', 'Servicios'] }], needsFiles: true, modelMayUse: false } });
  await lib.save({ name: 'normal', description: 'Not a recipe', instructions: 'x' });
  const created: { cwd: string; text: string; name: string; worktree?: string; model?: string }[] = [];
  const recipes = new Recipes({
    library: lib, projects: async () => [{ path: shop, name: 'Tienda' }, { path: other, name: 'Otro' }], uploadDir: uploads, forbidden: [join(dir, 'secrets')],
    create: async (o) => { created.push(o); return `s${created.length}`; },
    labels: () => ({ attachments: 'Adjuntos', indications: 'Indicaciones para esta vez', folder: '(carpeta)', where: 'Sin buscarlos.', language: '' }),
  });
  return { dir, shop, other, uploads, lib, recipes, created };
}

const base = (x: Partial<LaunchInput>): LaunchInput => ({ layer: 'user-local', name: 'informe', projectPath: '', permissionMode: 'default', ...x });
const code = async (p: Promise<unknown>) => { try { await p; } catch (e) { if (e instanceof RecipeError) return [e.message, e.missing]; throw e; } return 'ok'; };

test('Recetas lists the recipes of «Tuya» and, as hints, the skills only the user launches; not plain skills', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { recipes, shop, lib } = await setup(dir);
    const v = await recipes.list();
    assert.deepEqual(v.recipes.map((r) => [r.name, r.layerKind, r.hint, r.invocation, r.canLaunch]), [
      ['informe', 'library', false, '/battuta:informe', true],
      ['revisar-contrato', 'library', false, '/battuta:revisar-contrato', true],
      ['deploy', 'project', true, '/deploy', true],
    ]);
    assert.equal(v.recipes[0]!.title, 'Informe semanal');
    assert.equal(v.recipes[1]!.title, 'Revisar contrato');
    assert.deepEqual(v.recipes[2]!.project, { path: shop, name: 'Tienda' });
    assert.deepEqual(v.recipes[1]!.fields.map((f) => f.id), ['cliente', 'tipo']);
    // Off in the Library, or a form Battuta cannot draw: listed, not launched.
    await lib.setEnabled('skill', 'informe', false);
    const own = join((await realpath(dir)), 'home', 'library', 'user-local', 'skills');
    await writeFile(join(own, 'revisar-contrato', 'inputs.schema.json'), '{"properties":{"n":{"type":"number"}}}');
    const after = await recipes.list();
    assert.equal(after.recipes.find((r) => r.name === 'informe')!.canLaunch, false);
    const broken = after.recipes.find((r) => r.name === 'revisar-contrato')!;
    assert.deepEqual([broken.canLaunch, broken.problems], [false, ['schema-unsupported']]);
    assert.deepEqual(await code(recipes.launch(base({ name: 'informe', projectPath: shop }))), ['cannot-launch', []]);
  } finally { await cleanup(); }
});

test('«Lanzar»: one click is the command alone; with the form, the values in text after it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { recipes, shop, uploads, created } = await setup(dir);
    assert.deepEqual(await recipes.launch(base({ projectPath: shop, model: 'claude/haiku' })), { sessionId: 's1' });
    assert.deepEqual(created[0], { cwd: shop, text: '/battuta:informe', permissionMode: 'default', name: 'Informe semanal', assistant: 'claude-code', model: 'claude/haiku', recipe: { name: 'informe', layer: 'user-local' } });
    await recipes.launch(base({
      name: 'revisar-contrato', projectPath: shop, values: { cliente: 'ACME', tipo: 'Servicios' }, indications: 'La penalización',
      attachments: { uploaded: [join(uploads, 'nota-1234.txt')], project: ['contratos/acme.pdf', 'contratos'] },
    }));
    assert.equal(created[1]!.text, `/battuta:revisar-contrato Cliente: ACME\nTipo: Servicios\n\nAdjuntos:\n- ${join(uploads, 'nota-1234.txt')}\n- contratos/acme.pdf\n- contratos (carpeta)\nSin buscarlos.\n\nIndicaciones para esta vez:\nLa penalización`);
    // In a new worktree the project's files are named by their full path in the project.
    await recipes.launch(base({ name: 'revisar-contrato', projectPath: shop, values: { cliente: 'A', tipo: 'Servicios' }, attachments: { project: ['contratos/acme.pdf'] }, worktree: 'rev-1' }));
    assert.match(created[2]!.text, new RegExp(`- ${esc(join(shop, 'contratos', 'acme.pdf'))}\\n?`));
    assert.equal(created[2]!.worktree, 'rev-1');
    // A hint of a project launches as Claude Code calls it, only in its project.
    await recipes.launch(base({ layer: `project:${shop}`, name: 'deploy', projectPath: shop }));
    assert.equal(created[3]!.text, '/deploy');
  } finally { await cleanup(); }
});

test('the server checks every launch: required values, list values, files, project and recipe', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { recipes, shop, other, created } = await setup(dir);
    const rc = (x: Partial<LaunchInput>) => code(recipes.launch(base({ name: 'revisar-contrato', projectPath: shop, attachments: { project: ['contratos'] }, ...x })));
    assert.deepEqual(await rc({ values: { cliente: 'ACME' } }), ['missing-values', ['tipo']]);
    assert.deepEqual(await rc({ values: { cliente: 'ACME', tipo: 'Otro' } }), ['missing-values', ['tipo']]);
    assert.deepEqual(await rc({ values: { cliente: 'ACME', tipo: 'Servicios' }, attachments: {} }), ['missing-files', []]);
    assert.deepEqual(await code(recipes.launch(base({ layer: `project:${shop}`, name: 'deploy', projectPath: other }))), ['other-project', []]);
    assert.deepEqual(await code(recipes.launch(base({ projectPath: join(dir, 'nowhere') }))), ['project-not-found', []]);
    for (const [layer, name] of [['user-local', 'normal'], ['user-local', '../normal'], ['claude-user', 'informe'], [`project:${other}`, 'deploy']] as const) {
      assert.deepEqual(await code(recipes.launch(base({ layer, name, projectPath: shop }))), ['not-found', []], `${layer} ${name}`);
    }
    assert.equal(created.length, 0, 'nothing started');
  } finally { await cleanup(); }
});

test('attachments never escape: uploads only from their folder, project files only inside the project', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { recipes, shop, uploads, created } = await setup(dir);
    const go = (a: { uploaded?: string[]; project?: string[] }) => code(recipes.launch(base({ projectPath: shop, attachments: a })));
    for (const uploaded of [['/etc/passwd'], [join(uploads, '..', 'token')], [join(uploads, 'sub', 'x.txt')], [join(uploads, 'sub')], ['nota-1234.txt'], [join(uploads, 'missing.txt')]]) {
      assert.equal((await go({ uploaded }) as string[])[0], 'bad-attachment', uploaded.join());
    }
    for (const project of [['../other'], ['/etc/passwd'], [join(shop, 'contratos')], ['.git/config'], ['claves/key'], ['claves'], ['nope.pdf'], ['.'], ['']]) {
      assert.equal((await go({ project }) as string[])[0], 'bad-attachment', project.join());
    }
    assert.equal(created.length, 0);
  } finally { await cleanup(); }
});

test('a routine\'s recipe at run time: what is missing in words, an unknown one said, the text for its folder', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { recipes, shop } = await setup(dir);
    const routine = (recipe: unknown): Routine => ({ id: 'r', name: 'x', projectPath: shop, kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: 0, lastCheck: 0, rev: 0, recipe });
    assert.deepEqual(await recipes.checkRun(routine({ name: 'revisar-contrato', values: { tipo: 'Servicios' } })), { error: 'recipe-missing', missing: ['Cliente', 'Adjuntos'] });
    assert.deepEqual(await recipes.checkRun(routine({ name: 'revisar-contrato', values: { cliente: 'A', tipo: 'Servicios' }, attachments: ['gone.pdf'] })), { error: 'recipe-missing', missing: ['gone.pdf', 'Adjuntos'] });
    assert.deepEqual(await recipes.checkRun(routine({ name: 'nope' })), { error: 'recipe-unknown' });
    // An attachment with its kind reads as a plain path did; a long missing one is cut to 200.
    const long = `a/${'x'.repeat(300)}`;
    const cut = await recipes.checkRun(routine({ name: 'revisar-contrato', values: { cliente: 'A', tipo: 'Servicios' }, attachments: [{ path: long, folder: true }] }));
    assert.deepEqual([cut?.error, cut?.missing?.[0]?.length], ['recipe-missing', 200]);
    assert.equal(await recipes.checkRun(routine({ name: 'revisar-contrato', values: { cliente: 'A', tipo: 'Servicios' }, attachments: [{ path: 'contratos', folder: true }] })), null);
    assert.deepEqual(await recipes.checkRun(routine({ name: 7 })), { error: 'recipe-unknown' });
    const ok = routine({ name: 'revisar-contrato', values: { cliente: 'A', tipo: 'Servicios' }, attachments: ['contratos'], indications: 'corto' });
    assert.equal(await recipes.checkRun(ok), null);
    assert.equal(await recipes.runText(ok, shop), '/battuta:revisar-contrato Cliente: A\nTipo: Servicios\n\nAdjuntos:\n- contratos (carpeta)\nSin buscarlos.\n\nIndicaciones para esta vez:\ncorto');
    assert.match(await recipes.runText(ok, join(shop, '.claude', 'worktrees', 'run-1')), new RegExp(`- ${esc(join(shop, 'contratos'))} \\(carpeta\\)`));
  } finally { await cleanup(); }
});

test('read_document: a launch records what it attached outside the session folder, and a routine\'s run only its own', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { recipes, shop, uploads, created } = await setup(dir);
    const upload = join(uploads, 'nota-1234.txt');
    const launch = (worktree?: string) => recipes.launch(base({ name: 'revisar-contrato', projectPath: shop, values: { cliente: 'A', tipo: 'Servicios' }, attachments: { uploaded: [upload], project: ['contratos'] }, ...(worktree ? { worktree } : {}) }));
    // In the project: its files are in the session folder already; only the upload is recorded.
    await launch();
    assert.deepEqual((created[0] as { readable?: unknown }).readable, [{ path: upload, folder: false }]);
    // In a new worktree: the project's folder too, by its full path.
    await launch('wt-1');
    assert.deepEqual((created[1] as { readable?: unknown }).readable, [{ path: upload, folder: false }, { path: join(shop, 'contratos'), folder: true }]);
    // Without attachments, nothing.
    await recipes.launch(base({ projectPath: shop }));
    assert.equal((created[2] as { readable?: unknown }).readable, undefined);

    const routine = (id: string, attachments: string[]): Routine => ({ id, name: id, projectPath: shop, kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: 0, lastCheck: 0, rev: 0, recipe: { name: 'revisar-contrato', values: { cliente: 'A', tipo: 'Servicios' }, attachments } });
    await mkdir(join(shop, 'facturas'));
    await writeFile(join(shop, 'facturas', 'f.pdf'), 'pdf');
    const a = await recipes.runLaunch(routine('a', ['contratos']), join(shop, '.claude', 'worktrees', 'run-a'));
    const b = await recipes.runLaunch(routine('b', ['facturas']), join(shop, '.claude', 'worktrees', 'run-b'));
    assert.deepEqual(a.readable, [{ path: join(shop, 'contratos'), folder: true }]);
    assert.deepEqual(b.readable, [{ path: join(shop, 'facturas'), folder: true }]);
    // In the project itself a run needs nothing recorded.
    assert.equal((await recipes.runLaunch(routine('a', ['contratos']), shop)).readable, undefined);
  } finally { await cleanup(); }
});

test('a recipe for an assistant with no `/battuta:` of its own: its body by name, «Tuya» first; its other files said', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { recipes, lib } = await setup(dir);
    const r = await recipes.launchBody('informe') as { title: string; body: string; otherFiles: string[] } | null;
    assert.ok(r && typeof r === 'object', 'found');
    assert.equal(r!.title, 'Informe semanal');
    assert.match(r!.body, /Write it\./);
    assert.ok(!r!.body.includes('description:'), 'the body, without its front matter');
    assert.deepEqual(r!.otherFiles, []);
    // A recipe of «Tuya» with a file besides SKILL.md (and its form): the file is named.
    await writeFile(join(lib.userDir, 'skills', 'informe', 'plantilla.md'), 'x');
    const files = async (n: string) => ((await recipes.launchBody(n)) as { otherFiles: string[] }).otherFiles;
    assert.deepEqual(await files('informe'), ['plantilla.md']);
    assert.ok(!(await files('revisar-contrato')).includes('inputs.schema.json'), 'its form is not another file');
    // A plain skill of «Tuya»: not a recipe (OpenCode has it as a skill). Unknown, a project's skill: nothing.
    assert.equal(await recipes.launchBody('normal'), 'skill');
    assert.equal(await recipes.launchBody('nada'), null);
    assert.equal(await recipes.launchBody('deploy'), null, 'only «Tuya» and the kit are /battuta:');
    void lib;
  } finally { await cleanup(); }
});

test('the assistant chosen goes with the launch; none chosen, Claude Code by name, never the session\'s default', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { recipes, created, shop } = await setup(dir);
    await recipes.launch(base({ assistant: 'opencode', projectPath: shop }));
    await recipes.launch(base({ projectPath: shop }));
    assert.equal((created[0] as { assistant?: string }).assistant, 'opencode');
    assert.equal((created[1] as { assistant?: string }).assistant, 'claude-code');
  } finally { await cleanup(); }
});

test('a project\'s or Claude Code\'s own recipe (`/<name>`) is not launched with another assistant', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { recipes, shop } = await setup(dir);
    assert.deepEqual(await code(recipes.launch(base({ layer: `project:${shop}`, name: 'deploy', projectPath: shop, assistant: 'opencode' }))), ['claude-only', []]);
    assert.equal(await code(recipes.launch(base({ layer: `project:${shop}`, name: 'deploy', projectPath: shop }))), 'ok', 'with Claude Code, as always');
    assert.deepEqual(await recipes.check({ layer: `project:${shop}`, name: 'deploy' }, shop, 'opencode'), { error: 'recipe-claude-only' });
    assert.equal(await recipes.check({ layer: `project:${shop}`, name: 'deploy' }, shop), null);
  } finally { await cleanup(); }
});
