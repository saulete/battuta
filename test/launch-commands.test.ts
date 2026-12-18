import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { fakeDisk } from './fake-disk.ts';
import { launchCommands, type LaunchPiece } from '../src/core/launch-commands.ts';
import { ASSISTANT_COMMANDS } from '../src/engine/assistant-commands.ts';
import { commandLabel, commandTyped, filterCommands, menuLines, withCommand } from '../web/src/command-list.ts';
import { SessionManager } from '../src/core/sessions.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/** Until it holds (every 20 ms); 60 s is only a net, so a load never makes it fail. */

const piece = (kind: LaunchPiece['kind'], name: string, more: Partial<LaunchPiece> = {}): LaunchPiece => ({ kind, name, description: `about ${name}`, enabled: true, problems: [], ...more });

test('launchCommands: ~/.claude, that project and what the bridge hands from the Library; on and callable, one per name', () => {
  const read = {
    personal: [piece('skill', 'deploy', { description: 'mine' }), piece('skill', 'Bad Name', { problems: ['bad-name'] }), piece('command', 'notes')],
    project: [piece('skill', 'deploy'), piece('command', 'review'), piece('skill', 'off', { enabled: false }), piece('agent', 'helper')],
    library: [piece('skill', 'weekly')],
  };
  const all = launchCommands(read).filter((c) => c.group !== 'assistant');
  assert.deepEqual(all.map((c) => c.name), ['battuta:weekly', 'deploy', 'notes', 'review']);
  assert.equal(all.find((c) => c.name === 'deploy')!.description, 'mine', 'as Claude Code: the personal one over the project’s');
  assert.deepEqual(launchCommands(read, false).filter((c) => c.group !== 'assistant').map((c) => c.name), ['deploy', 'notes', 'review'], 'the Library module off, or its package refused');
});

test('launchCommands: three groups in order, recipes, skills and the assistant’s own commands, each by name', () => {
  const read = {
    personal: [piece('skill', 'deploy')],
    project: [piece('command', 'release')],
    library: [piece('skill', 'weekly'), piece('skill', 'informe', { recipe: true }), piece('skill', 'acta', { recipe: true })],
  };
  const all = launchCommands(read, true, ASSISTANT_COMMANDS['claude-code']);
  const groups = (g: string) => all.filter((c) => c.group === g).map((c) => c.name);
  assert.deepEqual(groups('recipe'), ['battuta:acta', 'battuta:informe']);
  assert.deepEqual(groups('skill'), ['battuta:weekly', 'deploy', 'release']);
  assert.deepEqual(groups('assistant'), ['compact', 'context', 'init', 'review', 'security-review']);
  assert.deepEqual([...new Set(all.map((c) => c.group))], ['recipe', 'skill', 'assistant'], 'the groups in this order');
  // A built-in command's phrase is a page text, in the person's language.
  assert.equal(all.find((c) => c.name === 'compact')!.descriptionKey, 'commands.builtin.claude.compact');
});

test('launchCommands: a live process only completes the list, with no name twice', () => {
  const read = { personal: [piece('skill', 'deploy')], project: [], library: [piece('skill', 'weekly')] };
  const live = [
    { name: 'compact', description: 'Clear conversation history but keep a summary', argumentHint: '' },
    { name: 'deploy', description: 'from the process', argumentHint: '' },
    { name: 'battuta:weekly', description: '', argumentHint: '' },
    { name: 'battuta:other', description: 'a plugin skill', argumentHint: '' },
    { name: 'pr-comments', description: 'Get comments from a GitHub pull request', argumentHint: '' },
  ];
  const all = launchCommands(read, true, ASSISTANT_COMMANDS['claude-code'], live);
  const names = all.map((c) => c.name);
  assert.equal(names.length, new Set(names).size, 'no duplicates');
  assert.equal(all.find((c) => c.name === 'deploy')!.description, 'about deploy', 'what Battuta knows stays');
  assert.equal(all.find((c) => c.name === 'compact')!.descriptionKey, 'commands.builtin.claude.compact');
  assert.equal(all.find((c) => c.name === 'pr-comments')!.group, 'assistant', 'a new one of the process: the assistant’s');
  assert.equal(all.find((c) => c.name === 'battuta:other')!.group, 'skill');
});

test('launchCommands with OpenCode: its own commands, the Library’s skills, never Claude Code’s folders', () => {
  const read = { personal: [piece('skill', 'deploy')], project: [piece('command', 'release')], library: [piece('skill', 'weekly'), piece('skill', 'informe', { recipe: true })] };
  const all = launchCommands(read, true, ASSISTANT_COMMANDS.opencode);
  assert.deepEqual(all.map((c) => [c.group, c.name]), [
    ['recipe', 'battuta:informe'], ['skill', 'battuta:weekly'],
    ['assistant', 'compact'], ['assistant', 'goal'], ['assistant', 'init'], ['assistant', 'review'],
  ]);
  assert.ok(all.filter((c) => c.group === 'assistant').every((c) => c.descriptionKey?.startsWith('commands.builtin.opencode.')));
});

test('the command list of the box: what is typed, the matches, the text after picking', () => {
  assert.equal(commandTyped('/'), '');
  assert.equal(commandTyped('/battuta:we'), 'battuta:we');
  assert.equal(commandTyped('hola /re'), null, 'only at the start');
  assert.equal(commandTyped('/review '), null, 'done once there is a space');
  assert.equal(commandTyped('/reunión'), 'reunión', 'letters with accents too');
  const list = [{ name: 'battuta:review', description: '', argumentHint: '' }, { name: 'compact', description: 'shrink it', argumentHint: '' }, { name: 'review', description: '', argumentHint: '' }];
  assert.deepEqual(filterCommands(list, 're').map((c) => c.name), ['battuta:review', 'review'], 'by the name without «battuta:»');
  assert.deepEqual(filterCommands(list, '').map((c) => c.name), ['battuta:review', 'compact', 'review']);
  assert.deepEqual(filterCommands(list, 'shrink').map((c) => c.name), ['compact'], 'and by its phrase');
  assert.equal(filterCommands(list, 'x').length, 0);
  assert.deepEqual(withCommand('/re', 3, 'review'), { text: '/review ', caret: 8 });
  assert.deepEqual(withCommand('/ the PR', 1, 'review'), { text: '/review the PR', caret: 8 });
  assert.deepEqual(withCommand('/hello world', 1, 'review'), { text: '/review hello world', caret: 8 }, '«/» on text already there keeps it');
});

test('the filter: title, name without «battuta:» and phrase, with no regard to case or accents; the person never types «battuta:»', () => {
  const acta = { name: 'battuta:kit-meeting-minutes', title: 'Acta de una reunión', description: 'Escribe el acta a partir de notas', argumentHint: '', group: 'recipe' as const };
  const list = [acta, { name: 'battuta:kit-quote', title: 'Presupuesto', description: 'Prepara un presupuesto en Excel', argumentHint: '', group: 'recipe' as const }, { name: 'compact', description: '', argumentHint: '', group: 'assistant' as const }];
  for (const typed of ['acta', 'ACTA', 'reunion', 'Reunión', 'meeting', 'kit-meet', 'battuta:kit-meet', 'notas']) {
    assert.deepEqual(filterCommands(list, typed).map((c) => c.name), ['battuta:kit-meeting-minutes'], typed);
  }
  assert.equal(commandLabel(acta), '/battuta:kit-meeting-minutes', 'shown as the command it writes; its title only helps to find it');
  assert.equal(commandLabel(list[2]!), '/compact');
});

test('five lines per group with nothing typed, then «N más»; typing shows every match; the groups in order', () => {
  const many = (group: 'recipe' | 'skill', n: number) => Array.from({ length: n }, (_, i) => ({ name: `battuta:${group}-${i}`, description: '', argumentHint: '', group }));
  const list = filterCommands([...many('skill', 2), ...many('recipe', 8), { name: 'compact', description: '', argumentHint: '', group: 'assistant' as const }], '');
  const shape = (lines: ReturnType<typeof menuLines>) => lines.map((l) => (l.kind === 'more' ? `+${l.n}` : l.c.name.replace('battuta:', '')));
  assert.deepEqual(shape(menuLines(list, '')), ['recipe-0', 'recipe-1', 'recipe-2', 'recipe-3', 'recipe-4', '+3', 'skill-0', 'skill-1', 'compact']);
  assert.deepEqual(shape(menuLines(list, '', ['recipe'])).length, 11, 'a group opened: all of it');
  assert.deepEqual(shape(menuLines(filterCommands(list, 'recipe'), 'recipe')).length, 8, 'with something typed: every match, no «N más»');
});

test('the launch box lists commands with no process; an open session asks its process again, not too often', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'shop', '.claude', 'skills', 'deploy'), { recursive: true });
  const shop = await realpath(join(dir, 'shop'));
  await writeFile(join(shop, '.claude', 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\ndescription: Deploys\n---\nDeploy.\n');
  await mkdir(join(dir, 'claude', 'skills', 'weekly-summary'), { recursive: true });
  await writeFile(join(dir, 'claude', 'skills', 'weekly-summary', 'SKILL.md'), '---\nname: weekly-summary\ndescription: Mine\n---\nx\n');
  await mkdir(join(shop, '.claude', 'commands'), { recursive: true });
  await writeFile(join(shop, '.claude', 'commands', 'release.md'), '---\ndescription: Cuts a release\n---\nRelease.\n');
  const engine = new FakeEngine(null, fakeDisk);
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    await post('/api/projects', { path: shop });
    const pid = (await get<{ id: string; path: string }[]>('/api/projects')).find((p) => p.path === shop)!.id;

    const list = await get<{ name: string; description: string; group: string }[]>(`/api/projects/${pid}/commands`);
    // The kit's recipes come in the Library's package too (`/battuta:kit-…`): the eight basic ones
    // and the four of the routine templates.
    assert.equal(list.filter((c) => c.name.startsWith('battuta:kit-')).length, 12);
    assert.deepEqual(list.filter((c) => c.group === 'skill').map((c) => c.name).filter((n) => !n.startsWith('battuta:kit-')), ['deploy', 'release', 'weekly-summary']);
    assert.ok(list.some((c) => c.group === 'assistant' && c.name === 'compact'), 'and the assistant’s own commands, with no process');
    assert.ok(list.filter((c) => c.name.startsWith('battuta:kit-')).some((c) => c.group === 'recipe'), 'the kit’s recipes under «Recetas»');
    assert.ok((list as { name: string; title?: string }[]).find((c) => c.name === 'battuta:kit-meeting-minutes')?.title, 'with their readable title, as on Recetas’ buttons');
    // OpenCode's box: its own commands and the Library's, not Claude Code's folders.
    const oc = await get<{ name: string; group: string }[]>(`/api/projects/${pid}/commands?assistant=opencode`);
    assert.ok(oc.some((c) => c.name === 'goal') && !oc.some((c) => c.name === 'deploy'));
    assert.equal(list.find((c) => c.name === 'deploy')!.description, 'Deploys');
    assert.equal(engine.sessions.length, 0, 'no process started for it');
    assert.equal((await fetch(`${base}/api/projects/nope/commands`, { headers: h })).status, 404);
    assert.equal((await fetch(`${base}/api/projects/${pid}/commands`)).status, 401);

    // An open session: asked again right after a Library change, otherwise not twice in a row.
    const { id } = (await (await post('/api/sessions', { cwd: shop, text: 'proposeskill', permissionMode: 'default' })).json()) as { id: string };
    // Its list is there at once (what Battuta knows); the process, once it runs, is asked too.
    assert.ok((await get<{ name: string }[]>(`/api/sessions/${id}/commands`)).some((c) => c.name === 'deploy'));
    await until(() => !!engine.sessions[0]?.handle);
    const handle = engine.sessions[0]!.handle!;
    let asks = 0;
    const real = handle.catalog!.bind(handle);
    handle.catalog = async () => { asks++; const c = await real(); return { ...c, commands: [...c.commands, { name: 'battuta:weekly-summary', description: '', argumentHint: '' }] }; };
    // «Just asked» is opened here, by an ask this test makes. The look at the start fills the list without
    // opening the 5 s window, and the first turn can end between the two requests: whether these two asked
    // depended on how the start, the turn and the pair raced, and one full run in nine saw it.
    app.sessions.commandsChanged();
    await until(async () => {
      const n = asks;
      await get<{ name: string }[]>(`/api/sessions/${id}/commands`);
      return asks > n;
    });
    const afterAsk = asks;
    await Promise.all([get(`/api/sessions/${id}/commands`), get(`/api/sessions/${id}/commands`)]);
    assert.equal(asks, afterAsk, 'just asked: what it has');
    // A skill saved in the Library while the session is open (its own proposal went to its «Automatizar» draft).
    assert.equal((await post('/api/library/save', { mode: 'new', kind: 'skill', name: 'weekly-summary', description: 'Writes a short summary of the week.', instructions: 'Five lines at most.' })).status, 200);
    await until(() => engine.sessions[0]!.reloads >= 1);
    await until(async () => (await get<{ name: string }[]>(`/api/sessions/${id}/commands`)).some((c) => c.name === 'battuta:weekly-summary'));
    const before = asks;
    assert.ok(before >= 1);
    // Three at once: one ask at most (the 5 s between asks is checked with the manager's own clock
    // below, never with this one: under load more than 5 s may pass here).
    await Promise.all([get(`/api/sessions/${id}/commands`), get(`/api/sessions/${id}/commands`), get(`/api/sessions/${id}/commands`)]);
    assert.ok(asks - before <= 1, `one ask at a time (${asks - before})`);
    // And from the launch box, the Library's own (named as the sessions call it).
    assert.ok((await get<{ name: string }[]>(`/api/projects/${pid}/commands`)).some((c) => c.name === 'battuta:weekly-summary'));
  } finally {
    await app.close();
    await cleanup();
  }
});

test('an open session asks its process again at most once every 5 s of the manager’s clock, one ask at a time, at once after a Library change, never while it works', async () => {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine(null, fakeDisk);
  const rules = new PermissionRules(dir);
  await rules.load();
  let now = 1_000_000;
  let n = 100;
  const mgr = new SessionManager({
    engine, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-000000000${++n}`, t: makeT('es'), now: () => now,
  });
  await mgr.load();
  try {
    const id = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'hola' });
    await until(() => engine.sessions.length === 1 && mgr.view(id)!.summary.state === 'idle');
    const handle = engine.sessions[0]!.handle!;
    let asks = 0;
    const real = handle.catalog!.bind(handle);
    handle.catalog = async () => { asks++; return real(); };
    await mgr.commands(id);
    assert.equal(asks, 1, 'the first look asks');
    now += 4999;
    await Promise.all([mgr.commands(id), mgr.commands(id)]);
    assert.equal(asks, 1, 'within 5 s: what it has');
    now += 1;
    await Promise.all([mgr.commands(id), mgr.commands(id), mgr.commands(id)]);
    assert.equal(asks, 2, 'after 5 s: asked again, once for the three');
    mgr.commandsChanged();
    await mgr.commands(id);
    assert.equal(asks, 3, 'a Library change that reached it: asked at once');
    // Working (the fake engine holds the turn): never asked, whatever the clock.
    await mgr.send(id, 'hold on', 'now');
    await until(() => mgr.view(id)!.summary.state === 'running');
    now += 60_000;
    mgr.commandsChanged();
    await mgr.commands(id);
    assert.equal(asks, 3);
  } finally {
    await mgr.flush();
    await rules.flush();
    await cleanup();
  }
});

test('after a restart an open session sleeps until its first message, and its «/» menu is there all the same', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'shop', '.claude', 'skills', 'deploy'), { recursive: true });
  const shop = await realpath(join(dir, 'shop'));
  await writeFile(join(shop, '.claude', 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\ndescription: Deploys\n---\nDeploy.\n');
  const env = { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH };
  const open = async (engine: FakeEngine) => {
    const app = await createApp({ env, port: 0, webRoot: dir, engine });
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    return { app, post: (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) }), get: async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T };
  };
  const first = await open(new FakeEngine(null, fakeDisk));
  let id = '';
  try {
    await first.post('/api/projects', { path: shop });
    id = ((await (await first.post('/api/sessions', { cwd: shop, text: 'hola', permissionMode: 'default' })).json()) as { id: string }).id;
    await until(async () => (await first.get<{ state: string }[]>('/api/sessions')).find((x) => (x as { id?: string }).id === id)?.state === 'idle');
  } finally { await first.app.close(); }
  const engine = new FakeEngine(null, fakeDisk);
  const again = await open(engine);
  try {
    const menu = await again.get<{ name: string; group: string }[]>(`/api/sessions/${id}/commands`);
    assert.equal(engine.sessions.length, 0, 'no process: it sleeps until its first message');
    assert.ok(menu.some((c) => c.group === 'recipe'), 'the recipes');
    assert.ok(menu.some((c) => c.group === 'skill' && c.name === 'deploy'), 'the skills');
    assert.ok(menu.some((c) => c.group === 'assistant' && c.name === 'compact'), 'the assistant’s own commands');
  } finally {
    await again.app.close();
    await cleanup();
  }
});
