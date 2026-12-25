import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { copiesToKeep, copyName, decideTop } from '../src/shared/backup-rules.ts';
import { Backups, defaultBackupConfig, MAX_WAIT_MS, PASSWORD_SECRET, type BackupConfig, type BackupDeps } from '../src/core/backups.ts';
import { DecryptStream, deriveKey, HEADER_BYTES, parseHeader } from '../src/system/backup-crypto.ts';
import { deleteCopy, findCloudFolders, listCopies, oneDriveLabel, openCopyFile, removeParts, testFolder } from '../src/system/backup-folders.ts';
import { TarReader } from '../src/system/backup-tar.ts';
import { writeBackup, type Manifest } from '../src/system/backup-write.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { GuardedDataStore, type StoreContext, type StoreSpaceSpec } from '../src/core/data-store.ts';
import { tempDir } from './helpers.ts';

/** The reader door, as wiring gives it: where a session's conversation is. */
const door = (claude: string) => (id: string) => localConversationReader(claude).locatePlain(id);

/**
 * The daily backup of a person's data. What goes and what never goes, the copy whole and
 * checkable, the folder chosen, the time and how many are kept, and the copies kept by day and week.
 */
const FAST = { log2N: 14, r: 8, p: 1, log2Chunk: 16 };
const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';

async function person() {
  const t = await tempDir();
  const data = join(t.dir, 'data');
  const claude = join(t.dir, 'claude');
  const out = join(t.dir, 'copias');
  await mkdir(out, { recursive: true });
  const w = async (rel: string, body: string | Buffer, base = data) => { await mkdir(join(base, rel, '..'), { recursive: true }); await writeFile(join(base, rel), body); };
  await w('sessions.json', JSON.stringify({ version: 1, sessions: [] }));
  await w('projects.json', JSON.stringify({ version: 1, projects: [] }));
  await w('settings.json', JSON.stringify({ version: 1 }));
  for (const never of ['secrets.enc.json', 'secrets.enc.corrupt-2026-01-01T00-00-00-000Z.json', 'secrets.key', '.secrets.key.old', 'secrets.enc.json.lock', 'secrets.dpapi', 'token', 'passkeys.json', 'calendar-token.json', 'battuta.lock', 'index.sqlite', 'docs.sqlite-wal', 'app.log', 'update-result.json']) await w(never, 'NEVER');
  await w('history/ab/cd', 'una versión');
  await w('library/nota.md', '# nota');
  await w('deliverables/proj-1/informe.pdf', '%PDF');
  await w('deliverables/.records/proj-1/x.json', '{}');
  await w('routines/r1/run.log.json', '{}');
  await w('chats/c1.jsonl', '{}\n');
  await w(`attachments/${S1}/foto.png`, 'PNG');
  await w('attachments/new/borrador.png', 'PNG');
  await w(`attachments/${OTHER}/ajena.png`, 'PNG');
  await w('trash/borrado.txt', 'NEVER');
  await w('run/x.pid', 'NEVER');
  await w('sdk/claude', 'NEVER');
  await w('assistants/opencode/config/opencode/opencode.json', 'NEVER');
  await w('assistants/opencode/data/opencode/log/opencode.log', 'NEVER');
  await w('assistants/opencode/data/opencode/storage/x.json', '{"a":1}');
  await mkdir(join(data, 'assistants/opencode/data/opencode'), { recursive: true });
  const db = new DatabaseSync(join(data, 'assistants/opencode/data/opencode/opencode.db'));
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE m (t TEXT); INSERT INTO m VALUES ('hola desde opencode');");
  // Left open on purpose, as OpenCode's own process keeps it: the snapshot must still be coherent.
  await w('tmp/scratch', 'NEVER');
  await symlink(join(t.dir, 'claude'), join(data, 'enlace'));
  // Claude Code: one conversation of this person with a subagent, one of somebody else, and its own files.
  await w(`projects/-p/${S1}.jsonl`, '{"m":"hola"}\n', claude);
  await w(`projects/-p/${S1}/subagents/agent-1.jsonl`, '{"sub":1}\n', claude);
  await w(`projects/-p/${OTHER}.jsonl`, 'NEVER', claude);
  await w('settings.json', 'NEVER', claude);
  await w('.credentials.json', 'NEVER', claude);
  return { ...t, data, claude, out, db };
}

async function openCopy(file: string, password: string): Promise<Map<string, Buffer>> {
  const raw = await readFile(file);
  const h = parseHeader(raw);
  const key = await deriveKey(password, h);
  const files = new Map<string, Buffer>();
  let name = '';
  let parts: Buffer[] = [];
  const reader = new TarReader({ entry: (e) => { name = e.type === 'file' ? e.name : ''; parts = []; }, data: (c) => { parts.push(c); }, done: () => { if (name) files.set(name, Buffer.concat(parts)); } });
  await pipeline(createReadStream(file, { start: HEADER_BYTES }), new DecryptStream(key, h), createGunzip(), reader);
  return files;
}

test('a copy holds the person\'s data and their conversations, never a key, a credential or another person\'s', async () => {
  const p = await person();
  try {
    const r = await writeBackup({ dataHome: p.data, claudeHome: p.claude, locateTranscript: door(p.claude), withSettings: false, sessions: [{ id: S1, assistant: 'claude-code', projectPath: '/p' }, { id: S2, assistant: 'opencode', projectPath: '/p' }], password: 'una frase larga', folder: p.out, name: copyName(new Date(2026, 10, 17, 3, 0)), version: '9.9.9', params: FAST });
    assert.equal(r.file, join(p.out, 'battuta-20261117-0300.battuta-copia'));
    assert.deepEqual(await readdir(p.out), ['battuta-20261117-0300.battuta-copia'], 'no .part left');
    const files = await openCopy(r.file, 'una frase larga');
    const names = [...files.keys()];
    for (const must of ['battuta-copia.json', 'manifest.json', 'data/sessions.json', 'data/projects.json', 'data/history/ab/cd', 'data/library/nota.md', 'data/deliverables/proj-1/informe.pdf', 'data/deliverables/.records/proj-1/x.json', 'data/routines/r1/run.log.json', 'data/chats/c1.jsonl', `data/attachments/${S1}/foto.png`, 'data/assistants/opencode/data/opencode/storage/x.json', 'data/assistants/opencode/data/opencode/opencode.db', `claude/projects/-p/${S1}.jsonl`, `claude/projects/-p/${S1}/subagents/agent-1.jsonl`]) {
      assert.ok(names.includes(must), `${must} goes`);
    }
    for (const [n, body] of files) assert.notEqual(body.toString(), 'NEVER', `${n} never goes`);
    assert.ok(!names.includes('data/settings.json'), 'the server\'s settings, not on a server');
    assert.ok(!names.some((n) => n.includes('attachments/new') || n.includes(OTHER)), 'only the attachments and conversations of the person\'s sessions');
    // The OpenCode base as a coherent snapshot, readable, though it was open.
    const snap = join(p.dir, 'snap.db');
    await writeFile(snap, files.get('data/assistants/opencode/data/opencode/opencode.db')!);
    const db = new DatabaseSync(snap, { readOnly: true });
    assert.deepEqual(db.prepare('SELECT t FROM m').all().map((x) => (x as { t: string }).t), ['hola desde opencode']);
    db.close();
    // The manifest: every file with its size and hash, the conversations with their project, what stayed out and why.
    const m = JSON.parse(files.get('manifest.json')!.toString()) as Manifest;
    assert.equal(m.battutaVersion, '9.9.9');
    for (const f of m.files) {
      assert.equal(f.size, files.get(f.name)!.length, f.name);
      assert.equal(f.sha256, createHash('sha256').update(files.get(f.name)!).digest('hex'), f.name);
    }
    assert.equal(m.files.find((f) => f.name === 'data/sessions.json')!.version, 1);
    assert.deepEqual(m.claude, [{ sessionId: S1, projectPath: '/p', name: `claude/projects/-p/${S1}.jsonl` }]);
    const why = Object.fromEntries(m.excluded.map((x) => [x.path, x.reason]));
    assert.equal(why['secrets.key'], 'secret');
    assert.equal(why['secrets.enc.json'], 'secret');
    assert.equal(why.token, 'secret');
    assert.equal(why['passkeys.json'], 'secret');
    assert.equal(why['calendar-token.json'], 'secret');
    assert.equal(why.trash, 'trash');
    assert.equal(why.enlace, 'link');
    assert.equal(why['index.sqlite'], 'rebuilt');
    assert.equal(why['settings.json'], 'server');
    assert.equal(why['attachments/new'], 'not-a-session');
    assert.deepEqual(m.notIncluded, []);
    assert.ok(r.parts.history > 0 && r.parts.conversations > 0 && r.parts.deliverables > 0 && r.parts.data > 0);
    assert.ok(!JSON.stringify(m).includes('NEVER'), 'the manifest holds names and sizes, never content');
  } finally { p.db.close(); await p.cleanup(); }
});

test('on a desktop the server\'s settings are the person\'s and go too', async () => {
  const p = await person();
  try {
    const r = await writeBackup({ dataHome: p.data, claudeHome: p.claude, locateTranscript: door(p.claude), withSettings: true, sessions: [], password: 'una frase larga', folder: p.out, name: copyName(new Date()), version: '1', params: FAST });
    assert.ok((await openCopy(r.file, 'una frase larga')).has('data/settings.json'));
  } finally { p.db.close(); await p.cleanup(); }
});

test('OpenCode\'s folders that cannot be read are said, never skipped in silence', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot refuse a folder there' : process.getuid?.() === 0 ? 'root reads everything' : false }, async () => {
  const p = await person();
  const { chmod } = await import('node:fs/promises');
  try {
    await chmod(join(p.data, 'assistants/opencode/data'), 0o000);
    const r = await writeBackup({ dataHome: p.data, claudeHome: p.claude, locateTranscript: door(p.claude), withSettings: false, sessions: [], password: 'una frase larga', folder: p.out, name: copyName(new Date()), version: '1', params: FAST });
    assert.deepEqual(r.notIncluded, ['opencode-conversations']);
    const m = JSON.parse((await openCopy(r.file, 'una frase larga')).get('manifest.json')!.toString()) as Manifest;
    assert.deepEqual(m.notIncluded, ['opencode-conversations']);
  } finally { await chmod(join(p.data, 'assistants/opencode/data'), 0o700); p.db.close(); await p.cleanup(); }
});

test('a copy that fails leaves no file that looks like a good one', async () => {
  const p = await person();
  try {
    await assert.rejects(writeBackup({ dataHome: p.data, claudeHome: p.claude, locateTranscript: door(p.claude), withSettings: false, sessions: [], password: 'una frase larga', folder: join(p.out, 'no-existe'), name: copyName(new Date()), version: '1', params: FAST }));
    await assert.rejects(writeBackup({ dataHome: join(p.dir, 'no-data'), claudeHome: p.claude, locateTranscript: door(p.claude), withSettings: false, sessions: [], password: 'x'.repeat(12), folder: p.out, name: copyName(new Date()), version: '1', params: FAST }));
    assert.deepEqual(await readdir(p.out), []);
  } finally { p.db.close(); await p.cleanup(); }
});

test('rules: the keys never go, whatever the folder; settings only on a desktop', () => {
  for (const n of ['secrets.key', '.secrets.key.1', 'secrets.enc.json.lock', 'secrets.dpapi', 'token', 'passkeys.json', 'calendar-token.json', 'secrets.enc.json', 'Secrets.Enc.JSON', 'secrets.enc.corrupt-2026-01-01T00-00-00-000Z.json', 'secrets.enc.json.lock.a1b2.tmp', 'secrets.enc.json.lock.a1b2.stale']) {
    assert.deepEqual(decideTop(n, false, true), { take: false, reason: 'secret' }, n);
  }
  assert.deepEqual(decideTop('.secrets.enc.json.a1b2.tmp', false, true), { take: false, reason: 'temporary' });
  assert.deepEqual(decideTop('settings.json', false, false), { take: false, reason: 'server' });
  assert.deepEqual(decideTop('settings.json', false, true), { take: true, part: 'data' });
  // The reader compares names the way the file system may not on every system: case and Unicode form do not save a secret.
  for (const n of ['SECRETS.KEY', 'Secrets.Key', 'TOKEN', 'Passkeys.JSON', 'Calendar-Token.json']) {
    assert.deepEqual(decideTop(n, false, true), { take: false, reason: 'secret' }, n);
  }
  assert.deepEqual(decideTop('BACKUPS', true, true), { take: false, reason: 'own-copies' });
  assert.deepEqual(decideTop('Settings.JSON', false, true), { take: true, part: 'data' });
  assert.deepEqual(decideTop('store.sqlite', false, true), { take: true, part: 'data', store: true });
  assert.deepEqual(decideTop('store.sqlite', false, false), { take: true, part: 'data', store: true });
  for (const n of ['store.sqlite-wal', 'store.sqlite-shm', 'store.sqlite-journal']) assert.deepEqual(decideTop(n, false, true), { take: false, reason: 'rebuilt' }, n);
  assert.deepEqual(decideTop('Cafe\u0301.json', false, true), { take: true, part: 'data' }, 'a decomposed name is still data');
  assert.deepEqual(decideTop('TRASH', true, true), { take: false, reason: 'trash' });
  assert.deepEqual(decideTop('trash', true, true), { take: false, reason: 'trash' });
  assert.deepEqual(decideTop('backups', true, true), { take: false, reason: 'own-copies' });
  assert.deepEqual(decideTop('algo-nuevo', true, true), { take: false, reason: 'unknown' });
});

test('kept: the last of each of the 7 newest days and the first of each of the 4 newest weeks, never twice', () => {
  const names: string[] = [];
  // Two copies a day for 40 days, from Monday 2026-09-07.
  for (let d = 0; d < 40; d++) for (const h of [3, 15]) names.push(copyName(new Date(2026, 8, 7 + d, h, 0)));
  const keep = copiesToKeep(names, 7, 4);
  const days = [...keep].filter((n) => n.endsWith('-1500.battuta-copia'));
  assert.equal(days.length, 7, 'the last copy of each of the 7 newest days');
  const weekly = [...keep].filter((n) => n.endsWith('-0300.battuta-copia'));
  assert.equal(weekly.length, 4, 'the first copy of each of the 4 newest weeks');
  for (const n of weekly) assert.equal(new Date(Number(n.slice(8, 12)), Number(n.slice(12, 14)) - 1, Number(n.slice(14, 16))).getDay(), 1, `${n} is a Monday`);
  assert.equal(keep.size, 11);
  assert.deepEqual([...copiesToKeep(names, 1, 0)], [names[names.length - 1]], 'one day, no weeks: the newest only');
  assert.ok(copiesToKeep(['otro.txt', ...names.slice(0, 2)], 7, 4).has(names[1]!), 'names that are not ours are never counted');
});

test('folders: only our copies are listed or deleted, and a cut copy\'s .part goes', async () => {
  const t = await tempDir();
  try {
    const p = await person();
    const r = await writeBackup({ dataHome: p.data, claudeHome: p.claude, locateTranscript: door(p.claude), withSettings: false, sessions: [], password: 'una frase larga', folder: t.dir, name: copyName(new Date(2026, 0, 1, 3, 0)), version: '1', params: FAST });
    p.db.close(); await p.cleanup();
    await writeFile(join(t.dir, 'battuta-20260102-0300.battuta-copia'), 'not ours, same name');
    await writeFile(join(t.dir, 'notas.txt'), 'the person\'s');
    await writeFile(join(t.dir, '.battuta-20260103-0300.battuta-copia.part'), 'half');
    await writeFile(join(t.dir, '.otro.part'), 'not ours');
    assert.deepEqual((await listCopies(t.dir)).map((c) => c.name), ['battuta-20260101-0300.battuta-copia']);
    assert.equal(await deleteCopy(t.dir, 'battuta-20260102-0300.battuta-copia'), false, 'a file with our name but not our header stays');
    assert.equal(await removeParts(t.dir), 1);
    assert.deepEqual((await readdir(t.dir)).sort(), ['.otro.part', 'battuta-20260101-0300.battuta-copia', 'battuta-20260102-0300.battuta-copia', 'notas.txt']);
    assert.equal(await deleteCopy(t.dir, 'battuta-20260101-0300.battuta-copia'), true);
    assert.ok(r.size > 0);
    assert.deepEqual(await testFolder(t.dir), { ok: true });
    assert.deepEqual((await readdir(t.dir)).sort(), ['.otro.part', 'battuta-20260102-0300.battuta-copia', 'notas.txt'], 'the test leaves nothing');
    assert.deepEqual(await testFolder(join(t.dir, 'no')), { ok: false, reason: 'missing' });
  } finally { await t.cleanup(); }
});

test('the cloud folders found on each system', async () => {
  const t = await tempDir();
  try {
    const mk = (...p: string[]) => mkdir(join(t.dir, ...p), { recursive: true });
    await mk('Library/CloudStorage/Dropbox');
    await mk('Library/CloudStorage/GoogleDrive-ana@example.com/My Drive');
    await mk('Library/CloudStorage/GoogleDrive-ana@example.com/Shared drives');
    await mk('Library/Mobile Documents/com~apple~CloudDocs');
    const mac = await findCloudFolders({ home: t.dir, platform: 'darwin' });
    // The path as the page gives it (with `/`), whatever the separator of the system running the test.
    const seen = (p: string) => p.slice(t.dir.length).split('\\').join('/');
    assert.deepEqual(mac.map((f) => [f.kind, seen(f.path)]), [
      ['dropbox', '/Library/CloudStorage/Dropbox'], ['google-drive', '/Library/CloudStorage/GoogleDrive-ana@example.com/My Drive'], ['icloud', '/Library/Mobile Documents/com~apple~CloudDocs'],
    ]);
    await mk('Dropbox'); await mk('Insync/ana/Google Drive');
    const linux = await findCloudFolders({ home: t.dir, platform: 'linux' });
    assert.deepEqual(linux.map((f) => f.kind), ['dropbox', 'google-drive']);
    await mk('iCloudDrive');
    const win = await findCloudFolders({ home: t.dir, platform: 'win32', env: { USERPROFILE: t.dir } });
    assert.deepEqual(win.map((f) => f.kind), ['dropbox', 'icloud']);
    // Only looked at: a cloud folder syncs at once, and nothing is written there until it is chosen.
    for (const f of [...mac, ...linux, ...win]) assert.ok(!(await readdir(f.path)).some((n) => n.startsWith('.battuta')), `nothing written in ${f.path}`);
  } finally { await t.cleanup(); }
});

/** The service with everything given: a clock, a store, a folder that is fine unless told. */
function service(o: Partial<BackupDeps> & { start?: number } = {}) {
  let now = o.start ?? new Date(2026, 10, 17, 2, 0).getTime();
  let saved: BackupConfig = defaultBackupConfig();
  const secrets = new Map<string, string>();
  const copies: { name: string; size: number; at: number }[] = [];
  const writes: { folder: string; name: string; password: string }[] = [];
  let busy = false;
  const published: unknown[] = [];
  const b = new Backups({
    dataFolder: '/data', defaultFolder: '/data/backups', onServer: false, storeBackups: 'core',
    load: async () => saved, save: async (c) => { saved = structuredClone(c); },
    getSecret: async (n) => secrets.get(n) ?? null, setSecret: async (n, v) => { secrets.set(n, v); }, secretsReadOnly: false,
    checkFolder: async (f) => (f.startsWith('/') ? { ok: true, folder: f } : { ok: false, reason: 'relative' }),
    write: async (w) => { writes.push(w); copies.unshift({ name: w.name, size: 10, at: now }); return { size: 10, parts: { data: 1, history: 2, conversations: 3, deliverables: 4, library: 0, routines: 0, attachments: 0 }, files: 5, excluded: 2, notIncluded: [] }; },
    list: async () => [...copies], remove: async (_f, n) => { copies.splice(copies.findIndex((c) => c.name === n), 1); return true; }, removeParts: async () => 0,
    busy: () => busy, publish: (s) => published.push(s), now: () => now,
    ...o,
  });
  return { b, secrets, copies, writes, published, get saved() { return saved; }, set now(v: number) { now = v; }, get now() { return now; }, set busy(v: boolean) { busy = v; } };
}

test('without a folder or a password there is no copy and the daily one cannot be turned on', async () => {
  const s = service();
  await s.b.load();
  assert.deepEqual(await s.b.runNow(), { ok: false, reason: 'no-folder' });
  assert.deepEqual(await s.b.setSchedule({ daily: true }), { ok: false, reason: 'no-folder' });
  assert.deepEqual(await s.b.setFolder('relativa'), { ok: false, reason: 'relative' });
  assert.deepEqual(await s.b.setFolder('/nube/Dropbox'), { ok: true });
  assert.deepEqual(await s.b.setSchedule({ daily: true }), { ok: false, reason: 'no-password' });
  assert.equal(s.b.status().daily, false);
  assert.equal(s.b.status().storeBackups, 'core');
  assert.equal(service({ storeBackups: 'admin' }).b.status().storeBackups, 'admin', 'a Postgres store says who copies it');
});

test('the password goes to the secrets store, any character, and never to the state or the file', async () => {
  const s = service();
  await s.b.load();
  await s.b.setFolder('/nube');
  assert.deepEqual(await s.b.setPassword('contraseña con espacios "y" comillas'), { ok: true });
  const kept = s.secrets.get(PASSWORD_SECRET)!;
  assert.match(kept, /^b64:[A-Za-z0-9_-]+$/, 'fits the store\'s rules for a value');
  assert.ok(!JSON.stringify(s.b.status()).includes('contraseña') && !JSON.stringify(s.saved).includes('contraseña'));
  await s.b.runNow(); await s.b.settled();
  assert.equal(s.writes[0]!.password, 'contraseña con espacios "y" comillas');
  assert.equal(s.b.status().passwordSaved, true);
});

test('with BATTUTA_SECRETS=env the password cannot be saved: only its variable gives it', async () => {
  const s = service({ secretsReadOnly: true });
  await s.b.load();
  assert.deepEqual(await s.b.setPassword('una frase larga'), { ok: false, reason: 'read-only' });
  s.secrets.set(PASSWORD_SECRET, 'from-the-variable-0123');
  await s.b.setFolder('/nube');
  await s.b.runNow(); await s.b.settled();
  assert.equal(s.writes[0]!.password, 'from-the-variable-0123');
});

test('the daily copy: at its time, waiting while a session works, made anyway after the longest wait', async () => {
  const s = service();
  await s.b.load();
  await s.b.setFolder('/nube');
  await s.b.setPassword('una frase larga');
  // The first daily copy is due at once (none was ever made), then at 3:00 each day.
  await s.b.setSchedule({ daily: true, hour: 3, minute: 0 });
  await s.b.tick();
  assert.equal(s.writes.length, 1, 'never made before: made now');
  s.now = new Date(2026, 10, 17, 2, 59).getTime();
  await s.b.tick();
  assert.equal(s.writes.length, 1, 'already made today before 3:00, and 3:00 is not here yet');
  s.now = new Date(2026, 10, 18, 3, 0).getTime();
  s.busy = true;
  await s.b.tick();
  assert.equal(s.writes.length, 1, 'a session working: it waits');
  assert.equal(s.b.status().waiting, true);
  s.now += 60 * 60_000;
  await s.b.tick();
  assert.equal(s.writes.length, 1);
  s.now += MAX_WAIT_MS;
  await s.b.tick();
  assert.equal(s.writes.length, 2, 'after the longest wait it is made anyway');
  assert.equal(s.saved.last!.madeBusy, true);
  s.busy = false;
  s.now += 60_000;
  await s.b.tick();
  assert.equal(s.writes.length, 2, 'once a day');
});

test('a computer off at the time: the copy is made when it comes back, once', async () => {
  const s = service({ start: new Date(2026, 10, 17, 3, 0).getTime() });
  await s.b.load();
  await s.b.setFolder('/nube'); await s.b.setPassword('una frase larga'); await s.b.setSchedule({ daily: true });
  await s.b.tick();
  assert.equal(s.writes.length, 1);
  s.now = new Date(2026, 10, 20, 9, 30).getTime();
  await s.b.tick(); await s.b.tick();
  assert.equal(s.writes.length, 2);
});

test('a failed copy is said with a code, tried again an hour later, and the old copies are pruned after a good one', async () => {
  let fail = true;
  const s = service();
  const realWrite = s.b['d'].write;
  s.b['d'].write = async (w) => { if (fail) throw Object.assign(new Error('disk full at /Users/ana/secret-name'), { code: 'ENOSPC' }); return realWrite(w); };
  await s.b.load();
  await s.b.setFolder('/nube'); await s.b.setPassword('una frase larga'); await s.b.setSchedule({ daily: true, keepDaily: 2, keepWeekly: 0 });
  await s.b.tick();
  assert.deepEqual({ ok: s.saved.last!.ok, error: s.saved.last!.error }, { ok: false, error: 'ENOSPC' });
  assert.ok(!JSON.stringify(s.saved).includes('/Users/ana'), 'no path of the person in the state');
  fail = false;
  s.now += 30 * 60_000;
  await s.b.tick();
  assert.equal(s.copies.length, 0, 'not every minute');
  s.now += 31 * 60_000;
  await s.b.tick();
  assert.equal(s.copies.length, 1);
  for (let d = 1; d <= 4; d++) { s.now = new Date(2026, 10, 17 + d, 4, 0).getTime(); await s.b.tick(); }
  assert.equal(s.copies.length, 2, 'two days kept');
});

test('on a server the folder is fixed: no folder to choose', async () => {
  const s = service({ onServer: true });
  await s.b.load();
  assert.equal(s.b.status().folder, '/data/backups');
  assert.deepEqual(await s.b.setFolder('/x'), { ok: false, reason: 'server' });
});

test('«Descargar copia» opens only one of our copies: never a link, another file or a name outside the folder', async () => {
  const t = await tempDir();
  const p = await person();
  try {
    const r = await writeBackup({ dataHome: p.data, claudeHome: p.claude, locateTranscript: door(p.claude), withSettings: false, sessions: [], password: 'una frase larga', folder: t.dir, name: 'battuta-20260101-0300.battuta-copia', version: '1', params: FAST });
    const f = await openCopyFile(t.dir, 'battuta-20260101-0300.battuta-copia');
    assert.equal(f?.size, r.size);
    f!.stream.destroy();
    await writeFile(join(p.dir, 'secreto'), 'BTTCOPIA but elsewhere');
    await symlink(join(p.dir, 'secreto'), join(t.dir, 'battuta-20260102-0300.battuta-copia'));
    assert.equal(await openCopyFile(t.dir, 'battuta-20260102-0300.battuta-copia'), null, 'a link');
    await writeFile(join(t.dir, 'battuta-20260103-0300.battuta-copia'), 'not ours');
    assert.equal(await openCopyFile(t.dir, 'battuta-20260103-0300.battuta-copia'), null, 'not our header');
    assert.equal(await openCopyFile(t.dir, '../data/sessions.json'), null, 'not a copy\'s name');
  } finally { p.db.close(); await p.cleanup(); await t.cleanup(); }
});

test('a subagents folder that is a link brings nothing; only conversations come from there', async () => {
  const p = await person();
  try {
    const { rm, rename } = await import('node:fs/promises');
    const sub = join(p.claude, `projects/-p/${S1}/subagents`);
    const elsewhere = join(p.dir, 'elsewhere');
    await mkdir(elsewhere, { recursive: true });
    await writeFile(join(elsewhere, '.credentials.json'), 'NEVER');
    await writeFile(join(elsewhere, 'agent-x.jsonl'), 'NEVER');
    await rename(sub, join(p.dir, 'real-sub'));
    await symlink(elsewhere, sub);
    const r = await writeBackup({ dataHome: p.data, claudeHome: p.claude, locateTranscript: door(p.claude), withSettings: false, sessions: [{ id: S1, assistant: 'claude-code', projectPath: '/p' }], password: 'una frase larga', folder: p.out, name: copyName(new Date()), version: '1', params: FAST });
    const files = await openCopy(r.file, 'una frase larga');
    for (const [n, body] of files) assert.notEqual(body.toString(), 'NEVER', `${n} never goes`);
    assert.ok(![...files.keys()].some((n) => n.includes('subagents')), 'nothing through the link');
    // A real subagents folder: only its conversations.
    await rm(sub);
    await rename(join(p.dir, 'real-sub'), sub);
    await writeFile(join(sub, 'notes.txt'), 'NEVER');
    const r2 = await writeBackup({ dataHome: p.data, claudeHome: p.claude, locateTranscript: door(p.claude), withSettings: false, sessions: [{ id: S1, assistant: 'claude-code', projectPath: '/p' }], password: 'una frase larga', folder: p.out, name: copyName(new Date(), 1), version: '1', params: FAST });
    const names = [...(await openCopy(r2.file, 'una frase larga')).keys()].filter((n) => n.includes('subagents'));
    assert.deepEqual(names, [`claude/projects/-p/${S1}/subagents/agent-1.jsonl`]);
  } finally { p.db.close(); await p.cleanup(); }
});

test('OpenCode\'s logins never go', async () => {
  const p = await person();
  try {
    await writeFile(join(p.data, 'assistants/opencode/data/opencode/auth.json'), 'NEVER');
    await writeFile(join(p.data, 'assistants/opencode/data/opencode/mcp-auth.json'), 'NEVER');
    // Its background service's password: in config (never copied) and in state, where it keeps the service.
    for (const f of ['config/opencode/service.json', 'state/opencode/service.json', 'state/opencode/service-2.3.0.json']) {
      await mkdir(join(p.data, 'assistants/opencode', f, '..'), { recursive: true });
      await writeFile(join(p.data, 'assistants/opencode', f), 'NEVER');
    }
    const r = await writeBackup({ dataHome: p.data, claudeHome: p.claude, locateTranscript: door(p.claude), withSettings: false, sessions: [], password: 'una frase larga', folder: p.out, name: copyName(new Date()), version: '1', params: FAST });
    const files = await openCopy(r.file, 'una frase larga');
    for (const [n, body] of files) assert.notEqual(body.toString(), 'NEVER', `${n} never goes`);
  } finally { p.db.close(); await p.cleanup(); }
});

test('OpenCode unreadable in any way is said, and the copy of the rest is still made', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot refuse a folder or a file there' : process.getuid?.() === 0 ? 'root reads everything' : false }, async () => {
  const { chmod } = await import('node:fs/promises');
  for (const target of ['assistants/opencode', 'assistants/opencode/data/opencode/opencode.db', 'assistants/opencode/data/opencode/storage/x.json']) {
    const p = await person();
    try {
      await chmod(join(p.data, target), 0o000);
      const r = await writeBackup({ dataHome: p.data, claudeHome: p.claude, locateTranscript: door(p.claude), withSettings: false, sessions: [], password: 'una frase larga', folder: p.out, name: copyName(new Date()), version: '1', params: FAST });
      assert.deepEqual(r.notIncluded, ['opencode-conversations'], target);
      const files = await openCopy(r.file, 'una frase larga');
      assert.ok(files.has('data/sessions.json'), `${target}: the rest goes`);
    } finally { await chmod(join(p.data, target), 0o755).catch(() => {}); p.db.close(); await p.cleanup(); }
  }
});

test('two starts at once make one copy, and the folder does not change under a copy being written', async () => {
  let release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  const s = service();
  const realWrite = s.b['d'].write;
  s.b['d'].write = async (w) => { await gate; return realWrite(w); };
  await s.b.load();
  await s.b.setFolder('/nube'); await s.b.setPassword('una frase larga');
  const [a, b] = await Promise.all([s.b.runNow(), s.b.runNow()]);
  assert.deepEqual([a.ok, b.ok].sort(), [false, true]);
  assert.deepEqual(await s.b.setFolder('/otra'), { ok: false, reason: 'running' });
  release();
  await s.b.settled();
  assert.equal(s.writes.length, 1);
  assert.deepEqual(await s.b.setFolder('/otra'), { ok: true });
});

test('a wait that stopped counting starts again: the next day it does not copy at once while busy', async () => {
  const s = service();
  await s.b.load();
  await s.b.setFolder('/nube'); await s.b.setPassword('una frase larga'); await s.b.setSchedule({ daily: true });
  await s.b.tick();
  s.now = new Date(2026, 10, 18, 3, 0).getTime();
  s.busy = true;
  await s.b.tick();
  assert.equal(s.b.status().waiting, true);
  // A copy made by hand meanwhile: the daily one is no longer due, and the wait is over.
  await s.b.runNow(); await s.b.settled();
  await s.b.tick();
  assert.equal(s.b.status().waiting, false);
  s.now = new Date(2026, 10, 19, 3, 0).getTime();
  await s.b.tick();
  assert.equal(s.writes.length, 2, 'busy the next day: it waits again from zero');
});

test('a password from its variable is taken as it is, even if it starts like a stored one', async () => {
  const s = service({ secretsReadOnly: true, passwordFromVariable: () => true });
  await s.b.load();
  s.secrets.set(PASSWORD_SECRET, 'b64:not-base64-just-a-password');
  await s.b.setFolder('/nube');
  await s.b.runNow(); await s.b.settled();
  assert.equal(s.writes[0]!.password, 'b64:not-base64-just-a-password');
});

test('OneDrive on each system, personal and of an organisation, each by its name; only looked at', async () => {
  const t = await tempDir();
  try {
    const mk = (...p: string[]) => mkdir(join(t.dir, ...p), { recursive: true });
    // macOS: OneDrive for Mac in CloudStorage, and the older app's folder in the home.
    await mk('mac/Library/CloudStorage/OneDrive-Personal');
    await mk('mac/Library/CloudStorage/OneDrive-Contoso');
    await mk('mac/OneDrive - Fabrikam');
    const mac = await findCloudFolders({ home: join(t.dir, 'mac'), platform: 'darwin' });
    assert.deepEqual(mac.filter((f) => f.kind === 'onedrive').map((f) => f.label).sort(), ['OneDrive', 'OneDrive (Contoso)', 'OneDrive (Fabrikam)']);
    // Windows: the folders OneDrive names in its variables, and those in the profile.
    await mk('win/OneDrive');
    await mk('win/OneDrive - Contoso');
    await mk('elsewhere/OneDrive - Fabrikam');
    const win = await findCloudFolders({ home: join(t.dir, 'win'), platform: 'win32', env: { USERPROFILE: join(t.dir, 'win'), OneDriveConsumer: join(t.dir, 'win', 'OneDrive'), OneDriveCommercial: join(t.dir, 'elsewhere', 'OneDrive - Fabrikam'), OneDrive: join(t.dir, 'win', 'OneDrive') } });
    assert.deepEqual(win.filter((f) => f.kind === 'onedrive').map((f) => [f.label, f.path.slice(t.dir.length).split('\\').join('/')]).sort(), [
      ['OneDrive', '/win/OneDrive'], ['OneDrive (Contoso)', '/win/OneDrive - Contoso'], ['OneDrive (Fabrikam)', '/elsewhere/OneDrive - Fabrikam'],
    ].sort());
    // A variable naming a folder that is not there proposes nothing.
    const none = await findCloudFolders({ home: join(t.dir, 'nobody'), platform: 'win32', env: { USERPROFILE: join(t.dir, 'nobody'), OneDrive: join(t.dir, 'nobody', 'OneDrive') } });
    assert.deepEqual(none, []);
    // Linux: the usual client's folder, and Insync's.
    await mk('lin/OneDrive');
    await mk('lin/Insync/ana/OneDrive');
    const lin = await findCloudFolders({ home: join(t.dir, 'lin'), platform: 'linux' });
    assert.deepEqual(lin.filter((f) => f.kind === 'onedrive').map((f) => f.label), ['OneDrive', 'OneDrive (ana)']);
    // Only looked at: nothing written in any of them.
    for (const f of [...mac, ...win, ...lin]) assert.deepEqual(await readdir(f.path), [], `nothing written in ${f.path}`);
    assert.equal(oneDriveLabel('OneDrive'), 'OneDrive');
    assert.equal(oneDriveLabel('OneDrive - Contoso Ltd'), 'OneDrive (Contoso Ltd)');
  } finally { await t.cleanup(); }
});

test('the data store goes as its own coherent copy, without the spaces marked rebuild', async () => {
  const p = await person();
  const ANA: StoreContext = { person: { id: 'ana', name: 'Ana' }, actor: { kind: 'person', id: 'ana' } };
  const durable: StoreSpaceSpec = { name: 'test.rules', fields: { text: { type: 'text' } } };
  const rebuild: StoreSpaceSpec = { name: 'test.cache', rebuild: true, fields: { body: { type: 'text' } } };
  const store = new GuardedDataStore(new SqliteDataStore({ file: join(p.data, 'store.sqlite'), idleMs: 5_000 }));
  try {
    await store.open(durable);
    await store.open(rebuild);
    await store.insert(ANA, durable.name, [{ scope: { kind: 'home' }, data: { text: 'se queda' } }]);
    await store.insert(ANA, rebuild.name, [{ scope: { kind: 'home' }, data: { body: 'se vuelve a bajar' } }]);
    const r = await writeBackup({
      dataHome: p.data, claudeHome: p.claude, locateTranscript: door(p.claude), withSettings: false, sessions: [],
      snapshotStore: (to) => store.snapshot(to), password: 'una frase larga', folder: p.out, name: copyName(new Date()), version: '1', params: FAST,
    });
    assert.ok(!r.notIncluded.includes('store'));
    const files = await openCopy(r.file, 'una frase larga');
    const copy = files.get('data/store.sqlite');
    assert.ok(copy, 'the store is in the copy');
    const file = join(p.dir, 'restored.sqlite');
    await writeFile(file, copy!);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal((db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
      const spaces = db.prepare('SELECT name FROM _store_spaces ORDER BY name').all() as { name: string }[];
      assert.deepEqual(spaces.map((s) => s.name), ['test.rules']);
      assert.equal((db.prepare('SELECT count(*) AS n FROM "t_' + createHash('sha256').update(durable.name).digest('hex').slice(0, 20) + '"').get() as { n: number }).n, 1);
      assert.throws(() => db.prepare('SELECT 1 FROM "t_' + createHash('sha256').update(rebuild.name).digest('hex').slice(0, 20) + '"').get(), /no such table/);
    } finally { db.close(); }
  } finally {
    await store.close();
    p.db.close();
    await p.cleanup();
  }
});
