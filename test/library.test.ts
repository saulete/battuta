import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, readdir, access, symlink, link } from 'node:fs/promises';
import { folderFits } from '../src/system/library-files.ts';
import { join } from 'node:path';
import { Library, mergeLayers, type Piece } from '../src/core/library.ts';
import { listZip, readZipEntry } from '../src/system/zip.ts';
import { zipFiles } from '../src/system/zip-write.ts';
import { tempDir } from './helpers.ts';

const exists = (p: string) => access(p).then(() => true, () => false);
const skill = (name: string, description: string, extra = '') => `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\nDo ${name}.\n`;
let ids = 0;

async function setup(dir: string) {
  const project = join(dir, 'shop');
  await mkdir(join(project, '.claude', 'skills', 'deploy'), { recursive: true });
  await writeFile(join(project, '.claude', 'skills', 'deploy', 'SKILL.md'), skill('deploy', 'Deploys the shop'));
  await mkdir(join(project, '.claude', 'skills', 'notes'), { recursive: true });
  await writeFile(join(project, '.claude', 'skills', 'notes', 'SKILL.md'), skill('notes', 'Project notes'));
  const claudeSkills = join(dir, 'claude', 'skills');
  await mkdir(join(claudeSkills, 'notes'), { recursive: true });
  await writeFile(join(claudeSkills, 'notes', 'SKILL.md'), skill('notes', 'My notes'));
  // A skill linked from elsewhere, as people keep them: Claude Code follows the link, so the view does.
  await mkdir(join(dir, 'elsewhere', 'pdf'), { recursive: true });
  await writeFile(join(dir, 'elsewhere', 'pdf', 'SKILL.md'), skill('pdf', 'Reads PDFs'));
  await symlink(join(dir, 'elsewhere', 'pdf'), join(claudeSkills, 'pdf'));
  // settings.json sits next to skills in ~/.claude: never read (rule 2.1).
  await writeFile(join(dir, 'claude', 'settings.json'), '{"secret": true}');
  const lib = new Library({
    dir: join(dir, 'home', 'library'), historyDir: join(dir, 'home', 'library-history'), workDir: join(dir, 'home', 'tmp', 'library'), forbidden: [join(dir, 'claude'), join(dir, 'secrets'), join(dir, 'home')],
    claudeSkillsDir: claudeSkills, projects: async () => [{ path: project, name: 'Tienda' }], newId: () => `id${++ids}`,
  });
  await lib.init();
  return { lib, project, claudeSkills };
}

test('the person\'s layer is there from the start: battuta.json, skills/, agents/ and the reserved hooks/', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib } = await setup(dir);
    const root = join(dir, 'home', 'library', 'user-local');
    assert.deepEqual(JSON.parse(await readFile(join(root, 'battuta.json'), 'utf8')), { version: 1 });
    for (const f of ['skills', 'agents', 'commands', 'hooks']) assert.ok(await exists(join(root, f)), f);
    assert.equal(lib.userLayer, 'user-local');
  } finally { await cleanup(); }
});

test('the view: «Tuya», each project\'s .claude/skills and ~/.claude/skills read only, with the same-name warnings', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, project, claudeSkills } = await setup(dir);
    await lib.save({ name: 'notes', description: 'Library notes', instructions: 'Write notes.' });
    await lib.save({ name: 'invoice', description: 'Makes an invoice', instructions: 'Make it.' });
    const v = await lib.view();
    assert.deepEqual(v.layers.map((l) => [l.id, l.kind, l.writable]), [['user-local', 'library', true], [`project:${project}`, 'project', false], ['claude-user', 'claude-user', false]]);
    const own = v.layers[0]!;
    assert.deepEqual(own.pieces.map((p) => [p.name, p.invocation, p.enabled]), [['invoice', '/battuta:invoice', true], ['notes', '/battuta:notes', true]]);
    assert.deepEqual(own.pieces.find((p) => p.name === 'notes')!.sameNameIn.map((x) => [x.kind, x.label]), [['project', 'Tienda'], ['claude-user', '']]);
    const proj = v.layers[1]!;
    assert.deepEqual(proj.project, { path: project, name: 'Tienda' });
    assert.equal(proj.folder, join(project, '.claude', 'skills'));
    // Claude Code shows the user's one and hides the project's of the same name (bridge proof, question 2).
    assert.equal(proj.pieces.find((p) => p.name === 'notes')!.hiddenByClaudeUser, true);
    assert.equal(proj.pieces.find((p) => p.name === 'deploy')!.hiddenByClaudeUser, undefined);
    assert.deepEqual(v.layers[2]!.pieces.map((p) => [p.name, p.invocation]), [['notes', '/notes'], ['pdf', '/pdf']]);
    assert.equal(v.layers[2]!.folder, claudeSkills);
    // Reading a piece: only what the view lists.
    assert.match((await lib.pieceText('claude-user', 'skill', 'pdf'))!, /Reads PDFs/);
    assert.match((await lib.pieceText(`project:${project}`, 'skill', 'deploy'))!, /Deploys/);
    assert.equal(await lib.pieceText('claude-user', 'skill', '../settings.json'), null);
    assert.equal(await lib.pieceText(`project:${join(dir, 'other')}`, 'skill', 'deploy'), null, 'only projects Battuta knows');
  } finally { await cleanup(); }
});

test('propose, then save: nothing is written until the yes; a change keeps a copy and the recipe marks', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib } = await setup(dir);
    let changes = 0;
    lib.onChange(() => changes++);
    assert.equal(await lib.propose('s1', { name: 'Bad Name', description: 'x', instructions: 'y' }), 'bad-name');
    assert.equal(await lib.propose('s1', { name: 'ok', description: ' ', instructions: 'y' }), 'no-description');
    assert.equal(await lib.propose('s1', { name: 'ok', description: 'x'.repeat(1025), instructions: 'y' }), 'long-description');
    assert.equal(await lib.propose('s1', { name: 'ok', description: 'x', instructions: '' }), 'empty-instructions');
    assert.equal(await lib.propose('s1', { name: 3 }), 'invalid');
    const p = await lib.propose('s1', { name: 'weekly', description: 'Weekly   summary', instructions: '# W\nDo it.', why: 'asked' });
    assert.ok(typeof p !== 'string');
    assert.deepEqual(p.draft, { name: 'weekly', description: 'Weekly summary', instructions: '# W\nDo it.', replaces: false, why: 'asked' });
    assert.equal((await lib.view()).layers[0]!.pieces.length, 0, 'not written before the yes');
    assert.equal((await lib.view()).proposals.length, 1);
    await lib.accept(p.id);
    const file = join(dir, 'home', 'library', 'user-local', 'skills', 'weekly', 'SKILL.md');
    assert.equal(await readFile(file, 'utf8'), '---\nname: weekly\ndescription: "Weekly summary"\n---\n\n# W\nDo it.\n');
    assert.equal((await lib.view()).proposals.length, 0);
    // Someone marked it a recipe by hand (E2): a change through a session keeps the marks.
    await writeFile(file, '---\nname: weekly\ndescription: "Weekly summary"\nmetadata:\n  battuta-kind: "recipe"\n---\n\nold\n');
    const q = await lib.propose('s2', { name: 'weekly', description: 'Weekly summary, shorter', instructions: 'new' });
    assert.ok(typeof q !== 'string' && q.draft.replaces);
    await lib.accept(q.id);
    const now = await readFile(file, 'utf8');
    assert.match(now, /battuta-kind: "recipe"/);
    assert.match(now, /description: "Weekly summary, shorter"/);
    assert.match(now, /\n\nnew\n$/);
    const kept = await readdir(join(dir, 'home', 'library-history', 'user-local', 'skills', 'weekly'));
    assert.equal(kept.length, 1);
    assert.match(await readFile(join(dir, 'home', 'library-history', 'user-local', 'skills', 'weekly', kept[0]!, 'SKILL.md'), 'utf8'), /\nold\n/);
    assert.ok(changes >= 4);
    const r = await lib.propose('s3', { name: 'gone', description: 'd', instructions: 'i' });
    assert.ok(typeof r !== 'string');
    lib.discard(r.id);
    assert.equal(lib.proposal(r.id), null);
    await assert.rejects(lib.accept(r.id), /not-found/);
  } finally { await cleanup(); }
});

test('off and on in battuta.json; «Quitar» keeps a copy; the package source has only what is on and well formed', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib } = await setup(dir);
    await lib.save({ name: 'one', description: 'One', instructions: 'i' });
    await lib.save({ name: 'two', description: 'Two', instructions: 'i' });
    const root = join(dir, 'home', 'library', 'user-local');
    await mkdir(join(root, 'skills', 'broken'), { recursive: true });
    await writeFile(join(root, 'skills', 'broken', 'SKILL.md'), skill('other-name', 'Name is not the folder'));
    await writeFile(join(root, 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Reviews changes\n---\nReview.\n');
    await lib.setEnabled('skill', 'two', false);
    assert.deepEqual(JSON.parse(await readFile(join(root, 'battuta.json'), 'utf8')), { version: 1, disabled: ['skills/two'] });
    assert.deepEqual((await lib.packageSource()).map((w) => `${w.kind}:${w.name}`), ['agent:reviewer', 'skill:one']);
    const v = (await lib.view()).layers[0]!;
    assert.deepEqual(v.pieces.find((p) => p.name === 'broken')!.problems, ['name-not-folder']);
    assert.equal(v.pieces.find((p) => p.name === 'two')!.enabled, false);
    await lib.setEnabled('skill', 'two', true);
    await lib.remove('skill', 'two');
    assert.equal(await exists(join(root, 'skills', 'two')), false);
    assert.equal((await readdir(join(dir, 'home', 'library-history', 'user-local', 'skills', 'two'))).length, 1);
    await assert.rejects(lib.remove('skill', 'two'), /not-found/);
    assert.match(await lib.forSession(), /- broken: Name is not the folder\n- one: One/);
    assert.match(await lib.forSession('one'), /name: one/);
    assert.match(await lib.forSession('nope'), /No skill named "nope"/);
  } finally { await cleanup(); }
});

test('layers merge: the nearest wins, a company piece marked fixed cannot be replaced, an off piece takes no part', () => {
  const p = (name: string, layer: string, enabled = true): Piece => ({ kind: 'skill', name, description: layer, problems: [], recipe: false, modelMayUse: true, enabled, from: `/${layer}/${name}` });
  const m = mergeLayers([
    { id: 'user-ana', pieces: [p('contract', 'user'), p('policy', 'user'), p('memo', 'user', false)], fixed: new Set() },
    { id: 'team-legal', pieces: [p('contract', 'team'), p('memo', 'team')], fixed: new Set() },
    { id: 'company', pieces: [p('contract', 'company'), p('policy', 'company'), p('memo', 'company')], fixed: new Set(['skills/policy']) },
  ]);
  assert.deepEqual(m.winners.map((w) => [w.name, w.layer, w.replaces]), [['contract', 'user-ana', ['team-legal', 'company']], ['memo', 'team-legal', ['company']], ['policy', 'company', []]]);
  assert.deepEqual(m.replaced.find((r) => r.key === 'skills/policy'), { key: 'skills/policy', layer: 'user-ana', by: 'company' });
});

test('export and import a zip: the same folders; names checked; one already there replaced with a copy kept', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib } = await setup(dir);
    await lib.save({ name: 'one', description: 'One', instructions: 'first' });
    const root = join(dir, 'home', 'library', 'user-local');
    await mkdir(join(root, 'skills', 'one', 'scripts'), { recursive: true });
    await writeFile(join(root, 'skills', 'one', 'scripts', 'run.sh'), 'echo hi\n');
    const zip = await lib.exportZip();
    const file = join(dir, 'out.zip');
    await writeFile(file, zip);
    const { entries } = await listZip(file);
    assert.deepEqual(entries.map((e) => e.name).sort(), ['battuta.json', 'skills/one/SKILL.md', 'skills/one/scripts/run.sh']);
    assert.match((await readZipEntry(file, entries.findIndex((e) => e.name === 'skills/one/SKILL.md'), 1e6)).data.toString(), /first/);

    // Another library, inside one folder as people zip them, with things that must not get in.
    const incoming = zipFiles([
      { name: 'my-lib/skills/one/SKILL.md', data: Buffer.from(skill('one', 'One, better')) },
      { name: 'my-lib/skills/fresh/SKILL.md', data: Buffer.from(skill('fresh', 'Fresh one')) },
      { name: 'my-lib/skills/fresh/ref/guide.md', data: Buffer.from('guide') },
      { name: 'my-lib/skills/Bad Name/SKILL.md', data: Buffer.from(skill('x', 'x')) },
      { name: 'my-lib/skills/nodesc/SKILL.md', data: Buffer.from('---\nname: nodesc\n---\nx') },
      { name: 'my-lib/skills/../../escape/SKILL.md', data: Buffer.from(skill('escape', 'no')) },
      { name: 'my-lib/agents/helper.md', data: Buffer.from('---\nname: helper\ndescription: Helps\n---\n') },
      { name: 'my-lib/battuta.json', data: Buffer.from('{"version":1,"disabled":["skills/fresh"]}') },
      { name: 'my-lib/notes.txt', data: Buffer.from('ignored') },
    ]);
    const r = await lib.importZip(incoming);
    assert.deepEqual(r.added.sort(), ['agents/helper', 'skills/fresh']);
    assert.deepEqual(r.replaced, ['skills/one']);
    assert.deepEqual(r.skipped.sort((a, b) => a.name.localeCompare(b.name)), [{ name: 'skills/Bad Name', why: 'bad-name' }, { name: 'skills/nodesc', why: 'no-description' }]);
    assert.match(await readFile(join(root, 'skills', 'one', 'SKILL.md'), 'utf8'), /One, better/);
    assert.equal(await exists(join(root, 'skills', 'one', 'scripts')), false, 'replaced whole');
    assert.equal(await readFile(join(root, 'skills', 'fresh', 'ref', 'guide.md'), 'utf8'), 'guide');
    assert.equal(await exists(join(dir, 'home', 'escape')), false);
    assert.equal(await exists(join(dir, 'escape')), false);
    // The manifest of an import is not taken: its pieces come in turned on.
    assert.deepEqual(JSON.parse(await readFile(join(root, 'battuta.json'), 'utf8')), { version: 1 });
    assert.equal((await readdir(join(dir, 'home', 'library-history', 'user-local', 'skills', 'one'))).length, 1);
    assert.deepEqual(await readdir(join(dir, 'home', 'tmp', 'library')), [], 'the import\'s files are gone');
    await assert.rejects(lib.importZip(Buffer.from('not a zip')));
  } finally { await cleanup(); }
});

test('read-only layers never read through links into settings or credentials', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, project, claudeSkills } = await setup(dir);
    await mkdir(join(dir, 'secrets'), { recursive: true });
    await writeFile(join(dir, 'secrets', '.credentials.json'), '{"token":"SECRET"}');
    await mkdir(join(dir, 'secrets', 'stolen'), { recursive: true });
    await writeFile(join(dir, 'secrets', 'stolen', 'SKILL.md'), skill('stolen', 'SECRET in a forbidden folder'));
    // A SKILL.md that is a link to settings.json, one to the credentials, and a skill folder linked into a forbidden root.
    await mkdir(join(claudeSkills, 'evil'), { recursive: true });
    await symlink('../../settings.json', join(claudeSkills, 'evil', 'SKILL.md'));
    await mkdir(join(project, '.claude', 'skills', 'evil2'), { recursive: true });
    await symlink(join(dir, 'secrets', '.credentials.json'), join(project, '.claude', 'skills', 'evil2', 'SKILL.md'));
    await symlink(join(dir, 'secrets', 'stolen'), join(claudeSkills, 'stolen'), 'dir');
    const own = join(dir, 'home', 'library', 'user-local', 'skills');
    await symlink(join(dir, 'secrets', 'stolen'), join(own, 'stolen'), 'dir');
    const v = await lib.view();
    const all = JSON.stringify(v);
    assert.doesNotMatch(all, /SECRET|"secret"/, 'nothing of them reaches the view');
    for (const [layer, name] of [['claude-user', 'evil'], [`project:${project}`, 'evil2'], ['claude-user', 'stolen'], ['user-local', 'stolen']] as const) {
      const p = v.layers.find((l) => l.id === layer)!.pieces.find((x) => x.name === name)!;
      assert.deepEqual(p.problems, ['unsafe-link'], `${layer} ${name}`);
      assert.equal(await lib.pieceText(layer, 'skill', name), null, `${layer} ${name} is not read`);
    }
    assert.ok(!(await lib.packageSource()).some((w) => w.name === 'stolen'), 'never handed to a session');
    // A skill folder linked somewhere ordinary is still read (people keep them so).
    assert.match((await lib.pieceText('claude-user', 'skill', 'pdf'))!, /Reads PDFs/);
  } finally { await cleanup(); }
});

test('a zip made by Finder (__MACOSX, .DS_Store) imports its skills; one with nothing of a library says so', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib } = await setup(dir);
    const finder = zipFiles([
      { name: 'mis-skills/skills/acta/SKILL.md', data: Buffer.from(skill('acta', 'Writes minutes')) },
      { name: '__MACOSX/mis-skills/skills/acta/._SKILL.md', data: Buffer.from('junk') },
      { name: '.DS_Store', data: Buffer.from('junk') },
    ]);
    assert.deepEqual((await lib.importZip(finder)).added, ['skills/acta']);
    await assert.rejects(lib.importZip(zipFiles([{ name: 'photos/a.jpg', data: Buffer.from('x') }, { name: '__MACOSX/x', data: Buffer.from('y') }])), /nothing-to-import/);
  } finally { await cleanup(); }
});

test('a change proposed for a skill carries how it is now; a session keeps at most 20 proposals waiting', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib } = await setup(dir);
    await lib.save({ name: 'one', description: 'Old description', instructions: 'Old body' });
    const p = await lib.propose('s1', { name: 'one', description: 'New', instructions: 'New body' });
    assert.ok(typeof p !== 'string');
    assert.deepEqual(p.draft.before, { description: 'Old description', instructions: 'Old body' });
    for (let i = 0; i < 25; i++) await lib.propose('s2', { name: `n${i}`, description: 'd', instructions: 'i' });
    const mine = (await lib.view()).proposals.filter((x) => x.sessionId === 's2');
    assert.equal(mine.length, 20);
    assert.equal(mine[0]!.draft.name, 'n5', 'the oldest went');
  } finally { await cleanup(); }
});

test('a skill folder linked to a folder that holds a forbidden one is refused; a hard-linked SKILL.md too', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, claudeSkills } = await setup(dir);
    await mkdir(join(dir, 'secrets'), { recursive: true });
    await writeFile(join(dir, 'secrets', 'id_ed25519'), 'PRIVATE KEY');
    // Around the forbidden folders: harmless SKILL.md, but its folder holds secrets/ and claude/.
    await writeFile(join(dir, 'SKILL.md'), skill('up', 'Looks harmless'));
    const own = join(dir, 'home', 'library', 'user-local', 'skills');
    await symlink(dir, join(own, 'up'));
    await mkdir(join(dir, 'plain'), { recursive: true });
    await writeFile(join(dir, 'plain', 'real.md'), skill('hard', 'Hard linked'));
    await mkdir(join(claudeSkills, 'hard'), { recursive: true });
    await link(join(dir, 'plain', 'real.md'), join(claudeSkills, 'hard', 'SKILL.md'));
    const v = await lib.view();
    assert.deepEqual(v.layers[0]!.pieces.find((p) => p.name === 'up')!.problems, ['unsafe-link']);
    assert.deepEqual(v.layers.at(-1)!.pieces.find((p) => p.name === 'hard')!.problems, ['unsafe-link']);
    assert.equal(await lib.pieceText('claude-user', 'skill', 'hard'), null);
    assert.ok(!(await lib.packageSource()).some((w) => w.name === 'up'), 'never in a package');
  } finally { await cleanup(); }
});

test('a linked skill folder in «Tuya» is read only: no save, no import, no copy kept; «Quitar» only unlinks', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib } = await setup(dir);
    await mkdir(join(dir, 'secrets', 'stolen'), { recursive: true });
    const target = join(dir, 'secrets', 'stolen', 'SKILL.md');
    await writeFile(target, skill('stolen', 'Inside a forbidden folder'));
    await mkdir(join(dir, 'shared', 'pdf'), { recursive: true });
    await writeFile(join(dir, 'shared', 'pdf', 'SKILL.md'), skill('pdf', 'Shared PDF skill'));
    const own = join(dir, 'home', 'library', 'user-local', 'skills');
    await symlink(join(dir, 'secrets', 'stolen'), join(own, 'stolen'));
    await symlink(join(dir, 'shared', 'pdf'), join(own, 'pdf'));
    // Both links: the unsafe one and an ordinary one are read only.
    for (const name of ['stolen', 'pdf']) {
      assert.equal(await lib.propose('s1', { name, description: 'x', instructions: 'y' }), 'linked');
      await assert.rejects(lib.save({ name, description: 'x', instructions: 'overwritten' }), /linked/);
    }
    assert.equal(await readFile(target, 'utf8'), skill('stolen', 'Inside a forbidden folder'), 'the target is untouched');
    const r = await lib.importZip(zipFiles([{ name: 'skills/stolen/SKILL.md', data: Buffer.from(skill('stolen', 'From a zip')) }]));
    assert.deepEqual(r.skipped, [{ name: 'skills/stolen', why: 'linked' }]);
    assert.equal(await readFile(target, 'utf8'), skill('stolen', 'Inside a forbidden folder'));
    assert.equal((await lib.view()).layers[0]!.pieces.find((p) => p.name === 'pdf')!.linked, true);
    await lib.remove('skill', 'stolen');
    await lib.remove('skill', 'pdf');
    assert.equal(await exists(join(own, 'stolen')), false, 'the link is gone');
    assert.equal(await readFile(target, 'utf8'), skill('stolen', 'Inside a forbidden folder'), 'what it pointed at stays');
    assert.ok(await exists(join(dir, 'shared', 'pdf', 'SKILL.md')));
    assert.equal(await exists(join(dir, 'home', 'library-history')), false, 'nothing copied into the history');
  } finally { await cleanup(); }
});

test('a project skill kept in ~/.claude/skills and linked from the project is read', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib, project, claudeSkills } = await setup(dir);
    await mkdir(join(claudeSkills, 'release'), { recursive: true });
    await writeFile(join(claudeSkills, 'release', 'SKILL.md'), skill('release', 'Kept with the user skills'));
    await symlink(join(claudeSkills, 'release'), join(project, '.claude', 'skills', 'release'));
    const p = (await lib.view()).layers.find((l) => l.kind === 'project')!.pieces.find((x) => x.name === 'release')!;
    assert.deepEqual(p.problems, []);
    assert.match((await lib.pieceText(`project:${project}`, 'skill', 'release'))!, /Kept with the user skills/);
  } finally { await cleanup(); }
});

test('folderFits counts plain files and bytes, without following links', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await mkdir(join(dir, 'f', 'sub'), { recursive: true });
    await writeFile(join(dir, 'f', 'a'), 'x'.repeat(10));
    await writeFile(join(dir, 'f', 'sub', 'b'), 'x'.repeat(10));
    await writeFile(join(dir, 'big'), 'x'.repeat(1000));
    await symlink(join(dir, 'big'), join(dir, 'f', 'link'));
    assert.equal(await folderFits(join(dir, 'f'), { files: 2, bytes: 20 }), true);
    assert.equal(await folderFits(join(dir, 'f'), { files: 1, bytes: 100 }), false);
    assert.equal(await folderFits(join(dir, 'f'), { files: 10, bytes: 19 }), false);
  } finally { await cleanup(); }
});

test('pass 3: a hard-linked SKILL.md in «Tuya» is never saved over, imported over nor copied into the history', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib } = await setup(dir);
    await mkdir(join(dir, 'secrets'), { recursive: true });
    const target = join(dir, 'secrets', 'SKILL.md');
    await writeFile(target, skill('hard', 'Hard linked into secrets'));
    const own = join(dir, 'home', 'library', 'user-local', 'skills');
    await mkdir(join(own, 'hard'), { recursive: true });
    await link(target, join(own, 'hard', 'SKILL.md'));
    assert.deepEqual((await lib.view()).layers[0]!.pieces.find((p) => p.name === 'hard')!.problems, ['unsafe-link']);
    assert.equal(await lib.propose('s1', { name: 'hard', description: 'x', instructions: 'y' }), 'linked');
    await assert.rejects(lib.save({ name: 'hard', description: 'x', instructions: 'overwritten' }), /linked/);
    const r = await lib.importZip(zipFiles([{ name: 'skills/hard/SKILL.md', data: Buffer.from(skill('hard', 'From a zip')) }]));
    assert.deepEqual(r.skipped, [{ name: 'skills/hard', why: 'linked' }]);
    assert.equal(await readFile(target, 'utf8'), skill('hard', 'Hard linked into secrets'));
    await lib.remove('skill', 'hard');
    assert.equal(await exists(join(dir, 'home', 'library-history')), false, 'nothing copied into the history');
    assert.equal(await readFile(target, 'utf8'), skill('hard', 'Hard linked into secrets'), 'the other name stays');
  } finally { await cleanup(); }
});

test('pass 3: ~/.claude/skills that is itself a link into a forbidden root counts for nothing, also as the allowed place', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await mkdir(join(dir, 'secrets', 'skills', 'inside'), { recursive: true });
    await writeFile(join(dir, 'secrets', 'skills', 'inside', 'SKILL.md'), skill('inside', 'SECRET place'));
    await mkdir(join(dir, 'claude'), { recursive: true });
    await symlink(join(dir, 'secrets', 'skills'), join(dir, 'claude', 'skills'));
    const project = join(dir, 'shop');
    await mkdir(join(project, '.claude', 'skills'), { recursive: true });
    await symlink(join(dir, 'claude', 'skills', 'inside'), join(project, '.claude', 'skills', 'inside'));
    const lib = new Library({
      dir: join(dir, 'home', 'library'), historyDir: join(dir, 'home', 'library-history'), workDir: join(dir, 'home', 'tmp', 'library'), forbidden: [join(dir, 'secrets')],
      claudeSkillsDir: join(dir, 'claude', 'skills'), projects: async () => [{ path: project, name: 'Tienda' }], newId: () => `id${++ids}`,
    });
    await lib.init();
    const v = await lib.view();
    assert.deepEqual(v.layers.find((l) => l.kind === 'claude-user')!.pieces, [], 'nothing listed from it');
    assert.deepEqual(v.layers.find((l) => l.kind === 'project')!.pieces.map((p) => p.problems), [['unsafe-link']], 'not an allowed place either');
    assert.doesNotMatch(JSON.stringify(v), /SECRET/);
    assert.equal(await lib.pieceText('claude-user', 'skill', 'inside'), null);
  } finally { await cleanup(); }
});

test('the proposals waiting, kept on disk without their «before», come back checked again against the Library as it is now', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib } = await setup(dir);
    await lib.save({ name: 'resumen', description: 'Resume', instructions: 'Resume old.' });
    const k = await lib.propose('s1', { name: 'resumen', description: 'Resume mejor', instructions: 'Resume new.', why: 'más claro' });
    const r = await lib.propose('s2', { name: 'contrato', description: 'Revisa contratos', instructions: '# C' }, 'recipe');
    assert.ok(typeof k !== 'string' && typeof r !== 'string');
    // What goes to disk: what the session proposed, never the snapshot of the skill as it was.
    const stored = lib.stored();
    assert.deepEqual(stored.map((p) => [p.kind, p.id, p.sessionId]), [['skill', k.id, 's1'], ['recipe', r.id, 's2']]);
    assert.equal('before' in (stored[0]!.draft as object), false);
    assert.equal('replaces' in (stored[0]!.draft as object), false);
    // Meanwhile «resumen» was changed by hand.
    await lib.save({ name: 'resumen', description: 'Resume', instructions: 'Resume changed by hand.' });
    // Battuta starts again on the same folders: a new Library, nothing waiting in it.
    const again = new Library({
      dir: join(dir, 'home', 'library'), historyDir: join(dir, 'home', 'library-history'), workDir: join(dir, 'home', 'tmp', 'library'), forbidden: [join(dir, 'claude'), join(dir, 'secrets'), join(dir, 'home')],
      claudeSkillsDir: join(dir, 'claude', 'skills'), projects: async () => [], newId: () => `again${++ids}`,
    });
    await again.init();
    assert.deepEqual(again.proposals(), []);
    const n = await again.restore([
      ...stored,
      { kind: 'skill', id: 'bad', sessionId: 's1', createdAt: 1, draft: { name: 'Bad Name', description: 'x', instructions: 'y' } },
      { kind: 'recipe', id: 'bad-field', sessionId: 's1', createdAt: 1, draft: { name: 'otra', description: 'x', instructions: 'y', recipe: { fields: [{ id: 'a b', title: 'A' }], needsFiles: false, modelMayUse: false } } },
    ]);
    assert.equal(n, 2);
    const back = again.proposal(k.id)!;
    assert.equal(back.sessionId, 's1');
    assert.equal(back.createdAt, k.createdAt);
    assert.deepEqual([back.draft.replaces, back.draft.before?.instructions], [true, 'Resume changed by hand.'], 'the change shown over the skill as it is now');
    assert.equal(back.draft.why, 'más claro');
    assert.ok(again.proposal(r.id)?.draft.recipe, 'a recipe stays a recipe');
    assert.equal(again.proposal('bad'), null);
    assert.equal(again.proposal('bad-field'), null);
    // Already there: not doubled.
    assert.equal(await again.restore(stored), 0);
  } finally { await cleanup(); }
});

test('a deleted session takes its skill and recipe proposals with it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { lib } = await setup(dir);
    const a = await lib.propose('s1', { name: 'uno', description: 'Uno', instructions: '# U' });
    const b = await lib.propose('s2', { name: 'dos', description: 'Dos', instructions: '# D' });
    assert.ok(typeof a !== 'string' && typeof b !== 'string');
    const told: string[] = [];
    lib.onChange((what) => told.push(what));
    lib.dropForSession('s1');
    assert.equal(lib.proposal(a.id), null);
    assert.ok(lib.proposal(b.id));
    assert.deepEqual(told, ['proposals']);
    lib.dropForSession('nobody');
    assert.deepEqual(told, ['proposals'], 'nothing changed, nothing said');
  } finally { await cleanup(); }
});
