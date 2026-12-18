import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PROJECT_CONNECTORS } from '../src/system/folder-trust/index.ts';
import { CATALOG } from '../src/mcp/catalog.ts';
import { tempDir } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/mcp-echo.mjs', import.meta.url));

async function open(dir: string) {
  const home = join(dir, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'C' }, port: 0, webRoot: dir, engine: new FakeEngine(), connectors: { startMs: 60_000 } });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
  return { app, home, post, get, json };
}

interface View { catalog: { id: string }[]; connectors: { name: string; mode: string; onInProject: boolean | null; tools: { name: string; decision: string }[]; file?: string; fingerprint?: string; approved?: boolean; source: string }[]; ignored?: { name: string; reason: string }[]; local?: string }

test('connectors API: list, add, probe, modes, each tool, the project switch, a project definition and the module off', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'work'), { recursive: true });
  const work = await realpath(join(dir, 'work'));
  const c = await open(dir);
  try {
    const initial = await c.json<View>(c.get(`/api/connectors?project=${encodeURIComponent(work)}&cwd=${encodeURIComponent(work)}`));
    assert.deepEqual(initial.catalog.map((e) => e.id), CATALOG.map((e) => e.id), 'the catalogue comes whole');
    assert.deepEqual(initial.connectors, []);
    // Add any: a local command, probed once.
    const added = await c.json<{ view: View; error?: string }>(c.post('/api/connectors', { name: 'eco', command: [process.execPath, fixture] }));
    assert.equal(added.error, undefined);
    const eco = added.view.connectors.find((x) => x.name === 'eco')!;
    assert.equal(eco.mode, 'ask');
    assert.deepEqual(eco.tools.map((t) => t.name).sort(), ['echo', 'escape', 'fail']);
    assert.equal(eco.tools.find((t) => t.name === 'fail')!.decision, 'ask');
    assert.equal(eco.tools.find((t) => t.name === 'echo')!.decision, 'yes', 'read-only is allowed of series');
    // Modes and one tool.
    const all = await c.json<View>(c.post('/api/connectors/eco/mode', { mode: 'all' }));
    assert.equal(all.connectors.find((x) => x.name === 'eco')!.mode, 'all');
    assert.equal(all.connectors.find((x) => x.name === 'eco')!.tools.find((t) => t.name === 'fail')!.decision, 'yes');
    // Ajustes › Permisos shows it and can take it back, with no connectors screen yet.
    const rows = await c.json<{ id: string; rule: string; kind?: string }[]>(c.get('/api/permissions'));
    const row = rows.find((r) => r.rule === 'connector:eco:*')!;
    assert.equal(row.kind, 'connector');
    assert.equal((await c.post(`/api/permissions/${row.id}/remove`)).status, 200);
    assert.equal((await c.json<{ id: string }[]>(c.get('/api/permissions'))).some((r) => r.id === row.id), false);
    // Without its «allow all» grant, the connector's mode is not «all» any more.
    const without = await c.json<View>(c.get(`/api/connectors?project=${encodeURIComponent(work)}`));
    assert.equal(without.connectors.find((x) => x.name === 'eco')!.mode, 'ask');
    assert.equal((await c.post(`/api/permissions/${row.id}/restore`)).status, 204);
    assert.equal((await c.json<{ id: string }[]>(c.get('/api/permissions'))).some((r) => r.id === row.id), true);
    assert.equal((await c.json<View>(c.get(`/api/connectors?project=${encodeURIComponent(work)}`))).connectors.find((x) => x.name === 'eco')!.mode, 'all');
    const no = await c.json<View>(c.post('/api/connectors/eco/tool', { tool: 'fail', decision: 'no' }));
    assert.equal(no.connectors.find((x) => x.name === 'eco')!.tools.find((t) => t.name === 'fail')!.decision, 'no');
    // The switch per project.
    const off = await c.json<View>(c.post('/api/connectors/eco/project', { project: work, on: false }));
    assert.equal(off.connectors.find((x) => x.name === 'eco')!.onInProject, false);
    const on = await c.json<View>(c.post('/api/connectors/eco/project', { project: work, on: true }));
    assert.equal(on.connectors.find((x) => x.name === 'eco')!.onInProject, true);
    // A project's own definition: shown, unapproved, and approved by its exact fingerprint.
    await mkdir(join(work, '.battuta-project'), { recursive: true });
    await writeFile(join(work, PROJECT_CONNECTORS), JSON.stringify({ connectors: [{ name: 'proj', command: [process.execPath, fixture] }] }));
    const before = await c.json<View>(c.get(`/api/connectors?project=${encodeURIComponent(work)}&cwd=${encodeURIComponent(work)}`));
    const proj = before.connectors.find((x) => x.name === 'proj')!;
    assert.equal(proj.source, 'project');
    assert.equal(proj.approved, false);
    const approved = await c.json<View>(c.post('/api/connectors/project/approve', { cwd: work, file: proj.file!, fingerprint: proj.fingerprint! }));
    assert.equal(approved.connectors.find((x) => x.name === 'proj')!.approved, true);
    assert.ok(approved.connectors.find((x) => x.name === 'proj')!.tools.some((t) => t.name === 'echo'));
    // The definition changed between showing it and approving it: 409, not a yes for other content.
    await writeFile(join(work, PROJECT_CONNECTORS), JSON.stringify({ connectors: [{ name: 'proj', command: [process.execPath, fixture, '--long'] }] }));
    const stale = await c.post('/api/connectors/project/approve', { cwd: work, file: proj.file!, fingerprint: proj.fingerprint! });
    assert.equal(stale.status, 409);
    // A key or a remote address in a project is left out and said.
    await writeFile(join(work, PROJECT_CONNECTORS), JSON.stringify({ connectors: [{ name: 'keyed', command: [process.execPath, fixture], env: { KEY: 'x' } }] }));
    const ignored = await c.json<View>(c.get(`/api/connectors?project=${encodeURIComponent(work)}&cwd=${encodeURIComponent(work)}`));
    assert.deepEqual(ignored.ignored?.map((x) => x.reason), ['secrets']);
    // The module off: the routes say so and nothing new is added.
    await c.post('/api/modules', { id: 'connectors', on: false });
    const gone = await c.get('/api/connectors');
    assert.equal(gone.status, 404);
    assert.equal((await gone.json() as { error: string }).error, 'module_disabled');
    // Remove, with the module on again.
    await c.post('/api/modules', { id: 'connectors', on: true });
    const removed = await c.json<{ view: View; undo?: string }>(c.post('/api/connectors/eco/remove'));
    assert.equal(removed.view.connectors.some((x) => x.name === 'eco'), false);
    assert.ok(removed.undo, 'the removal can be undone');
    const back = await c.json<View>(c.post(`/api/connector-undo/${removed.undo}`));
    assert.equal(back.connectors.some((x) => x.name === 'eco'), true);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('the catalogue comes as data: an entry with a folder, filled in', async () => {
  // The product catalogue is data, not code: today the official filesystem server, at the version
  // Battuta installs and pins. Here the API just says what it is; the store's own tests prove a field
  // fills the command.
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    const view = await c.json<View>(c.get('/api/connectors'));
    assert.ok(view.catalog.some((e) => e.id === 'filesystem'));
    const filesystem = view.catalog.find((e) => e.id === 'filesystem') as unknown as { fields: { key: string; kind: string }[]; version?: string; start: { kind: string } };
    assert.equal(filesystem.version, '2.4.1');
    assert.deepEqual(filesystem.fields.map((f) => [f.key, f.kind]), [['path', 'path']]);
    assert.equal(filesystem.start.kind, 'local');
  } finally {
    await c.app.close();
    await cleanup();
  }
});
