import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import type { SessionSummary } from '../src/shared/api.ts';

/**
 * The cleanup of the automation links at start (spec 6, D2): a trial's session that no link names
 * goes to the trash on a clean start; with anything in doubt nothing is destroyed; never a session
 * without a trial's mark; two people are two folders. The mark cannot be set through the public
 * create route.
 */
type Row = Record<string, unknown>;
const CHAT = '00000000-0000-4000-8000-0000000000a0';
const trial = (id: string, dir: string): Row => ({
  id, projectPath: dir, cwd: dir, name: 'Prueba · informe', nameSource: 'first-message', assistant: 'claude-code', permissionMode: 'default',
  status: 'closed', origin: 'battuta', totalCostUsd: 0, createdAt: 1, updatedAt: 2,
  automation: { kind: 'routine', role: 'trial', sessionId: CHAT, trialId: `t-${id.slice(-2)}` },
});
const plain = (id: string, dir: string): Row => {
  const { automation: _a, ...rest } = trial(id, dir);
  return { ...rest, name: 'Normal' };
};
const validRoutines = { version: 1, routines: [], runs: [], scheduled: [], proposals: [], broken: [] };
const emptyBuilders = { version: 2, sessions: [], legacy: [], broken: [] };

async function app(dir: string, engine = new FakeEngine()) {
  // As an install where Claude Code has run: the registry its sessions live in (for «Borrar»).
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const a = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    a,
    post: (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) }),
    get: async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T,
  };
}
const seed = async (dir: string, files: Record<string, unknown>): Promise<string> => {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  for (const [name, value] of Object.entries(files)) await writeFile(join(home, name), typeof value === 'string' ? value : JSON.stringify(value));
  return home;
};
/** Whether the register still has the session (a trial is never in the page's list). */
const inRegister = async (home: string, id: string) => (JSON.parse(await readFile(join(home, 'sessions.json'), 'utf8')) as { sessions: { id: string }[] }).sessions.some((s) => s.id === id);

test('on a clean start a trial\'s session that no link names goes to the trash; a normal session stays', async () => {
  const t = await tempDir();
  try {
    const cut = '00000000-0000-4000-8000-000000000011';
    const normal = '00000000-0000-4000-8000-000000000012';
    const home = await seed(t.dir, { 'sessions.json': { version: 1, sessions: [trial(cut, t.dir), plain(normal, t.dir)] }, 'routines.json': validRoutines, 'builders.json': emptyBuilders });
    const c = await app(t.dir);
    try {
      assert.equal(await inRegister(home, cut), false, 'the trial cut before its link is gone');
      assert.match(await readFile(join(home, 'trash.json'), 'utf8'), new RegExp(cut), 'to the trash');
      assert.equal((await c.get<SessionSummary[]>('/api/sessions')).some((s) => s.id === normal), true);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a routines.json or builders.json that cannot be read leaves every trial alone', async () => {
  for (const broken of ['routines.json', 'builders.json']) {
    const t = await tempDir();
    try {
      const cut = '00000000-0000-4000-8000-000000000013';
      const home = await seed(t.dir, { 'sessions.json': { version: 1, sessions: [trial(cut, t.dir)] }, 'routines.json': validRoutines, 'builders.json': emptyBuilders, [broken]: '{ not json' });
      const c = await app(t.dir);
      try {
        assert.equal(await inRegister(home, cut), true, `${broken}: nothing is cleaned on a lost file`);
      } finally { await c.a.close(); }
    } finally { await t.cleanup(); }
  }
});

test('with a session record kept aside, a trial without a link is shown again, never trashed', async () => {
  const t = await tempDir();
  try {
    const cut = '00000000-0000-4000-8000-000000000014';
    const home = await seed(t.dir, { 'sessions.json': { version: 1, sessions: [trial(cut, t.dir), { id: 'not-a-record' }] }, 'routines.json': validRoutines, 'builders.json': emptyBuilders });
    const c = await app(t.dir);
    try {
      assert.equal(await inRegister(home, cut), true);
      const shown = (await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === cut);
      assert.ok(shown, 'in the list');
      assert.equal(shown!.automation, undefined, 'its mark went: its link may be the one missing');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('the trial\'s mark cannot be set from the create route', async () => {
  const t = await tempDir();
  try {
    await seed(t.dir, { 'routines.json': validRoutines });
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const path = await realpath(cwd);
    const c = await app(t.dir);
    try {
      await c.post('/api/projects', { path });
      const r = await c.post('/api/sessions', { cwd: path, text: 'hola', permissionMode: 'default', automation: { kind: 'routine', role: 'trial', sessionId: CHAT, trialId: 'x' } });
      assert.equal(r.status, 201, await r.clone().text());
      const { id } = (await r.json()) as { id: string };
      const list = await c.get<SessionSummary[]>('/api/sessions');
      assert.equal(list.find((s) => s.id === id)?.automation, undefined, 'the field is not part of the contract');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('two people: the cleanup of one folder does not touch the sessions of another', async () => {
  const t = await tempDir();
  try {
    const one = '00000000-0000-4000-8000-000000000015';
    const other = '00000000-0000-4000-8000-000000000016';
    const aDir = join(t.dir, 'a');
    const bDir = join(t.dir, 'b');
    await mkdir(aDir);
    await mkdir(bDir);
    const aHome = await seed(aDir, { 'sessions.json': { version: 1, sessions: [trial(one, aDir)] }, 'routines.json': validRoutines, 'builders.json': emptyBuilders });
    const bHome = await seed(bDir, { 'sessions.json': { version: 1, sessions: [trial(other, bDir)] }, 'routines.json': validRoutines, 'builders.json': emptyBuilders });
    const c = await app(aDir);
    try {
      assert.equal(await inRegister(aHome, one), false, 'the one of this folder goes');
      assert.equal(await inRegister(bHome, other), true, 'the other folder is untouched');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});
