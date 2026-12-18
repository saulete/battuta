import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startCore } from './app-kit/index.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A Battuta that used the app that came with it before the app contract (docs/spec.md, «Aplicaciones»,
 * the seed): after the update its cases keep their data and fail closed, nothing deleted, until whoever
 * administers it installs the app again (`BATTUTA_APP_PATHS`); then they are that app's again, held to
 * its limits. And an app installed the first time takes its projects folder only when the projects
 * already there are its own by the record. Made-up data only.
 */

const HELD_SERVER = fileURLToPath(new URL('./fixtures/apps/held/server/index.ts', import.meta.url));

/** An installed app with the former app's id and projects folder: the test app with limits under that name. */
async function formerApp(dir: string, id: string, projectsFolder: string): Promise<string> {
  const folder = join(dir, `app-${id}`);
  await mkdir(join(folder, 'server'), { recursive: true });
  await copyFile(HELD_SERVER, join(folder, 'server', 'index.ts'));
  const manifest = JSON.parse(await readFile(fileURLToPath(new URL('./fixtures/apps/held/battuta-app.json', import.meta.url)), 'utf8')) as Record<string, unknown>;
  await writeFile(join(folder, 'battuta-app.json'), JSON.stringify({ ...manifest, id, projectsFolder }));
  return folder;
}

const files = async (root: string) => (await readdir(root, { recursive: true })).sort();

test('its cases after the update: closed with their data until the app is installed again, then its own and held to its limits', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    // The data folder and a case as the app left them: its documents, and its project's path.
    const home = join(dir, 'home');
    const casePath = join(await realpath(dir), 'proyectos', 'Inteligencia', 'terminal-abc123');
    await mkdir(join(home, 'inteligencia', 'abc123', 'pruebas'), { recursive: true });
    await writeFile(join(home, 'inteligencia', 'abc123', 'pruebas', 'a'.repeat(64)), 'un documento');
    await writeFile(join(home, 'inteligencia', 'abc123', 'project'), casePath);
    await mkdir(casePath, { recursive: true });
    await writeFile(join(casePath, 'notas.md'), 'del caso');
    const before = { data: await files(join(home, 'inteligencia')), project: await files(casePath) };

    // Updated, the app not installed: Estado says it is missing, its case does not start.
    const bare = await startCore(dir);
    try {
      const state = (await (await bare.get('/api/state')).json()) as { apps: { missing: string[] } };
      assert.deepEqual(state.apps.missing, ['inteligencia']);
      const refused = await bare.post('/api/sessions', { cwd: casePath, text: 'Sigue', permissionMode: 'default' });
      assert.equal(refused.status, 409);
      assert.deepEqual(await refused.json(), { error: 'app-unknown', app: 'inteligencia', why: 'not-ready' });
      assert.equal(bare.engine.sessions.length, 0, 'never started without its limits');
    } finally { await bare.close(); }
    assert.deepEqual(await files(join(home, 'inteligencia')), before.data, 'its data where it was');
    assert.deepEqual(await files(casePath), before.project, 'its project as it was');

    // Installed again by whoever administers it: its case is its own, and starts held to its limits.
    const app = await formerApp(dir, 'inteligencia', 'Inteligencia');
    const back = await startCore(dir, { apps: [app], modulesOn: ['inteligencia'], again: true });
    try {
      const state = (await (await back.get('/api/state')).json()) as { apps: { installed: { id: string; state: string; problem: string | null }[]; missing: string[] } };
      assert.deepEqual(state.apps.installed.map((a) => [a.id, a.state]), [['inteligencia', 'ready']], JSON.stringify(state.apps));
      assert.deepEqual(state.apps.missing, []);
      const made = (await (await back.post('/api/sessions', { cwd: casePath, text: 'Sigue', permissionMode: 'default' })).json()) as { id: string };
      const run = await until(() => back.engine.sessions.find((s) => s.opts.sessionId === made.id), 'its launch');
      assert.deepEqual(run.opts.limits, { web: true, model: null }, 'held to its app\'s limits');
    } finally { await back.close(); }
  } finally { await cleanup(); }
});

test('an app installed the first time: projects already in its folder are its own only by the record; any other stops it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const clones = join(await realpath(dir), 'proyectos');
    const claimed = join(clones, 'Retenidos', 'mio');
    await mkdir(claimed, { recursive: true });
    await mkdir(home, { recursive: true });
    // A claim of its own kept from before, without its entry (the seed's, held or restored).
    await writeFile(join(home, 'apps.json'), JSON.stringify({ version: 1, apps: {}, projects: { [claimed]: 'retenida' } }));
    const app = await formerApp(dir, 'retenida', 'Retenidos');
    // A Battuta that knows the project, then the app installed for the first time.
    const first = await startCore(dir);
    try {
      assert.equal((await first.post('/api/projects', { path: claimed })).ok, true);
    } finally { await first.close(); }
    const again = await startCore(dir, { apps: [app], modulesOn: ['retenida'], again: true });
    try {
      const state = (await (await again.get('/api/state')).json()) as { apps: { installed: { id: string; state: string; problem: string | null }[] } };
      assert.deepEqual(state.apps.installed.map((a) => [a.id, a.state]), [['retenida', 'ready']], `its own project does not stop it: ${JSON.stringify(state.apps)}`);
    } finally { await again.close(); }

    // Someone else's project in the folder it wants, the first time: it is not taken.
    const { dir: other, cleanup: done } = await tempDir();
    try {
      const plain = join(await realpath(other), 'proyectos', 'Retenidos', 'ajeno');
      await mkdir(plain, { recursive: true });
      const otherApp = await formerApp(other, 'retenida', 'Retenidos');
      const first2 = await startCore(other);
      try { assert.equal((await first2.post('/api/projects', { path: plain })).ok, true); } finally { await first2.close(); }
      const taken = await startCore(other, { apps: [otherApp], modulesOn: ['retenida'], again: true });
      try {
        const state = (await (await taken.get('/api/state')).json()) as { apps: { installed: { id: string; state: string; problem: string | null }[] } };
        assert.equal(state.apps.installed[0]?.state, 'failed');
        assert.match(state.apps.installed[0]?.problem ?? '', /already holds projects it does not own/);
      } finally { await taken.close(); }
    } finally { await done(); }
  } finally { await cleanup(); }
});
