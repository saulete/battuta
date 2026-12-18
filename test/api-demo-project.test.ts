import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { AppState, DemoProjectView, ProjectView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';

/**
 * The demo project over HTTP: the question waits for each new person after the profile,
 * whatever it is, and once answered it is not asked again; on a server the folder is inside the
 * person's volume; «Dejar como nuevo» and «Borrarlo» need the page's confirmation.
 */

async function open(base: string, o: { home?: string; lang?: string } = {}) {
  const home = o.home ?? join(base, 'user');
  await mkdir(home, { recursive: true });
  const app = await createApp({
    // The data folder in the person's home, as an ordinary install's and the container's.
    env: { HOME: home, BATTUTA_HOME: join(home, '.battuta'), CLAUDE_CONFIG_DIR: join(base, 'claude'), BATTUTA_CLONE_DIR: join(base, 'work'), PATH: process.env.PATH, LANG: o.lang ?? 'es_ES.UTF-8' },
    port: 0, webRoot: base, engine: new FakeEngine(),
  });
  const url = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = async <T>(path: string) => (await (await fetch(`${url}${path}`, { headers: h })).json()) as T;
  const post = (path: string, body: unknown = {}) => fetch(`${url}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  return { app, get, post, home };
}

test('the question: asked to a new person after any profile, never again once answered, not on a change of profile', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const c = await open(base);
  try {
    let s = await c.get<AppState>('/api/state');
    assert.deepEqual([s.modules?.ask, s.demoProject?.ask], [true, true]);
    assert.equal((await c.post('/api/modules/profile', { profile: 'office' })).status, 200);
    s = await c.get<AppState>('/api/state');
    assert.deepEqual([s.modules?.ask, s.demoProject?.ask], [false, true], 'the profile does not answer it');
    assert.equal((await c.post('/api/demo-project/answer')).status, 200);
    assert.equal((await c.get<AppState>('/api/state')).demoProject?.ask, false);
    assert.equal((await c.post('/api/modules/profile', { profile: 'development' })).status, 200);
    assert.equal((await c.get<AppState>('/api/state')).demoProject?.ask, false, 'a change of profile does not bring it back');
    // Nothing was made by answering.
    assert.equal((await c.get<DemoProjectView>('/api/demo-project')).state, 'none');
  } finally {
    await c.app.close();
    await cleanup();
  }
  // A data folder with projects from before this version is not asked.
  const t2 = await tempDir();
  const b2 = await realpath(t2.dir);
  await mkdir(join(b2, 'user', '.battuta'), { recursive: true });
  await writeFile(join(b2, 'user', '.battuta', 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
  const c2 = await open(b2);
  try {
    assert.equal((await c2.get<AppState>('/api/state')).demoProject?.ask, false);
  } finally {
    await c2.app.close();
    await t2.cleanup();
  }
});

test('on a server the demo goes inside the person\'s volume; reset and remove need the confirmation; «Deshacer» brings it back', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  // As in the container: HOME is a folder of the volume.
  const volumeHome = join(base, 'data', 'home');
  const c = await open(base, { home: volumeHome });
  try {
    const made = await c.post('/api/demo-project', { action: 'create' });
    assert.equal(made.status, 201, await made.clone().text());
    const { project } = (await made.json()) as { project: ProjectView };
    assert.equal(project.path, join(volumeHome, 'Battuta', 'demo-project'));
    assert.deepEqual([project.name, project.starred, project.demo], ['Proyecto demo', true, true]);
    assert.ok((await readdir(project.path)).includes('notas-reunion.docx'));
    assert.equal((await c.get<AppState>('/api/state')).demoProject?.ask, false, 'making it answers the question');
    const v = await c.get<DemoProjectView>('/api/demo-project');
    assert.deepEqual([v.state, v.projectId, v.sessions, v.routines], ['there', project.id, 0, 0]);
    assert.equal((await c.post('/api/demo-project', { action: 'create' })).status, 409);
    // «Prueba esto»: the tries come with the view, and «Cerrar» is kept for this person.
    assert.deepEqual([v.lang, v.tries?.length], ['es', 6]);
    assert.equal((await c.post('/api/demo-project/tries', { closed: true })).status, 204);
    assert.equal((await c.get<DemoProjectView>('/api/demo-project')).tries, undefined);
    assert.equal((await c.post('/api/demo-project/tries', { closed: false })).status, 400, 'only closed');

    const unconfirmed = await c.post('/api/demo-project', { action: 'remove' });
    assert.equal(unconfirmed.status, 400);
    assert.equal(((await unconfirmed.json()) as { error: string }).error, 'needs-confirm');
    const reset = await c.post('/api/demo-project', { action: 'reset', confirm: true });
    assert.equal(reset.status, 200);
    assert.equal((await c.get<DemoProjectView>('/api/demo-project')).tries?.length, 6, 'back with «Dejar como nuevo»');
    const removed = (await (await c.post('/api/demo-project', { action: 'remove', confirm: true })).json()) as { trashId: string };
    assert.ok(removed.trashId);
    assert.equal((await c.get<DemoProjectView>('/api/demo-project')).state, 'none');
    assert.ok((await c.get<{ id: string }[]>('/api/trash')).some((e) => e.id === removed.trashId));
    assert.equal((await c.post('/api/demo-project', { action: 'undo', of: 'remove', trashId: removed.trashId })).status, 400, 'undo needs the confirmation too');
    const back = await c.post('/api/demo-project', { action: 'undo', of: 'remove', trashId: removed.trashId, confirm: true });
    assert.equal(back.status, 200);
    assert.equal((await c.get<DemoProjectView>('/api/demo-project')).state, 'there');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a demo-project folder that is someone else\'s: the page is told, and nothing is made over it', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const c = await open(base, { lang: 'en_GB.UTF-8' });
  try {
    await mkdir(join(c.home, 'Battuta', 'demo-project'), { recursive: true });
    assert.equal((await c.get<DemoProjectView>('/api/demo-project')).state, 'foreign');
    const r = await c.post('/api/demo-project', { action: 'create' });
    assert.equal(r.status, 409);
    assert.equal(((await r.json()) as { error: string }).error, 'foreign');
    assert.deepEqual(await readdir(join(c.home, 'Battuta', 'demo-project')), []);
    assert.equal((await c.post('/api/demo-project', { action: 'remove', confirm: true })).status, 409);
  } finally {
    await c.app.close();
    await cleanup();
  }
});
