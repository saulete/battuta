import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, realpath, access } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { zipFiles } from '../src/system/zip-write.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { seedOutsideSession } from './outside-session.ts';

const exists = (p: string) => access(p).then(() => true, () => false);

test('the Library over HTTP: propose_skill and its card, saved, reaching the next session as a package; on/off, piece, ask, export and import', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'shop', '.claude', 'skills', 'deploy'), { recursive: true });
  const shop = await realpath(join(dir, 'shop'));
  await writeFile(join(shop, '.claude', 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\ndescription: Deploys\n---\nDeploy.\n');
  await mkdir(join(dir, 'claude', 'skills', 'weekly-summary'), { recursive: true });
  await writeFile(join(dir, 'claude', 'skills', 'weekly-summary', 'SKILL.md'), '---\nname: weekly-summary\ndescription: Mine in Claude Code\n---\nx\n');
  const engine = new FakeEngine();
  const home = join(dir, 'home');
  // A session brought in from outside: it has no «Automatizar» tab, so its proposals wait for a yes.
  const s1 = await seedOutsideSession(home, shop, '00000000-0000-4000-8000-0000000000f1');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    type View = { layers: { id: string; kind: string; pieces: { name: string; enabled: boolean; sameNameIn: { kind: string }[]; editing?: { sessionId: string } | null }[] }[]; proposals: { id: string; draft: { name: string; replaces: boolean } }[]; bridge: { state: string } };
    await post('/api/projects', { path: shop });
    // The kit is Recetas': off here, so the Library starts empty and the package is only what is saved.
    assert.ok((await post('/api/modules', { id: 'recipes', on: false })).ok);

    // Every session is told about the Library and gets its two tools. The one from outside has no
    // «Automatizar» tab, so its proposal waits for a yes on its card (the others go to their tab).
    assert.equal((await post(`/api/sessions/${s1}/messages`, { text: 'hola', mode: 'now' })).status, 202);
    const live = (id: string) => engine.sessions.find((x) => x.opts.sessionId === id);
    await until(() => !!live(s1));
    const opts = live(s1)!.opts;
    assert.match(opts.startContext ?? '', /battuta:<name>/);
    assert.deepEqual(opts.tools?.map((t) => t.name).filter((n) => n.includes('skill')), ['propose_skill', 'read_skill']);
    assert.equal(opts.plugins, undefined, 'an empty Library: no package');
    await opts.tools!.find((t) => t.name === 'propose_skill')!.run({ name: 'weekly-summary', description: 'Writes a short summary of the week. Use when asked for a weekly summary.', instructions: '# Weekly summary\n\n1. Read what changed in the last 7 days.' });
    await until(async () => (await get<View>('/api/library')).proposals.length === 1);
    const v = await get<View>('/api/library');
    assert.deepEqual(v.proposals[0]!.draft.name, 'weekly-summary');
    assert.deepEqual(v.layers.map((l) => l.kind), ['library', 'project', 'claude-user']);
    // The card is in the chat; the raw call needs no permission (Battuta's own tool).
    const items = async () => (await get<{ items: { kind: string; status?: string }[] }>(`/api/sessions/${s1}`)).items;
    assert.ok((await items()).some((i) => i.kind === 'skill-proposal' && i.status === 'waiting'));
    assert.equal((await post(`/api/library/proposals/nope/accept`)).status, 404);
    assert.equal((await post(`/api/library/proposals/${v.proposals[0]!.id}/accept`)).status, 200);
    assert.ok((await items()).some((i) => i.kind === 'skill-proposal' && i.status === 'saved'));
    const file = join(home, 'library', 'user-local', 'skills', 'weekly-summary', 'SKILL.md');
    assert.match(await readFile(file, 'utf8'), /^---\nname: weekly-summary\n/);
    const after = await get<View>('/api/library');
    assert.equal(after.proposals.length, 0);
    assert.deepEqual(after.layers[0]!.pieces[0]!.sameNameIn.map((x) => x.kind), ['claude-user'], 'the duplicate-name warning');
    // The live session got the package added (it started with an empty Library).
    await until(() => live(s1)!.reloads >= 1);
    await until(async () => (await get<View>('/api/library')).bridge.state === 'ok');

    // A new session gets it at launch.
    const { id: s2 } = (await (await post('/api/sessions', { cwd: shop, text: 'hello', permissionMode: 'default' })).json()) as { id: string };
    await until(() => !!live(s2));
    assert.deepEqual(live(s2)!.opts.plugins, [join(home, 'run', s2, 'library')]);
    assert.ok(await exists(join(home, 'run', s2, 'library', 'skills', 'weekly-summary', 'SKILL.md')));

    const piece = await get<{ text: string }>(`/api/library/piece?layer=${encodeURIComponent(`project:${shop}`)}&kind=skill&name=deploy`);
    assert.match(piece.text, /Deploys/);
    assert.equal((await fetch(`${base}/api/library/piece?layer=claude-user&kind=skill&name=..%2Fsettings.json`, { headers: h })).status, 404);
    assert.equal((await post('/api/library/enabled', { kind: 'skill', name: 'weekly-summary', on: false })).status, 204);
    assert.equal((await get<View>('/api/library')).layers[0]!.pieces[0]!.enabled, false);
    assert.equal((await post('/api/library/enabled', { kind: 'skill', name: 'nope', on: false })).status, 404);

    // «Nueva skill» by asking: a session in the project, with the prompt that names the tool. A change is
    // asked for in a session's «Automatizar» tab: this route takes no name.
    const asked = (await (await post('/api/library/ask', { what: 'un resumen semanal', projectPath: shop })).json()) as { sessionId: string };
    await until(() => engine.sessions.some((s) => s.opts.sessionId === asked.sessionId && s.received.length > 0));
    assert.match(engine.sessions.find((s) => s.opts.sessionId === asked.sessionId)!.received[0]!, /propose_skill/);
    assert.equal((await post('/api/library/ask', { what: 'x', projectPath: join(dir, 'unknown') })).status, 404);
    assert.equal((await post('/api/library/ask', { what: 'shorter', name: 'weekly-summary', projectPath: shop })).status, 400);

    // Export, then import into the same Library: one replaced, one new.
    const zip = Buffer.from(await (await fetch(`${base}/api/library/export`, { headers: h })).arrayBuffer());
    assert.equal(zip.readUInt32LE(0), 0x04034b50);
    const incoming = zipFiles([{ name: 'skills/fresh/SKILL.md', data: Buffer.from('---\nname: fresh\ndescription: New one\n---\nGo.\n') }]);
    const imp = await fetch(`${base}/api/library/import`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body: new Uint8Array(incoming) });
    assert.deepEqual(await imp.json(), { added: ['skills/fresh'], replaced: [], skipped: [] });
    assert.equal((await fetch(`${base}/api/library/import`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body: 'nope' })).status, 422);
    assert.equal((await post('/api/library/remove', { kind: 'skill', name: 'fresh' })).status, 204);
    assert.equal(await exists(join(home, 'library', 'user-local', 'skills', 'fresh')), false);

    // A piece being changed in a session says so in its view (4B), and stops saying it when that
    // session closes: a save by hand waits for the draft, never writes over it.
    assert.equal((await post('/api/library/save', { mode: 'new', kind: 'skill', name: 'borrador', description: 'Para cambiar', instructions: '# Hola' })).status, 200);
    const edit = (await (await post('/api/library/pieces/borrador/change', { projectPath: shop })).json()) as { sessionId: string };
    assert.ok(edit.sessionId, 'a session that waits with the piece');
    const pieceOf = (v: View) => v.layers.flatMap((l) => l.pieces).find((p) => p.name === 'borrador')!;
    assert.deepEqual(pieceOf(await get<View>('/api/library')).editing, { sessionId: edit.sessionId });
    assert.ok((await post(`/api/sessions/${edit.sessionId}/close`, {})).status < 300);
    assert.equal(pieceOf(await get<View>('/api/library')).editing, null, 'closed: nobody is editing it');
  } finally {
    await app.close();
    await cleanup();
  }
});

test('a package that did not load is said in Estado and Recetas, never in the session\'s chat', async () => {
  const { dir, cleanup } = await tempDir();
  const work = await realpath(dir);
  const home = join(dir, 'home');
  await mkdir(join(home, 'library', 'user-local', 'skills', 'one'), { recursive: true });
  await writeFile(join(home, 'library', 'user-local', 'skills', 'one', 'SKILL.md'), '---\nname: one\ndescription: One\n---\nx\n');
  const engine = new FakeEngine();
  const inner = engine.launch.bind(engine);
  engine.launch = async (o, cb) => { const h = await inner(o, cb); return { ...h, get alive() { return h.alive; }, reloadPlugins: async () => ({ plugins: [], errorCount: 1, commands: [] }) }; };
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const bridge = async () => ((await (await fetch(`${base}/api/library`, { headers: { 'x-battuta-session': session } })).json()) as { bridge: { state: string } }).bridge.state;
    const id = await app.sessions.create({ cwd: work, permissionMode: 'default', text: 'hello' });
    // The view Estado and Recetas read says it; the chat has no notice of it.
    await until(async () => (await bridge()) === 'broken');
    assert.equal((app.sessions.view(id)?.items ?? []).filter((i) => i.kind === 'notice').length, 0);
  } finally {
    await app.close();
    await cleanup();
  }
});
