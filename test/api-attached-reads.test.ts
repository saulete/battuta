import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine, type FakeStep } from '../src/engine/fake.ts';
import { attachedFile } from '../src/core/read-document.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Reading what Battuta attached to a session asks for nothing: its own attachments folder
 * and the uploads of its launch go without a card, decided on the neutral view of the call, so the
 * same for every assistant. Another session's attachment, or a link put among them that leads out,
 * still asks.
 */
const posix = process.platform !== 'win32';

async function start(dir: string, engine: FakeEngine) {
  const home = join(dir, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const raw = async (path: string, data: string) => (await (await fetch(`${base}${path}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body: new TextEncoder().encode(data) })).json()) as { path: string };
  return { app, post, raw };
}

test('a session reads its own attachments and its launch\'s uploads with no card; another session\'s and a link out ask', { skip: !posix && 'links need privileges on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'shop'), { recursive: true });
  const shop = await realpath(join(dir, 'shop'));
  const outside = join(dir, 'outside.txt');
  await writeFile(outside, 'not attached\n');
  const turns: Record<string, FakeStep[]> = {};
  const engine = new FakeEngine({ turns });
  const c = await start(dir, engine);
  try {
    await c.post('/api/projects', { path: shop });
    const upload = await c.raw(`/api/attachments?name=${encodeURIComponent('brief.txt')}`, 'launch upload\n');
    const { id: mine } = (await (await c.post('/api/sessions', { cwd: shop, text: 'hola', permissionMode: 'default', attachments: [upload.path] })).json()) as { id: string };
    const { id: other } = (await (await c.post('/api/sessions', { cwd: shop, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    await until(() => c.app.sessions.view(mine)?.summary.state === 'idle' && c.app.sessions.view(other)?.summary.state === 'idle', 'both sessions idle');
    const own = await c.raw(`/api/sessions/${mine}/attachments?name=${encodeURIComponent('foto.png')}`, 'png\n');
    const theirs = await c.raw(`/api/sessions/${other}/attachments?name=${encodeURIComponent('foto.png')}`, 'png\n');
    const link = join(dirname(own.path), 'link.txt');
    await symlink(outside, link);

    const read = (file_path: string): FakeStep => ({ permission: { toolName: 'Read', input: { file_path } } });
    turns.lee = [read(own.path), read(upload.path), read(theirs.path), read(link), { text: 'leído' }];
    const chat = engine.sessions.find((s) => s.opts.sessionId === mine)!;
    await c.post(`/api/sessions/${mine}/messages`, { text: 'lee', mode: 'now' });
    // Its own attachment and its launch's upload: answered with no card.
    await until(() => chat.answers.length >= 2, 'the two reads of its own');
    assert.deepEqual(chat.answers.slice(0, 2).map((a) => (a as { behavior: string }).behavior), ['allow', 'allow']);
    // Another session's attachment, and a link among its own that leads out: a card each.
    for (const _ of [theirs.path, link]) {
      let ask = '';
      await until(() => { ask = c.app.sessions.view(mine)?.summary.asks[0]?.id ?? ''; return !!ask; }, 'a card');
      const r = await c.post(`/api/sessions/${mine}/asks/${ask}`, { kind: 'permission', decision: 'deny', message: 'no' });
      assert.equal(r.status, 200, await r.clone().text());
      await until(() => c.app.sessions.view(mine)?.summary.asks.every((a) => a.id !== ask), 'the card answered');
    }
    await until(() => chat.answers.length === 4, 'all four reads answered');
    assert.deepEqual(chat.answers.slice(2).map((a) => (a as { behavior: string }).behavior), ['deny', 'deny']);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('an attached folder: its plain files read freely; a secret-looking one, git\'s folder or a link out still asks', { skip: !posix && 'links need privileges on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const root = await realpath(dir);
    const docs = join(root, 'project', 'docs');
    await mkdir(join(docs, '.ssh'), { recursive: true });
    await mkdir(join(docs, '.git'), { recursive: true });
    for (const f of ['notes.md', '.env', '.npmrc', 'server.pem', join('.ssh', 'id_rsa'), join('.git', 'config')]) await writeFile(join(docs, f), 'x\n');
    await writeFile(join(root, 'outside.txt'), 'o\n');
    await symlink(join(root, 'outside.txt'), join(docs, 'link.txt'));
    const attachments = join(root, 'home', 'attachments', 's1');
    await mkdir(attachments, { recursive: true });
    await writeFile(join(attachments, 'foto.png'), 'png\n');
    await writeFile(join(attachments, 'credentials.json'), '{}\n');
    const check = attachedFile({ forbidden: [join(root, 'home')], attachmentsBase: join(root, 'home', 'attachments') });
    const w = { cwd: join(root, 'wt'), attachments, readable: [{ path: docs, folder: true }] };
    assert.equal(await check(w, join(docs, 'notes.md')), true);
    assert.equal(await check(w, join(attachments, 'foto.png')), true);
    for (const f of ['.env', '.npmrc', 'server.pem', join('.ssh', 'id_rsa'), join('.git', 'config'), 'link.txt']) assert.equal(await check(w, join(docs, f)), false, f);
    assert.equal(await check(w, join(attachments, 'credentials.json')), false, 'a secret-looking attachment asks too');
    assert.equal(await check(w, join(root, 'outside.txt')), false);
    assert.equal(await check(w, 'notes.md'), false, 'a relative path is never one');
  } finally { await cleanup(); }
});
