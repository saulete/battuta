import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Deliverables } from '../src/core/deliverables.ts';
import { LinkedCopies, LINKED_FILE, TurnTexts } from '../src/core/linked-copies.ts';
import { AcpTranslator } from '../src/engine/acp/translate.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import { copyName } from '../src/shared/backup-rules.ts';
import { writeBackup } from '../src/system/backup-write.ts';
import { stageBackup } from '../src/system/backup-read.ts';
import { applyPendingRestore, PENDING_FILE, STAGING_DIR } from '../src/system/restore-apply.ts';
import { KEY_RULES } from '../src/core/key-destinations.ts';
import { tempDir } from './helpers.ts';

const FAST = { log2N: 14, r: 8, p: 1, log2Chunk: 16 };
const PW = 'una frase larga';

/**
 * The files an assistant names in its answer as links or paths (not shown with show_file): at the end
 * of the turn Battuta keeps a copy of each one that is a document or a picture of the session's folder
 * or its project (its `.battuta-tmp/` too), within 20 MB and 20 a turn, never a secret. The chat opens
 * the original while it is there and that copy once it is gone. Made-up files only.
 */
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c40000000049454e44ae426082', 'hex');

async function world(o: { maxFile?: number; perTurn?: number; looks?: number; noted?: number; maxBytes?: number } = {}) {
  const t = await tempDir();
  const proj = await realpath(await mkdir(join(t.dir, 'proj'), { recursive: true }).then(() => join(t.dir, 'proj')));
  const cwd = join(proj, 'web');
  const home = join(t.dir, 'home');
  await mkdir(join(cwd, '.battuta-tmp'), { recursive: true });
  await mkdir(join(proj, 'docs'), { recursive: true });
  await mkdir(join(proj, 'src'), { recursive: true });
  await mkdir(join(t.dir, 'otro'), { recursive: true });
  await writeFile(join(cwd, '.battuta-tmp', 'informe.md'), '# Informe\n');
  await writeFile(join(cwd, '.battuta-tmp', 'g.png'), PNG);
  await writeFile(join(proj, 'docs', 'plan.md'), '# Plan\n');
  await writeFile(join(proj, 'src', 'app.ts'), 'export {};\n');
  await writeFile(join(cwd, '.battuta-tmp', 'contraseñas.md'), 'clave\n');
  await writeFile(join(t.dir, 'otro', 'fuera.md'), '# Fuera\n');
  let now = Date.UTC(2026, 10, 21, 12);
  const removed: string[] = [];
  const d = new Deliverables({ home, now: () => now });
  await d.load();
  const linked = new LinkedCopies({
    home, deliverables: d, forbidden: [], now: () => now, remove: async (abs) => { removed.push(abs); await rm(abs); },
    ...(o.maxFile !== undefined ? { maxFile: o.maxFile } : {}), ...(o.perTurn !== undefined ? { perTurn: o.perTurn } : {}),
    ...(o.looks !== undefined ? { looks: o.looks } : {}), ...(o.noted !== undefined ? { noted: o.noted } : {}), ...(o.maxBytes !== undefined ? { maxBytes: o.maxBytes } : {}),
  });
  await linked.load();
  const turn = (text: string, msg = 'm1', sessionId = 's1', cards?: string[]) => linked.keepTurn({ sessionId, cwd, projectPath: proj, messages: [{ id: msg, text }], ...(cards ? { cards } : {}) });
  return { ...t, proj, cwd, home, d, linked, turn, removed, later: (days: number) => { now += days * 86_400_000; } };
}

test('at the end of a turn: a copy of each document or picture the answer names, of the folder or its project', async () => {
  const w = await world();
  try {
    const kept = await w.turn([
      'Listo: [el informe](.battuta-tmp/informe.md), la ![gráfica](.battuta-tmp/g.png) y el plan en `../docs/plan.md`.',
      'Código: src/app.ts:4 y `../src/app.ts`. Fuera: `../../otro/fuera.md`. Ejemplo: `informes/parte-AAAA-MM-DD.md`.',
      'Secreto: `.battuta-tmp/contraseñas.md`. Una carpeta: `.battuta-tmp/`.',
    ].join('\n'));
    assert.equal(kept, 3, 'the report, the picture and the plan');
    const at = (ref: string) => w.linked.find({ sessionId: 's1', msg: 'm1', ref });
    for (const [ref, abs] of [['.battuta-tmp/informe.md', join(w.cwd, '.battuta-tmp', 'informe.md')], ['.battuta-tmp/g.png', join(w.cwd, '.battuta-tmp', 'g.png')], ['../docs/plan.md', join(w.proj, 'docs', 'plan.md')]] as const) {
      const e = at(ref);
      assert.equal(e?.path, abs, ref);
      assert.ok(e?.copy, ref);
    }
    // Code, outside the project, a made-up name or a folder: nothing is resolved nor copied.
    for (const ref of ['src/app.ts', '../src/app.ts', '../../otro/fuera.md', 'informes/parte-AAAA-MM-DD.md', '.battuta-tmp/']) assert.equal(at(ref), null, ref);
    // A secret: remembered without a copy, with why.
    assert.deepEqual([at('.battuta-tmp/contraseñas.md')?.copy, at('.battuta-tmp/contraseñas.md')?.why], [undefined, 'secret']);
    // Nothing of this in Entregables: not a row, not a record, not «Nuevo» in Te toca.
    assert.equal(w.d.marked().length, 0);
    assert.deepEqual(await readdir(join(w.home, 'deliverables', '.records')).catch(() => []), []);
  } finally { await w.cleanup(); }
});

test('the original deleted after the turn: its copy stays, with the bytes it had when it was named', async () => {
  const w = await world();
  try {
    await w.turn('Mira [el informe](.battuta-tmp/informe.md).');
    await rm(join(w.cwd, '.battuta-tmp'), { recursive: true });
    const e = w.linked.find({ sessionId: 's1', msg: 'm1', ref: '.battuta-tmp/informe.md' })!;
    assert.equal(await readFile(w.linked.copyPath(e)!, 'utf8'), '# Informe\n');
    // Read again from disk after a restart: the same.
    const again = new LinkedCopies({ home: w.home, deliverables: w.d, forbidden: [], remove: async () => {} });
    await again.load();
    assert.equal(again.find({ sessionId: 's1', msg: 'm1', ref: '.battuta-tmp/informe.md' })?.copy?.file, e.copy!.file);
    // Only that session's: another session asking for the same words finds nothing.
    assert.equal(w.linked.find({ sessionId: 's2', msg: 'm1', ref: '.battuta-tmp/informe.md' }), null);
  } finally { await w.cleanup(); }
});

test('the limits: 20 MB a file, so many a turn, and the same content copied once', async () => {
  const w = await world({ maxFile: 8, perTurn: 2 });
  try {
    await writeFile(join(w.cwd, '.battuta-tmp', 'a.md'), 'aaa');
    await writeFile(join(w.cwd, '.battuta-tmp', 'b.md'), 'bbb');
    await writeFile(join(w.cwd, '.battuta-tmp', 'c.md'), 'ccc');
    await writeFile(join(w.cwd, '.battuta-tmp', 'grande.md'), 'más de ocho bytes');
    await w.turn('`.battuta-tmp/grande.md` `.battuta-tmp/a.md` `.battuta-tmp/b.md` `.battuta-tmp/c.md`');
    const why = (ref: string) => { const e = w.linked.find({ sessionId: 's1', msg: 'm1', ref }); return e ? (e.copy ? 'kept' : e.why) : null; };
    assert.deepEqual(['grande', 'a', 'b', 'c'].map((n) => why(`.battuta-tmp/${n}.md`)), ['too-big', 'kept', 'kept', 'limit']);
    // Named again in another message with the same content: no second file.
    await w.turn('Otra vez `.battuta-tmp/a.md`.', 'm2');
    const one = w.linked.find({ sessionId: 's1', msg: 'm1', ref: '.battuta-tmp/a.md' })!.copy!.file;
    assert.equal(w.linked.find({ sessionId: 's1', msg: 'm2', ref: '.battuta-tmp/a.md' })!.copy!.file, one);
    const files = (await readdir(join(w.home, 'deliverables', one.split('/')[0]!))).filter((n) => !n.startsWith('.'));
    assert.equal(files.length, 2, files.join(', '));
  } finally { await w.cleanup(); }
});

test('copies past the History\'s days go, unless Entregables keeps the same file', async () => {
  const w = await world();
  try {
    await w.turn('[el informe](.battuta-tmp/informe.md) y ![g](.battuta-tmp/g.png)');
    // The picture is also shown with show_file: Entregables keeps it, under its own row.
    const { record } = await w.d.keep({ path: join(w.cwd, '.battuta-tmp', 'g.png'), sessionId: 's1', cwd: w.cwd, projectPath: w.proj, caption: 'g' });
    w.later(91);
    assert.equal(await w.linked.expire({ days: 90 }), 2);
    assert.equal(w.linked.find({ sessionId: 's1', msg: 'm1', ref: '.battuta-tmp/informe.md' }), null);
    assert.equal(w.removed.length, 1, 'only the report\'s file: the picture\'s is Entregables\' too');
    assert.ok(w.d.copyPath(record));
    assert.match(await readFile(join(w.home, LINKED_FILE), 'utf8'), /"items": \[\]/);
  } finally { await w.cleanup(); }
});

test('a file unchanged since its copy (same size and time) is not read nor copied again, turn after turn', async () => {
  const w = await world();
  try {
    let copies = 0;
    const keepOutside = w.d.keepOutside.bind(w.d);
    w.d.keepOutside = (x) => { copies++; return keepOutside(x); };
    await w.turn('[el informe](.battuta-tmp/informe.md)', 'm1');
    await w.turn('Otra vez [el informe](.battuta-tmp/informe.md)', 'm2');
    await w.turn('Y otra `.battuta-tmp/informe.md`', 'm3');
    assert.equal(copies, 1, 'read and copied once');
    const one = w.linked.find({ sessionId: 's1', msg: 'm1', ref: '.battuta-tmp/informe.md' })!.copy!.file;
    assert.equal(w.linked.find({ sessionId: 's1', msg: 'm3', ref: '.battuta-tmp/informe.md' })!.copy!.file, one);
    // Changed: copied again.
    await writeFile(join(w.cwd, '.battuta-tmp', 'informe.md'), '# Informe v2\n');
    await w.turn('Cambiado: `.battuta-tmp/informe.md`', 'm4');
    assert.equal(copies, 2);
  } finally { await w.cleanup(); }
});

test('the person\'s budget of bytes: past it, no new copy, remembered as «budget»', async () => {
  const w = await world({ maxBytes: 12 });
  try {
    await w.turn('`.battuta-tmp/informe.md` `.battuta-tmp/g.png`');
    const at = (ref: string) => w.linked.find({ sessionId: 's1', msg: 'm1', ref });
    assert.ok(at('.battuta-tmp/informe.md')?.copy, 'the first fits');
    assert.deepEqual([at('.battuta-tmp/g.png')?.copy, at('.battuta-tmp/g.png')?.why], [undefined, 'budget']);
  } finally { await w.cleanup(); }
});

test('the days are clamped as Historial\'s: a huge number or none never empties nor keeps for ever wrongly', async () => {
  const w = await world();
  try {
    await w.turn('[el informe](.battuta-tmp/informe.md)');
    w.later(91);
    assert.equal(await w.linked.expire({ days: Number.POSITIVE_INFINITY }), 0, 'not a number: nothing goes');
    assert.equal(await w.linked.expire({ days: 1e12 }), 0, 'clamped to Historial\'s most days');
    assert.equal(await w.linked.expire({ days: 0 }), 1, 'at least one day');
  } finally { await w.cleanup(); }
});

test('a session deleted: its entries go, and their copies to the trash unless Entregables uses them', async () => {
  const w = await world();
  try {
    await w.turn('[el informe](.battuta-tmp/informe.md)');
    await w.turn('[el informe](.battuta-tmp/informe.md)', 'm1', 's2');
    await w.turn('![g](.battuta-tmp/g.png)', 'm2', 's1');
    assert.equal(await w.linked.forget('s1'), 2);
    assert.equal(w.linked.find({ sessionId: 's1', msg: 'm1', ref: '.battuta-tmp/informe.md' }), null);
    assert.ok(w.linked.find({ sessionId: 's2', msg: 'm1', ref: '.battuta-tmp/informe.md' })?.copy, 'another session\'s stays, and so does the file it uses');
    assert.equal(w.removed.length, 1, 'only the picture, which nobody else uses');
  } finally { await w.cleanup(); }
});

test('never through a link out of the folder, nor inside .git', async () => {
  const w = await world();
  try {
    await symlink(join(w.dir, 'otro', 'fuera.md'), join(w.cwd, '.battuta-tmp', 'enlace.md'));
    await mkdir(join(w.proj, '.git'), { recursive: true });
    await writeFile(join(w.proj, '.git', 'notas.md'), 'git\n');
    assert.equal(await w.turn('`.battuta-tmp/enlace.md` y `../.git/notas.md`'), 0);
    assert.equal(w.linked.find({ sessionId: 's1', msg: 'm1', ref: '.battuta-tmp/enlace.md' }), null);
    assert.equal(w.linked.find({ sessionId: 's1', msg: 'm1', ref: '../.git/notas.md' }), null);
  } finally { await w.cleanup(); }
});

test('the limits of a turn: so many paths looked at, so many remembered without a copy, and no message without an id', async () => {
  const w = await world({ perTurn: 1, looks: 3, noted: 1 });
  try {
    for (const n of ['a', 'b', 'c', 'd']) await writeFile(join(w.cwd, '.battuta-tmp', `${n}.md`), n);
    await w.turn('`.battuta-tmp/a.md` `.battuta-tmp/b.md` `.battuta-tmp/c.md` `.battuta-tmp/d.md`');
    const why = (n: string) => { const e = w.linked.find({ sessionId: 's1', msg: 'm1', ref: `.battuta-tmp/${n}.md` }); return e ? (e.copy ? 'kept' : e.why) : null; };
    assert.deepEqual(['a', 'b', 'c', 'd'].map(why), ['kept', 'limit', null, null], 'one copy, one remembered, the fourth never looked at');
    assert.equal(await w.linked.keepTurn({ sessionId: 's1', cwd: w.cwd, projectPath: w.proj, messages: [{ id: '', text: '`.battuta-tmp/informe.md`' }] }), 0);
  } finally { await w.cleanup(); }
});

test('Entregables never throws away a file a link of the chat uses: an expired automatic version keeps it', async () => {
  const t = await tempDir();
  try {
    const proj = await realpath(await mkdir(join(t.dir, 'proj'), { recursive: true }).then(() => join(t.dir, 'proj')));
    const home = join(t.dir, 'home');
    let now = Date.UTC(2026, 10, 21, 12);
    let linkedRef: LinkedCopies | null = null;
    const trashed: string[] = [];
    const d = new Deliverables({ home, now: () => (now += 1000), alsoUses: (f) => linkedRef?.uses(f) ?? false, toTrashAll: async (all) => { trashed.push(...all); for (const f of all) await rm(f, { force: true }); return 'entry'; } });
    await d.load();
    const linked = new LinkedCopies({ home, deliverables: d, forbidden: [], now: () => now, remove: async () => {} });
    await linked.load();
    linkedRef = linked;
    const file = join(proj, 'informe.md');
    await writeFile(file, 'A');
    const { record } = await d.keep({ path: file, sessionId: 's1', cwd: proj, projectPath: proj, caption: '' });
    await writeFile(file, 'BB');
    const auto = (await d.capture(record.id, { by: 's1' })).record!;
    await writeFile(file, 'CCC');
    await d.capture(auto.id, { by: 's1' });
    // The chat named the version B, now only in its automatic row's file.
    await writeFile(join(proj, 'b.md'), 'BB');
    await linked.keepTurn({ sessionId: 's1', cwd: proj, projectPath: proj, messages: [{ id: 'm1', text: '`b.md`' }] });
    const used = linked.find({ sessionId: 's1', msg: 'm1', ref: 'b.md' })!.copy!.file;
    assert.equal(used, auto.copy!.file, 'the link reuses the automatic version\'s file');
    now += 100 * 86_400_000;
    await d.expireAuto({ days: 90 });
    assert.ok(!d.marked().some((r) => r.id === auto.id), 'the automatic row expired');
    assert.ok(await readFile(linked.copyPath(linked.find({ sessionId: 's1', msg: 'm1', ref: 'b.md' })!)!, 'utf8'), 'its file stays for the link');
    assert.ok(!trashed.some((f) => f.endsWith(used.split('/')[1]!)));
  } finally { await t.cleanup(); }
});

test('a backup with linked-copies.json restores the links of the chat with their copies', async () => {
  const w = await world();
  try {
    await w.turn('[el informe](.battuta-tmp/informe.md)');
    const before = w.linked.find({ sessionId: 's1', msg: 'm1', ref: '.battuta-tmp/informe.md' })!;
    const out = join(w.dir, 'copias');
    await mkdir(out, { recursive: true });
    const claude = join(w.dir, 'claude');
    await mkdir(claude, { recursive: true });
    const r = await writeBackup({
      dataHome: w.home, claudeHome: claude, locateTranscript: async () => ({ error: 'not-found' as const }), withSettings: true,
      sessions: [], password: PW, folder: out, name: copyName(new Date(2026, 0, 1, 3, 0)), version: '1.0.0', params: FAST,
    });
    // After the copy: the entries and the copies are lost.
    await w.linked.forget('s1');
    await rm(join(w.home, 'deliverables'), { recursive: true, force: true });
    await stageBackup({ file: r.file, password: PW, staging: join(w.home, STAGING_DIR, 'abc123'), version: '1.0.0', free: async () => 1e12 });
    await writeFile(join(w.home, PENDING_FILE), JSON.stringify({ version: 1, id: 'abc123', at: Date.now() }));
    assert.ok(await applyPendingRestore({ dataHome: w.home, claudeHome: claude, withSettings: true, keyRules: KEY_RULES }));
    const d = new Deliverables({ home: w.home });
    await d.load();
    const again = new LinkedCopies({ home: w.home, deliverables: d, forbidden: [], remove: async () => {} });
    await again.load();
    const e = again.find({ sessionId: 's1', msg: 'm1', ref: '.battuta-tmp/informe.md' });
    assert.equal(e?.copy?.file, before.copy!.file);
    assert.equal(await readFile(again.copyPath(e!)!, 'utf8'), '# Informe\n');
  } finally { await w.cleanup(); }
});

test('OpenCode resuming tells its conversation again: those old answers are not this turn\'s, nothing of them is copied', () => {
  const events: EngineEvent[] = [];
  const t = new AcpTranslator((e) => events.push(e), () => 0, 'rec');
  // session/load: the agent tells the old conversation again.
  t.replaying = true;
  t.update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'hazme el informe' } } as never);
  t.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Listo: [el informe viejo](.battuta-tmp/viejo.md)' } } as never);
  t.endReplay();
  // The turn of now.
  t.startTurn();
  t.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Aquí está [el nuevo](.battuta-tmp/nuevo.md)' } } as never);
  t.endTurn('end_turn');
  const texts = new TurnTexts();
  const ended = events.map((e) => texts.observe('s1', e)).filter(Boolean);
  assert.equal(ended.length, 1, 'one turn ended');
  assert.deepEqual(ended[0]!.messages.map((m) => m.text), ['Aquí está [el nuevo](.battuta-tmp/nuevo.md)']);
  assert.ok(events.some((e) => e.type === 'assistant' && e.replay), 'the told-again answer is marked');
});

test('a turn that ends without a result (the process closed) leaves nothing for the next one', () => {
  const texts = new TurnTexts();
  const said = (text: string, messageId = 'm1'): EngineEvent => ({ type: 'assistant', messageId, parentToolUseId: null, blocks: [{ kind: 'text', text }] });
  texts.observe('s1', said('[viejo](a.md)'));
  texts.observe('s1', { type: 'closed', reason: 'error' });
  texts.observe('s1', said('[nuevo](b.md)', 'm2'));
  texts.observe('s1', said('sin id', ''));
  const ended = texts.observe('s1', { type: 'result', ok: true, subtype: 'success', text: '', durationMs: 1, turnCostUsd: 0 } as EngineEvent);
  assert.deepEqual(ended?.messages.map((m) => m.id), ['m2']);
});

test('the cards of a turn, as the chat reads them, any assistant alike: a renamed call (OpenCode) counts, another tool never', () => {
  const texts = new TurnTexts();
  const ev = (e: EngineEvent) => texts.observe('s1', e);
  const shown = (copy: string) => `shown: v2 session file 10 ${encodeURIComponent('.battuta-tmp/informe.md')}\ncopy: ${copy}\n`;
  ev({ type: 'assistant', messageId: 'm1', parentToolUseId: null, blocks: [
    { kind: 'tool_use', id: 't1', name: 'mcp__battuta__show_file', input: { path: '.battuta-tmp/informe.md', caption: 'x' } },
    { kind: 'tool_use', id: 't2', name: 'execute', input: { code: '…' } },
    { kind: 'tool_use', id: 't3', name: 'mcp__otro__show_file', input: { path: '.battuta-tmp/informe.md', caption: 'x' } },
  ] });
  ev({ type: 'tool-result', toolUseId: 't1', text: shown('row-1'), isError: false });
  // OpenCode's wrapper, named Battuta's by its translator before its answer.
  ev({ type: 'tool-update', toolUseId: 't2', name: 'mcp__battuta__show_file', input: { path: '.battuta-tmp/g.png', caption: 'y', via: 'execute' } });
  ev({ type: 'tool-result', toolUseId: 't2', text: shown('row-2'), isError: false });
  ev({ type: 'tool-result', toolUseId: 't3', text: shown('row-3'), isError: false });
  ev({ type: 'assistant', messageId: 'm2', parentToolUseId: null, blocks: [{ kind: 'text', text: '[el informe](.battuta-tmp/informe.md)' }] });
  const ended = ev({ type: 'result', ok: true, subtype: 'success', text: '', durationMs: 1, turnCostUsd: 0 } as EngineEvent);
  assert.deepEqual(ended?.cards, ['row-1', 'row-2']);
  // The next turn starts with none.
  ev({ type: 'assistant', messageId: 'm3', parentToolUseId: null, blocks: [{ kind: 'text', text: 'otra' }] });
  assert.deepEqual(ev({ type: 'result', ok: true, subtype: 'success', text: '', durationMs: 1, turnCostUsd: 0 } as EngineEvent)?.cards, []);
});

test('a file a card of the turn showed: its entry names the card\'s row, no copy of its own; a card of another session never counts', async () => {
  const w = await world();
  try {
    const mine = await w.d.keep({ path: join(w.cwd, '.battuta-tmp', 'informe.md'), sessionId: 's1', cwd: w.cwd, projectPath: w.proj, caption: 'x' });
    const theirs = await w.d.keep({ path: join(w.cwd, '.battuta-tmp', 'g.png'), sessionId: 's2', cwd: w.cwd, projectPath: w.proj, caption: 'y' });
    const kept = await w.turn('[el informe](.battuta-tmp/informe.md) ![g](.battuta-tmp/g.png)', 'm1', 's1', [mine.record.id, theirs.record.id]);
    assert.equal(kept, 1, 'only the picture was copied: the card of another session is not this one\'s');
    const e = w.linked.find({ sessionId: 's1', msg: 'm1', ref: '.battuta-tmp/informe.md' });
    assert.deepEqual([e?.card, e?.copy], [mine.record.id, undefined]);
    const g = w.linked.find({ sessionId: 's1', msg: 'm1', ref: '.battuta-tmp/g.png' });
    assert.equal(g?.card, undefined);
    assert.ok(g?.copy);
  } finally { await w.cleanup(); }
});
