import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { pageSecretName } from '../src/wiring/page-sources.ts';

/**
 * `battuta page-refresh <panel>` (spec 6, «Páginas»): a routine of kind script with that command runs
 * inside Battuta, with no program started, and leaves its line in the run's log; the terminal's route
 * takes the master token only. A key typed on a source's card goes with the last approval that names it.
 */
test('a script routine «battuta page-refresh <panel>» runs inside Battuta and says what it did; the terminal\'s route is the master token\'s; a card\'s key is kept, never said back', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const home = join(dir, 'home');
  // Three approvals of sources of pages: a web address and two programs that name the same key.
  const origin = 'https://api.holded.com';
  const grant = (id: string, kind: string, sid: string, tool: string, key: string) => ({ id, actor: { kind: 'person', id: 'x' }, subject: { kind, id: sid, tool }, actions: ['see'], decision: 'yes', project: work, fingerprint: id, keys: [key], decidedBy: 'person', at: 1 });
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'access.json'), JSON.stringify({ version: 1, grants: [
    grant('g-web', 'page-source-web', origin, 'GET /api/invoicing/v1/documents/invoice', pageSecretName('holded', origin)),
    grant('g-erp', 'page-source-script', 'scripts/erp.py', 'python3 scripts/erp.py', pageSecretName('erp', 'script')),
    grant('g-erp-2', 'page-source-script', 'scripts/erp2.py', 'python3 scripts/erp2.py', pageSecretName('erp', 'script')),
  ] }));
  // No program called «battuta» on the PATH: were it started, the run would fail to start. Keys in a
  // file of the test's own folder, never this computer's keychain.
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: '/nonexistent', BATTUTA_SECRETS: 'file' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const r = await app.routines.add({ name: 'Panel al día', kind: 'script', command: ['battuta', 'page-refresh', 'Panel', 'del', 'negocio'], schedule: '0 7 * * *', projectPath: work, notify: 'problems', missed: 'skip' });
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const run = (await (await fetch(`${base}/api/routines/${r.id}/run`, { method: 'POST', headers: h, body: '{}' })).json()) as { id: string };
    type View = { routines: { id: string; runs: { id: string; status: string }[] }[] };
    const status = async () => ((await (await fetch(`${base}/api/routines`, { headers: h })).json()) as View).routines.find((x) => x.id === r.id)!.runs.find((x) => x.id === run.id)?.status;
    await until(async () => { const s = await status(); return s !== undefined && s !== 'running'; });
    assert.equal(await status(), 'failed', 'no panel by that name: it says so and fails');
    const log = await readFile(join(home, 'routines', r.id, 'runs', `${run.id}.log`), 'utf8');
    assert.match(log, /«Panel del negocio»/);
    assert.doesNotMatch(log, /ENOENT|spawn/, 'no program was started');

    const named = (headers: Record<string, string>) => fetch(`${base}/api/pages/refresh-named`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ q: 'Panel del negocio' }) });
    const asMaster = await named({ 'x-battuta-token': app.token });
    assert.equal(asMaster.status, 200);
    const said = (await asMaster.json()) as { ok: boolean; text: string };
    assert.equal(said.ok, false);
    assert.match(said.text, /«Panel del negocio»/);
    assert.notEqual((await named({ 'x-battuta-session': session })).status, 200, 'a signed-in page is not the terminal');
    // A key typed on a web source's card: kept (or refused when the store only reads variables), never said back.
    const keep = (body: unknown, headers: Record<string, string> = h) => fetch(`${base}/api/pages/source-secret`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const kept = await keep({ name: 'holded', origin: 'https://api.holded.com', value: 'k-1' });
    assert.equal(kept.status, 204);
    assert.equal((await kept.text()).includes('k-1'), false);
    assert.equal((await keep({ name: 'holded', origin: 'https://api.holded.com/path', value: 'k-1' })).status, 400, 'an origin, not an address');
    assert.equal((await keep({ name: 'mal nombre', origin: 'https://api.holded.com', value: 'k-1' })).status, 400);
    assert.notEqual((await keep({ name: 'holded', origin: 'https://api.holded.com', value: 'k-1' }, {})).status, 204, 'signed in only');
    assert.equal((await keep({ name: 'erp', origin: 'script', value: 'k-2' })).status, 204, 'a program\'s key, kept for programs');

    // Ajustes › Permisos: a key goes with the last approval that names it, and Deshacer brings it back.
    const store = async () => {
      const find = async (at: string): Promise<string | null> => {
        for (const e of await readdir(at, { withFileTypes: true })) {
          if (e.isFile() && e.name === 'secrets.enc.json') return join(at, e.name);
          if (e.isDirectory()) { const f = await find(join(at, e.name)); if (f) return f; }
        }
        return null;
      };
      return readFile((await find(dir))!, 'utf8');
    };
    const permission = (id: string, what: 'remove' | 'restore') => fetch(`${base}/api/permissions/${id}/${what}`, { method: 'POST', headers: h, body: '{}' });
    assert.match(await store(), new RegExp(pageSecretName('holded', origin).replace(/\./g, '\\.')));
    assert.equal((await permission('g-web', 'remove')).status, 200);
    assert.doesNotMatch(await store(), new RegExp(pageSecretName('holded', origin).replace(/\./g, '\\.')), 'no approval names it: gone');
    assert.equal((await permission('g-web', 'restore')).status, 204);
    assert.match(await store(), new RegExp(pageSecretName('holded', origin).replace(/\./g, '\\.')), 'Deshacer brings it back');
    assert.equal((await permission('g-erp', 'remove')).status, 200);
    assert.match(await store(), new RegExp(pageSecretName('erp', 'script').replace(/\./g, '\\.')), 'another approval still names it');
    assert.equal((await permission('g-erp-2', 'remove')).status, 200);
    assert.doesNotMatch(await store(), new RegExp(pageSecretName('erp', 'script').replace(/\./g, '\\.')));
  } finally {
    await app.close();
    await cleanup();
  }
});
