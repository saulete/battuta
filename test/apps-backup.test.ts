import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { copyName } from '../src/shared/backup-rules.ts';
import { planBackup, writeBackup } from '../src/system/backup-write.ts';
import { allowed, stageBackup } from '../src/system/backup-read.ts';
import { applyPendingRestore, PENDING_FILE, STAGING_DIR } from '../src/system/restore-apply.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { KEY_RULES } from '../src/core/key-destinations.ts';
import { tempDir } from './helpers.ts';

/**
 * An app's folder in the backups (docs/spec.md, «Aplicaciones»): the copy takes `<data>/<id>` of every
 * app the data folder has held, installed or not, and names it in its manifest; a restore takes it
 * back from the copy by that name, whatever is installed where it is restored. Old copies keep
 * restoring the folders they held. All the data is invented.
 */

const FAST = { log2N: 14, r: 8, p: 1, log2Chunk: 16 };
const PW = 'una frase larga';
const BIG = async () => 1e12;

test('a copy takes an app\'s folder and names it; restored where the app is not installed, the folder comes back', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const data = join(dir, 'data');
    const claude = join(dir, 'claude');
    const out = join(dir, 'copias');
    for (const d of [join(data, 'example', 'docs'), claude, out]) await mkdir(d, { recursive: true });
    await writeFile(join(data, 'example', 'docs', 'nota.txt'), 'de la app');
    await writeFile(join(data, 'apps.json'), JSON.stringify({ version: 1, apps: { example: { projectsFolder: 'Ejemplos', limits: true } }, projects: {} }));
    await mkdir(join(data, 'otra-cosa'), { recursive: true });
    await writeFile(join(data, 'otra-cosa', 'x.txt'), 'no es de ninguna app');
    const r = await writeBackup({
      dataHome: data, claudeHome: claude, locateTranscript: (id) => localConversationReader(claude).locatePlain(id), withSettings: true,
      sessions: [], apps: ['example'], password: PW, folder: out, name: copyName(new Date(2026, 0, 1, 3, 0)), version: '1.0.0', params: FAST,
    });

    // Another data folder, where no app is installed.
    const target = join(dir, 'nuevo');
    await mkdir(target, { recursive: true });
    const staged = await stageBackup({ file: r.file, password: PW, staging: join(target, STAGING_DIR, 'app001'), version: '1.0.0', free: BIG });
    assert.deepEqual(staged.manifest.apps, ['example']);
    await writeFile(join(target, PENDING_FILE), JSON.stringify({ version: 1, id: 'app001', at: Date.now() }));
    const done = await applyPendingRestore({ dataHome: target, claudeHome: join(dir, 'claude2'), withSettings: true, keyRules: KEY_RULES });
    assert.ok(done);
    assert.equal(await readFile(join(target, 'example', 'docs', 'nota.txt'), 'utf8'), 'de la app');
    assert.match(await readFile(join(target, 'apps.json'), 'utf8'), /"example"/, 'the record comes back with it');
    await assert.rejects(readFile(join(target, 'otra-cosa', 'x.txt')), 'a folder no app named stays out');
  } finally { await cleanup(); }
});

test('what a copy may hold: an app\'s folder by its id\'s shape, never a core folder or another shape', () => {
  assert.equal(allowed('data/example/docs/nota.txt', false), true);
  assert.equal(allowed('data/example', true), true);
  assert.equal(allowed('data/trash/x', false), false);
  assert.equal(allowed('data/Example/x', false), true, 'read lower-cased, as every name');
  assert.equal(allowed('data/ex/x', false), false, 'too short for an id');
  assert.equal(allowed('data/example', false), false, 'a file in its place is not a folder');
  // An old copy keeps the folder of the app that came with Battuta before the contract (FORMER_APP_DIRS).
  assert.equal(allowed('data/inteligencia/caso/pruebas/abc', false), true);
});

test('while apps.json cannot be read, a copy takes every folder with an app\'s name that is not the core\'s', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const data = join(dir, 'data');
    const claude = join(dir, 'claude');
    for (const d of [join(data, 'example'), join(data, 'otra-app'), join(data, 'trash'), join(data, 'flow-kept'), join(data, 'Mayus'), claude]) await mkdir(d, { recursive: true });
    for (const d of ['example', 'otra-app', 'trash', 'flow-kept', 'Mayus']) await writeFile(join(data, d, 'x.txt'), 'x');
    const plan = await planBackup({ dataHome: data, claudeHome: claude, locateTranscript: (id) => localConversationReader(claude).locatePlain(id), withSettings: true, sessions: [], apps: 'any' });
    assert.deepEqual(plan.apps.sort(), ['example', 'otra-app'], 'never a core folder, never a name no app can have');
    assert.ok(plan.items.some((i) => i.archive === 'data/otra-app/x.txt'));
    const known = await planBackup({ dataHome: data, claudeHome: claude, locateTranscript: (id) => localConversationReader(claude).locatePlain(id), withSettings: true, sessions: [], apps: ['example'] });
    assert.deepEqual(known.apps, ['example'], 'read, only the apps it names');
  } finally { await cleanup(); }
});
