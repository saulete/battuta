import { test } from 'node:test';
import assert from 'node:assert/strict';
import { officeText } from '../src/shared/office/index.ts';
import { demoDocuments } from '../scripts/demo-office.ts';
import { makeChartPng } from '../scripts/demo-media.ts';
import { RETRY, RETRY_MESSAGE } from '../scripts/demo-merge.ts';
import { DEMO_GH_REPOS, DEMO_GH_REPOS_EN } from '../scripts/demo-env.ts';

const text = async (path: string, data: Buffer | string) =>
  officeText(path, typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data.buffer, data.byteOffset, data.length));

test('demo documents: the same kinds in Spanish and English, each read by Battuta in its own language', async () => {
  const chart = makeChartPng([1, 2, 3]);
  const es = demoDocuments(chart, 'es');
  const en = demoDocuments(chart, 'en');
  const kind = (p: string) => p.slice(p.lastIndexOf('.'));
  assert.deepEqual(Object.keys(en).map(kind).sort(), Object.keys(es).map(kind).sort());
  // Spanish stays the default, and the English world has no Spanish folder.
  assert.deepEqual(Object.keys(demoDocuments(chart)), Object.keys(es));
  assert.ok(Object.keys(es).every((p) => p.startsWith('documentos/')));
  assert.ok(Object.keys(en).every((p) => p.startsWith('documents/')));
  for (const [p, data] of Object.entries(en)) {
    const t = await text(p, data);
    assert.ok(t.trim().length > 0, `${p} reads as text`);
    assert.doesNotMatch(t, /\b(reunión|Acuerdos|Presupuesto|Ventas|Mañana|Fin\.)/, `${p} has no Spanish`);
    // Spanish accents and marks, except the café of the RTF, there to test an accented letter.
    assert.doesNotMatch(t.replace(/café/g, ''), /[áéíóúñü¿¡ÁÉÍÓÚÑ]/, `${p} has no Spanish letters`);
  }
  assert.match(await text('documents/note.rtf', en['documents/note.rtf']!), /Tomorrow we go over the budget/);
});

test('demo merge: the message that writes their version exists in both languages, Spanish as before', () => {
  assert.equal(RETRY_MESSAGE.es, RETRY.message);
  assert.match(RETRY_MESSAGE.en, /retry\.ts/);
  assert.notEqual(RETRY_MESSAGE.en, RETRY_MESSAGE.es);
});

test('demo gh: the repos to clone follow the language of the world, same account and host', () => {
  assert.equal(DEMO_GH_REPOS_EN.length, DEMO_GH_REPOS.length);
  assert.ok(DEMO_GH_REPOS_EN.some((r) => r.nameWithOwner.endsWith('/shop')));
  assert.ok(!DEMO_GH_REPOS_EN.some((r) => /tienda|reservas|pagos|recetas/.test(r.nameWithOwner)));
  for (const [es, en] of DEMO_GH_REPOS.map((r, i) => [r, DEMO_GH_REPOS_EN[i]!] as const)) {
    assert.equal(en.nameWithOwner.split('/')[0], es.nameWithOwner.split('/')[0]);
    assert.equal(new URL(en.url).host, new URL(es.url).host);
  }
});
