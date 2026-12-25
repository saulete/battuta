import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, symlink, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { copyName } from '../src/shared/backup-rules.ts';
import { Restore, type RestoreDeps, type RestoreView } from '../src/core/restore.ts';
import { deriveKey, EncryptStream, makeHeader } from '../src/system/backup-crypto.ts';
import { TarWriter } from '../src/system/backup-tar.ts';
import { writeBackup } from '../src/system/backup-write.ts';
import { claudeSlug, newerVersion, RestoreError, stageBackup } from '../src/system/backup-read.ts';
import { applyPendingRestore, JOURNAL_FILE, PENDING_FILE, purgeRestoreAsides, RESULT_FILE, STAGING_DIR } from '../src/system/restore-apply.ts';
import { summarizeStaged } from '../src/system/restore-summary.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { KEY_RULES } from '../src/core/key-destinations.ts';
import { tempDir } from './helpers.ts';

/**
 * Restoring a backup. The copy is checked whole before anything is used, refused whole when it
 * is wrong in any way, applied at start with a journal (never half), what was there kept in the
 * trash, and Claude Code's conversations written only where none is.
 */
const FAST = { log2N: 14, r: 8, p: 1, log2Chunk: 16 };
const PW = 'una frase larga';
const S1 = '11111111-1111-4111-8111-111111111111';
const BIG = async () => 1e12;

async function world() {
  const t = await tempDir();
  const data = join(t.dir, 'data');
  const claude = join(t.dir, 'claude');
  const project = join(t.dir, 'proyecto');
  const out = join(t.dir, 'copias');
  const w = async (base: string, rel: string, body: string) => { await mkdir(join(base, rel, '..'), { recursive: true }); await writeFile(join(base, rel), body); };
  for (const d of [out, project]) await mkdir(d, { recursive: true });
  await w(data, 'sessions.json', JSON.stringify({ version: 1, sessions: [{ id: S1, projectPath: project }] }));
  await w(data, 'projects.json', JSON.stringify({ version: 1, projects: [{ path: project }] }));
  await w(data, 'library/nota.md', 'de la copia');
  await w(data, 'history/ab/cd', 'versión');
  await w(data, 'token', 'TOKEN-OF-THIS-INSTALL');
  await w(data, 'assistants/opencode/data/opencode/storage/x.json', '{"from":"copy"}');
  const slug = claudeSlug(project);
  await w(claude, `projects/${slug}/${S1}.jsonl`, '{"m":"hola"}\n');
  await w(claude, `projects/${slug}/${S1}/subagents/agent-1.jsonl`, '{"sub":1}\n');
  const r = await writeBackup({
    dataHome: data, claudeHome: claude, locateTranscript: (id) => localConversationReader(claude).locatePlain(id), withSettings: true,
    sessions: [{ id: S1, assistant: 'claude-code', projectPath: project }], password: PW, folder: out, name: copyName(new Date(2026, 0, 1, 3, 0)), version: '1.0.0', params: FAST,
  });
  return { ...t, data, claude, project, out, file: r.file, w, slug };
}

const stage = (file: string, staging: string, o: Partial<Parameters<typeof stageBackup>[0]> = {}) => stageBackup({ file, password: PW, staging, version: '1.0.0', free: BIG, ...o });

test('a copy is checked whole into its staging: every file as the manifest says', async () => {
  const x = await world();
  try {
    const s = await stage(x.file, join(x.dir, 'st'));
    assert.equal(s.meta.battutaVersion, '1.0.0');
    assert.equal(await readFile(join(s.dir, 'data/library/nota.md'), 'utf8'), 'de la copia');
    assert.equal(await readFile(join(s.dir, `claude/projects/${x.slug}/${S1}.jsonl`), 'utf8'), '{"m":"hola"}\n');
    const sum = await summarizeStaged(s, { dataHome: x.data, claudeHome: x.claude, withSettings: true, keyRules: KEY_RULES });
    assert.equal(sum.brings.sessions, 1);
    assert.equal(sum.brings.libraryFiles, 1);
    assert.deepEqual(sum.conversations, { total: 1, toWrite: 0, existing: 1, noProject: 0 });
  } finally { await x.cleanup(); }
});

test('a wrong password, a damaged copy, a newer version, no room or not a copy: refused, nothing left', async () => {
  const x = await world();
  try {
    const code = (c: string) => (e: unknown) => e instanceof RestoreError && e.code === c;
    await assert.rejects(stage(x.file, join(x.dir, 'a'), { password: 'otra frase larga' }), code('wrong-password'));
    await assert.rejects(stage(x.file, join(x.dir, 'b'), { version: '0.9.0' }), code('newer'));
    await assert.rejects(stage(x.file, join(x.dir, 'c'), { free: async () => 1000 }), code('no-room'));
    const raw = await readFile(x.file);
    raw[raw.length - 100]! ^= 1;
    await writeFile(join(x.dir, 'damaged.battuta-copia'), raw);
    // A copy of one chunk cannot tell a damaged chunk from a wrong password; either way, refused.
    await assert.rejects(stage(join(x.dir, 'damaged.battuta-copia'), join(x.dir, 'd')), (e: unknown) => e instanceof RestoreError && ['damaged', 'wrong-password'].includes(e.code));
    await writeFile(join(x.dir, 'zip.battuta-copia'), 'PK\x03\x04 not ours');
    await assert.rejects(stage(join(x.dir, 'zip.battuta-copia'), join(x.dir, 'e')), code('not-a-copy'));
    for (const d of ['a', 'b', 'c', 'd', 'e']) assert.equal(await readdir(join(x.dir, d)).then(() => 'there', () => 'gone'), 'gone', d);
    assert.ok(newerVersion('1.10.0', '1.9.3') && !newerVersion('1.0.0', '1.0.0') && !newerVersion('0.3.0-beta', '0.3.0'));
  } finally { await x.cleanup(); }
});

/** A copy made by hand, sealed with the real encryption: what a forged copy could hold. */
async function forged(dir: string, fill: (w: TarWriter) => Promise<void>, manifest?: (files: { name: string; size: number; sha256: string }[]) => unknown): Promise<string> {
  const h = makeHeader(FAST);
  const key = await deriveKey(PW, h);
  const file = join(dir, `forged-${Math.random().toString(36).slice(2)}.battuta-copia`);
  const parts: Buffer[] = [];
  const tarOut = new PassThrough();
  const sink = new Writable({ write(c, _e, done) { parts.push(c as Buffer); done(); } });
  const flowing = pipeline(tarOut, createGzip(), new EncryptStream(key, h), sink);
  const files: { name: string; size: number; sha256: string }[] = [];
  const w = new TarWriter(tarOut);
  await w.buffer('battuta-copia.json', Buffer.from(JSON.stringify({ format: 1, battutaVersion: '1.0.0', createdAt: 1 })));
  const recorder = { buffer: async (name: string, data: Buffer) => { files.push({ name, size: data.length, sha256: createHash('sha256').update(data).digest('hex') }); await w.buffer(name, data); } } as unknown as TarWriter;
  await fill(recorder);
  await w.buffer('manifest.json', Buffer.from(JSON.stringify(manifest ? manifest(files) : { format: 1, battutaVersion: '1.0.0', createdAt: 1, files, claude: [], excluded: [], notIncluded: [] })));
  await w.end();
  tarOut.end();
  await flowing;
  await writeFile(file, Buffer.concat(parts));
  return file;
}

test('a forged copy is refused whole: a key, a program, a name twice, a name outside its place, a file not in the manifest', async () => {
  const x = await world();
  try {
    const unsafe = (e: unknown) => e instanceof RestoreError && e.code === 'unsafe';
    const damaged = (e: unknown) => e instanceof RestoreError && e.code === 'damaged';
    const cases: [string, (w: TarWriter) => Promise<void>, (e: unknown) => boolean, ((f: { name: string; size: number; sha256: string }[]) => unknown)?][] = [
      ['the token', async (w) => { await w.buffer('data/token', Buffer.from('x')); }, unsafe],
      ['the master key', async (w) => { await w.buffer('data/secrets.key', Buffer.from('x')); }, unsafe],
      ['a program', async (w) => { await w.buffer('data/sdk/claude', Buffer.from('x')); }, unsafe],
      ['OpenCode\'s configuration', async (w) => { await w.buffer('data/assistants/opencode/config/opencode/opencode.json', Buffer.from('x')); }, unsafe],
      ['OpenCode\'s login', async (w) => { await w.buffer('data/assistants/opencode/data/opencode/auth.json', Buffer.from('x')); }, unsafe],
      ['outside data and claude', async (w) => { await w.buffer('etc/passwd', Buffer.from('x')); }, unsafe],
      ['Claude\'s settings', async (w) => { await w.buffer('claude/settings.json', Buffer.from('x')); }, unsafe],
      ['a name twice', async (w) => { await w.buffer('data/a.json', Buffer.from('1')); await w.buffer('data/a.json', Buffer.from('2')); }, unsafe],
      ['a file then a file under it', async (w) => { await w.buffer('data/library', Buffer.from('1')); await w.buffer('data/library/x', Buffer.from('2')); }, unsafe],
      ['a file not in the manifest', async (w) => { await w.buffer('data/a.json', Buffer.from('1')); }, damaged, () => ({ format: 1, battutaVersion: '1.0.0', createdAt: 1, files: [], claude: [], excluded: [], notIncluded: [] })],
      ['a size not the manifest\'s', async (w) => { await w.buffer('data/a.json', Buffer.from('1')); }, damaged, (f) => ({ format: 1, battutaVersion: '1.0.0', createdAt: 1, files: f.map((y) => ({ ...y, size: 2 })), claude: [], excluded: [], notIncluded: [] })],
    ];
    // The keys file an earlier version put in a copy is left out, but checked like any other.
    const keys = 'data/secrets.enc.json';
    cases.push(
      ['the keys file twice', async (w) => { await w.buffer(keys, Buffer.from('1')); await w.buffer(keys, Buffer.from('1')); }, unsafe],
      ['the keys file as a folder', async (w) => { await w.buffer(`${keys}/x`, Buffer.from('1')); }, unsafe],
      ['the keys file\'s lock', async (w) => { await w.buffer(`${keys}.lock`, Buffer.from('1')); }, unsafe],
      ['the keys file outside its place', async (w) => { await w.buffer('claude/secrets.enc.json', Buffer.from('1')); }, unsafe],
      ['a keys file not in the manifest', async (w) => { await w.buffer(keys, Buffer.from('1')); }, damaged, () => ({ format: 1, battutaVersion: '1.0.0', createdAt: 1, files: [], claude: [], excluded: [], notIncluded: [] })],
      ['a keys file not as the manifest says', async (w) => { await w.buffer(keys, Buffer.from('1')); }, damaged, (f) => ({ format: 1, battutaVersion: '1.0.0', createdAt: 1, files: f.map((y) => ({ ...y, sha256: '0'.repeat(64) })), claude: [], excluded: [], notIncluded: [] })],
    );
    for (const [what, fill, check, manifest] of cases) {
      const file = await forged(x.dir, fill, manifest);
      await assert.rejects(stage(file, join(x.dir, `st-${Math.random().toString(36).slice(2)}`)), check, what);
    }
    // By letter case, where the disk ignores it.
    const file = await forged(x.dir, async (w) => { await w.buffer('data/A.json', Buffer.from('1')); await w.buffer('data/a.json', Buffer.from('2')); });
    await assert.rejects(stage(file, join(x.dir, 'case'), { platform: 'darwin' }), unsafe);
    await assert.rejects(stage(await forged(x.dir, async (w) => { await w.buffer('data/library/CON', Buffer.from('1')); }), join(x.dir, 'win'), { platform: 'win32' }), unsafe);
  } finally { await x.cleanup(); }
});

test('applied at start: what was there goes to the trash, the copy takes its place, keys and programs stay', async () => {
  const x = await world();
  try {
    const s = await stage(x.file, join(x.data, STAGING_DIR, 'abc123'));
    // After the copy: the person changed things.
    await x.w(x.data, 'library/nota.md', 'cambiada después');
    await x.w(x.data, 'library/nueva.md', 'nueva');
    await x.w(x.data, 'token', 'TOKEN-NOW');
    await x.w(x.data, 'assistants/opencode/config/opencode/keep.json', 'program config');
    await x.w(x.data, 'assistants/opencode/data/opencode/storage/x.json', '{"from":"now"}');
    void s;
    await writeFile(join(x.data, PENDING_FILE), JSON.stringify({ version: 1, id: 'abc123', at: Date.now() }));
    const r = await applyPendingRestore({ dataHome: x.data, claudeHome: x.claude, withSettings: true, keyRules: KEY_RULES, now: () => Date.UTC(2026, 10, 17, 12) });
    assert.ok(r);
    assert.equal(await readFile(join(x.data, 'library/nota.md'), 'utf8'), 'de la copia');
    assert.equal(await readdir(join(x.data, 'library')).then((n) => n.includes('nueva.md')), false);
    assert.equal(await readFile(join(x.data, r.aside, 'library/nueva.md'), 'utf8'), 'nueva', 'what was there is in the trash');
    assert.equal(await readFile(join(x.data, 'token'), 'utf8'), 'TOKEN-NOW', 'the token is never replaced');
    assert.equal(await readFile(join(x.data, 'assistants/opencode/config/opencode/keep.json'), 'utf8'), 'program config');
    assert.equal(await readFile(join(x.data, 'assistants/opencode/data/opencode/storage/x.json'), 'utf8'), '{"from":"copy"}');
    for (const f of [PENDING_FILE, JOURNAL_FILE, STAGING_DIR]) assert.equal(await readdir(x.data).then((n) => n.includes(f)), false, f);
    assert.ok(await readFile(join(x.data, RESULT_FILE), 'utf8'));
    assert.equal(await applyPendingRestore({ dataHome: x.data, claudeHome: x.claude, withSettings: true, keyRules: KEY_RULES }), null, 'once');
  } finally { await x.cleanup(); }
});

test('a start cut in the middle finishes the change on the next start, never half', async () => {
  const x = await world();
  try {
    await stage(x.file, join(x.data, STAGING_DIR, 'cut001'));
    await x.w(x.data, 'library/nota.md', 'cambiada después');
    await writeFile(join(x.data, PENDING_FILE), JSON.stringify({ version: 1, id: 'cut001', at: Date.now() }));
    // The journal as a start cut right after moving `library` aside left it: nothing in its place.
    const { rename } = await import('node:fs/promises');
    const aside = 'trash/restore-2026-11-17T12-00-00-000';
    await mkdir(join(x.data, aside), { recursive: true });
    await rename(join(x.data, 'library'), join(x.data, aside, 'library'));
    const parts = (await readdir(join(x.data, STAGING_DIR, 'cut001', 'data'))).filter((n) => n !== 'assistants').sort();
    await writeFile(join(x.data, JOURNAL_FILE), JSON.stringify({ version: 1, id: 'cut001', aside, parts: [...parts, 'assistants/opencode/data'], moved: [], placed: [], conversations: false, at: 1 }));
    const r = await applyPendingRestore({ dataHome: x.data, claudeHome: x.claude, withSettings: true, keyRules: KEY_RULES });
    assert.ok(r);
    assert.equal(await readFile(join(x.data, 'library/nota.md'), 'utf8'), 'de la copia');
    assert.equal(await readFile(join(x.data, aside, 'library/nota.md'), 'utf8'), 'cambiada después');
  } finally { await x.cleanup(); }
});

test('a disk that refuses in the middle: undone, the data folder as it was', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot make a folder refuse a move there' : process.getuid?.() === 0 ? 'root writes everywhere' : false }, async () => {
  const x = await world();
  const { chmod } = await import('node:fs/promises');
  try {
    await stage(x.file, join(x.data, STAGING_DIR, 'undo01'));
    await x.w(x.data, 'library/nota.md', 'cambiada después');
    await writeFile(join(x.data, PENDING_FILE), JSON.stringify({ version: 1, id: 'undo01', at: Date.now() }));
    // `sessions.json` cannot move: its folder's history part can, the library cannot be placed.
    await chmod(join(x.data, STAGING_DIR, 'undo01', 'data'), 0o500);
    const r = await applyPendingRestore({ dataHome: x.data, claudeHome: x.claude, withSettings: true, keyRules: KEY_RULES, log: () => {} });
    await chmod(join(x.data, STAGING_DIR, 'undo01', 'data'), 0o700).catch(() => {});
    assert.equal(r, null);
    assert.equal(await readFile(join(x.data, 'library/nota.md'), 'utf8'), 'cambiada después', 'back as it was');
    assert.equal(await readFile(join(x.data, 'history/ab/cd'), 'utf8'), 'versión', 'what went aside came back');
    assert.equal(await readFile(join(x.data, 'assistants/opencode/data/opencode/storage/x.json'), 'utf8'), '{"from":"copy"}', 'the part placed went back');
    assert.equal(await readdir(x.data).then((n) => n.includes(PENDING_FILE) || n.includes(JOURNAL_FILE)), false);
  } finally { await chmod(join(x.data, STAGING_DIR, 'undo01', 'data'), 0o700).catch(() => {}); await x.cleanup(); }
});

test('Claude Code conversations: written only where none is, only for a project at its path, never over one', async () => {
  const x = await world();
  try {
    await stage(x.file, join(x.data, STAGING_DIR, 'conv01'));
    await rm(join(x.claude, 'projects'), { recursive: true });
    await writeFile(join(x.data, PENDING_FILE), JSON.stringify({ version: 1, id: 'conv01', at: Date.now() }));
    const r = await applyPendingRestore({ dataHome: x.data, claudeHome: x.claude, withSettings: true, keyRules: KEY_RULES });
    assert.deepEqual(r!.conversations, { written: 1, existing: 0, noProject: 0, failed: 0 });
    assert.equal(await readFile(join(x.claude, `projects/${x.slug}/${S1}.jsonl`), 'utf8'), '{"m":"hola"}\n');
    assert.equal(await readFile(join(x.claude, `projects/${x.slug}/${S1}/subagents/agent-1.jsonl`), 'utf8'), '{"sub":1}\n');
    // Again over an existing one, and with the project gone.
    await stage(x.file, join(x.data, STAGING_DIR, 'conv02'));
    await writeFile(join(x.claude, `projects/${x.slug}/${S1}.jsonl`), 'NEWER');
    await writeFile(join(x.data, PENDING_FILE), JSON.stringify({ version: 1, id: 'conv02', at: Date.now() }));
    const r2 = await applyPendingRestore({ dataHome: x.data, claudeHome: x.claude, withSettings: true, keyRules: KEY_RULES });
    assert.deepEqual(r2!.conversations, { written: 0, existing: 1, noProject: 0, failed: 0 });
    assert.equal(await readFile(join(x.claude, `projects/${x.slug}/${S1}.jsonl`), 'utf8'), 'NEWER', 'never over one');
    await stage(x.file, join(x.data, STAGING_DIR, 'conv03'));
    await rm(x.project, { recursive: true });
    await writeFile(join(x.data, PENDING_FILE), JSON.stringify({ version: 1, id: 'conv03', at: Date.now() }));
    assert.deepEqual((await applyPendingRestore({ dataHome: x.data, claudeHome: x.claude, withSettings: true, keyRules: KEY_RULES }))!.conversations, { written: 0, existing: 0, noProject: 1, failed: 0 });
  } finally { await x.cleanup(); }
});

test('a pending note that names nothing usable changes nothing', async () => {
  const x = await world();
  try {
    await writeFile(join(x.data, PENDING_FILE), JSON.stringify({ version: 1, id: 'nothing', at: Date.now() }));
    await symlink(x.dir, join(x.data, STAGING_DIR));
    assert.equal(await applyPendingRestore({ dataHome: x.data, claudeHome: x.claude, withSettings: true, keyRules: KEY_RULES, log: () => {} }), null);
    assert.equal(await readFile(join(x.data, 'library/nota.md'), 'utf8'), 'de la copia');
  } finally { await x.cleanup(); }
});

function service(o: Partial<RestoreDeps> = {}) {
  const published: RestoreView[] = [];
  let pending: string | null = null;
  let release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  const summary = { copyAt: 1, battutaVersion: '1', bytes: 1, brings: { projects: 1, sessions: 1, routines: 0, deliverables: 0, libraryFiles: 0, historyFiles: 0 }, now: { projects: 2, sessions: 3, routines: 0, deliverables: 0 }, conversations: { total: 0, toWrite: 0, existing: 0, noProject: 0 }, notIncluded: [], keys: [] };
  const r = new Restore({
    locate: async (name) => (name.startsWith('battuta-') ? `/c/${name}` : null),
    stage: async (_f, pw) => { await gate; if (pw !== 'bien') throw Object.assign(new Error('x'), { code: 'wrong-password' }); return summary; },
    dropStaging: async () => {}, writePending: async (id) => { pending = id; }, dropPending: async () => { pending = null; },
    newId: () => 'id0001', done: async () => null, publish: (v) => published.push(v),
    ...o,
  });
  return { r, published, release, get pending() { return pending; } };
}

test('the service: one check at a time, the password never kept, confirm only a checked copy, cancel drops it', async () => {
  const s = service();
  await s.r.load();
  const name = 'battuta-20260101-0300.battuta-copia';
  assert.deepEqual(await s.r.confirm(), { ok: false, reason: 'not-ready' });
  assert.deepEqual(await s.r.check({ name, password: 'mal' }), { ok: true });
  assert.deepEqual(await s.r.check({ name, password: 'bien' }), { ok: false, reason: 'busy' });
  s.release();
  await new Promise((ok) => setTimeout(ok, 10));
  assert.deepEqual(s.r.state(), { phase: 'failed', name, code: 'wrong-password', done: null });
  await s.r.check({ name, password: 'bien' });
  await new Promise((ok) => setTimeout(ok, 10));
  assert.equal(s.r.state().phase, 'ready');
  assert.ok(!JSON.stringify(s.published).includes('bien'), 'the password is never in the state');
  assert.deepEqual(await s.r.confirm(), { ok: true });
  assert.equal(s.pending, 'id0001');
  await s.r.cancel();
  assert.equal(s.pending, null);
  assert.equal(s.r.state().phase, 'idle');
  assert.deepEqual(await s.r.check({ name: 'battuta-20260101-0300.battuta-copia', password: 'x' }).then(() => s.r.check({ name: 'battuta-20260101-0301.battuta-copia', folder: '/x', password: 'x' })), { ok: false, reason: 'busy' });
});

test('names a copy never holds are refused by any letter case', async () => {
  const x = await world();
  try {
    const unsafe = (e: unknown) => e instanceof RestoreError && e.code === 'unsafe';
    for (const name of ['data/Passkeys.json', 'data/Calendar-Token.json', 'data/TOKEN', 'data/Restore-Pending.json', 'data/assistants/opencode/data/opencode/Auth.json', 'data/assistants/opencode/data/opencode/Plugin/evil.js']) {
      const file = await forged(x.dir, async (w) => { await w.buffer(name, Buffer.from('ATTACKER')); });
      await assert.rejects(stage(file, join(x.dir, `st-${Math.random().toString(36).slice(2)}`)), unsafe, name);
    }
  } finally { await x.cleanup(); }
});

test('a manifest\'s conversations are tied to the copy\'s sessions and their project\'s folder', async () => {
  const x = await world();
  try {
    const unsafe = (e: unknown) => e instanceof RestoreError && e.code === 'unsafe';
    const sessions = Buffer.from(JSON.stringify({ version: 1, sessions: [{ id: S1, projectPath: x.project }] }));
    const conv = Buffer.from('{}\n');
    const make = (entry: unknown, fileName: string) => forged(x.dir, async (w) => { await w.buffer('data/sessions.json', sessions); await w.buffer(fileName, conv); },
      (f) => ({ format: 1, battutaVersion: '1.0.0', createdAt: 1, files: f, claude: [entry], excluded: [], notIncluded: [] }));
    const good = `claude/projects/${x.slug}/${S1}.jsonl`;
    // Into another project's folder; a project of no session; no name; a name with `..`.
    await assert.rejects(stage(await make({ sessionId: S1, projectPath: x.project, name: `claude/projects/-other/${S1}.jsonl` }, `claude/projects/-other/${S1}.jsonl`), join(x.dir, 'a')), unsafe, 'another folder');
    await assert.rejects(stage(await make({ sessionId: S1, projectPath: '/', name: `claude/projects/-/${S1}.jsonl` }, `claude/projects/-/${S1}.jsonl`), join(x.dir, 'b')), unsafe, 'a project of no session');
    await assert.rejects(stage(await make({ sessionId: S1, projectPath: x.project }, good), join(x.dir, 'c')), unsafe, 'no name');
    await assert.rejects(stage(await make({ sessionId: S1, projectPath: x.project, name: `claude/projects/${x.slug}/../${S1}.jsonl` }, good), join(x.dir, 'd')), (e: unknown) => e instanceof RestoreError, 'a dotted name');
    // A conversation file the manifest does not tie.
    const loose = await forged(x.dir, async (w) => { await w.buffer('data/sessions.json', sessions); await w.buffer(`claude/projects/${x.slug}/${'2'.repeat(8)}.jsonl`, conv); });
    await assert.rejects(stage(loose, join(x.dir, 'e')), unsafe, 'untied');
    // The good one passes.
    await stage(await make({ sessionId: S1, projectPath: x.project, name: good }, good), join(x.dir, 'f'));
  } finally { await x.cleanup(); }
});

test('OpenCode\'s own logins, log and plugins stay through a restore', async () => {
  const x = await world();
  try {
    await stage(x.file, join(x.data, STAGING_DIR, 'oc0001'));
    await x.w(x.data, 'assistants/opencode/data/opencode/auth.json', 'LOGIN-NOW');
    await x.w(x.data, 'assistants/opencode/data/opencode/log/opencode.log', 'LOG-NOW');
    await x.w(x.data, 'assistants/opencode/data/opencode/opencode.db-wal', 'OLD-WAL');
    await writeFile(join(x.data, PENDING_FILE), JSON.stringify({ version: 1, id: 'oc0001', at: Date.now() }));
    const r = await applyPendingRestore({ dataHome: x.data, claudeHome: x.claude, withSettings: true, keyRules: KEY_RULES });
    assert.ok(r);
    assert.equal(await readFile(join(x.data, 'assistants/opencode/data/opencode/auth.json'), 'utf8'), 'LOGIN-NOW');
    assert.equal(await readFile(join(x.data, 'assistants/opencode/data/opencode/log/opencode.log'), 'utf8'), 'LOG-NOW');
    assert.equal(await readFile(join(x.data, 'assistants/opencode/data/opencode/storage/x.json'), 'utf8'), '{"from":"copy"}');
    assert.equal(await readdir(join(x.data, 'assistants/opencode/data/opencode')).then((n) => n.includes('opencode.db-wal')), false, 'never the old base\'s side files');
  } finally { await x.cleanup(); }
});

test('a restored store never keeps the old base\'s side files, and its spaces are whole', async () => {
  const x = await world();
  try {
    await x.w(x.data, 'store.sqlite', 'OLD-BASE');
    await x.w(x.data, 'store.sqlite-wal', 'OLD-WAL');
    await x.w(x.data, 'store.sqlite-shm', 'OLD-SHM');
    const file = await writeBackup({
      dataHome: x.data, claudeHome: x.claude, locateTranscript: (id) => localConversationReader(x.claude).locatePlain(id), withSettings: true,
      sessions: [], snapshotStore: async (to) => {
        const db = new DatabaseSync(to);
        db.exec("CREATE TABLE m (x TEXT); INSERT INTO m VALUES ('nueva');");
        db.close();
        return true;
      },
      password: PW, folder: x.out, name: copyName(new Date(2026, 0, 2, 3, 0)), version: '1.0.0', params: FAST,
    });
    await stage(file.file, join(x.data, STAGING_DIR, 'st0001'));
    await writeFile(join(x.data, PENDING_FILE), JSON.stringify({ version: 1, id: 'st0001', at: Date.now() }));
    const r = await applyPendingRestore({ dataHome: x.data, claudeHome: x.claude, withSettings: true, keyRules: KEY_RULES });
    assert.ok(r);
    assert.equal(await readdir(x.data).then((n) => n.includes('store.sqlite-wal') || n.includes('store.sqlite-shm')), false, 'no old side files');
    const restored = new DatabaseSync(join(x.data, 'store.sqlite'), { readOnly: true });
    try {
      assert.equal((restored.prepare('SELECT x FROM m').get() as { x: string }).x, 'nueva');
      assert.equal((restored.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
    } finally { restored.close(); }
    assert.equal(await readFile(join(x.data, r.aside, 'store.sqlite-wal'), 'utf8'), 'OLD-WAL', 'the old log went aside with its base');
  } finally { await x.cleanup(); }
});

test('Claude Code\'s folder unusable: the restore still finishes, the conversations counted as not written', async () => {
  const x = await world();
  try {
    await stage(x.file, join(x.data, STAGING_DIR, 'cc0001'));
    await rm(join(x.claude, 'projects'), { recursive: true });
    await writeFile(join(x.claude, 'projects'), 'not a folder');
    await writeFile(join(x.data, PENDING_FILE), JSON.stringify({ version: 1, id: 'cc0001', at: Date.now() }));
    const r = await applyPendingRestore({ dataHome: x.data, claudeHome: x.claude, withSettings: true, keyRules: KEY_RULES, log: () => {} });
    assert.deepEqual(r!.conversations, { written: 0, existing: 0, noProject: 0, failed: 1 });
    assert.equal(await readdir(x.data).then((n) => n.includes(JOURNAL_FILE) || n.includes(PENDING_FILE) || n.includes(STAGING_DIR)), false, 'finished, nothing stuck');
  } finally { await x.cleanup(); }
});

test('a pending note older than a week is never applied; what a restore set aside goes after a week', async () => {
  const x = await world();
  try {
    await stage(x.file, join(x.data, STAGING_DIR, 'old001'));
    await x.w(x.data, 'library/nota.md', 'ahora');
    await writeFile(join(x.data, PENDING_FILE), JSON.stringify({ version: 1, id: 'old001', at: Date.now() - 8 * 864e5 }));
    assert.equal(await applyPendingRestore({ dataHome: x.data, claudeHome: x.claude, withSettings: true, keyRules: KEY_RULES, log: () => {} }), null);
    assert.equal(await readFile(join(x.data, 'library/nota.md'), 'utf8'), 'ahora');
    await mkdir(join(x.data, 'trash', 'restore-2026-01-01T00-00-00-000'), { recursive: true });
    await mkdir(join(x.data, 'trash', 'restore-2026-11-16T00-00-00-000'), { recursive: true });
    assert.equal(await purgeRestoreAsides(x.data, Date.UTC(2026, 10, 17)), 1);
    assert.deepEqual((await readdir(join(x.data, 'trash'))).filter((n) => n.startsWith('restore-')), ['restore-2026-11-16T00-00-00-000']);
  } finally { await x.cleanup(); }
});

test('a journal that names a part outside the data folder is never followed', async () => {
  const x = await world();
  try {
    await mkdir(join(x.data, STAGING_DIR, 'jj0001', 'data'), { recursive: true });
    await writeFile(join(x.data, JOURNAL_FILE), JSON.stringify({ version: 1, id: 'jj0001', aside: 'trash/restore-2026-11-17T12-00-00-000', parts: ['../outside'], moved: [], placed: [], conversations: false, at: 1 }));
    await mkdir(join(x.dir, 'outside'), { recursive: true });
    assert.equal(await applyPendingRestore({ dataHome: x.data, claudeHome: x.claude, withSettings: true, keyRules: KEY_RULES, log: () => {} }), null);
    assert.ok(await readdir(join(x.dir, 'outside')).then(() => true), 'never moved');
  } finally { await x.cleanup(); }
});
