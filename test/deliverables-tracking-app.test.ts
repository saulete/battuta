import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { DeliverablesView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Following a deliverable in the app: the end of a turn of a session of the
 * project keeps the change (moment B), and so does opening Entregables (moment C); the whole document
 * goes with «Borrar», and is not followed after it.
 */

async function app() {
  const { dir, cleanup } = await tempDir();
  const work = await realpath(await mkdir(join(dir, 'informes', 'out'), { recursive: true }).then(() => join(dir, 'informes')));
  await writeFile(join(work, 'out', 'informe.md'), 'uno');
  const engine = new FakeEngine();
  const home = join(dir, 'home');
  const a = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const tray = async () => (await (await fetch(`${base}/api/deliverables?group=1`, { headers: h })).json()) as DeliverablesView;
  // What the panels ask for: never a look at the originals (moment C), so only moment B can keep a change.
  const panel = async () => (await (await fetch(`${base}/api/deliverables`, { headers: h })).json()) as DeliverablesView;
  // The session's right column: one row per document, and no look at the originals either.
  const brief = (q = 'group=1&brief=1') => fetch(`${base}/api/deliverables?${q}`, { headers: h });
  const state = async (id: string) => ((await (await fetch(`${base}/api/sessions/${id}`, { headers: h })).json()) as { summary: { state: string } }).summary.state;
  await post('/api/projects', { path: work });
  const close = async () => { await a.close(); await cleanup(); };
  return { work, home, post, tray, panel, brief, state, close, file: join(work, 'out', 'informe.md') };
}

/**
 * The slack either side of a command's window within which the look at the folder counts a file as
 * made in the turn (GeneratedFiles' default `slackMs`).
 */
const LOOK_SLACK_MS = 2000;

/**
 * Rewritten as a person would, a while ago: not inside any turn. Its modification time goes back;
 * its birth time goes back with it on macOS, never on Linux, where the look at the folder still sees
 * a file born now (`timeOf`: the later of both). So it waits until that birth is past the slack of
 * the next command's window, as a file a person made before would be.
 */
async function rewrite(file: string, content: string) {
  await writeFile(file, content);
  const at = new Date(Date.now() - 10 * 60_000);
  await utimes(file, at, at);
  const wait = (await stat(file)).birthtimeMs + LOOK_SLACK_MS + 50 - Date.now();
  if (wait > 0) await new Promise((ok) => setTimeout(ok, wait));
}

test('the end of a turn of a session of the project keeps the change of a deliverable; «Borrar» takes the whole document', async () => {
  const w = await app();
  try {
    const { id } = (await (await w.post('/api/sessions', { cwd: w.work, text: 'show out/informe.md', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await w.panel()).delivered.length === 1);
    // The turn that showed it is over: the next message is a turn of its own.
    await until(async () => (await w.state(id)) === 'idle');
    await rewrite(w.file, 'uno, corregido a mano');
    // A turn with a command: its end looks at the project's deliverables.
    await w.post(`/api/sessions/${id}/messages`, { text: 'tool', mode: 'now' });
    await until(async () => (await w.panel()).delivered[0]?.auto === true);
    const head = (await w.tray()).delivered[0]!;
    assert.deepEqual(head.updatedBy, { kind: 'outside' });
    assert.equal(head.versions?.length, 1);
    assert.equal(head.hashed, undefined, 'a readable version');
    assert.match(head.downloadName ?? '', /^\d{4}-\d{2}-\d{2} informe\.md$/);
    // «Borrar» in Entregables: every version, one entry in the trash.
    const r = (await (await w.post('/api/deliverables/remove', { id: head.id, whole: true })).json()) as { trashIds: string[] };
    assert.equal(r.trashIds.length, 1);
    assert.equal((await w.panel()).delivered.length, 0);
    await rewrite(w.file, 'otra vez');
    await w.post(`/api/sessions/${id}/messages`, { text: 'tool', mode: 'now' });
    await new Promise((ok) => setTimeout(ok, 500));
    assert.equal((await w.panel()).delivered.length, 0, 'not followed once deleted');
    assert.equal(await readFile(w.file, 'utf8'), 'otra vez', 'the original is never touched');
  } finally { await w.close(); }
});

test('opening Entregables keeps a change made outside the sessions', async () => {
  const w = await app();
  try {
    await w.post('/api/sessions', { cwd: w.work, text: 'show out/informe.md', permissionMode: 'default' });
    await until(async () => (await w.tray()).delivered.length === 1);
    await rewrite(w.file, 'cambiado sin ninguna sesión');
    assert.equal((await w.tray()).delivered[0]!.changed, true, 'the first opening says it changed');
    await until(async () => (await w.tray()).delivered[0]?.auto === true);
    assert.equal((await w.tray()).delivered[0]!.changed, undefined);
  } finally { await w.close(); }
});

test('grouped and brief: one row per document, never a look at the original, so no automatic version; a bad value is refused', async () => {
  const w = await app();
  try {
    await w.post('/api/sessions', { cwd: w.work, text: 'show out/informe.md', permissionMode: 'default' });
    await until(async () => (await w.panel()).delivered.length === 1);
    await rewrite(w.file, 'cambiado sin ninguna sesión');
    for (let i = 0; i < 3; i++) {
      const v = (await (await w.brief()).json()) as DeliverablesView;
      assert.equal(v.delivered.length, 1);
      assert.equal(v.delivered[0]!.changed, undefined, 'nothing said: the original is not looked at');
    }
    await new Promise((ok) => setTimeout(ok, 300));
    assert.equal((await w.panel()).delivered.length, 1, 'no automatic version kept');
    assert.equal((await w.brief('group=1&brief=2')).status, 400);
    // Entregables' own screen still keeps it.
    await w.tray();
    await until(async () => (await w.panel()).delivered.length === 2);
  } finally { await w.close(); }
});

test('grouped with look=1: the original is looked at and said changed, but nothing is kept; a bad value is refused', async () => {
  const w = await app();
  try {
    await w.post('/api/sessions', { cwd: w.work, text: 'show out/informe.md', permissionMode: 'default' });
    await until(async () => (await w.panel()).delivered.length === 1);
    await rewrite(w.file, 'cambiado sin ninguna sesión');
    for (let i = 0; i < 3; i++) {
      const v = (await (await w.brief('group=1&look=1')).json()) as DeliverablesView;
      assert.equal(v.delivered[0]!.changed, true, 'said: the viewer shows «el original ha cambiado»');
    }
    await new Promise((ok) => setTimeout(ok, 300));
    assert.equal((await w.panel()).delivered.length, 1, 'no automatic version kept');
    assert.equal((await w.brief('group=1&look=2')).status, 400);
  } finally { await w.close(); }
});
