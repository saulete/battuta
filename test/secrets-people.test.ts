import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Fetch } from '../src/core/providers/index.ts';
import { createSecrets } from '../src/system/secrets.ts';
import { appForbidden } from '../src/system/files.ts';
import { showFile } from '../src/core/show-file.ts';
import { readDocumentTool } from '../src/core/read-document.ts';
import { Exporter } from '../src/system/export/exporter.ts';
import { fakeTenancy } from './fake-tenancy.ts';
import { tempDir } from './helpers.ts';

const fetch0 = globalThis.fetch;

test('several people in a container: each one’s keys in their own folder; the generated master key in none of them', async () => {
  const { dir, cleanup } = await tempDir();
  const tenancy = fakeTenancy(join(dir, 'people-root'));
  const env = { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_CONTAINER: '1' };
  const fetch: Fetch = async (url) => ({ ok: true, status: 200, json: async () => (url.endsWith('/api/tags') ? { models: [{ name: 'gpt-oss:120b' }] } : { capabilities: ['tools'] }), text: async () => '' });
  const keys: Record<string, string> = { p1: 'ollama-key-of-ana-1111', p2: 'ollama-key-of-luis-2222' };
  try {
    for (const person of tenancy.people.slice(0, 2)) {
      tenancy.setCurrent(person);
      const app = await createApp({ env, port: 0, webRoot: dir, engine: new FakeEngine(), tenancy, fetch });
      const base = `http://127.0.0.1:${app.port}`;
      try {
        const { code } = (await (await fetch0(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
        const { session } = (await (await fetch0(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
        const res = await fetch0(`${base}/api/providers`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify({ preset: 'ollama-cloud', key: keys[person.id] }) });
        assert.equal(res.status, 201, await res.text());
      } finally { await app.close(); }
    }
    const people = join(dir, 'people-root', 'people');
    for (const id of ['p1', 'p2']) {
      const files = await readdir(join(people, id));
      assert.ok(files.includes('secrets.enc.json'), id);
      assert.ok(!files.includes('secrets.key'), `${id}: the master key is not in the person’s folder`);
    }
    assert.ok((await readdir(join(dir, 'home'))).includes('secrets.key'), 'it is in the server’s folder');
    // Each one reads their own key; another person's file opens nothing for them.
    const as = (folder: string, owner: string) => createSecrets({ home: env.BATTUTA_HOME, dataHome: join(people, folder), owner, env });
    assert.equal(await as('p1', 'p1').get('provider.ollama-cloud'), keys.p1);
    assert.equal(await as('p2', 'p2').get('provider.ollama-cloud'), keys.p2);
    assert.equal(await as('p1', 'p2').get('provider.ollama-cloud'), null);
  } finally { await cleanup(); }
});

test('the server’s folder is forbidden by name: show_file and read_document refuse its master key, with one person or several', async () => {
  const { dir, cleanup } = await tempDir();
  const exporter = new Exporter();
  try {
    // The session works in the home folder, so the server's folder is right inside it.
    const home = join(dir, 'home');
    const server = join(home, '.battuta');
    await mkdir(server, { recursive: true });
    await writeFile(join(server, 'secrets.key'), 'not-a-real-master-key\n');
    for (const person of [server, join(dir, 'people', 'p1')]) {
      const forbidden = appForbidden({ home: join(dir, 'elsewhere'), claudeHome: join(dir, 'claude'), battutaHome: person, serverHome: server, env: {} });
      for (const path of [join(server, 'secrets.key'), '.battuta/secrets.key']) {
        assert.equal((await showFile({ cwd: home, projectPath: home, forbidden, path })).ok, false, path);
        const tool = readDocumentTool({ where: () => ({ cwd: home, projectPath: home, attachments: join(dir, 'att'), readable: [] }), forbidden, attachmentsBase: join(dir, 'att'), exporter });
        const r = await tool.run({ path });
        assert.ok(typeof r !== 'string' && !r.text.includes('not-a-real-master-key'), path);
      }
    }
  } finally {
    await exporter.stop();
    await cleanup();
  }
});
