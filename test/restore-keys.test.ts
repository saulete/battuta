import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { copyName } from '../src/shared/backup-rules.ts';
import { writeBackup } from '../src/system/backup-write.ts';
import { stageBackup, type StagedCopy } from '../src/system/backup-read.ts';
import { applyPendingRestore, JOURNAL_FILE, PENDING_FILE, STAGING_DIR } from '../src/system/restore-apply.ts';
import { createSecrets, type Runner } from '../src/system/secrets.ts';
import { SecretsFile, SECRETS_FILE } from '../src/system/secrets-file.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { KEY_RULES } from '../src/core/key-destinations.ts';
import { tempDir } from './helpers.ts';

/**
 * The saved keys stay in the Battuta that has them: a copy never carries their file, and restoring one
 * that does (made before that) leaves the file here as it is.
 */
const FAST = { log2N: 14, r: 8, p: 1, log2Chunk: 16 };
const PW = 'una frase larga';
const ID = 'keys01';
const CORRUPT = 'secrets.enc.corrupt-2026-01-01T00-00-00-000Z.json';
/** A copy made by version 0.5.0, which took both files of keys: `library/nota.md` («de A»), `projects.json` and them. */
const OLD_COPY = join(import.meta.dirname, 'fixtures', 'backups', 'battuta-20260101-0300.battuta-copia');
const masterKey = () => randomBytes(32).toString('base64');
const bytes = (file: string) => readFile(file).catch(() => null);

async function battuta(root: string, name: string, key: string, owner = 'local') {
  const data = join(root, name);
  await mkdir(join(data, 'library'), { recursive: true });
  await writeFile(join(data, 'library/nota.md'), `de ${name}`);
  // Each time a new one, as after a restart.
  const keys = () => new SecretsFile({ serverHome: join(root, `${name}-server`), dataHome: data, owner, env: { BATTUTA_SECRETS_KEY: key } });
  return { data, keys, keysFile: join(data, SECRETS_FILE), claude: join(root, `${name}-claude`) };
}
type Battuta = Awaited<ReturnType<typeof battuta>>;

let made = 0;
async function copyOf(root: string, s: Battuta): Promise<string> {
  const folder = join(root, `copias-${++made}`);
  await mkdir(folder, { recursive: true });
  return (await writeBackup({
    dataHome: s.data, claudeHome: s.claude, locateTranscript: (id) => localConversationReader(s.claude).locatePlain(id), withSettings: true,
    sessions: [], password: PW, folder, name: copyName(new Date(2026, 0, 1, 3, 0)), version: '0.5.0', params: FAST,
  })).file;
}
/** Checked and confirmed: the next start applies it. */
async function confirm(s: Battuta, file: string): Promise<StagedCopy> {
  const staged = await stageBackup({ file, password: PW, staging: join(s.data, STAGING_DIR, ID), version: '0.5.0', free: async () => 1e12 });
  await writeFile(join(s.data, PENDING_FILE), JSON.stringify({ version: 1, id: ID, at: Date.now() }));
  return staged;
}
const start = (s: Battuta) => applyPendingRestore({ dataHome: s.data, claudeHome: s.claude, withSettings: true, keyRules: KEY_RULES, log: () => {} });
const note = (s: Battuta) => readFile(join(s.data, 'library/nota.md'), 'utf8');
async function restoreInto(s: Battuta, file: string): Promise<StagedCopy> {
  const staged = await confirm(s, file);
  assert.ok(await start(s));
  assert.equal(await note(s), 'de A', 'the rest of the copy is restored');
  return staged;
}
async function inTemp(run: (dir: string) => Promise<void>): Promise<void> {
  const t = await tempDir();
  try { await run(t.dir); } finally { await t.cleanup(); }
}

test('a new copy never carries the keys file nor one set aside', () => inTemp(async (dir) => {
  const a = await battuta(dir, 'A', masterKey());
  await a.keys().set('backup.password', 'la de A');
  await writeFile(join(a.data, CORRUPT), 'not json');
  const { manifest } = await confirm(a, await copyOf(dir, a));
  assert.deepEqual(manifest.files.map((f) => f.name), ['data/library/nota.md']);
  assert.deepEqual(manifest.excluded.filter((x) => x.path.startsWith('secrets.')).map((x) => [x.path, x.reason]).sort(), [[CORRUPT, 'secret'], [SECRETS_FILE, 'secret']]);
}));

test('a copy of another Battuta, with another master key: the keys saved here still open', () => inTemp(async (dir) => {
  const a = await battuta(dir, 'A', masterKey());
  const b = await battuta(dir, 'B', masterKey());
  await a.keys().set('backup.password', 'la de A');
  await b.keys().set('backup.password', 'la de B');
  await restoreInto(b, await copyOf(dir, a));
  assert.equal(await b.keys().get('backup.password'), 'la de B');
  assert.deepEqual(await b.keys().state(), { old: 0, unreadable: 0, total: 1 });
}));

test('an old copy that carries the keys file restores everything else, and the keys here are the same', () => inTemp(async (dir) => {
  const b = await battuta(dir, 'B', masterKey());
  await b.keys().set('backup.password', 'la de B');
  const before = await bytes(b.keysFile);
  const staged = await confirm(b, OLD_COPY);
  assert.ok([SECRETS_FILE, CORRUPT].every((n) => staged.manifest.files.some((f) => f.name === `data/${n}`)), 'the fixture carries both');
  assert.deepEqual((await readdir(join(staged.dir, 'data'))).sort(), ['library', 'projects.json', 'sessions.json'], 'neither is written, not even aside');
  const r = await start(b);
  assert.ok(r);
  assert.equal(await note(b), 'de A');
  assert.match(await readFile(join(b.data, 'projects.json'), 'utf8'), /\/de\/A/);
  assert.deepEqual(await bytes(b.keysFile), before);
  assert.equal(await b.keys().get('backup.password'), 'la de B');
  assert.equal(await bytes(join(b.data, r.aside, SECRETS_FILE)), null, 'nor moved to the trash');
  assert.equal(await bytes(join(b.data, CORRUPT)), null);
}));

test('a Battuta with no key saved gets no file of another it cannot open', () => inTemp(async (dir) => {
  const b = await battuta(dir, 'B', masterKey());
  await restoreInto(b, OLD_COPY);
  assert.deepEqual((await readdir(b.data)).filter((n) => n.startsWith('secrets.')), []);
}));

test('on the same Battuta, a key changed or added after the copy stays', () => inTemp(async (dir) => {
  const a = await battuta(dir, 'A', masterKey());
  await a.keys().set('provider.x', 'vieja');
  const file = await copyOf(dir, a);
  await a.keys().set('provider.x', 'nueva');
  await a.keys().set('provider.y', 'añadida');
  await restoreInto(a, file);
  assert.deepEqual([await a.keys().get('provider.x'), await a.keys().get('provider.y')], ['nueva', 'añadida']);
}));

test('a new Battuta, even with the same master key, has no key: read as missing, never an error', () => inTemp(async (dir) => {
  const key = masterKey();
  const a = await battuta(dir, 'A', key);
  const fresh = await battuta(dir, 'fresh', key);
  await a.keys().set('provider.x', 'la clave');
  await restoreInto(fresh, await copyOf(dir, a));
  assert.equal(await fresh.keys().get('provider.x'), null);
  assert.deepEqual(await fresh.keys().state(), { old: 0, unreadable: 0, total: 0 });
  assert.equal(await fresh.keys().set('provider.x', 'otra vez'), true);
  assert.equal(await fresh.keys().get('provider.x'), 'otra vez');
}));

test('several people: a restore of one touches nobody\'s keys', () => inTemp(async (dir) => {
  const key = masterKey();
  const ana = await battuta(dir, 'ana', key, 'p1');
  const luis = await battuta(dir, 'luis', key, 'p2');
  await ana.keys().set('provider.x', 'la de Ana');
  await luis.keys().set('provider.x', 'la de Luis');
  await restoreInto(ana, OLD_COPY);
  await writeFile(join(ana.data, 'library/nota.md'), 'de A');
  await restoreInto(luis, await copyOf(dir, ana));
  assert.deepEqual([await ana.keys().get('provider.x'), await luis.keys().get('provider.x')], ['la de Ana', 'la de Luis']);
}));

test('a restore the disk refuses is undone, and the keys are the same', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot make a folder refuse a move there' : process.getuid?.() === 0 ? 'root writes everywhere' : false }, () => inTemp(async (dir) => {
  const b = await battuta(dir, 'B', masterKey());
  await b.keys().set('backup.password', 'la de B');
  const before = await bytes(b.keysFile);
  await confirm(b, OLD_COPY);
  const from = join(b.data, STAGING_DIR, ID, 'data');
  await chmod(from, 0o500);
  try { assert.equal(await start(b), null); } finally { await chmod(from, 0o700).catch(() => {}); }
  assert.equal(await note(b), 'de B', 'undone');
  assert.deepEqual(await bytes(b.keysFile), before);
}));

// A version that still swapped the keys file, stopped in the middle, and this one finishes it.
for (const at of ['listed', 'moved', 'placed'] as const) {
  test(`a restore cut short by an earlier version, with the keys file ${at}: this Battuta's own comes back`, () => inTemp(async (dir) => {
    const b = await battuta(dir, 'B', masterKey());
    await b.keys().set('backup.password', 'la de B');
    await confirm(b, OLD_COPY);
    const aside = 'trash/restore-2026-11-17T12-00-00-000';
    const theirs = '{"v":1,"salt":"AAAAAAAAAAAAAAAAAAAAAA==","entries":{}}';
    await writeFile(join(b.data, STAGING_DIR, ID, 'data', SECRETS_FILE), theirs);
    if (at !== 'listed') {
      await mkdir(dirname(join(b.data, aside, SECRETS_FILE)), { recursive: true });
      await rename(b.keysFile, join(b.data, aside, SECRETS_FILE));
    }
    if (at === 'placed') await rename(join(b.data, STAGING_DIR, ID, 'data', SECRETS_FILE), b.keysFile);
    await writeFile(join(b.data, JOURNAL_FILE), JSON.stringify({
      version: 1, id: ID, aside, parts: [SECRETS_FILE, 'library', 'projects.json'],
      moved: at === 'listed' ? [] : [SECRETS_FILE], placed: at === 'placed' ? [SECRETS_FILE] : [], conversations: false, at: 1,
    }));
    assert.ok(await start(b));
    assert.equal(await note(b), 'de A');
    assert.equal(await b.keys().get('backup.password'), 'la de B');
  }));
}

test('a Mac keeps its keys in the keychain: a restore neither asks it nor changes it', () => inTemp(async (dir) => {
  const b = await battuta(dir, 'B', masterKey());
  // A stand-in for the keychain; the real one is never called.
  let calls = 0;
  const run: Runner = async () => { calls++; return { code: 0, stdout: 'la-del-llavero\n' }; };
  const keychain = () => createSecrets({ home: b.data, platform: 'darwin', env: {}, run });
  assert.equal(await keychain().get('backup.password'), 'la-del-llavero');
  const asked = calls;
  await restoreInto(b, OLD_COPY);
  assert.equal(calls, asked);
  assert.equal(await keychain().get('backup.password'), 'la-del-llavero');
  assert.deepEqual((await readdir(b.data)).filter((n) => n.startsWith('secrets.')), []);
}));
