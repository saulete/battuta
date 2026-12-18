import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { until } from './until.ts';
import { Builders, BUILDER_MAX_LEGACY } from '../src/core/builders.ts';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { createApp } from '../src/wiring.ts';
import { tempDir } from './helpers.ts';
import type { AppState, SessionSummary } from '../src/shared/api.ts';

/**
 * builders.json is read only in its own version, `legacy` is kept as the file had it, and a session
 * record with fields this version does not know (the old `builder` mark, an old `origin`) is never
 * run on a guess: the mark is dropped, an unknown origin stays aside and Estado counts it.
 */

const SID = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';
const draftKey = 'd-00000000-0000-4000-8000-000000000001';
const link = (dir: string, sessionId: string, key = draftKey) => ({ key, kind: 'routine', sessionId, projectPath: dir, createdAt: 1, messages: 0, trials: [] });
const record = (id: string, dir: string, over: Record<string, unknown> = {}) => ({
  id, projectPath: dir, cwd: dir, name: 'hola', nameSource: 'first-message', assistant: 'claude-code', permissionMode: 'default',
  status: 'closed', origin: 'battuta', createdAt: 1, updatedAt: 1, ...over,
});

async function start(dir: string, files: Record<string, unknown>) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  for (const [name, value] of Object.entries(files)) await writeFile(join(home, name), typeof value === 'string' ? value : JSON.stringify(value));
  const a = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  return { a, home, get, post };
}

test('a builders.json of an earlier version is left exactly as it is, Estado says so, and the tab opens no draft', async () => {
  const t = await tempDir();
  try {
    const old = JSON.stringify({ version: 1, links: [link(t.dir, SID)], broken: [] });
    const c = await start(t.dir, {
      'sessions.json': { version: 1, sessions: [record(SID, t.dir, { status: 'open' })], broken: [] },
      'builders.json': old,
    });
    try {
      assert.equal((await c.get<AppState>('/api/state')).buildersUnread, true);
      const r = await c.post(`/api/sessions/${SID}/automation/draft`);
      assert.equal(r.status, 409);
      assert.deepEqual(await r.json(), { error: 'automation-unread' });
      assert.equal(await readFile(join(c.home, 'builders.json'), 'utf8'), old, 'never written over');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('`legacy` is written back exactly as it was when something else changes; a link that loses its session joins it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const legacy = [{ key: 'r-old', kind: 'routine', owner: 'builder', projectPath: dir, createdAt: 1, messages: 2, trials: [{ id: 't', status: 'ok', anything: true }] }, 'not even an object'];
    await writeFile(join(dir, 'builders.json'), JSON.stringify({ version: 2, sessions: [], legacy, broken: [] }));
    const b = new Builders(dir);
    assert.equal(await b.load(), true);
    await b.ensureDraft(SID, dir);
    let saved = JSON.parse(await readFile(join(dir, 'builders.json'), 'utf8'));
    assert.deepEqual(saved.legacy, legacy, 'untouched');
    assert.equal(saved.sessions.length, 1);
    // The session is gone: the cleanup moves its link, whole and with its session's id, to legacy.
    await b.cleanup({ session: () => null, sessions: () => [], unmark: async () => {}, evict: async () => {} });
    saved = JSON.parse(await readFile(join(dir, 'builders.json'), 'utf8'));
    assert.deepEqual(saved.legacy.slice(0, 2), legacy, 'what was there stays first, as it was');
    assert.equal(saved.legacy.length, 3);
    assert.equal(saved.legacy[2].key.startsWith('d-'), true);
    assert.equal(saved.legacy[2].sessionId, SID, 'it keeps its session\'s id');
    assert.equal(saved.sessions.length, 0);
    // Read again: legacy is never read as links.
    const again = new Builders(dir);
    await again.load();
    assert.equal(again.draftFor(SID), undefined);
    assert.equal(again.get('r-old'), undefined);
  } finally { await cleanup(); }
});

test('legacy keeps the newest 500: past the cap the oldest go first', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const old = Array.from({ length: BUILDER_MAX_LEGACY }, (_, i) => ({ key: `r-old${i}` }));
    await writeFile(join(dir, 'builders.json'), JSON.stringify({ version: 2, sessions: [{ sessionId: SID, projectPath: dir, createdAt: 1, updatedAt: 1, draft: link(dir, SID), creations: [] }], legacy: old, broken: [] }));
    const b = new Builders(dir);
    await b.load();
    await b.cleanup({ session: () => null, sessions: () => [], unmark: async () => {}, evict: async () => {} });
    const saved = JSON.parse(await readFile(join(dir, 'builders.json'), 'utf8'));
    assert.equal(saved.legacy.length, BUILDER_MAX_LEGACY);
    assert.equal(saved.legacy[0].key, 'r-old1', 'the oldest went');
    assert.equal(saved.legacy.at(-1).key, draftKey, 'the newest is the link just moved');
  } finally { await cleanup(); }
});

test('with sessions in doubt, no link is let go for a session that is not found', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const b = new Builders(dir);
    await b.load();
    await b.ensureDraft(SID, dir);
    await b.cleanup({ session: () => null, sessions: () => [], unmark: async () => {}, evict: async () => {}, hasSessionsAside: () => true });
    assert.ok(b.draftFor(SID), 'the draft stays its session\'s');
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'builders.json'), 'utf8')).legacy, []);
  } finally { await cleanup(); }
});

test('sessions.json set aside at one start: at the next one, with its damaged mark, no link is let go', async () => {
  const t = await tempDir();
  try {
    const builders = { version: 2, sessions: [{ sessionId: SID, projectPath: t.dir, createdAt: 1, updatedAt: 1, draft: link(t.dir, SID), creations: [] }], legacy: [], broken: [] };
    const one = await start(t.dir, { 'sessions.json': '{ not json', 'builders.json': builders });
    await one.a.close();
    const two = await start(t.dir, {});
    try {
      const saved = JSON.parse(await readFile(join(two.home, 'builders.json'), 'utf8'));
      assert.deepEqual(saved.sessions.map((s: { sessionId: string }) => s.sessionId), [SID], 'its draft is still its session\'s');
      assert.deepEqual(saved.legacy, []);
    } finally { await two.a.close(); }
  } finally { await t.cleanup(); }
});

test('a trial named only by an entry in legacy is never let go as an orphan', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const trial = '00000000-0000-4000-8000-0000000000c9';
    const legacy = [{ key: 'r-old', sessionId: OTHER, trials: [{ id: 't', sessionId: trial }] }];
    await writeFile(join(dir, 'builders.json'), JSON.stringify({ version: 2, sessions: [], legacy, broken: [] }));
    const b = new Builders(dir);
    await b.load();
    const evicted: string[] = [];
    const mark = { kind: 'routine' as const, role: 'trial' as const, sessionId: OTHER, trialId: 't' };
    await b.cleanup({ session: () => null, sessions: () => [{ id: trial, automation: mark }], unmark: async () => {}, evict: async (id) => { evicted.push(id); } });
    assert.deepEqual(evicted, [], 'an old trial is kept to look at');
  } finally { await cleanup(); }
});

test('a version this Battuta does not know is never written over', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const future = JSON.stringify({ version: 3, whatever: [1, 2, 3] });
    await writeFile(join(dir, 'builders.json'), future);
    const b = new Builders(dir);
    assert.equal(await b.load(), false);
    assert.equal(b.isSupported(), false);
    await b.ensureDraft(SID, dir);
    assert.equal(await readFile(join(dir, 'builders.json'), 'utf8'), future);
  } finally { await cleanup(); }
});

async function manager(dir: string) {
  const rules = new PermissionRules(dir);
  await rules.load();
  return new SessionManager({
    engine: new FakeEngine(), home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000001', t: makeT('es'),
  });
}

test('a session record with the old builder mark loads as a normal session, and the mark is gone once written', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'sessions.json');
    await writeFile(file, JSON.stringify({ version: 1, sessions: [record(SID, dir, { builder: { kind: 'routine', key: 'r-old', role: 'trial' } })], broken: [] }));
    const m = await manager(dir);
    await m.load();
    const s = m.list().find((x) => x.id === SID);
    assert.ok(s, 'listed');
    assert.equal(s!.automation, undefined, 'not a trial');
    assert.equal((s as SessionSummary & { builder?: unknown }).builder, undefined);
    await m.rename(SID, 'otra');
    await m.flush();
    assert.equal('builder' in JSON.parse(await readFile(file, 'utf8')).sessions[0], false);
  } finally { await cleanup(); }
});

test('a session with an origin this Battuta does not know stays aside, as it was, and Estado counts it', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir, {
      'sessions.json': { version: 1, sessions: [record(SID, t.dir), record(OTHER, t.dir, { origin: 'batuta' })], broken: [] },
    });
    try {
      assert.deepEqual((await c.get<AppState>('/api/state')).dataAside, { sessions: 1, routines: 0 });
      const saved = JSON.parse(await readFile(join(c.home, 'sessions.json'), 'utf8'));
      assert.equal(saved.broken[0].entry.origin, 'batuta', 'kept as it was');
      assert.equal((await c.get<SessionSummary[]>('/api/sessions')).some((s) => s.id === OTHER), false);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a trial restored from the trash is a normal session: its mark goes', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const m = await manager(dir);
    await m.load();
    await m.restoreRecord(record(SID, dir, { automation: { kind: 'routine', role: 'trial', sessionId: OTHER, trialId: 't1' } }));
    assert.equal(m.view(SID)?.summary.automation, undefined);
  } finally { await cleanup(); }
});

test('a session in the trash whose record this version cannot read is not restored: 409, and it stays in the trash', async () => {
  const t = await tempDir();
  try {
    // As an install where Claude Code has run: the registry its sessions live in (for «Borrar»).
    await mkdir(join(t.dir, 'claude', 'sessions'), { recursive: true });
    const one = await start(t.dir, {});
    let id = '';
    let trashId = '';
    try {
      await one.post('/api/projects', { path: t.dir });
      id = ((await (await one.post('/api/sessions', { cwd: t.dir, text: 'hola', permissionMode: 'default' })).json()) as { id: string }).id;
      assert.equal((await one.post(`/api/sessions/${id}/close`)).status < 300, true);
      assert.equal((await one.post(`/api/sessions/${id}/remove`)).status < 300, true);
      trashId = (await one.get<{ id: string; sessionId?: string }[]>('/api/trash')).find((e) => e.sessionId === id)!.id;
    } finally { await one.a.close(); }
    // As another version would have kept it: an origin this one does not know.
    const file = join(t.dir, 'home', 'trash.json');
    const trash = JSON.parse(await readFile(file, 'utf8')) as { entries: { id: string; record: Record<string, unknown> }[] };
    trash.entries.find((e) => e.id === trashId)!.record.origin = 'batuta';
    await writeFile(file, JSON.stringify(trash));
    const two = await start(t.dir, {});
    try {
      const r = await two.post(`/api/trash/${trashId}/restore`);
      assert.equal(r.status, 409);
      assert.deepEqual(await r.json(), { error: 'record-unreadable' });
      assert.ok((await two.get<{ id: string }[]>('/api/trash')).some((e) => e.id === trashId), 'still in the trash');
      assert.equal((await two.get<SessionSummary[]>('/api/sessions')).some((s) => s.id === id), false);
    } finally { await two.a.close(); }
  } finally { await t.cleanup(); }
});

test('the chat log of a session kept aside is not pruned at start; one of a session gone is', async () => {
  const t = await tempDir();
  try {
    const gone = '00000000-0000-4000-8000-0000000000c8';
    const chats = join(t.dir, 'home', 'chats');
    await mkdir(chats, { recursive: true });
    for (const id of [OTHER, gone]) await writeFile(join(chats, `${id}.jsonl`), '{}\n', { mode: 0o600 });
    const c = await start(t.dir, { 'sessions.json': { version: 1, sessions: [record(SID, t.dir), record(OTHER, t.dir, { origin: 'batuta' })], broken: [] } });
    try {
      await until(async () => !(await readdir(chats)).includes(`${gone}.jsonl`));
      assert.ok((await readdir(chats)).includes(`${OTHER}.jsonl`), 'kept: it comes back if a version reads it');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});
