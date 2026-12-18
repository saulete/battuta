import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/** The team's switch and brakes through the page's routes (spec 6, phase 3). */
async function world(script: import('../src/engine/fake.ts').FakeScript | null = null) {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home'); const work = join(dir, 'work');
  await mkdir(home, { recursive: true }); await mkdir(work);
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(script) });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = async <T>(p: string) => (await (await fetch(`${base}${p}`, { headers: h })).json()) as T;
  const post = (p: string, body: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const make = async (text: string) => { const r = await post('/api/sessions', { cwd: work, text, permissionMode: 'default' }); assert.equal(r.status, 201); return ((await r.json()) as { id: string }).id; };
  return { app, work, get, post, make, cleanup: async () => { await app.close(); await cleanup(); } };
}

test('the team is off for an existing and a new session until the person turns it on', async () => {
  const w = await world();
  try {
    const one = await w.make('uno');
    await until(async () => (await w.get<{ sessions: Record<string, { enabled: boolean }> }>('/api/team')).sessions[one] !== undefined, 'the session in the team view');
    assert.equal((await w.get<{ sessions: Record<string, { enabled: boolean }> }>('/api/team')).sessions[one]!.enabled, false);
    const two = await w.make('dos');
    await until(async () => (await w.get<{ sessions: Record<string, { enabled: boolean }> }>('/api/team')).sessions[two] !== undefined, 'the second session');
    assert.equal((await w.get<{ sessions: Record<string, { enabled: boolean }> }>('/api/team')).sessions[two]!.enabled, false);
    assert.equal((await w.post(`/api/sessions/${two}/team`, { enabled: true })).status, 204);
    assert.equal((await w.get<{ sessions: Record<string, { enabled: boolean }> }>('/api/team')).sessions[two]!.enabled, true);
    assert.equal((await w.get<{ sessions: Record<string, { enabled: boolean }> }>('/api/team')).sessions[one]!.enabled, false);
  } finally { await w.cleanup(); }
});

test('Ajustes › Sesiones coordinadoras saves the default and the brakes, and the cap defaults to 30 without a saved one', async () => {
  const w = await world();
  try {
    const s = await w.get<{ defaultOn: boolean; childrenPerSession: number; openChildren: number; depth: number }>('/api/settings/team');
    assert.deepEqual(s, { defaultOn: false, childrenPerSession: 5, openChildren: 10, depth: 2 });
    const r = await w.post('/api/settings/team', { defaultOn: true, childrenPerSession: 4, openChildren: 5, depth: 3 });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { defaultOn: true, childrenPerSession: 4, openChildren: 5, depth: 3, defaultSince: (await w.get<{ defaultSince?: number }>('/api/settings/team')).defaultSince });
    const g = await w.get<{ coordinatorCap?: number }>('/api/settings/general');
    assert.equal(g.coordinatorCap ?? 30, 30);
  } finally { await w.cleanup(); }
});

test('a new session is born with the team on after the default, and an older one stays off', async () => {
  const w = await world();
  try {
    const old = await w.make('vieja');
    await until(async () => (await w.get<{ sessions: Record<string, unknown> }>('/api/team')).sessions[old] !== undefined, 'the old one');
    await w.post('/api/settings/team', { defaultOn: true });
    const fresh = await w.make('nueva');
    await until(async () => (await w.get<{ sessions: Record<string, { enabled: boolean }> }>('/api/team')).sessions[fresh] !== undefined, 'the new one');
    const v = await w.get<{ sessions: Record<string, { enabled: boolean }> }>('/api/team');
    assert.equal(v.sessions[old]!.enabled, false);
    assert.equal(v.sessions[fresh]!.enabled, true);
  } finally { await w.cleanup(); }
});

test('«Parar equipo» is a route of its own', async () => {
  const w = await world();
  try {
    const id = await w.make('coordina');
    await until(async () => (await w.get<{ sessions: Record<string, unknown> }>('/api/team')).sessions[id] !== undefined, 'the session');
    await w.post(`/api/sessions/${id}/team`, { enabled: true });
    const r = await w.post(`/api/team/${id}/stop`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { stopped: 0 });
    assert.equal((await w.get<{ sessions: Record<string, { enabled: boolean }> }>('/api/team')).sessions[id]!.enabled, false);
  } finally { await w.cleanup(); }
});

test('a coordinator closes and archives its daughter: the turn is cut, the lists lose it and Activity records it', async () => {
  const w = await world({ turns: {
    coordina: [{ text: 'listo' }],
    crea: [{ createSession: { prompt: 'trabaja', name: 'hija', level: 'normal' } }],
    trabaja: [{ permission: { toolName: 'Bash', input: { command: 'sleep 60' } } }, { text: 'hecho' }],
    cierra: [{ closeSession: { to: 'hija' } }],
    archiva: [{ archiveSession: { to: 'hija' } }],
  } });
  try {
    const coord = await w.make('coordina');
    await w.post(`/api/sessions/${coord}/team`, { enabled: true });
    await until(async () => (await w.get<{ sessions: Record<string, { enabled: boolean }> }>('/api/team')).sessions[coord]?.enabled === true, 'the switch');
    await until(async () => (await w.get<{ summary: { state: string } }>(`/api/sessions/${coord}`)).summary.state === 'idle', 'the coordinator idle');
    await w.post(`/api/sessions/${coord}/messages`, { text: 'crea', mode: 'after' });
    let child: { id: string; parentId: string | null } | undefined;
    await until(async () => {
      const list = await w.get<{ sessions: { id: string; parentId: string | null }[] }>('/api/sessions');
      child = (Array.isArray(list) ? list : list.sessions).find((x) => x.parentId === coord);
      return !!child;
    }, 'the daughter');
    await until(async () => ((await w.get<{ summary: { asks: unknown[] } }>(`/api/sessions/${child!.id}`)).summary.asks.length > 0), 'the request running');
    await until(async () => (await w.get<{ summary: { state: string } }>(`/api/sessions/${coord}`)).summary.state === 'idle', 'the coordinator idle again');
    await w.post(`/api/sessions/${coord}/messages`, { text: 'cierra', mode: 'after' });
    await until(async () => (await w.get<{ summary: { status: string; state: string; asks: unknown[] } }>(`/api/sessions/${child!.id}`)).summary.status === 'closed', 'the daughter closed');
    const closed = (await w.get<{ summary: { status: string; state: string; asks: unknown[] } }>(`/api/sessions/${child!.id}`)).summary;
    assert.equal(closed.state, 'closed');
    assert.equal(closed.asks.length, 0, 'its turn is cut, not left waiting');
    await until(async () => (await w.get<{ summary: { state: string } }>(`/api/sessions/${coord}`)).summary.state === 'idle', 'the coordinator idle after closing');
    let teamEvents = (await w.get<{ events: { kind: string; action?: string; by?: { name: string } }[] }>(`/api/sessions/${child!.id}/activity`)).events.filter((e) => e.kind === 'team');
    assert.equal(teamEvents.find((e) => e.action === 'closed')?.by?.name, 'coordina');
    await w.post(`/api/sessions/${coord}/messages`, { text: 'archiva', mode: 'after' });
    await until(async () => (await w.get<{ summary: { status: string } }>(`/api/sessions/${child!.id}`)).summary.status === 'archived', 'the daughter archived');
    await until(async () => (await w.get<{ summary: { state: string } }>(`/api/sessions/${coord}`)).summary.state === 'idle', 'the coordinator idle after archiving');
    teamEvents = (await w.get<{ events: { kind: string; action?: string; by?: { name: string } }[] }>(`/api/sessions/${child!.id}/activity`)).events.filter((e) => e.kind === 'team');
    assert.ok(teamEvents.find((e) => e.action === 'archived'));
  } finally { await w.cleanup(); }
});

test('a coordinator with its team on creates a daughter and answers its permission, end to end', async () => {
  const w = await world({ turns: {
    coordina: [{ text: 'listo' }],
    crea: [{ createSession: { prompt: 'trabaja', name: 'hija', level: 'normal' } }],
    contesta: [{ answerAsk: { to: 'hija', decision: 'allow' } }],
    trabaja: [{ permission: { toolName: 'Bash', input: { command: 'ls' } } }, { text: 'hecho' }],
    'A daughter asks for permission': [{ answerAsk: { to: 'hija', decision: 'allow' } }],
  } });
  try {
    const coord = await w.make('coordina');
    await w.post(`/api/sessions/${coord}/team`, { enabled: true });
    await until(async () => (await w.get<{ sessions: Record<string, { enabled: boolean }> }>('/api/team')).sessions[coord]?.enabled === true, 'the switch');
    await until(async () => (await w.get<{ summary: { state: string } }>(`/api/sessions/${coord}`)).summary.state === 'idle', 'the coordinator idle');
    await w.post(`/api/sessions/${coord}/messages`, { text: 'crea', mode: 'after' });
    let child: { id: string; parentId: string | null } | undefined;
    await until(async () => {
      const list = await w.get<{ sessions: { id: string; parentId: string | null }[] }>('/api/sessions');
      child = (Array.isArray(list) ? list : list.sessions).find((x) => x.parentId === coord);
      return !!child;
    }, 'the daughter');
    await until(async () => ((await w.get<{ summary: { asks: unknown[] } }>(`/api/sessions/${child!.id}`)).summary.asks.length > 0), 'the request');
    await until(async () => (await w.get<{ summary: { state: string } }>(`/api/sessions/${coord}`)).summary.state === 'idle', 'the coordinator idle again');
    await w.post(`/api/sessions/${coord}/messages`, { text: 'contesta', mode: 'after' });
    await until(async () => (await w.get<{ summary: { asks: unknown[] } }>(`/api/sessions/${child!.id}`)).summary.asks.length === 0, 'the answer');
    const activity = await w.get<{ events: { kind: string; option?: string; by?: { name: string } }[] }>(`/api/sessions/${child!.id}/activity`);
    const answered = activity.events.find((e) => e.kind === 'team');
    assert.equal(answered?.option, 'allow');
    assert.equal(answered?.by?.name, 'coordina');
  } finally { await w.cleanup(); }
});
