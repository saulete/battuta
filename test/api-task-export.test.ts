import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { TaskProposals } from '../src/core/tasks/proposals.ts';
import { TaskService, TaskStore } from '../src/core/tasks/service.ts';
import { taskRoutes } from '../src/server/routes/tasks.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { FakeRunner } from './tasks-helpers.ts';
import { openPackage } from '../src/shared/office/package.ts';
import { readDocx } from '../src/shared/office/docx.ts';
import { tempDir } from './helpers.ts';
import type { TaskView } from '../src/shared/tasks.ts';

async function open(dir: string) {
  const home = `${dir}/home`;
  const app = await createApp({ env: { HOME: `${dir}/user`, BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: `${dir}/claude`, PATH: process.env.PATH, BATTUTA_SECRETS: 'env', LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    app,
    post: (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) }),
    get: (path: string) => fetch(`${base}${path}`, { headers: h }),
  };
}

const textOfDoc = async (bytes: Uint8Array): Promise<string> => {
  const doc = await readDocx(openPackage(bytes));
  return doc.blocks.map((b) => (b.kind === 'p'
    ? b.inl.map((i) => ('text' in i ? i.text : i && 'br' in i ? '\n' : '')).join('')
    : b.rows.map((r) => r.map((c) => c.blocks.map((x) => (x.kind === 'p' ? x.inl.map((i) => ('text' in i ? i.text : '')).join('') : '')).join('')).join(' | ')).join('\n'))).join('\n');
};

/** Every file under `root`, with its size and content hash: what an export must leave untouched. */
async function snapshot(root: string, rel = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(join(root, rel), { withFileTypes: true })) {
    const at = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(out, await snapshot(root, at));
    else if (entry.isFile()) {
      const bytes = await readFile(join(root, at));
      out[at] = `${bytes.byteLength}:${createHash('sha256').update(bytes).digest('hex')}`;
    }
  }
  return out;
}

const inZone = (at: number, timeZone: string): string => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(at));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
};
const inUtc = (at: number): string => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

test('GET /api/tasks/:id/export?to=docx: the existing Word converter returns the task document, in Spanish or English, and never writes files', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    const added = await c.post('/api/tasks', { text: 'Revisar "contrato" / año', brief: 'El **encargo** con detalle', criteria: '- [ ] Cifra firmada' });
    assert.equal(added.status, 200);
    const task = (await added.json()) as TaskView;
    const detail = (await (await c.get(`/api/tasks/${task.id}`)).json()) as { events: { action: string; at: number }[] };
    const created = detail.events.find((e) => e.action === 'created')!.at;
    const slice = await c.post(`/api/tasks/${task.id}/slices`, { text: 'Primer paso' });
    assert.equal(slice.status, 200);
    const before = await snapshot(dir);

    const res = await c.get(`/api/tasks/${task.id}/export?to=docx&lang=es`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/octet-stream');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const disposition = decodeURIComponent(res.headers.get('content-disposition') ?? '');
    assert.match(disposition, /^attachment; filename\*=UTF-8''tarea-revisar-contrato-ano-\d{4}-\d{2}-\d{2}\.docx$/);
    assert.equal(res.headers.get('x-battuta-export-notes'), '');
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.equal(bytes[0], 0x50, 'a zip/docx package');
    const text = await textOfDoc(bytes);
    for (const bit of ['Revisar "contrato" / año', 'Etapa:', 'Por empezar', 'Encargo', 'El encargo con detalle', 'Criterio de aceptación', 'Cifra firmada', 'Entrega', 'Sin entrega.', 'Subtareas (1)', 'Primer paso', 'Historial', 'Creada', 'la persona', `${inUtc(created)} · Creada`]) {
      assert.ok(text.includes(bit), `the Word document includes ${JSON.stringify(bit)}:\n${text}`);
    }

    const madrid = await c.get(`/api/tasks/${task.id}/export?to=docx&lang=es&tz=${encodeURIComponent('Europe/Madrid')}`);
    assert.equal(madrid.status, 200);
    assert.ok((await textOfDoc(new Uint8Array(await madrid.arrayBuffer()))).includes(`${inZone(created, 'Europe/Madrid')} · Creada`), 'the Word history uses the page time zone');
    const invalidZone = await c.get(`/api/tasks/${task.id}/export?to=docx&lang=es&tz=Not%2FAZone`);
    assert.equal(invalidZone.status, 200, 'an invalid time zone still exports');
    assert.ok((await textOfDoc(new Uint8Array(await invalidZone.arrayBuffer()))).includes(`${inUtc(created)} · Creada`), 'an invalid time zone falls back to labelled UTC');

    const english = await c.get(`/api/tasks/${task.id}/export?to=docx&lang=en`);
    assert.equal(english.status, 200);
    const englishText = await textOfDoc(new Uint8Array(await english.arrayBuffer()));
    for (const bit of ['Stage:', 'To start', 'Brief', 'Acceptance criteria', 'Delivery', 'Subtasks (1)', 'History']) {
      assert.ok(englishText.includes(bit), `English Word document includes ${JSON.stringify(bit)}:\n${englishText}`);
    }
    assert.deepEqual(await snapshot(dir), before, 'the exports wrote no file and changed none');

    const prof = await c.post('/api/modules/profile', { profile: 'office' });
    assert.equal(prof.status, 200);
    const beforeOffice = await snapshot(dir);
    const office = await c.get(`/api/tasks/${task.id}/export?to=docx&lang=es`);
    assert.equal(office.status, 200, 'Office profile exports too');
    assert.ok((await textOfDoc(new Uint8Array(await office.arrayBuffer()))).includes('Revisar "contrato" / año'));

    assert.equal((await c.get(`/api/tasks/${task.id}/export?to=xlsx`)).status, 400);
    assert.equal((await c.get(`/api/tasks/${task.id}/export`)).status, 400);
    assert.equal((await c.get('/api/tasks/not-a-task/export?to=docx')).status, 404);
    assert.deepEqual(await snapshot(dir), beforeOffice, 'Office export and refused calls wrote no file either');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('exporting another person’s task by id answers 404 and leaves their task untouched', async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  try {
    const ana = { id: 'ana', name: 'Ana' };
    const luis = { id: 'luis', name: 'Luis' };
    const anaTasks = new TaskStore({ store: guardDataStore(raw, ana), person: ana });
    const luisTasks = new TaskStore({ store: guardDataStore(raw, luis), person: luis });
    const task = await anaTasks.add('Privada de Ana');
    const luisService = new TaskService({ store: luisTasks, runner: new FakeRunner(), person: luis, projectAllowed: async (ref) => ref });
    const proposals = new TaskProposals({ newId: () => 'p1' });
    const route = taskRoutes({ tasks: () => luisService, proposals: () => proposals, changed: () => {}, exporter: () => ({}) as never })
      .find((r) => r.method === 'GET' && r.path === '/api/tasks/:id/export')!;
    const sent: { status: number; body: string }[] = [];
    const res = {
      destroyed: false, writableFinished: false,
      writeHead: (status: number) => { sent.push({ status, body: '' }); },
      end: (body?: string) => { sent.at(-1)!.body = body ?? ''; },
    };
    await route.handler({
      req: {}, res, url: new URL(`http://x/api/tasks/${task.id}/export?to=docx&lang=es`), params: { id: task.id },
      raw: async () => Buffer.alloc(0), body: async () => ({}),
    } as never);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.status, 404);
    assert.equal((JSON.parse(sent[0]!.body) as { error: string }).error, 'not-found');
    assert.equal((await anaTasks.detail(task.id, { kind: 'person', id: 'ana' }))?.task.text, 'Privada de Ana', 'Ana still has her task');
  } finally {
    await raw.close();
    await cleanup();
  }
});
