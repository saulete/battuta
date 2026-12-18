import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, realpath, symlink } from 'node:fs/promises';
import { join, normalize } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { checkExamples } from '../src/core/ask-examples.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/** The Library's ask box (spec 6): the questions instruction and the examples to imitate, checked. */

test('ask box: examples uploaded or from the project reach the request with «imitate them»; folders, secrets and outside paths are refused', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'shop', 'docs'), { recursive: true });
  await mkdir(join(dir, 'shop', '.git'), { recursive: true });
  const shop = await realpath(join(dir, 'shop'));
  await writeFile(join(shop, 'docs', 'acta-octubre.md'), '# Acta\n\nAsistentes: …\n');
  await writeFile(join(shop, '.env'), 'TOKEN=x\n');
  await writeFile(join(shop, 'docs', 'credentials.csv'), 'user,password\n');
  await writeFile(join(shop, '.git', 'config'), '[core]\n');
  await symlink(join(shop, '.env'), join(shop, 'docs', 'innocent.md'));
  await writeFile(join(shop, 'docs', 'SECRETS.JSON'), '{}\n');
  await writeFile(join(shop, '.git-credentials'), 'https://u:p@host\n');
  await writeFile(join(dir, 'outside.md'), 'x\n');
  await mkdir(join(dir, 'claude', 'skills', 'weekly-summary'), { recursive: true });
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    await post('/api/projects', { path: shop });
    const firstMessage = async (sessionId: string) => {
      await until(() => engine.sessions.some((s) => s.opts.sessionId === sessionId && s.received.length > 0));
      return engine.sessions.find((s) => s.opts.sessionId === sessionId)!.received[0]!;
    };

    // An upload, as the chat does, and a file picked from the project.
    const up = await fetch(`${base}/api/attachments?name=${encodeURIComponent('informe-modelo.md')}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body: '# Informe\n' });
    assert.equal(up.status, 201);
    const { path: uploaded } = (await up.json()) as { path: string };
    const r = await post('/api/library/ask', { what: 'Actas de reunión', projectPath: shop, examples: { uploaded: [uploaded], project: ['docs/acta-octubre.md'] } });
    assert.equal(r.status, 200);
    const text = await firstMessage(((await r.json()) as { sessionId: string }).sessionId);
    // The session asks only when the request is thin (with options, naming no assistant's tool), then proposes.
    assert.match(text, /(con opciones|with options)[\s\S]*propose_skill/);
    assert.doesNotMatch(text, /AskUserQuestion/);
    assert.match(text, /(imitate|imita)[^\n]*\n- .*informe-modelo[^\n]*\.md\n- docs\/acta-octubre\.md$/);

    // Without examples, the request ends as before.
    const plain = await post('/api/library/ask', { what: 'Algo', projectPath: shop });
    assert.doesNotMatch(await firstMessage(((await plain.json()) as { sessionId: string }).sessionId), /- docs\//);

    // Refused: a folder, a secret-looking name, .git, outside the project, an upload not from the uploads folder.
    const sessionsBefore = engine.sessions.length;
    for (const examples of [
      { project: ['docs'] },
      { project: ['.env'] },
      { project: ['docs/credentials.csv'] },
      { project: ['.git/config'] },
      { project: ['../outside.md'] },
      { uploaded: [join(dir, 'outside.md')] },
      { uploaded: ['relative.md'] },
      { project: ['docs/innocent.md'] },
      { project: ['docs/SECRETS.JSON'] },
      { project: ['.git-credentials'] },
    ]) {
      const bad = await post('/api/library/ask', { what: 'x', projectPath: shop, examples });
      assert.equal(bad.status, 400, JSON.stringify(examples));
      assert.match(((await bad.json()) as { error: string }).error, /^bad-example: /, JSON.stringify(examples));
    }
    // An upload is checked by the name it had: «secrets.json» and «.env» are stored renamed, and still refused.
    // A name over 120 characters loses its extension when stored: only the name it had tells.
    for (const name of ['secrets.json', '.env', 'credentials.csv', `${'a'.repeat(125)}.pem`, '.env.production', 'dir\\.env']) {
      const r = await fetch(`${base}/api/attachments?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body: 'x' });
      const { path: stored } = (await r.json()) as { path: string };
      assert.equal((await post('/api/library/ask', { what: 'x', projectPath: shop, examples: { uploaded: [stored] } })).status, 400, name);
    }
    // A file in the uploads folder that Battuta did not see uploaded (by hand, or from before a restart): refused.
    await writeFile(join(dir, 'home', 'attachments', 'new', 'informe-0a1b2c3d.md'), 'x');
    assert.equal((await post('/api/library/ask', { what: 'x', projectPath: shop, examples: { uploaded: [join(dir, 'home', 'attachments', 'new', 'informe-0a1b2c3d.md')] } })).status, 400);
    // Over the limit: refused by the schema.
    assert.equal((await post('/api/library/ask', { what: 'x', projectPath: shop, examples: { project: Array.from({ length: 21 }, () => 'docs/acta-octubre.md') } })).status, 400);
    // An unknown field in examples is refused by the schema.
    assert.equal((await post('/api/library/ask', { what: 'x', projectPath: shop, examples: { other: ['a'] } })).status, 400);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(engine.sessions.length, sessionsBefore, 'no session was started for a refused request');
    // A plain name that only starts like one («environment.md») is not taken for «.env».
    const env = await fetch(`${base}/api/attachments?name=environment.md`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body: 'x' });
    assert.equal((await post('/api/library/ask', { what: 'x', projectPath: shop, examples: { uploaded: [((await env.json()) as { path: string }).path] } })).status, 200);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('an upload is checked by the name it had, even where the stored name hides it', async () => {
  const stored = '/up/new/notes-1a2b3c4d.txt';
  const recipes = { attachmentsOf: async (a: { uploaded?: string[] }) => (a.uploaded ?? []).map((path) => ({ path, folder: false })) };
  // The stored name looks harmless and rebuilding it finds nothing; the remembered name says otherwise.
  await assert.rejects(checkExamples(recipes, { uploaded: [stored] }, '/p', () => 'credentials.csv'), /bad-example/);
  await assert.rejects(checkExamples(recipes, { uploaded: [stored] }, '/p', () => '.netrc'), /bad-example/);
  await assert.rejects(checkExamples(recipes, { uploaded: [stored] }, '/p', () => 'Secrets.YAML'), /bad-example/);
  // Not remembered: refused (upload it again).
  await assert.rejects(checkExamples(recipes, { uploaded: [stored] }, '/p', () => undefined), /bad-example/);
  // The path as this system spells it: `normalize` is what an upload's stored name goes through.
  assert.deepEqual(await checkExamples(recipes, { uploaded: [stored] }, '/p', () => 'notes.txt'), [normalize(stored)]);
});
