import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { convert } from '../src/system/export/convert.ts';
import type { BattutaTool } from '../src/engine/engine.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const docx = async (md: string) => Buffer.from((await convert({ name: 'x.md', bytes: new TextEncoder().encode(md), to: 'docx', when: 0 })).data);

async function start(dir: string, engine: FakeEngine) {
  const home = join(dir, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const upload = async (name: string, data: Buffer) => (await (await fetch(`${base}/api/attachments?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body: new Uint8Array(data) })).json()) as { path: string };
  return { app, home, post, upload };
}

const toolOf = (engine: FakeEngine, i: number, name: string) => engine.sessions[i]!.opts.tools!.find((t) => t.name === name) as BattutaTool;
const ran = async (t: BattutaTool, input: Record<string, unknown>) => { const r = await t.run(input); return typeof r === 'string' ? { ok: true, text: r } : { ok: false, text: r.text }; };

test('read_document over HTTP: in every session\'s note and tools, and only the uploads Battuta attached', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'shop'), { recursive: true });
  const shop = await realpath(join(dir, 'shop'));
  const engine = new FakeEngine();
  let c = await start(dir, engine);
  try {
    await c.post('/api/projects', { path: shop });
    const mine = await c.upload('contrato.docx', await docx('para esta sesión'));
    const other = await c.upload('contrato.docx', await docx('para otro lanzamiento'));
    assert.notEqual(mine.path, other.path);
    // An attachment that is not one of the uploads is refused.
    const bad = await c.post('/api/sessions', { cwd: shop, text: 'hola', permissionMode: 'default', attachments: [join(shop, 'x.docx')] });
    assert.deepEqual([bad.status, await bad.json()], [400, { error: 'bad-attachment' }]);
    // A coordinator, and a session that answers to it, launched with one upload. Its text names the
    // other one too: words in a message never make a file readable.
    const { id: boss } = (await (await c.post('/api/sessions', { cwd: shop, text: 'coordina', permissionMode: 'default' })).json()) as { id: string };
    await until(() => engine.sessions.length === 1);
    const { id: s } = (await (await c.post('/api/sessions', { cwd: shop, text: `mira ${other.path}`, permissionMode: 'default', attachments: [mine.path], parentId: boss })).json()) as { id: string };
    await until(() => engine.sessions.length === 2);
    const opts = engine.sessions[1]!.opts;
    assert.match(opts.startContext ?? '', /read_document/);
    const read = toolOf(engine, 1, 'read_document');
    assert.match((await ran(read, { path: mine.path })).text, /para esta sesión/);
    assert.equal((await ran(read, { path: other.path })).ok, false);
    // The coordinator writes to it naming the other upload; the user writes too: still not readable.
    const sent = await ran(toolOf(engine, 0, 'send_to_session'), { to: s, text: `lee ${other.path}` });
    assert.ok(sent.ok, sent.text);
    assert.equal((await c.post(`/api/sessions/${s}/messages`, { text: `y este ${other.path}`, mode: 'after' })).status, 202);
    assert.equal((await ran(read, { path: other.path })).ok, false);
    assert.equal((await ran(read, { path: mine.path })).ok, true);
    // One of Battuta's own tools, so allowed without a permission card (as every tool in this list).
    assert.ok(opts.tools!.some((t) => t.name === 'read_document'));
    // Recorded in sessions.json: it survives a restart.
    const saved = JSON.parse(await readFile(join(c.home, 'sessions.json'), 'utf8')) as { sessions: { id: string; readable?: unknown }[] };
    assert.deepEqual(saved.sessions.find((x) => x.id === s)?.readable, [{ path: mine.path, folder: false }]);
    await c.app.close();
    const engine2 = new FakeEngine();
    c = await start(dir, engine2);
    assert.equal((await c.post(`/api/sessions/${s}/messages`, { text: 'sigue', mode: 'now' })).status, 202);
    await until(() => engine2.sessions.length === 1);
    const again = toolOf(engine2, 0, 'read_document');
    assert.match((await ran(again, { path: mine.path })).text, /para esta sesión/);
    assert.equal((await ran(again, { path: other.path })).ok, false);
  } finally {
    await c.app.close();
    await cleanup();
  }
});
