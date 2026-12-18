import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Deliverables, type DeliverableRecord } from '../src/core/deliverables.ts';
import { shownCopy, type ShownDeps } from '../src/core/deliverables-shown.ts';
import { isFile, realPathNow } from '../src/system/fsinfo.ts';
import { fileInfo } from '../src/system/deliverable-files.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { SHOW_FILE_TOOL, shownFileOf } from '../src/shared/show-file.ts';
import type { ShownCopy } from '../src/shared/api.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * The card of a file shown opens the copy Battuta kept of that version: found by the id the
 * tool's answer gives, or, for an old card, by its session, path and size. Made-up files only.
 */

const NOON = Date.UTC(2026, 10, 13, 12);

async function world() {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = await realpath(await mkdir(join(t.dir, 'work', 'proyecto'), { recursive: true }).then(() => join(t.dir, 'work', 'proyecto')));
  let now = NOON;
  const d = new Deliverables({ home, now: () => (now += 1000) });
  await d.load();
  const show = async (rel: string, content: string, o: { sessionId?: string } = {}) => {
    await mkdir(join(proj, rel, '..'), { recursive: true });
    await writeFile(join(proj, rel), content);
    return (await d.keep({ path: join(proj, rel), sessionId: o.sessionId ?? 's1', cwd: proj, projectPath: proj, caption: content })).record;
  };
  const looked: string[] = [];
  const deps = (marked: readonly DeliverableRecord[] = d.marked()): ShownDeps => ({
    marked, copyOf: (r) => d.copyOf(r),
    realPath: (p) => { looked.push(p); return realPathNow(p); },
    isFile: (p) => { looked.push(p); return isFile(p); },
    fileInfo: (p) => { looked.push(p); return fileInfo(p); },
    discarded: (p, m) => d.isDiscarded(p, m),
  });
  return { ...t, home, proj, d, show, deps, looked };
}

test('by the id the card carries: that very copy, with the name it downloads as and its size', async () => {
  const w = await world();
  try {
    const r = await w.show('.battuta-tmp/informe.md', 'uno');
    const c = await shownCopy(w.deps(), { sessionId: 's1', path: join(w.proj, '.battuta-tmp', 'informe.md'), id: r.id });
    assert.ok(c);
    assert.equal(c.id, r.id);
    assert.equal(c.projectPath, w.proj);
    assert.deepEqual(c.open, { kind: 'deliverable', id: w.d.copyOf(r)!.folder, path: w.d.copyOf(r)!.name });
    assert.match(c.downloadName, /^\d{4}-\d{2}-\d{2} informe\.md$/);
    assert.equal(c.size, 3);
    assert.equal(c.originalGone, false);
    assert.equal(c.newer, null);
  } finally { await w.cleanup(); }
});

test('another session\'s id, or another path, finds nothing: each card opens only what its session showed', async () => {
  const w = await world();
  try {
    const r = await w.show('informe.md', 'uno', { sessionId: 's2' });
    assert.equal(await shownCopy(w.deps(), { sessionId: 's1', path: join(w.proj, 'informe.md'), id: r.id }), null);
    const mine = await w.show('otro.md', 'dos');
    assert.equal(await shownCopy(w.deps(), { sessionId: 's1', path: join(w.proj, 'informe.md') }), null);
    // The id wins over the path as spelt (a document that followed its worktree changes its path).
    assert.equal((await shownCopy(w.deps(), { sessionId: 's1', path: join(w.proj, 'informe.md'), id: mine.id }))?.id, mine.id);
  } finally { await w.cleanup(); }
});

test('an old card without an id: by its size; several of that size, the newest; none of that size, the only one or nothing', async () => {
  const w = await world();
  try {
    const path = join(w.proj, 'informe.md');
    const one = await w.show('informe.md', 'uno');
    const two = await w.show('informe.md', 'dos mas largo');
    assert.equal((await shownCopy(w.deps(), { sessionId: 's1', path, size: 3 }))?.id, one.id);
    assert.equal((await shownCopy(w.deps(), { sessionId: 's1', path, size: 13 }))?.id, two.id);
    // Two candidates and no size that matches: which one is not known.
    assert.equal(await shownCopy(w.deps(), { sessionId: 's1', path, size: 99 }), null);
    assert.equal(await shownCopy(w.deps(), { sessionId: 's1', path }), null);
    const three = await w.show('informe.md', 'tre');
    assert.equal((await shownCopy(w.deps(), { sessionId: 's1', path, size: 3 }))?.id, three.id, 'the newest of that size');
    // Only one candidate: that one, whatever the size.
    const solo = await w.show('solo.md', 'x');
    assert.equal((await shownCopy(w.deps(), { sessionId: 's1', path: join(w.proj, 'solo.md'), size: 50 }))?.id, solo.id);
    assert.equal((await shownCopy(w.deps(), { sessionId: 's1', path: join(w.proj, 'solo.md') }))?.id, solo.id);
  } finally { await w.cleanup(); }
});

test('a document that followed its worktree to the main folder is still found by the path it was shown at', async () => {
  const w = await world();
  try {
    const r = await w.show('informe.md', 'uno');
    const shownAt = join(w.proj, '.claude', 'worktrees', 'rama', 'informe.md');
    const followed = w.d.marked().map((x) => (x.id === r.id ? { ...x, from: shownAt } : x));
    assert.equal((await shownCopy(w.deps(followed), { sessionId: 's1', path: shownAt }))?.id, r.id);
  } finally { await w.cleanup(); }
});

test('a deleted row, or a copy swapped for a link, gives nothing: the card falls back to the original', async () => {
  const w = await world();
  try {
    const r = await w.show('informe.md', 'uno');
    const path = join(w.proj, 'informe.md');
    await w.d.remove(r.id);
    assert.equal(await shownCopy(w.deps(), { sessionId: 's1', path, id: r.id }), null);
    const again = await w.show('otro.md', 'dos');
    const copy = w.d.copyOf(again)!;
    await writeFile(join(w.dir, 'fuera.md'), 'dos');
    await unlink(copy.abs);
    await symlink(join(w.dir, 'fuera.md'), copy.abs);
    assert.equal(await shownCopy(w.deps(), { sessionId: 's1', path: join(w.proj, 'otro.md'), id: again.id }), null);
  } finally { await w.cleanup(); }
});

test('a newer version kept by Battuta: said, with that version to open; the original changed after: said too', async () => {
  const w = await world();
  try {
    const path = join(w.proj, 'informe.md');
    const one = await w.show('informe.md', 'uno');
    const two = await w.show('informe.md', 'dos');
    const c = await shownCopy(w.deps(), { sessionId: 's1', path, id: one.id }) as ShownCopy;
    assert.equal(c.newer, 'copy');
    assert.equal(c.latest?.id, two.id);
    assert.deepEqual(c.latest?.open, { kind: 'deliverable', id: w.d.copyOf(two)!.folder, path: w.d.copyOf(two)!.name });
    assert.equal(c.latest?.downloadName, c.downloadName, 'one document, one name');
    assert.equal((await shownCopy(w.deps(), { sessionId: 's1', path, id: two.id }))?.newer, null, 'the newest one');
    await writeFile(path, 'cambiado a mano, más largo');
    const changed = await shownCopy(w.deps(), { sessionId: 's1', path, id: two.id }) as ShownCopy;
    assert.equal(changed.newer, 'original');
    assert.equal(changed.latest, undefined);
    assert.equal(changed.originalGone, false);
  } finally { await w.cleanup(); }
});

test('a newer version without a copy of its own: the original is the newer one, never «a newer one» with nothing to open', async () => {
  const w = await world();
  try {
    const path = join(w.proj, 'informe.md');
    const one = await w.show('informe.md', 'uno');
    const two = await w.show('informe.md', 'dos');
    // Its copy gone (as one never kept: a secret, too big): only the register says it was shown.
    await unlink(w.d.copyOf(two)!.abs);
    const c = await shownCopy(w.deps(), { sessionId: 's1', path, id: one.id }) as ShownCopy;
    assert.equal(c.newer, 'original');
    assert.equal(c.latest, undefined);
    await rm(path);
    assert.equal((await shownCopy(w.deps(), { sessionId: 's1', path, id: one.id }))?.newer, null, 'nor the original: nothing newer to open');
  } finally { await w.cleanup(); }
});

test('another session that shows the same path later: never this card\'s newer version, nor its download date', async () => {
  const w = await world();
  try {
    const path = join(w.proj, 'informe.md');
    const mine = await w.show('informe.md', 'uno');
    const own = await shownCopy(w.deps(), { sessionId: 's1', path, id: mine.id }) as ShownCopy;
    // A day later another session shows the same path with other content, and the original with it.
    const later = new Deliverables({ home: w.home, now: () => NOON + 24 * 3600_000 });
    await later.load();
    await writeFile(path, 'la de otra sesión');
    const theirs = (await later.keep({ path, sessionId: 's2', cwd: w.proj, projectPath: w.proj, caption: 'otra' })).record;
    const marked = later.marked();
    const deps = { ...w.deps(marked), copyOf: (r: DeliverableRecord) => later.copyOf(r) };
    const c = await shownCopy(deps, { sessionId: 's1', path, id: mine.id }) as ShownCopy;
    assert.notEqual(c.newer, 'copy', 'the other session\'s copy is not offered as this one\'s');
    assert.equal(c.latest, undefined);
    assert.equal(c.downloadName, own.downloadName, 'named by the date this session showed it');
    // The other session's own card is its own, as the newest of its showings.
    const t = await shownCopy(deps, { sessionId: 's2', path, id: theirs.id }) as ShownCopy;
    assert.equal(t.newer, null);
    assert.notEqual(t.downloadName, own.downloadName, 'its own date');
  } finally { await w.cleanup(); }
});

test('another session that edits the file: the automatic version Battuta kept is still this card\'s newer one', async () => {
  const w = await world();
  try {
    const path = join(w.proj, 'informe.md');
    const mine = await w.show('informe.md', 'uno');
    await writeFile(path, 'editado por otra sesión');
    const auto = (await w.d.capture(mine.id, { by: 's2' })).record!;
    assert.equal(auto.sessionId, 's2', 'the version says who edited it');
    const c = await shownCopy(w.deps(), { sessionId: 's1', path, id: mine.id }) as ShownCopy;
    assert.equal(c.newer, 'copy');
    assert.equal(c.latest?.id, auto.id);
    // Gone from disk (a temporary folder cleaned), the kept version is still said.
    await rm(path);
    assert.equal((await shownCopy(w.deps(), { sessionId: 's1', path, id: mine.id }))?.latest?.id, auto.id);
  } finally { await w.cleanup(); }
});

test('the original gone (a temporary folder cleaned): the copy, said so, never «a newer one»', async () => {
  const w = await world();
  try {
    const r = await w.show('.battuta-tmp/grafica.md', 'uno');
    await rm(join(w.proj, '.battuta-tmp'), { recursive: true });
    const c = await shownCopy(w.deps(), { sessionId: 's1', path: join(w.proj, '.battuta-tmp', 'grafica.md'), id: r.id }) as ShownCopy;
    assert.equal(c.originalGone, true);
    assert.equal(c.newer, null);
    assert.equal(c.size, 3);
  } finally { await w.cleanup(); }
});

test('the path asked for is only compared with the register: never looked at on disk', async () => {
  const w = await world();
  try {
    await w.show('informe.md', 'uno');
    const probe = join(w.dir, 'secreto', 'clave.md');
    assert.equal(await shownCopy(w.deps(), { sessionId: 's1', path: probe, size: 3 }), null);
    assert.equal(await shownCopy(w.deps(), { sessionId: 's1', path: `${w.proj}/../../secreto/clave.md` }), null);
    assert.ok(!w.looked.some((p) => p.includes('secreto')), w.looked.join(', '));
  } finally { await w.cleanup(); }
});

// --- Over HTTP ---

async function app() {
  const { dir, cleanup } = await tempDir();
  const work = await realpath(await mkdir(join(dir, 'informes', 'out'), { recursive: true }).then(() => join(dir, 'informes')));
  await writeFile(join(work, 'out', 'informe.md'), 'uno');
  const engine = new FakeEngine();
  const a = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const shown = (q: Record<string, string>) => fetch(`${base}/api/deliverables/shown?${new URLSearchParams(q)}`, { headers: h });
  const cards = async (id: string) => ((await (await fetch(`${base}/api/sessions/${id}`, { headers: h })).json()) as { items: ChatItem[] }).items
    .filter((i) => i.kind === 'tool' && i.name === SHOW_FILE_TOOL && !i.running).map((i) => shownFileOf(i)).filter((c) => c !== null);
  await post('/api/projects', { path: work });
  return { work, post, shown, cards, close: async () => { await a.close(); await cleanup(); } };
}

test('over HTTP: the card\'s copy by its id, nothing with Entregables off, and a bad query refused', async () => {
  const w = await app();
  try {
    const { id } = (await (await w.post('/api/sessions', { cwd: w.work, text: 'show out/informe.md', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await w.cards(id)).length === 1);
    const [card] = await w.cards(id);
    assert.ok(card!.copyId, 'the answer names the copy');
    const path = join(w.work, 'out', 'informe.md');
    const r = await w.shown({ sessionId: id, path, id: card!.copyId! });
    assert.equal(r.status, 200);
    const { copy } = (await r.json()) as { copy: ShownCopy | null };
    assert.equal(copy?.id, card!.copyId);
    assert.equal(copy?.open.kind, 'deliverable');
    // An old card, by size.
    assert.equal(((await (await w.shown({ sessionId: id, path, size: '3' })).json()) as { copy: ShownCopy | null }).copy?.id, card!.copyId);
    // Nothing of another session.
    assert.deepEqual(await (await w.shown({ sessionId: 'otra', path, id: card!.copyId! })).json(), { copy: null });
    for (const bad of [{ path }, { sessionId: id }, { sessionId: id, path, id: '../x' }, { sessionId: id, path, size: '-1' }, { sessionId: id, path, size: 'mucho' }]) {
      assert.equal((await w.shown(bad as unknown as Record<string, string>)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await w.post('/api/modules', { id: 'deliverables', on: false })).status, 200);
    const off = await w.shown({ sessionId: id, path, id: card!.copyId! });
    assert.equal(off.status, 404, 'module off: refused as every route of Entregables, and the card opens the original');
    assert.deepEqual(await off.json(), { error: 'module_disabled', module: 'deliverables' });
  } finally { await w.close(); }
});
