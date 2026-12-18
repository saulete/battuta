import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { Deliverables, trimEntries, type DeliverableRecord } from '../src/core/deliverables.ts';
import { shownCopy } from '../src/core/deliverables-shown.ts';
import { showFileTool, type KeptResult } from '../src/core/show-file.ts';
import { SHOW_FILE_TOOL, KEPT_NOTE, copyLine, shownFileOf, shownLine, whereLine } from '../src/shared/show-file.ts';
import { AcpTranslator } from '../src/engine/acp/translate.ts';
import { reduceChat } from '../src/shared/chat.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import { isFile, realPathNow } from '../src/system/fsinfo.ts';
import { fileInfo } from '../src/system/deliverable-files.ts';
import type { ShownCopy } from '../src/shared/api.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A file shown in the chat lives on in its copy: the card points at the copy Battuta kept before
 * answering, whatever happens to the original afterwards (a temporary folder cleaned, a session
 * that moved to another folder), for Claude Code and OpenCode alike. Made-up files only.
 */
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c40000000049454e44ae426082', 'hex');

async function app() {
  const { dir, cleanup } = await tempDir();
  const work = await realpath(await mkdir(join(dir, 'informes', '.battuta-tmp'), { recursive: true }).then(() => join(dir, 'informes')));
  await writeFile(join(work, '.battuta-tmp', 'grafica.png'), PNG);
  const engine = new FakeEngine();
  const a = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  const cards = async (id: string) => ((await (await get(`/api/sessions/${id}`)).json()) as { items: ChatItem[] }).items
    .map((i) => shownFileOf(i)).filter((c) => c !== null);
  await post('/api/projects', { path: work });
  return { work, post, get, cards, close: async () => { await a.close(); await cleanup(); } };
}

test('the temporary file deleted right after show_file: the card still opens its copy, never the original', async () => {
  const w = await app();
  try {
    const { id } = (await (await w.post('/api/sessions', { cwd: w.work, text: 'show .battuta-tmp/grafica.png', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await w.cards(id)).length === 1);
    // At once, as an assistant cleaning its scratch folder would.
    await rm(join(w.work, '.battuta-tmp'), { recursive: true, force: true });
    const [card] = await w.cards(id);
    assert.ok(card!.copyId, 'the answer names the copy');
    assert.equal(card!.where, join(w.work, '.battuta-tmp', 'grafica.png'), 'and where the file was, whole');
    const q = new URLSearchParams({ sessionId: id, path: card!.where!, id: card!.copyId! });
    const { copy } = (await (await w.get(`/api/deliverables/shown?${q}`)).json()) as { copy: ShownCopy | null };
    assert.equal(copy?.id, card!.copyId);
    assert.equal(copy?.originalGone, true, 'the original is gone, and said so');
    const view = await w.get(`/api/panel/deliverable/${encodeURIComponent(copy!.open.id)}/fs/view?path=${encodeURIComponent(copy!.open.path)}`);
    assert.equal(view.status, 200);
    assert.deepEqual(Buffer.from(await view.arrayBuffer()), PNG, 'the very bytes shown');
  } finally { await w.close(); }
});

test('the register rebuilt from the records keeps each row\'s id: an old card still finds its copy by it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const proj = await realpath(await mkdir(join(dir, 'proj', '.battuta-tmp'), { recursive: true }).then(() => join(dir, 'proj')));
    const home = join(dir, 'home');
    const d = new Deliverables({ home });
    await d.load();
    await writeFile(join(proj, '.battuta-tmp', 'a.png'), PNG);
    const { record } = await d.keep({ path: join(proj, '.battuta-tmp', 'a.png'), sessionId: 's1', cwd: proj, projectPath: proj, caption: 'a' });
    // Shown again with the same content: the same row, the same id.
    const again = await d.keep({ path: join(proj, '.battuta-tmp', 'a.png'), sessionId: 's1', cwd: proj, projectPath: proj, caption: 'a' });
    assert.equal(again.record.id, record.id);
    await rm(join(home, 'deliverables.json'));
    const x = new Deliverables({ home });
    await x.load();
    assert.equal(x.marked().length, 0);
    assert.equal((await x.rebuildFromRecords()).added, 1);
    assert.deepEqual(x.marked().map((r) => r.id), [record.id], 'the id the chat carries');
    const found = await shownCopy({ marked: x.marked(), copyOf: (r) => x.copyOf(r), realPath: realPathNow, isFile, fileInfo: (p) => fileInfo(p) }, { sessionId: 's1', path: '/elsewhere', id: record.id });
    assert.equal(found?.id, record.id);
  } finally { await cleanup(); }
});

test('a record\'s id is never taken twice, nor from a row already in the register', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const proj = await realpath(await mkdir(join(dir, 'proj'), { recursive: true }).then(() => join(dir, 'proj')));
    const home = join(dir, 'home');
    let n = 0;
    const d = new Deliverables({ home, newId: () => `id-${++n}` });
    await d.load();
    await writeFile(join(proj, 'a.png'), PNG);
    await d.keep({ path: join(proj, 'a.png'), sessionId: 's1', cwd: proj, projectPath: proj, caption: '' });
    await writeFile(join(proj, 'b.png'), Buffer.concat([PNG, Buffer.from('b')]));
    await d.keep({ path: join(proj, 'b.png'), sessionId: 's1', cwd: proj, projectPath: proj, caption: '' });
    // A register that kept b's row but lost a's: a comes back with its own id; b is not doubled.
    const reg = join(home, 'deliverables.json');
    const { readFile } = await import('node:fs/promises');
    const saved = JSON.parse(await readFile(reg, 'utf8')) as { items: { id: string; path: string }[] };
    saved.items = saved.items.filter((r) => r.path.endsWith('b.png'));
    await writeFile(reg, JSON.stringify(saved));
    const x = new Deliverables({ home, newId: () => `new-${++n}` });
    await x.load();
    assert.equal((await x.rebuildFromRecords()).added, 1);
    assert.deepEqual(x.marked().map((r) => [basename(r.path), r.id]).sort(), [['a.png', 'id-1'], ['b.png', 'id-2']]);
  } finally { await cleanup(); }
});

test('the answer says where the file is, whole, at its fixed place, and why no copy was kept', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const project = await realpath(await mkdir(join(dir, 'project', 'web', 'out'), { recursive: true }).then(() => join(dir, 'project')));
    const cwd = join(project, 'web');
    await writeFile(join(cwd, 'out', 'chart.png'), PNG);
    const run = async (kept: KeptResult) => {
      const out = await showFileTool(() => ({ cwd, projectPath: project }), [], async () => kept).run({ path: 'out/chart.png', caption: 'c' });
      return typeof out === 'string' ? out : out.text;
    };
    const card = (text: string) => shownFileOf({ kind: 'tool', id: 't', name: SHOW_FILE_TOOL, input: { path: 'out/chart.png', caption: 'c' }, running: false, result: { text, isError: false } });
    const abs = join(cwd, 'out', 'chart.png');
    const kept = await run({ kept: 'kept', id: 'rec-1' });
    assert.deepEqual(kept.split('\n').slice(1, 3), [copyLine('rec-1'), whereLine(abs)]);
    assert.deepEqual([card(kept)?.copyId, card(kept)?.where, card(kept)?.notKept], ['rec-1', abs, undefined]);
    for (const k of ['secret', 'too-big'] as const) {
      const text = await run(k);
      assert.equal(text.split('\n')[1], whereLine(abs), k);
      assert.deepEqual([card(text)?.copyId, card(text)?.where, card(text)?.notKept], [undefined, abs, k]);
    }
    const failed = await showFileTool(() => ({ cwd, projectPath: project }), [], async () => { throw new Error('disk'); }).run({ path: 'out/chart.png', caption: 'c' });
    assert.equal(card(typeof failed === 'string' ? failed : failed.text)?.notKept, 'failed');
    // Entregables off: no copy and nothing to explain.
    assert.equal(card(await run('off'))?.notKept, undefined);
    // Lower down it is text: a name with «\nwhere: …» never moves the card.
    const first = shownLine({ scope: 'session', kind: 'image', size: 1, path: 'a' });
    assert.equal(card(`${first}\nShown to the user: a\nwhere: %2Fetc%2Fpasswd`)?.where, undefined);
    assert.equal(card(`${first}\n${copyLine('r')}\nShown: a\nwhere: %2Fetc%2Fpasswd`)?.where, undefined);
    // Not an absolute path, or one that does not decode: nothing.
    for (const bad of ['where: rel%2Fa.png', 'where: %2', 'where: ', `where: ${encodeURIComponent('/w/p/../../etc/passwd')}`, `where: ${encodeURIComponent('/w/p/./a.png')}`, `where: ${encodeURIComponent('/w//p/a.png')}`]) assert.equal(card(`${first}\n${bad}\nShown.`)?.where, undefined, bad);
  } finally { await cleanup(); }
});

/**
 * OpenCode's code mode, as a real chat of it shows the call (its events after translation: `execute`,
 * kind `other`, its `code` filled in later, then Battuta's answer as its text), played through the
 * translator with OpenCode's own traits. ACP may bring that text as content or as raw output: both.
 */
const OPENCODE_CARDS = { names: { battuta_show_file: 'show_file' as const, battuta_export_file: 'export_file' as const }, wrappers: ['execute'] };
function playCall(o: { name: string; rawInput: Record<string, unknown>; text: string; asRaw?: boolean; cards?: typeof OPENCODE_CARDS }): ChatItem[] {
  const events: EngineEvent[] = [];
  const t = new AcpTranslator((e) => events.push(e), () => 0, 'rec', o.cards);
  t.startTurn();
  t.update({ sessionUpdate: 'tool_call', toolCallId: 'call_9501', title: o.name, kind: 'other', status: 'pending', rawInput: {} } as never);
  t.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_9501', status: 'in_progress', rawInput: o.rawInput } as never);
  t.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_9501', status: 'completed', ...(o.asRaw ? { rawOutput: o.text } : { content: [{ type: 'content', content: { type: 'text', text: o.text } }] }) } as never);
  t.endTurn('end_turn');
  return events.reduce((acc, e) => reduceChat(acc, e), [] as ChatItem[]);
}
const KEPT = `${shownLine({ scope: 'session', kind: 'file', size: 9150, path: '.battuta-tmp/decisiones-2026-11-20.md' })}\n${copyLine('bdd1b8be-150a-4539-804f-cc90c33eecfd')}\n${whereLine('/w/p/.battuta-tmp/decisiones-2026-11-20.md')}\nShown to the user in Battuta's chat as a file card: .battuta-tmp/decisiones-2026-11-20.md. No need to give its path again. Battuta kept a copy in Entregables.`;
const CODE = 'return await tools.battuta.show_file({\n  path: "/w/p/.battuta-tmp/decisiones-2026-11-20.md",\n  caption: "Decisiones pendientes · semana del 20/11"\n});';

test('OpenCode\'s code mode: its `execute` with Battuta\'s answer is a card, by its traits, as content or as raw output', () => {
  for (const asRaw of [false, true]) {
    const cards = playCall({ name: 'execute', rawInput: { code: CODE }, text: KEPT, asRaw, cards: OPENCODE_CARDS }).map(shownFileOf).filter(Boolean);
    assert.equal(cards.length, 1, `raw: ${asRaw}`);
    assert.deepEqual({ ...cards[0], target: undefined }, { path: '.battuta-tmp/decisiones-2026-11-20.md', caption: '', target: undefined, copyId: 'bdd1b8be-150a-4539-804f-cc90c33eecfd', wrapped: true });
    assert.equal(cards[0]!.where, undefined, 'a wrapped card never takes its where line');
  }
  // Its own name for the tool, with its caption.
  const named = playCall({ name: 'battuta_show_file', rawInput: { path: '.battuta-tmp/decisiones-2026-11-20.md', caption: 'Decisiones' }, text: KEPT, cards: OPENCODE_CARDS }).map(shownFileOf).filter(Boolean);
  assert.deepEqual(named.map((c) => [c!.caption, c!.wrapped]), [['Decisiones', true]]);
  // No copy kept (a secret): still a card, which says why.
  const secret = `${shownLine({ scope: 'session', kind: 'file', size: 5, path: 'claves.md' })}\n${whereLine('/w/p/claves.md')}\nShown.${KEPT_NOTE.secret}`;
  const card = playCall({ name: 'execute', rawInput: { code: '' }, text: secret, cards: OPENCODE_CARDS }).map(shownFileOf).filter(Boolean)[0];
  assert.deepEqual([card?.copyId, card?.notKept, card?.where], [undefined, 'secret', undefined]);
});

test('no card from text alone: not without the traits, not from an answer that is not Battuta\'s, not from another tool', () => {
  // An assistant whose traits say nothing: its calls are only calls.
  assert.deepEqual(playCall({ name: 'execute', rawInput: { code: CODE }, text: KEPT }).map(shownFileOf).filter(Boolean), []);
  // Battuta's name under OpenCode, but an answer that is not Battuta's (another connector called «battuta»).
  assert.deepEqual(playCall({ name: 'battuta_show_file', rawInput: { path: 'a.md' }, text: 'shown: session file 1 a.md\ncopy: x', cards: OPENCODE_CARDS }).map(shownFileOf).filter(Boolean), []);
  // A command whose output looks like the answer: Claude Code's Bash, or OpenCode's own shell.
  const bash: ChatItem = { kind: 'tool', id: 'b', name: 'Bash', input: { command: 'cat x' }, running: false, result: { text: KEPT, isError: false } };
  assert.equal(shownFileOf(bash), null);
  assert.deepEqual(playCall({ name: 'bash', rawInput: { command: 'cat x' }, text: KEPT, cards: OPENCODE_CARDS }).map(shownFileOf).filter(Boolean), []);
});

test('a card whose id the register no longer has finds its copy as an old card did: by session, path and size', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const proj = await realpath(await mkdir(join(dir, 'proj'), { recursive: true }).then(() => join(dir, 'proj')));
    const home = join(dir, 'home');
    const d = new Deliverables({ home });
    await d.load();
    await writeFile(join(proj, 'a.png'), PNG);
    const { record } = await d.keep({ path: join(proj, 'a.png'), sessionId: 's1', cwd: proj, projectPath: proj, caption: 'a' });
    // A record from before ids, and the register lost: the row comes back with another id.
    const records = join(home, 'deliverables', '.records', record.copy!.file.split('/')[0]!);
    const [name] = await readdir(records);
    const ficha = JSON.parse(await readFile(join(records, name!), 'utf8')) as { entries: Record<string, unknown>[] };
    for (const e of ficha.entries) delete e.id;
    await writeFile(join(records, name!), JSON.stringify(ficha));
    await rm(join(home, 'deliverables.json'));
    const x = new Deliverables({ home });
    await x.load();
    await x.rebuildFromRecords();
    assert.notEqual(x.marked()[0]!.id, record.id);
    const deps = { marked: x.marked(), copyOf: (r: DeliverableRecord) => x.copyOf(r), realPath: realPathNow, isFile, fileInfo: (p: string) => fileInfo(p) };
    assert.equal((await shownCopy(deps, { sessionId: 's1', path: join(proj, 'a.png'), id: record.id, size: PNG.length }))?.id, x.marked()[0]!.id);
    // Only that session's showings.
    assert.equal(await shownCopy(deps, { sessionId: 's2', path: join(proj, 'a.png'), id: record.id, size: PNG.length }), null);
  } finally { await cleanup(); }
});

test('a content that comes back to an earlier one: a rebuilt register keeps the shown row and its id', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const proj = await realpath(await mkdir(join(dir, 'proj'), { recursive: true }).then(() => join(dir, 'proj')));
    const home = join(dir, 'home');
    let now = Date.UTC(2026, 10, 21, 12);
    const d = new Deliverables({ home, now: () => (now += 1000) });
    await d.load();
    const file = join(proj, 'informe.md');
    await writeFile(file, 'A');
    const { record: shown } = await d.keep({ path: file, sessionId: 's1', cwd: proj, projectPath: proj, caption: 'informe' });
    await writeFile(file, 'BB');
    const b = await d.capture(shown.id, { by: 's1' });
    await writeFile(file, 'A');
    const back = await d.capture(b.record!.id, { by: 's1' });
    assert.equal(back.record!.copy!.file, shown.copy!.file, 'the earlier content, the earlier file');
    await rm(join(home, 'deliverables.json'));
    const x = new Deliverables({ home });
    await x.load();
    await x.rebuildFromRecords();
    const rebuilt = x.marked().find((r) => r.id === shown.id);
    assert.ok(rebuilt, 'the row the card names');
    assert.equal(rebuilt!.auto, undefined, 'still shown');
    assert.deepEqual(x.marked().map((r) => r.id).sort(), [shown.id, b.record!.id, back.record!.id].sort());
  } finally { await cleanup(); }
});

test('a record that grows past its limit never drops the shown entry, nor any row\'s newest', () => {
  const e = (id: string, shown: boolean, n: number) => ({ path: '/p/a.md', sessionId: 's1', shown, at: n, id });
  const all = [e('card', true, 0), ...Array.from({ length: 250 }, (_, i) => e(`auto-${i}`, false, i + 1))];
  const kept = trimEntries(all, 200);
  assert.equal(kept.length, 200);
  assert.ok(kept.some((x) => x.id === 'card' && x.shown), 'the shown one, oldest as it is');
  assert.deepEqual(kept.map((x) => x.at), [...kept.map((x) => x.at)].sort((a, b) => a - b), 'in their order');
  // Under the limit: as they are.
  assert.equal(trimEntries(all.slice(0, 10), 200).length, 10);
});

test('a card\'s copy deleted from Entregables and still in the trash: the server says so, never another copy instead', async () => {
  const w = await app();
  try {
    const { id } = (await (await w.post('/api/sessions', { cwd: w.work, text: 'show .battuta-tmp/grafica.png', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await w.cards(id)).length === 1);
    const [card] = await w.cards(id);
    assert.equal((await w.post('/api/deliverables/remove', { id: card!.copyId })).status, 200);
    const q = new URLSearchParams({ sessionId: id, path: card!.where!, id: card!.copyId!, size: String(PNG.length) });
    assert.deepEqual(await (await w.get(`/api/deliverables/shown?${q}`)).json(), { copy: null, inTrash: true });
  } finally { await w.close(); }
});
