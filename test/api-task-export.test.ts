import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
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

test('GET /api/tasks/:id/export?to=docx: the existing Word converter returns the task document, in Spanish or English, and never writes files', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    const added = await c.post('/api/tasks', { text: 'Revisar "contrato" / año', brief: 'El **encargo** con detalle', criteria: '- [ ] Cifra firmada' });
    assert.equal(added.status, 200);
    const task = (await added.json()) as TaskView;
    const slice = await c.post(`/api/tasks/${task.id}/slices`, { text: 'Primer paso' });
    assert.equal(slice.status, 200);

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
    for (const bit of ['Revisar "contrato" / año', 'Etapa:', 'Por empezar', 'Encargo', 'El encargo con detalle', 'Criterio de aceptación', 'Cifra firmada', 'Entrega', 'Sin entrega.', 'Subtareas (1)', 'Primer paso', 'Historial', 'Creada', 'la persona']) {
      assert.ok(text.includes(bit), `the Word document includes ${JSON.stringify(bit)}:\n${text}`);
    }

    const english = await c.get(`/api/tasks/${task.id}/export?to=docx&lang=en`);
    assert.equal(english.status, 200);
    const englishText = await textOfDoc(new Uint8Array(await english.arrayBuffer()));
    for (const bit of ['Stage:', 'To start', 'Brief', 'Acceptance criteria', 'Delivery', 'Subtasks (1)', 'History']) {
      assert.ok(englishText.includes(bit), `English Word document includes ${JSON.stringify(bit)}:\n${englishText}`);
    }

    const prof = await c.post('/api/modules/profile', { profile: 'office' });
    assert.equal(prof.status, 200);
    const office = await c.get(`/api/tasks/${task.id}/export?to=docx&lang=es`);
    assert.equal(office.status, 200, 'Office profile exports too');
    assert.ok((await textOfDoc(new Uint8Array(await office.arrayBuffer()))).includes('Revisar "contrato" / año'));

    assert.equal((await c.get(`/api/tasks/${task.id}/export?to=xlsx`)).status, 400);
    assert.equal((await c.get(`/api/tasks/${task.id}/export`)).status, 400);
    assert.equal((await c.get('/api/tasks/not-a-task/export?to=docx')).status, 404);
  } finally {
    await c.app.close();
    await cleanup();
  }
});
