import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { heldCore } from './support/held-app.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A project whose app cannot read its limits now (its store down, say: docs/spec.md, «Los límites de
 * un proyecto»), over HTTP with an installed app: its sessions fail closed, a new one is refused with
 * the app's reason (never «not ready»: it is), and once the app reads them again they start, held to
 * them. Nothing is deleted meanwhile. Made-up data only.
 */
test('the app cannot read its project\'s limits: no session starts until it can; then it starts, held to them', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await heldCore(dir);
  try {
    const { path } = await c.project('lonja', { web: false, models: null, connectors: [] });
    await c.down(true);
    const refused = await c.post('/api/sessions', { cwd: path, text: 'Lee el caso', permissionMode: 'default' });
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), { error: 'app-unknown', app: 'held', why: 'unreadable' });
    assert.equal(c.engine.sessions.length, 0, 'nothing started');
    await c.down(false);
    const made = (await (await c.post('/api/sessions', { cwd: path, text: 'Lee el caso', permissionMode: 'default' })).json()) as { id: string };
    const run = await until(() => c.engine.sessions.find((s) => s.opts.sessionId === made.id), 'its launch');
    assert.deepEqual(run.opts.limits, { web: false, model: null }, 'held to its limits');
  } finally {
    await c.close();
    await cleanup();
  }
});

/** A data folder whose apps.json says this before Battuta starts. */
async function withRecord(dir: string, text: string): Promise<void> {
  await mkdir(join(dir, 'home'), { recursive: true });
  await writeFile(join(dir, 'home', 'apps.json'), text);
}

const start = (c: Awaited<ReturnType<typeof heldCore>>, cwd: string) => c.post('/api/sessions', { cwd, text: 'Sigue', permissionMode: 'default' });

test('while the app cannot read its limits: a project it claimed outside its folder is refused; a sibling with the same start is not its own', async () => {
  const { dir, cleanup } = await tempDir();
  const elsewhere = join(await realpath(dir), 'otra', 'antiguo');
  await mkdir(elsewhere, { recursive: true });
  await withRecord(dir, JSON.stringify({ version: 1, apps: {}, projects: { [elsewhere]: 'held' } }));
  const c = await heldCore(dir);
  try {
    await c.down(true);
    const refused = await start(c, elsewhere);
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), { error: 'app-unknown', app: 'held', why: 'unreadable' }, 'claimed outside its folder, still its own');
    const sibling = join(c.clones, 'Retenidos-notas');
    await mkdir(sibling, { recursive: true });
    const made = await start(c, sibling);
    assert.equal(made.status, 201, 'not inside its folder: no limits to read');
    const { id } = (await made.json()) as { id: string };
    const run = await until(() => c.engine.sessions.find((s) => s.opts.sessionId === id), 'its launch');
    assert.equal(run.opts.limits, undefined, 'not held');
    assert.equal(c.engine.sessions.length, 1, 'the claimed one never started');
  } finally {
    await c.close();
    await cleanup();
  }
});

test('apps.json cannot be read: a project in an app\'s folder is refused for the record, naming no app', async () => {
  const { dir, cleanup } = await tempDir();
  await withRecord(dir, '{ not json');
  const c = await heldCore(dir);
  try {
    const inside = join(c.clones, 'Retenidos', 'lonja');
    await mkdir(inside, { recursive: true });
    const refused = await start(c, inside);
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), { error: 'app-unknown', app: '', why: 'record' });
    assert.equal(c.engine.sessions.length, 0, 'nothing started');
  } finally {
    await c.close();
    await cleanup();
  }
});
