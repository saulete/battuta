import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { createApp } from '../src/wiring.ts';
import { doctorReport, sessionsDamage } from '../src/system/doctor.ts';
import { tempDir } from './helpers.ts';

const settle = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const BAD = '11111111-1111-4111-8111-111111111111';

async function manager(dir: string, now?: () => number) {
  const rules = new PermissionRules(dir);
  await rules.load();
  let n = 0;
  return new SessionManager({
    engine: new FakeEngine(), home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-00000000000${++n}`, t: makeT('es'), ...(now ? { now } : {}),
  });
}

test('sessions.json is loaded entry by entry: a bad record, queue item or handed-out entry is kept aside, the rest loads', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const first = await manager(dir);
    await first.load();
    const a = await first.create({ cwd: dir, permissionMode: 'default', text: 'uno' });
    const b = await first.create({ cwd: dir, permissionMode: 'default', text: 'dos' });
    await settle();
    await first.flush();
    const file = join(dir, 'sessions.json');
    const data = JSON.parse(await readFile(file, 'utf8'));
    const badRecord = { ...data.sessions[0], id: BAD, status: 'somewhere' };
    data.sessions.push(badRecord);
    // A newer Battuta held one for a reason this one does not know; another item is not a message at all.
    data.queues[a] = [
      { id: 'q1', text: 'luego', held: false, heldBy: 'something-new', createdAt: 1 },
      { id: 'q2', text: 'normal', held: true, heldBy: 'stop', createdAt: 2 },
      { id: 'q3', held: true },
    ];
    data.queues[BAD] = [{ id: 'q4', text: 'de la rota', held: true, createdAt: 3 }];
    data.handedOut['22222222-2222-4222-8222-222222222222'] = { name: 'sin carpeta', at: 'ayer' };
    await writeFile(file, JSON.stringify(data));

    const again = await manager(dir);
    await again.load();
    assert.deepEqual(again.list().map((x) => x.id).sort(), [a, b].sort(), 'the good ones load');
    const queue = again.view(a)!.summary.queue;
    assert.deepEqual(queue.map((q) => [q.id, q.text, q.held, q.heldBy]), [['q1', 'luego', true, undefined], ['q2', 'normal', true, 'stop']], 'the unknown reason stays, held');
    assert.equal(again.damage(), null, 'the file itself was fine');
    // Written back as they were on the next save, never dropped.
    await again.rename(b, 'otro nombre');
    await again.flush();
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(saved.broken, [
      { kind: 'session', entry: badRecord },
      { kind: 'queue', id: a, entry: { id: 'q3', held: true } },
      { kind: 'queue', id: BAD, entry: [{ id: 'q4', text: 'de la rota', held: true, createdAt: 3 }] },
      { kind: 'handedOut', id: '22222222-2222-4222-8222-222222222222', entry: { name: 'sin carpeta', at: 'ayer' } },
    ]);
    // And kept across one more start.
    const third = await manager(dir);
    await third.load();
    await third.rename(a, 'y otro');
    await third.flush();
    assert.equal(JSON.parse(await readFile(file, 'utf8')).broken.length, 4);
  } finally { await cleanup(); }
});

test('a sessions.json cut short is kept as a .broken copy, and Estado and battuta doctor say where it is (7 days)', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await mkdir(home, { recursive: true });
    const cut = '{"version":1,"sessions":[{"id":"00000000-0000-4000-8000-000000000001","projectPath":"/w","cw';
    await writeFile(join(home, 'sessions.json'), cut);
    let now = 1_000_000_000_000;
    const mgr = await manager(home, () => now);
    await mgr.load();
    await mgr.flush();
    const copy = (await readdir(home)).find((n) => n.startsWith('sessions.json.broken-'));
    assert.ok(copy, 'the copy is there');
    assert.equal(await readFile(join(home, copy), 'utf8'), cut, 'as it was');
    assert.deepEqual(mgr.damage(), { copy: join(home, copy), at: now });
    assert.deepEqual(JSON.parse(await readFile(join(home, 'sessions.json'), 'utf8')).damaged, { copy: join(home, copy), at: now }, 'remembered in the new file');

    // `battuta doctor` reads it from the file, without a running Battuta.
    const t = makeT('es');
    const d = await sessionsDamage(home, now + 1000);
    assert.deepEqual(d, { copy: join(home, copy), at: now });
    const report = doctorReport([], null, t, d);
    assert.ok(report.lines.at(-1)!.startsWith('✗ Índice de sesiones dañado'));
    assert.ok(report.lines.at(-1)!.includes(join(home, copy)));
    assert.equal(report.ok, true, 'Battuta runs: it does not make doctor fail');
    assert.equal(await sessionsDamage(home, now + 8 * 864e5), null, 'not after 7 days');

    // A restart within the week still says it; after it, not.
    now += 864e5;
    const next = await manager(home, () => now);
    await next.load();
    assert.equal(next.damage()?.copy, join(home, copy));
    now += 7 * 864e5;
    const later = await manager(home, () => now);
    await later.load();
    assert.equal(later.damage(), null);

    // Estado: the state carries it.
    await writeFile(join(home, 'sessions.json'), cut);
    const claude = join(dir, 'claude');
    await mkdir(join(claude, 'projects'), { recursive: true });
    const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
    const base = `http://127.0.0.1:${app.port}`;
    try {
      const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
      const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
      const state = (await (await fetch(`${base}/api/state`, { headers: { 'x-battuta-session': session } })).json()) as { sessionsDamage: { copy: string } | null };
      assert.ok(state.sessionsDamage?.copy.startsWith(join(home, 'sessions.json.broken-')));
    } finally { await app.close(); }
  } finally { await cleanup(); }
});

test('more records kept aside than the file keeps: the whole file is copied aside first and Estado says so', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const first = await manager(dir);
    await first.load();
    const good = await first.create({ cwd: dir, permissionMode: 'default', text: 'uno' });
    await settle();
    await first.flush();
    const file = join(dir, 'sessions.json');
    const data = JSON.parse(await readFile(file, 'utf8'));
    for (let i = 0; i < 250; i++) data.sessions.push({ id: `bad-${i}`, broken: true });
    const before = JSON.stringify(data);
    await writeFile(file, before);
    const now = 2_000_000_000_000;
    const again = await manager(dir, () => now);
    await again.load();
    await again.flush();
    assert.deepEqual(again.list().map((x) => x.id), [good]);
    const copy = (await readdir(dir)).find((n) => n.startsWith('sessions.json.broken-'));
    assert.ok(copy, 'a copy of the whole file');
    assert.equal(await readFile(join(dir, copy), 'utf8'), before, 'with all 250, as they were');
    assert.deepEqual(again.damage(), { copy: join(dir, copy), at: now });
    assert.equal(JSON.parse(await readFile(file, 'utf8')).broken.length, 200);
  } finally { await cleanup(); }
});

test('a part of sessions.json that does not fit (queues, handedOut, broken, damaged) is kept aside, never the whole file', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const first = await manager(dir);
    await first.load();
    const id = await first.create({ cwd: dir, permissionMode: 'default', text: 'uno' });
    await settle();
    await first.flush();
    const file = join(dir, 'sessions.json');
    const data = JSON.parse(await readFile(file, 'utf8'));
    Object.assign(data, { queues: 'not a map', handedOut: [1, 2], broken: { not: 'a list' }, damaged: 'yesterday' });
    await writeFile(file, JSON.stringify(data));
    const again = await manager(dir);
    await again.load();
    assert.deepEqual(again.list().map((x) => x.id), [id], 'the sessions load');
    assert.equal((await readdir(dir)).some((n) => n.startsWith('sessions.json.broken-')), false, 'the file is not set aside');
    await again.rename(id, 'otro');
    await again.flush();
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).broken, [
      { kind: 'broken', entry: { not: 'a list' } },
      { kind: 'queues', entry: 'not a map' },
      { kind: 'handedOut', entry: [1, 2] },
      { kind: 'damaged', entry: 'yesterday' },
    ]);
  } finally { await cleanup(); }
});

test('a .broken copy whose save did not land still shows in Estado and doctor for 7 days; damage() ages out by itself', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    let now = 1_500_000_000_000;
    // A start set the file aside and stopped before writing the new one down.
    await writeFile(join(dir, `sessions.json.broken-${now - 1000}`), '{"version":1,"sess');
    const mgr = await manager(dir, () => now);
    await mgr.load();
    assert.deepEqual(mgr.damage(), { copy: join(dir, `sessions.json.broken-${now - 1000}`), at: now - 1000 });
    assert.deepEqual(await sessionsDamage(dir, now), { copy: join(dir, `sessions.json.broken-${now - 1000}`), at: now - 1000 });
    now += 8 * 864e5;
    assert.equal(mgr.damage(), null, 'without a restart, after 7 days');
    assert.equal(await sessionsDamage(dir, now), null);
    await mgr.flush();
  } finally { await cleanup(); }
});

test('a broken sessions.json that cannot be kept aside stops the start with a clear message, and stays as it was', { skip: process.platform === 'win32' && 'Windows has no POSIX permission bits: chmod cannot make a folder read-only there' }, async () => {
  const { dir, cleanup } = await tempDir();
  const { chmod } = await import('node:fs/promises');
  try {
    const home = join(dir, 'home');
    await mkdir(home);
    await writeFile(join(home, 'sessions.json'), '{"version":1,"sess');
    const mgr = await manager(home);
    await chmod(home, 0o555);
    try {
      await assert.rejects(mgr.load(), (e: unknown) => e instanceof Error && e.message.includes(join(home, 'sessions.json')) && /left as it was/.test(e.message));
    } finally { await chmod(home, 0o755); }
    assert.equal(await readFile(join(home, 'sessions.json'), 'utf8'), '{"version":1,"sess');
  } finally { await cleanup(); }
});

test('an archived outside session is written down in sessions.json, survives a start, and new activity brings it back', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const id = '33333333-3333-4333-8333-333333333333';
    const gone = '44444444-4444-4444-8444-444444444444';
    const mgr = await manager(dir);
    await mgr.load();
    const at = await mgr.archiveOutside(id, '/w/shop');
    assert.equal(mgr.outsideArchivedAt(id), at);
    await mgr.flush();
    const file = join(dir, 'sessions.json');
    const saved = JSON.parse(await readFile(file, 'utf8')) as { outsideArchived: Record<string, unknown> };
    assert.deepEqual(saved.outsideArchived[id], { at, projectPath: '/w/shop' }, 'spec 4: sessions.json keeps what Battuta adds to an outside one');

    const again = await manager(dir);
    await again.load();
    assert.equal(again.outsideArchivedAt(id), at, 'it survives a start');
    // A few seconds of slack, as for Battuta's own: an old mtime is not new activity.
    assert.deepEqual(await again.wakeOutsideArchived(async () => at + 4_000), []);
    assert.equal(again.outsideArchivedAt(id), at);
    // New activity in its transcript, after it was archived: it comes back alone.
    assert.deepEqual(await again.wakeOutsideArchived(async () => at + 6_000), [id]);
    assert.equal(again.outsideArchivedAt(id), undefined);
    await again.flush();
    assert.equal((JSON.parse(await readFile(file, 'utf8')) as { outsideArchived: Record<string, unknown> }).outsideArchived[id], undefined);

    // Deshacer takes it back at once, whatever its transcript says.
    await again.archiveOutside(id);
    assert.notEqual(again.outsideArchivedAt(id), undefined);
    await again.unarchiveOutside(id);
    assert.equal(again.outsideArchivedAt(id), undefined);

    // Past the 30 days the outside list shows, the note goes with it.
    const old = Date.now() - 40 * 864e5;
    await writeFile(file, JSON.stringify({ version: 1, sessions: [], outsideArchived: { [gone]: { at: old } } }));
    const later = await manager(dir);
    await later.load();
    assert.equal(later.outsideArchivedAt(gone), undefined);
  } finally { await cleanup(); }
});

test('a record without an assistant is Claude Code\'s; the summary and the file say so', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const first = await manager(dir);
    await first.load();
    const a = await first.create({ cwd: dir, permissionMode: 'default', text: 'uno' });
    await settle();
    await first.flush();
    const file = join(dir, 'sessions.json');
    const data = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(data.sessions[0].assistant, 'claude-code', 'a new one is written with it');
    delete data.sessions[0].assistant;
    await writeFile(file, JSON.stringify(data));
    const again = await manager(dir);
    await again.load();
    assert.equal(again.view(a)!.summary.assistant, 'claude-code', 'one written before the field');
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).broken ?? [], []);
  } finally { await cleanup(); }
});

test('a record\'s assistant: absent is Claude Code; null or empty is kept aside, never run as Claude Code; a known one is kept', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const first = await manager(dir);
    await first.load();
    const ids: string[] = [];
    for (const text of ['ausente', 'nulo', 'vacío', 'opencode']) ids.push(await first.create({ cwd: dir, permissionMode: 'default', text }));
    await settle();
    await first.flush();
    const file = join(dir, 'sessions.json');
    const data = JSON.parse(await readFile(file, 'utf8'));
    const at = (id: string) => data.sessions.find((s: { id: string }) => s.id === id);
    delete at(ids[0]!).assistant;
    at(ids[1]!).assistant = null;
    at(ids[2]!).assistant = '';
    at(ids[3]!).assistant = 'opencode';
    await writeFile(file, JSON.stringify(data));
    const again = await manager(dir);
    await again.load();
    assert.deepEqual(again.list().map((x) => [x.id, x.assistant]).sort(), [[ids[0], 'claude-code'], [ids[3], 'opencode']].sort());
    await again.rename(ids[0]!, 'otra');
    await again.flush();
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(saved.broken.filter((b: { kind: string }) => b.kind === 'session').map((b: { entry: { id: string } }) => b.entry.id).sort(), [ids[1], ids[2]].sort());
  } finally { await cleanup(); }
});

test('an assistant this Battuta does not know is kept aside with its queue, and comes back when it knows it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const first = await manager(dir);
    await first.load();
    const a = await first.create({ cwd: dir, permissionMode: 'default', text: 'uno' });
    const b = await first.create({ cwd: dir, permissionMode: 'default', text: 'dos' });
    await settle();
    await first.flush();
    const file = join(dir, 'sessions.json');
    const data = JSON.parse(await readFile(file, 'utf8'));
    const i = data.sessions.findIndex((s: { id: string }) => s.id === b);
    data.sessions[i].assistant = 'some-newer-assistant';
    data.queues[b] = [{ id: 'q1', text: 'luego', held: true, heldBy: 'stop', createdAt: 1 }];
    data.handedOut[b] = { name: 'dos', cwd: dir, at: Date.now() };
    await writeFile(file, JSON.stringify(data));

    // Twice: never run as Claude Code, never dropped, its queue and its handed-out entry kept.
    for (let n = 0; n < 2; n++) {
      const m = await manager(dir);
      await m.load();
      assert.deepEqual(m.list().map((x) => x.id), [a], 'only the one it knows');
      await m.rename(a, `uno ${n}`);
      await m.flush();
      const saved = JSON.parse(await readFile(file, 'utf8'));
      assert.deepEqual(saved.broken.map((x: { kind: string; id?: string; entry: { id?: string } }) => [x.kind, x.id ?? x.entry.id]), [['session', b], ['queue', b]]);
      assert.ok(saved.handedOut[b], 'its handed-out entry is not swept');
    }

    // A Battuta that knows that assistant (here: the value made valid again) gets it back, with its queue.
    const saved = JSON.parse(await readFile(file, 'utf8'));
    saved.broken[0].entry.assistant = 'claude-code';
    await writeFile(file, JSON.stringify(saved));
    const back = await manager(dir);
    await back.load();
    assert.deepEqual(back.list().map((x) => x.id).sort(), [a, b].sort());
    assert.deepEqual(back.view(b)!.summary.queue.map((q) => [q.id, q.text]), [['q1', 'luego']]);
    await back.rename(b, 'de vuelta');
    await back.flush();
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).broken, [], 'no longer aside');
  } finally { await cleanup(); }
});

test('a record kept aside whose id is already a live session stays aside: the live one wins', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const first = await manager(dir);
    await first.load();
    const a = await first.create({ cwd: dir, permissionMode: 'default', text: 'uno' });
    await settle();
    await first.flush();
    const file = join(dir, 'sessions.json');
    const data = JSON.parse(await readFile(file, 'utf8'));
    const old = { ...data.sessions[0], name: 'la apartada' };
    data.broken = [{ kind: 'session', entry: old }];
    await writeFile(file, JSON.stringify(data));
    const m = await manager(dir);
    await m.load();
    assert.equal(m.view(a)!.summary.name, 'uno', 'the live one');
    await m.rename(a, 'uno bis');
    await m.flush();
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).broken, [{ kind: 'session', entry: old }]);
  } finally { await cleanup(); }
});

test('a session let go and taken back keeps its assistant', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const m = await manager(dir);
    await m.load();
    const a = await m.create({ cwd: dir, permissionMode: 'default', text: 'uno' });
    await settle(30);
    await m.release(a);
    await m.flush();
    const saved = JSON.parse(await readFile(join(dir, 'sessions.json'), 'utf8'));
    assert.equal(saved.handedOut[a].settings.assistant, 'claude-code');
    await m.adopt({ id: a, cwd: dir, name: 'uno' });
    assert.equal(m.view(a)!.summary.assistant, 'claude-code');
  } finally { await cleanup(); }
});

test('a record that comes back with a malformed queue item: the record and its good items return, the bad one stays aside', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const first = await manager(dir);
    await first.load();
    const a = await first.create({ cwd: dir, permissionMode: 'default', text: 'uno' });
    await settle();
    await first.flush();
    const file = join(dir, 'sessions.json');
    const data = JSON.parse(await readFile(file, 'utf8'));
    const record = data.sessions.pop();
    data.broken = [{ kind: 'session', entry: record }, { kind: 'queue', id: a, entry: [{ id: 'q1', text: 'bien', held: true, heldBy: 'stop', createdAt: 1 }, { id: 'q2', held: 'no' }] }];
    await writeFile(file, JSON.stringify(data));
    const m = await manager(dir);
    await m.load();
    assert.deepEqual(m.view(a)!.summary.queue.map((q) => q.id), ['q1']);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(saved.sessions.map((s: { id: string }) => s.id), [a], 'written back at once');
    assert.deepEqual(saved.broken, [{ kind: 'queue', id: a, entry: { id: 'q2', held: 'no' } }]);
  } finally { await cleanup(); }
});

test('past the 200 kept aside, the sessions stay and the oldest other entries go', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const first = await manager(dir);
    await first.load();
    await first.create({ cwd: dir, permissionMode: 'default', text: 'uno' });
    await settle();
    await first.flush();
    const file = join(dir, 'sessions.json');
    const data = JSON.parse(await readFile(file, 'utf8'));
    const aside = { kind: 'session', entry: { ...data.sessions[0], id: '44444444-4444-4444-8444-444444444444', assistant: 'some-newer-assistant' } };
    data.broken = [aside, ...Array.from({ length: 250 }, (_, i) => ({ kind: 'queue', id: `x${i}`, entry: { i } }))];
    await writeFile(file, JSON.stringify(data));
    const m = await manager(dir);
    await m.load();
    await m.flush();
    const saved = JSON.parse(await readFile(file, 'utf8')).broken;
    assert.equal(saved.length, 200);
    assert.deepEqual(saved[0], aside, 'the session kept aside is still there');
    assert.deepEqual(saved.at(-1), { kind: 'queue', id: 'x249', entry: { i: 249 } }, 'the newest of the rest');
  } finally { await cleanup(); }
});
