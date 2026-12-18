import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  MODULES, CATEGORIES, PROFILES, resolveModules, modulesView, toggleModule, chooseProfile, readChoice, moduleOf, moduleOfRoute, moduleOfTool, switchable, shownNeeds, defaultChoice,
  type ModulesChoice,
} from '../src/shared/modules.ts';
import { Modules } from '../src/core/modules.ts';
import { gateRoutes, MODULE_DISABLED } from '../src/server/routes/modules.ts';
import { SettingsSchema } from '../src/core/prefs.ts';
import { dictionaries } from '../src/shared/i18n/t.ts';
import type { BattutaTool } from '../src/engine/engine.ts';
import type { Route } from '../src/server/http.ts';
import { Routines } from '../src/core/routines.ts';
import { tempDir } from './helpers.ts';

test('Rutinas off: the clock starts no routine, as if paused (nothing recovered on turning it on); scheduled messages still go', async () => {
  const t = await tempDir();
  let now = new Date('2026-11-01T08:59:00').getTime();
  let on = false;
  const ai: string[] = [];
  const sent: string[] = [];
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {}, enabled: () => on,
    runAi: async (x) => { ai.push(x.name); return `s-${ai.length}`; },
    runScript: async () => ({ exitCode: 0, logPath: '/log', durationMs: 1 }),
    send: async (_id, text) => { sent.push(text); },
  });
  try {
    await r.load();
    await r.add({ name: 'informe', projectPath: '/w', kind: 'ai', prompt: 'x', schedule: '0 9 * * *', missed: 'once', notify: 'problems' });
    await r.schedule('s-x', 'later', new Date('2026-11-01T09:00:00').getTime());
    now = new Date('2026-11-01T09:00:20').getTime();
    await r.tick(); await r.delivered();
    assert.deepEqual(ai, [], 'off: not started');
    assert.deepEqual(sent, ['later'], 'the scheduled message went');
    on = true;
    now = new Date('2026-11-01T12:00:00').getTime();
    await r.tick(); await r.delivered();
    assert.deepEqual(ai, [], 'what came due while off is not recovered');
    now = new Date('2026-11-02T09:00:20').getTime();
    await r.tick(); await r.delivered();
    assert.deepEqual(ai, ['informe'], 'on again: it runs at its next time');
  } finally {
    await r.flush();
    await t.cleanup();
  }
});

const dev: ModulesChoice = { profile: 'development', overrides: {} };
const office: ModulesChoice = { profile: 'office', overrides: {} };
/** What Desarrollo turns on: every module built, but the hidden ones and one off in its starting point. */
const built = MODULES.filter((m) => !m.hidden && m.profiles.development !== false).map((m) => m.id);

test('Carpetas conectadas is hidden: off in both profiles, no switch, and a change saved before does not turn it on', () => {
  const m = MODULES.find((x) => x.id === 'connectedFolders')!;
  assert.equal(m.hidden, true);
  assert.equal(switchable(m), false);
  for (const profile of PROFILES) {
    assert.equal(resolveModules({ profile, overrides: {} }).has('connectedFolders'), false, profile);
    assert.equal(resolveModules({ profile, overrides: { connectedFolders: true } }).has('connectedFolders'), false, `${profile}, saved on`);
  }
  assert.equal(toggleModule(dev, 'connectedFolders', true), 'unknown');
  // Its routes answer as a module that is off.
  assert.equal(moduleOfRoute('/api/folders'), 'connectedFolders');
});
/** The «Próximamente» modules taken out before the first public version: a settings.json may still name them. */
const GONE = ['kanban', 'ide', 'preview', 'engines', 'mcpApps'];

test('Correo is on for everyone: visible, on in both starting points, with a switch and gated routes', () => {
  const m = MODULES.find((x) => x.id === 'mail')!;
  assert.equal(switchable(m), true);
  for (const profile of PROFILES) {
    assert.equal(resolveModules({ profile, overrides: {} }).has('mail'), true, profile);
    assert.equal(resolveModules({ profile, overrides: { mail: false } }).has('mail'), false, `${profile}, saved off`);
  }
  const off = toggleModule(dev, 'mail', false);
  assert.equal(typeof off === 'string' ? off : resolveModules(off.choice).has('mail'), false);
  assert.equal(moduleOfRoute('/api/mail/accounts'), 'mail');
  assert.equal(moduleOf('screens', 'mail'), 'mail');
  // The one account callback is Battuta's: mail signs in through it even with Conectores off.
  assert.equal(moduleOfRoute('/api/connectors/callback'), null);
  assert.equal(moduleOfRoute('/api/connectors/callbacks'), 'connectors');
  assert.equal(moduleOfRoute('/api/connectors/x/sign-in'), 'connectors');
});

test('Tareas is on for everyone: an Oficina module with a switch, its screen and its routes gated', () => {
  const m = MODULES.find((x) => x.id === 'tasks')!;
  assert.equal(m.category, 'office');
  assert.equal(switchable(m), true);
  for (const profile of PROFILES) assert.equal(resolveModules({ profile, overrides: {} }).has('tasks'), true, profile);
  assert.equal(moduleOfRoute('/api/tasks'), 'tasks');
  assert.equal(moduleOfRoute('/api/tasks/:id/remove'), 'tasks');
  assert.equal(moduleOfRoute('/api/taskset'), null, 'only its own routes');
  assert.ok(m.screens?.includes('tasks'));
});

test('a choice that still names the modules taken out loads as before: they are left out and nothing else changes', () => {
  const kept: ModulesChoice = { profile: 'office', overrides: Object.fromEntries([...GONE.map((id) => [id, true]), ['terminal', true]]) };
  const on = resolveModules(kept);
  for (const id of GONE) assert.equal(on.has(id), false, id);
  assert.ok(on.has('terminal'), 'the rest of the changes still hold');
  assert.equal(modulesView(kept).profile, 'custom');
  // Choosing a profile keeps them as unknown ids (a newer Battuta may know them): nothing is lost.
  assert.deepEqual(Object.keys(chooseProfile(kept, 'development').overrides).sort(), [...GONE].sort());
});

test('the profiles are starting points: Desarrollo has everything built, Oficina no Terminal, Control de versiones or Worktrees', () => {
  assert.deepEqual([...resolveModules(dev)].sort(), [...built].sort());
  const o = resolveModules(office);
  for (const id of ['terminal', 'vcs', 'worktrees']) assert.equal(o.has(id), false, id);
  for (const id of ['sessions', 'files', 'routines', 'deliverables', 'library', 'recipes']) assert.ok(o.has(id), id);
});

test('Núcleo cannot be turned off; unknown ids are refused, the modules taken out of the catalogue too', () => {
  assert.equal(toggleModule(dev, 'files', false), 'core');
  assert.equal(toggleModule(dev, 'nope', true), 'unknown');
  for (const id of GONE) assert.equal(toggleModule(dev, id, true), 'unknown', id);
  // A hand-written override of Núcleo changes nothing.
  assert.ok(resolveModules({ profile: 'development', overrides: { sessions: false } }).has('sessions'));
});

test('a change makes the profile «Personalizado»; going back to the profile reads its name again', () => {
  const r = toggleModule(dev, 'terminal', false);
  assert.ok(typeof r !== 'string');
  assert.equal(modulesView(r.choice).profile, 'custom');
  assert.equal(modulesView(r.choice).start, 'development');
  const back = toggleModule(r.choice, 'terminal', true);
  assert.ok(typeof back !== 'string');
  assert.deepEqual(back.choice.overrides, {});
  assert.equal(modulesView(back.choice).profile, 'development');
  // Starting again from a profile drops the changes (and keeps ids of a newer Battuta).
  assert.deepEqual(chooseProfile({ profile: 'development', overrides: { terminal: false, future: true } }, 'office'), { profile: 'office', overrides: { future: true } });
  assert.equal(modulesView({ profile: 'office', overrides: { future: true } }).profile, 'office');
  // By effect, not by presence: a change that leaves the same modules on is no change.
  assert.equal(modulesView({ profile: 'office', overrides: { terminal: false, files: false } }).profile, 'office');
  assert.equal(modulesView({ profile: 'office', overrides: { worktrees: true } }).profile, 'office', 'without its need it stays off');
});

test('dependencies are carried: Control de versiones off takes Worktrees; Worktrees on brings Control de versiones', () => {
  const off = toggleModule(dev, 'vcs', false);
  assert.ok(typeof off !== 'string');
  assert.deepEqual(off.carried, ['worktrees']);
  assert.equal(resolveModules(off.choice).has('worktrees'), false);
  const on = toggleModule(office, 'worktrees', true);
  assert.ok(typeof on !== 'string');
  assert.deepEqual(on.carried, ['vcs']);
  const set = resolveModules(on.choice);
  assert.ok(set.has('worktrees') && set.has('vcs'));
  // Nothing to carry when the other one is already as wanted.
  const again = toggleModule(dev, 'worktrees', false);
  assert.ok(typeof again !== 'string');
  assert.deepEqual(again.carried, []);
  // A file written by hand with Worktrees on and Control de versiones off: Worktrees stays off.
  assert.equal(resolveModules({ profile: 'office', overrides: { worktrees: true } }).has('worktrees'), false);
});

test('settings: modules is additive; missing, unknown or broken never fails the file', () => {
  const base = { version: 1 };
  assert.equal(SettingsSchema.parse(base).modules, undefined, 'an install from before: no field');
  assert.deepEqual(SettingsSchema.parse({ ...base, modules: { profile: 'office', overrides: { terminal: true } } }).modules, { profile: 'office', overrides: { terminal: true } });
  // Broken pieces fall back field by field; the rest of the settings still load.
  const broken = SettingsSchema.safeParse({ ...base, theme: 'dark', modules: { profile: 'weird', overrides: { terminal: 'yes', vcs: false, 'bad id!': true }, extra: 1 } });
  assert.ok(broken.success);
  assert.equal(broken.data.theme, 'dark');
  assert.deepEqual(broken.data.modules, { profile: 'development', overrides: { vcs: false } });
  assert.deepEqual(SettingsSchema.parse({ ...base, modules: 'nonsense' }).modules, defaultChoice());
  assert.deepEqual(readChoice({ profile: 'office', overrides: {}, pending: true }), { profile: 'office', overrides: {}, pending: true });
  // An id a newer Battuta wrote is kept, and ignored.
  assert.deepEqual(readChoice({ profile: 'development', overrides: { kanban2: false } }).overrides, { kanban2: false });
  assert.deepEqual([...resolveModules(readChoice({ profile: 'development', overrides: { kanban2: false } }))].sort(), [...built].sort());
});

test('each route of a module is found by its registered path; Núcleo has none', () => {
  assert.equal(moduleOfRoute('/api/routines/:id/run'), 'routines');
  assert.equal(moduleOfRoute('/api/routines'), null, 'it carries the scheduled messages too');
  assert.equal(moduleOfRoute('/api/scheduled/:id/send'), null, 'scheduled messages are the chat\'s');
  assert.equal(moduleOfRoute('/api/cloud-routines/refresh'), 'routines');
  assert.equal(moduleOfRoute('/api/runs/:id/log'), 'routines');
  assert.equal(moduleOfRoute('/api/deliverables/change'), 'deliverables');
  assert.equal(moduleOfRoute('/api/library/import'), 'library');
  assert.equal(moduleOfRoute('/api/panel/:kind/:sid/git/status'), 'vcs');
  assert.equal(moduleOfRoute('/api/panel/:kind/:sid/git/init'), 'vcs');
  assert.equal(moduleOfRoute('/api/clone/gh-repos'), 'vcs');
  assert.equal(moduleOfRoute('/api/server/git-author'), null);
  assert.equal(moduleOfRoute('/api/panel/:kind/:sid/fs/list'), null, 'Ficheros is Núcleo');
  assert.equal(moduleOfRoute('/api/other/git/x'), null, 'anchored to the panels\' git');
  // Worktrees off still cares for what exists (option a): the list, merge, push, trash and ask stay.
  for (const p of ['/api/worktrees/merge', '/api/worktrees/push', '/api/worktrees/trash', '/api/worktrees/untrash', '/api/worktrees/ask', '/api/worktrees/ask-merge', '/api/worktrees/parked', '/api/projects/:pid/worktrees']) assert.equal(moduleOfRoute(p), null, p);
  assert.equal(moduleOfRoute('/api/cleanup/mode'), 'worktrees');
  assert.equal(moduleOfRoute('/api/terminal/'), 'terminal');
  assert.equal(moduleOfRoute('/api/sessions/:id/remote'), null);
  assert.equal(moduleOfTool('propose_routine'), 'routines');
  assert.equal(moduleOfTool('propose_skill'), 'library');
  assert.equal(moduleOfTool('propose_recipe'), 'recipes');
  assert.equal(moduleOfRoute('/api/recipes/launch'), 'recipes');
  assert.equal(moduleOfTool('show_file'), null);
  assert.equal(moduleOfTool('propose_session'), null, 'a tool not listed is Núcleo');
});

test('gateRoutes: module_disabled while off, at each request; a replacement while off; a body field refused', async () => {
  let on = false;
  const calls: string[] = [];
  const route = (method: 'GET' | 'POST', path: string): Route => ({ method, path, access: 'session', handler: async (c) => { if (method === 'POST') await c.body({ safeParse: () => ({ success: true, data: {} }) } as never); calls.push(path); } });
  const gated = gateRoutes([route('POST', '/api/routines/:id/run'), route('GET', '/api/routines'), route('GET', '/api/sessions'), route('POST', '/api/sessions')], () => on, {
    whenOff: { 'GET /api/routines': { module: 'routines', handler: () => { calls.push('replaced'); } } },
    fields: [{ method: 'POST', path: '/api/sessions', module: 'worktrees', uses: (b) => !!(b as { worktree?: string }).worktree }],
  });
  const sent: { status: number; body: string }[] = [];
  const res = { writeHead: (status: number) => { sent.push({ status, body: '' }); }, end: (b?: string) => { sent[sent.length - 1]!.body = b ?? ''; } };
  const ctx = (body: unknown) => ({ req: {}, res, url: new URL('http://x'), params: {}, raw: async () => Buffer.alloc(0), body: async () => body }) as never;
  await gated[0]!.handler(ctx({}));
  assert.equal(sent[0]!.status, 404);
  assert.deepEqual(JSON.parse(sent[0]!.body), { error: MODULE_DISABLED, module: 'routines' });
  await gated[1]!.handler(ctx({}));
  await gated[2]!.handler(ctx({}));
  // A field of a module that is off: the same answer as a route of it.
  await gated[3]!.handler(ctx({ worktree: 'x' }));
  assert.equal(sent[1]!.status, 404);
  assert.deepEqual(JSON.parse(sent[1]!.body), { error: MODULE_DISABLED, module: 'worktrees' });
  await gated[3]!.handler(ctx({ cwd: '/x' }));
  assert.deepEqual(calls, ['replaced', '/api/sessions', '/api/sessions']);
  on = true;
  await gated[0]!.handler(ctx({}));
  await gated[1]!.handler(ctx({}));
  await gated[3]!.handler(ctx({ worktree: 'x' }));
  assert.deepEqual(calls.slice(3), ['/api/routines/:id/run', '/api/routines', '/api/sessions']);
});

test('Modules: saves the choice, says what changed, and gives no tools of a module that is off (a live call is refused)', async () => {
  const saved: ModulesChoice[] = [];
  const changes: string[][] = [];
  const m = new Modules({ choice: dev, save: async (c) => { saved.push(c); }, onChange: (_v, changed) => changes.push(changed) });
  const tool = (name: string): BattutaTool => ({ name, description: '', shape: {}, run: async () => 'done' });
  const before = m.tools([tool('propose_routine'), tool('show_file'), tool('propose_skill'), tool('propose_session')]);
  assert.deepEqual(before.map((t) => t.name), ['propose_routine', 'show_file', 'propose_skill', 'propose_session']);
  const r = await m.set('routines', false);
  assert.ok(typeof r !== 'string');
  assert.deepEqual(changes, [['routines', 'calendar']], 'Calendario needs Rutinas: off with it');
  assert.equal(saved.length, 1);
  assert.deepEqual(m.tools([tool('propose_routine'), tool('show_file')]).map((t) => t.name), ['show_file']);
  // The session started before keeps the tool in its list, but the call does nothing.
  const refused = await before[0]!.run({});
  assert.equal(typeof refused === 'object' && refused.isError, true);
  assert.equal(await before[1]!.run({}), 'done');
  assert.equal(await m.set('files', false), 'core');
  const v = await m.choose('office');
  assert.equal(v.profile, 'office');
  assert.equal(m.on('terminal'), false);
  assert.deepEqual(changes[1]!.sort(), ['calendar', 'routines', 'terminal', 'vcs', 'worktrees'].sort());
  // Worktrees off: the tools that offer a worktree say not to use it.
  const [routine, session, show] = m.tools([tool('propose_routine'), tool('propose_session'), tool('show_file')]);
  assert.match(routine!.description, /Worktrees are turned off/);
  assert.match(session!.description, /Worktrees are turned off/);
  assert.equal(show!.description, '');
});

test('every module has its name and description in both languages, and is in docs/modules.md when it is there', async () => {
  // The catalogue document stays internal: the public snapshot leaves it out,
  // so there it is checked only in this checkout.
  const doc = await readFile('docs/modules.md', 'utf8').catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
  for (const lang of ['es', 'en'] as const) {
    const d = dictionaries[lang] as { modules: { name: Record<string, string>; desc: Record<string, string>; cat: Record<string, string>; profile: Record<string, string> } };
    for (const m of MODULES) {
      assert.ok(d.modules.name[m.id], `${lang} name of ${m.id}`);
      assert.ok(d.modules.desc[m.id], `${lang} description of ${m.id}`);
    }
    for (const c of CATEGORIES) assert.ok(d.modules.cat[c], `${lang} category ${c}`);
    for (const p of [...PROFILES, 'custom']) assert.ok(d.modules.profile[p], `${lang} profile ${p}`);
  }
  if (doc !== null) {
    const es = dictionaries.es as { modules: { name: Record<string, string> } };
    // Both ways: each module has its row, and each row is a module. A row: | **Nombre** | `id` | … |
    const rows = new Map(doc.split('\n').filter((l) => /^\| \*\*[^*]+\*\* \| `[A-Za-z]+` \|/.test(l)).map((l) => [/`([A-Za-z]+)`/.exec(l)![1]!, l.split('|').map((x) => x.trim())]));
    assert.deepEqual([...rows.keys()].sort(), MODULES.map((m) => m.id).sort());
    const yes = (b: boolean) => (b ? 'Sí' : 'No');
    for (const m of MODULES) {
      const cells = rows.get(m.id)!;
      assert.equal(cells[1], `**${es.modules.name[m.id]}**`, `the name of ${m.id}`);
      const status = cells.at(-2)!;
      assert.ok(status.startsWith('Construido'), `the state of ${m.id}: ${status}`);
      if (m.category === 'core') continue;
      // | Módulo | id | Qué hace | Depende de | Desarrollo · Oficina | Estado |
      assert.equal(cells[4], shownNeeds(m).map((r) => es.modules.name[r]).join(', ') || '—', `what ${m.id} needs`);
      assert.equal(cells[5], `${yes(m.profiles.development)} · ${yes(m.profiles.office)}`, `the profiles of ${m.id}`);
    }
  }
  // A requirement is always a module of the catalogue that has a switch, or a base one that some module needs.
  for (const m of MODULES) for (const r of m.requires ?? []) {
    const need = MODULES.find((x) => x.id === r);
    assert.ok(need && (need.base || switchable(need)), `${m.id} requires ${r}`);
  }
  for (const b of MODULES.filter((m) => m.base)) assert.ok(MODULES.some((m) => m.requires?.includes(b.id)), `nothing needs the base ${b.id}`);
});

test('no module says «motor» or «engine»', () => {
  for (const lang of ['es', 'en'] as const) {
    const d = dictionaries[lang] as { modules: { name: Record<string, string>; desc: Record<string, string> } };
    for (const m of MODULES) {
      assert.doesNotMatch(d.modules.name[m.id]!, /motor|engine/i, `${lang} name of ${m.id}`);
      assert.doesNotMatch(d.modules.desc[m.id]!, /motor|engine/i, `${lang} description of ${m.id}`);
    }
  }
});

test('texts that hold for any assistant do not name Claude', () => {
  const at = (d: unknown, path: string) => path.split('.').reduce((o, k) => (o as Record<string, unknown>)[k], d) as string;
  const neutral = [
    'session.claude', 'session.system', 'session.contextHint', 'search.claudeMessage',
    'settings.allowBypassHint', 'recipes.modelMayUse', 'recipes.modelMayUseHint', 'recipes.proposal.modelMayUse',
    'firstRun.intro', 'startup.chip.otherEngine',
  ];
  for (const lang of ['es', 'en'] as const) {
    for (const key of neutral) assert.doesNotMatch(at(dictionaries[lang], key), /claude|motor|engine/i, `${lang} ${key}`);
  }
});

test('Recetas needs the Biblioteca: off with it, and turning it on brings the Biblioteca along', () => {
  const off = toggleModule(dev, 'library', false);
  assert.ok(typeof off !== 'string');
  assert.deepEqual(off.carried, ['recipes']);
  assert.equal(resolveModules(off.choice).has('recipes'), false);
  const on = toggleModule(off.choice, 'recipes', true);
  assert.ok(typeof on !== 'string');
  assert.deepEqual(on.carried, ['library']);
  assert.ok(resolveModules(on.choice).has('library'));
  // Only Recetas off: the Library stays.
  const only = toggleModule(dev, 'recipes', false);
  assert.ok(typeof only !== 'string');
  assert.deepEqual(only.carried, []);
  assert.ok(resolveModules(only.choice).has('library'));
});

test('Páginas is the base of Paneles: no switch, on whenever Paneles is, with its tool, its box and its refresh', () => {
  const pages = MODULES.find((m) => m.id === 'pages')!;
  assert.equal(pages.category, 'office');
  assert.equal(pages.base, true);
  assert.equal(switchable(pages), false);
  assert.deepEqual(pages.requires, ['deliverables']);
  assert.equal(moduleOfTool('create_page'), 'pages');
  assert.equal(moduleOfRoute('/page-frame'), 'pages');
  assert.equal(moduleOfRoute('/api/deliverables/page-refresh'), 'pages');
  assert.equal(moduleOfRoute('/api/deliverables/change'), 'deliverables');
  // Its own switch is not offered, and a change saved before (when it had one) is not read.
  assert.equal(toggleModule(dev, 'pages', false), 'unknown');
  assert.ok(resolveModules({ profile: 'development', overrides: { pages: false } }).has('pages'));
  for (const profile of PROFILES) assert.ok(resolveModules({ profile, overrides: {} }).has('pages'), profile);
  // Paneles off: nothing needs it, so it is off too; on again, so is it.
  const off = toggleModule(dev, 'dashboards', false);
  assert.ok(typeof off !== 'string');
  assert.deepEqual(off.carried, []);
  assert.ok(!resolveModules(off.choice).has('pages') && resolveModules(off.choice).has('deliverables'));
  const on = toggleModule(off.choice, 'dashboards', true);
  assert.ok(typeof on !== 'string');
  assert.ok(resolveModules(on.choice).has('pages'));
});

test('Paneles is an Oficina module in both profiles that needs Páginas, and through it Entregables', () => {
  const m = MODULES.find((x) => x.id === 'dashboards')!;
  assert.equal(m.category, 'office');
  assert.deepEqual(m.requires, ['pages']);
  assert.deepEqual(m.profiles, { development: true, office: true });
  assert.equal(moduleOf('screens', 'dashboards'), 'dashboards');
  assert.equal(moduleOfRoute('/api/dashboards'), 'dashboards');
  assert.equal(moduleOfRoute('/api/dashboards/sheets'), 'dashboards');
  // Entregables off carries Paneles off, and Páginas with it; Paneles on again carries Entregables on.
  const off = toggleModule(dev, 'deliverables', false);
  assert.ok(typeof off !== 'string');
  assert.deepEqual(off.carried, ['dashboards']);
  const after = resolveModules(off.choice);
  assert.ok(!after.has('dashboards') && !after.has('pages'));
  const back = toggleModule(off.choice, 'dashboards', true);
  assert.ok(typeof back !== 'string');
  assert.deepEqual(back.carried, ['deliverables']);
  assert.ok(resolveModules(back.choice).has('pages'));
  // What Ajustes says it needs: the modules with a switch, through the base.
  assert.deepEqual(shownNeeds(m), ['deliverables']);
});

// Last in this file: taking the app adds its module to the catalogue for the rest of the process.
test('an installed app has a switch and starts as its manifest says: off in both profiles, turned on it brings the modules it needs', async () => {
  const { prepareApps } = await import('../src/wiring/apps.ts');
  const { cp, readFile: read, writeFile: write } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tempDir } = await import('./helpers.ts');
  const { dir, cleanup } = await tempDir();
  try {
    const folder = join(dir, 'informes');
    await cp(new URL('./fixtures/apps/example', import.meta.url), folder, { recursive: true });
    const manifest = JSON.parse(await read(join(folder, 'battuta-app.json'), 'utf8')) as { module: Record<string, unknown> };
    await write(join(folder, 'battuta-app.json'), JSON.stringify({ ...manifest, id: 'informes', projectsFolder: 'Informes', messages: undefined, module: { ...manifest.module, requires: ['pages', 'deliverables'] } }));
    assert.equal(MODULES.some((x) => x.id === 'informes'), false, 'no core module: its manifest brings it');
    const p = await prepareApps({ env: { BATTUTA_APP_PATHS: folder }, extensionApps: [], outside: [], extensionRoutes: [] });
    assert.deepEqual(p.refused, []);
    const app = MODULES.find((x) => x.id === 'informes')!;
    assert.equal(app.app, true);
    assert.equal(switchable(app), true);
    for (const profile of PROFILES) assert.equal(resolveModules({ profile, overrides: {} }).has('informes'), false, profile);
    const on = resolveModules({ profile: 'office', overrides: { informes: true } });
    for (const id of ['informes', 'pages', 'deliverables']) assert.ok(on.has(id), id);
  } finally { await cleanup(); }
});
