import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine, type FakeStep } from '../src/engine/fake.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { LinkedAnswer } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A link in an answer, over HTTP, with the fake engine standing for any assistant: the copy kept at
 * the end of the turn, the original while it is there, the copy once it is gone, and nothing with
 * Entregables off. Made-up files only.
 */
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c40000000049454e44ae426082', 'hex');

async function app(turns: Record<string, FakeStep[]> = {}) {
  const { dir, cleanup } = await tempDir();
  const work = await realpath(await mkdir(join(dir, 'informes', '.battuta-tmp'), { recursive: true }).then(() => join(dir, 'informes')));
  await writeFile(join(work, '.battuta-tmp', 'informe.md'), '# Informe\n');
  await writeFile(join(work, '.battuta-tmp', 'g.png'), PNG);
  const engine = new FakeEngine({ turns: { informe: [{ text: 'Listo: [el informe](.battuta-tmp/informe.md) y ![la gráfica](.battuta-tmp/g.png).' }], ...turns } });
  const a = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  const linked = (q: Record<string, string>) => get(`/api/deliverables/linked?${new URLSearchParams(q)}`);
  await post('/api/projects', { path: work });
  return { work, post, get, linked, close: async () => { await a.close(); await cleanup(); } };
}

test('a link in an answer: the original while it is there, the copy of the end of the turn once it is gone', async () => {
  const w = await app();
  try {
    const { id } = (await (await w.post('/api/sessions', { cwd: w.work, text: 'informe', permissionMode: 'default' })).json()) as { id: string };
    let msg = '';
    await until(async () => {
      const items = ((await (await w.get(`/api/sessions/${id}`)).json()) as { items: ChatItem[] }).items;
      const said = items.find((i) => i.kind === 'assistant' && i.text.includes('informe'));
      msg = said ? said.id.split('#')[0]! : '';
      return !!msg && items.some((i) => i.kind === 'turn');
    });
    const ask = async (ref: string) => (await (await w.linked({ sessionId: id, msg, ref })).json()) as LinkedAnswer;
    // Kept at the end of the turn: the original is there, so it is the one that opens.
    await until(async () => !!(await ask('.battuta-tmp/informe.md')).copy && !!(await ask('.battuta-tmp/g.png')).copy);
    const there = await ask('.battuta-tmp/informe.md');
    assert.deepEqual([there.exists, there.at], [true, join(w.work, '.battuta-tmp', 'informe.md')]);
    await rm(join(w.work, '.battuta-tmp'), { recursive: true });
    for (const [ref, bytes] of [['.battuta-tmp/informe.md', Buffer.from('# Informe\n')], ['.battuta-tmp/g.png', PNG]] as const) {
      const gone = await ask(ref);
      assert.equal(gone.exists, false, ref);
      const view = await w.get(`/api/panel/deliverable/${encodeURIComponent(gone.copy!.open.id)}/fs/raw?path=${encodeURIComponent(gone.copy!.open.path)}`);
      assert.equal(view.status, 200, ref);
      assert.deepEqual(Buffer.from(await view.arrayBuffer()), bytes, ref);
    }
    // A file outside the session's folder and its project: not this answer's to tell, never «gone».
    const outside = join(w.work, '..', 'fuera.md');
    await writeFile(outside, 'fuera');
    const far = await ask(outside);
    assert.deepEqual([far.exists, far.reason, far.copy], [false, 'outside', null]);
    // A path the answer never named in that message, found nowhere: «not found», never «no longer there».
    const never = await ask('.battuta-tmp/otro.md');
    assert.deepEqual([never.exists, never.copy, never.reason], [false, null, 'not-found']);
    // A path written from another project of the person's (`research/referencia/x.md` from a session of
    // another project): found in that project, and opened there.
    const research = await realpath(await mkdir(join(w.work, '..', 'research', 'referencia'), { recursive: true }).then(() => join(w.work, '..', 'research')));
    await writeFile(join(research, 'referencia', 'catalogo.md'), '# Catálogo\n');
    assert.ok((await w.post('/api/projects', { path: research })).ok);
    const other = await ask('research/referencia/catalogo.md');
    assert.deepEqual([other.exists, other.at, other.reason], [true, join(research, 'referencia', 'catalogo.md'), undefined]);
    // A project's name with a path that is not in it: still «not found».
    assert.equal((await ask('research/referencia/nada.md')).reason, 'not-found');
    // Two projects of the person's with that folder name, both with the file: no guess, it says where.
    const twin = await realpath(await mkdir(join(w.work, '..', 'otra', 'research', 'referencia'), { recursive: true }).then(() => join(w.work, '..', 'otra', 'research')));
    await writeFile(join(twin, 'referencia', 'catalogo.md'), '# Otro catálogo\n');
    assert.ok((await w.post('/api/projects', { path: twin })).ok);
    const both = await ask('research/referencia/catalogo.md');
    assert.deepEqual([both.exists, both.reason, [...(both.places ?? [])].sort()], [false, 'ambiguous', [join(research, 'referencia', 'catalogo.md'), join(twin, 'referencia', 'catalogo.md')].sort()]);
    // A folder of that name in the session's own folder: that one, never another project's.
    await mkdir(join(w.work, 'research'));
    assert.equal((await ask('research/referencia/catalogo.md')).reason, 'not-found');
    // A folder that is not a project of the person's, however it is named: never looked at.
    await mkdir(join(w.work, '..', 'suelta', 'referencia'), { recursive: true });
    await writeFile(join(w.work, '..', 'suelta', 'referencia', 'x.md'), 'x');
    assert.equal((await ask('suelta/referencia/x.md')).reason, 'not-found');
    // Another session's message: nothing of this one.
    assert.equal(((await (await w.linked({ sessionId: 'otra', msg, ref: '.battuta-tmp/informe.md' })).json()) as LinkedAnswer).copy, null);
    // A bad question is refused.
    for (const bad of [{ sessionId: id, msg }, { sessionId: id, ref: 'a.md' }, { sessionId: id, msg, ref: 'a\u0000.md' }] as Record<string, string>[]) assert.equal((await w.linked(bad)).status, 400, JSON.stringify(bad));
    // Entregables off: refused as every route of the module; the page opens the original as before.
    assert.equal((await w.post('/api/modules', { id: 'deliverables', on: false })).status, 200);
    assert.equal((await w.linked({ sessionId: id, msg, ref: '.battuta-tmp/informe.md' })).status, 404);
  } finally { await w.close(); }
});

test('a file with a card in the same turn: its link opens the card\'s copy, the version shown, never a copy of its own', async () => {
  const b64 = (t: string) => Buffer.from(t).toString('base64');
  const w = await app({
    tarjeta: [
      { show: { path: '.battuta-tmp/informe.md', caption: 'El informe' } },
      // Changed after the card, before the turn ends: the link still opens what the card showed.
      { files: { '.battuta-tmp/informe.md': b64('# Informe cambiado\n') } },
      { text: 'Lo tienes en [el informe](.battuta-tmp/informe.md) y en [las claves](.battuta-tmp/contraseñas.md).' },
    ],
  });
  try {
    await writeFile(join(w.work, '.battuta-tmp', 'contraseñas.md'), 'nada\n');
    const { id } = (await (await w.post('/api/sessions', { cwd: w.work, text: 'tarjeta', permissionMode: 'default' })).json()) as { id: string };
    let msg = '';
    let cardCopy = '';
    await until(async () => {
      const items = ((await (await w.get(`/api/sessions/${id}`)).json()) as { items: ChatItem[] }).items;
      const said = items.find((i) => i.kind === 'assistant' && i.text.includes('Lo tienes'));
      const card = items.find((i) => i.kind === 'tool' && i.name === 'mcp__battuta__show_file' && i.result);
      cardCopy = card?.kind === 'tool' ? /^copy: (\S+)$/m.exec(card.result!.text)?.[1] ?? '' : '';
      msg = said ? said.id.split('#')[0]! : '';
      return !!msg && !!cardCopy && items.some((i) => i.kind === 'turn');
    });
    const ask = async (ref: string) => (await (await w.linked({ sessionId: id, msg, ref })).json()) as LinkedAnswer;
    await until(async () => (await ask('.battuta-tmp/informe.md')).card === true);
    const a = await ask('.battuta-tmp/informe.md');
    assert.equal(a.copy?.id, cardCopy, 'the card\'s row');
    assert.equal(a.exists, true, 'the original is there, and still the card\'s copy is what opens');
    const view = await w.get(`/api/panel/deliverable/${encodeURIComponent(a.copy!.open.id)}/fs/raw?path=${encodeURIComponent(a.copy!.open.path)}`);
    assert.equal(await view.text(), '# Informe\n', 'the version the card showed');
    // A file without a card in the turn: as before (here a secret, never copied, the original opens).
    const other = await ask('.battuta-tmp/contraseñas.md');
    assert.equal(other.card, undefined);
    assert.equal(other.exists, true);
    // Entregables by a routine: by an id, a malformed one refused; a session that is no routine's run has none.
    assert.equal((await w.get('/api/deliverables?group=1&routine=a%20b')).status, 400);
    assert.deepEqual(((await (await w.get('/api/deliverables?group=1&routine=r1')).json()) as { delivered: unknown[] }).delivered, []);
  } finally { await w.close(); }
});

/** A turn's message that says `marker`, and the copies its cards kept, in order; once the turn ended. */
async function turnOf(w: Awaited<ReturnType<typeof app>>, id: string, marker: string, turns = 1): Promise<{ msg: string; cards: string[] }> {
  let out = { msg: '', cards: [] as string[] };
  await until(async () => {
    const items = ((await (await w.get(`/api/sessions/${id}`)).json()) as { items: ChatItem[] }).items;
    const said = items.find((i) => i.kind === 'assistant' && i.text.includes(marker));
    const cards = items.flatMap((i) => (i.kind === 'tool' && i.name === 'mcp__battuta__show_file' && i.result ? [/^copy: (\S+)$/m.exec(i.result.text)?.[1] ?? ''] : []));
    out = { msg: said ? said.id.split('#')[0]! : '', cards };
    return !!out.msg && items.filter((i) => i.kind === 'turn').length >= turns;
  });
  return out;
}

test('the same file shown twice in a turn (v1, edited, v2): its link opens the last card; a link of the next turn is that turn\'s own', async () => {
  const b64 = (t: string) => Buffer.from(t).toString('base64');
  const w = await app({
    versiones: [
      { show: { path: '.battuta-tmp/informe.md', caption: 'v1' } },
      { files: { '.battuta-tmp/informe.md': b64('# Informe v2\n') } },
      { show: { path: '.battuta-tmp/informe.md', caption: 'v2' } },
      { text: 'Mira [el informe](.battuta-tmp/informe.md).' },
    ],
    'otra vez': [{ text: 'Sigue en [el informe](.battuta-tmp/informe.md).' }],
  });
  try {
    const { id } = (await (await w.post('/api/sessions', { cwd: w.work, text: 'versiones', permissionMode: 'default' })).json()) as { id: string };
    const one = await turnOf(w, id, 'Mira');
    assert.equal(one.cards.length, 2);
    assert.notEqual(one.cards[0], one.cards[1], 'two versions, two rows');
    const ask = async (msg: string) => (await (await w.linked({ sessionId: id, msg, ref: '.battuta-tmp/informe.md' })).json()) as LinkedAnswer;
    await until(async () => (await ask(one.msg)).card === true);
    const a = await ask(one.msg);
    assert.equal(a.copy?.id, one.cards[1], 'the last card');
    const view = await w.get(`/api/panel/deliverable/${encodeURIComponent(a.copy!.open.id)}/fs/raw?path=${encodeURIComponent(a.copy!.open.path)}`);
    assert.equal(await view.text(), '# Informe v2\n');
    // The next turn names it with no card of its own: its link is as before, never the last turn's card.
    assert.equal((await w.post(`/api/sessions/${id}/messages`, { text: 'otra vez', mode: 'now' })).status, 202);
    const two = await turnOf(w, id, 'Sigue en', 2);
    // Before the end of the turn the newest copy Entregables keeps of that path answers; then that turn's own.
    await until(async () => { const x = await ask(two.msg); return !!x.copy && !one.cards.includes(x.copy.id); });
    const b = await ask(two.msg);
    assert.equal(b.card, undefined);
    assert.ok(!one.cards.includes(b.copy!.id), 'a copy of the end of that turn, not a card\'s row');
  } finally { await w.close(); }
});

test('a card without a copy (a secret name): its link in the same turn is as before; a card\'s copy in the trash with the original gone is said so', async () => {
  const w = await app({
    mezcla: [
      { show: { path: '.battuta-tmp/contraseñas.md', caption: 'Las claves' } },
      { show: { path: '.battuta-tmp/informe.md', caption: 'El informe' } },
      { text: 'Están en [las claves](.battuta-tmp/contraseñas.md) y [el informe](.battuta-tmp/informe.md).' },
    ],
  });
  try {
    await writeFile(join(w.work, '.battuta-tmp', 'contraseñas.md'), 'nada\n');
    const { id } = (await (await w.post('/api/sessions', { cwd: w.work, text: 'mezcla', permissionMode: 'default' })).json()) as { id: string };
    const { msg, cards } = await turnOf(w, id, 'Están en');
    assert.deepEqual([cards.length, cards[0]], [2, ''], 'the secret\'s card kept no copy');
    const ask = async (ref: string) => (await (await w.linked({ sessionId: id, msg, ref })).json()) as LinkedAnswer;
    await until(async () => (await ask('.battuta-tmp/informe.md')).card === true && !!(await ask('.battuta-tmp/contraseñas.md')).why);
    const secret = await ask('.battuta-tmp/contraseñas.md');
    assert.deepEqual([secret.card, secret.exists, secret.copy, secret.why], [undefined, true, null, 'secret'], 'as without a card');
    // The card's copy deleted from Entregables (in Battuta's trash) and the original gone: «in the trash», as the card says.
    assert.equal((await w.post('/api/deliverables/remove', { id: cards[1] })).status, 200);
    await rm(join(w.work, '.battuta-tmp', 'informe.md'));
    const trashed = await ask('.battuta-tmp/informe.md');
    assert.deepEqual([trashed.inTrash, trashed.exists, trashed.copy, trashed.card], [true, false, null, undefined]);
  } finally { await w.close(); }
});
