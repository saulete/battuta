import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { moduleOfRoute } from '../src/shared/modules.ts';
import { tempDir } from './helpers.ts';
import type { CalendarView } from '../src/shared/api.ts';

const DAY = 864e5;

/** Battuta with the fake engine and, if given, a modules choice in its settings; signed in. */
async function open(dir: string, overrides?: Record<string, boolean>) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  if (overrides) await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, modules: { profile: 'development', overrides } }));
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const get = (path: string) => fetch(`${base}${path}`, { headers: { 'x-battuta-session': session } });
  return { app, base, get };
}

test('GET /api/routines/calendar: a signed-in read of at most six weeks; anything else is a 400', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    const r = await c.app.routines.add({ name: 'resumen', projectPath: dir, kind: 'script', command: ['true'], schedule: '0 7 * * *', missed: 'once', notify: 'problems' });
    const now = Date.now();
    assert.equal((await fetch(`${c.base}/api/routines/calendar?from=${now}&to=${now + DAY}`)).status, 401, 'signed in only');
    const ok = await c.get(`/api/routines/calendar?from=${now}&to=${now + 7 * DAY}`);
    assert.equal(ok.status, 200);
    const v = (await ok.json()) as CalendarView;
    assert.equal(v.items.filter((i) => i.key === `r-${r.id}` && i.state === 'next').length, 7);
    assert.deepEqual(v.sources.map((s) => s.key), [`r-${r.id}`]);
    assert.equal(v.kept, 50);
    // A month's grid of six weeks and a day of daylight saving still goes.
    assert.equal((await c.get(`/api/routines/calendar?from=${now}&to=${now + 43 * DAY}`)).status, 200);
    // By day (the week and the month): the same marks, grouped by day.
    const byDay = (await (await c.get(`/api/routines/calendar?from=${now}&to=${now + 7 * DAY}&unit=day`)).json()) as CalendarView;
    assert.equal(byDay.unit, 'day');
    assert.equal(byDay.items.length, 7);
    for (const q of ['', `from=${now}`, `to=${now}`, `from=${now}&to=${now}`, `from=${now}&to=${now - 1}`, `from=${now}&to=${now + 44 * DAY}`, 'from=abc&to=def', `from=${now}.5&to=${now + DAY}`, `from=-5&to=${DAY}`, `from=${now}&to=${now + DAY}&unit=week`]) {
      const res = await c.get(`/api/routines/calendar?${q}`);
      assert.equal(res.status, 400, q);
      assert.equal(((await res.json()) as { error: string }).error, 'bad-range', q);
    }
    // Reading changes nothing.
    assert.equal(c.app.routines.view().routines[0]!.runs.length, 0);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('the route is Calendario\'s, under Rutinas\'; off (or with Rutinas off) it answers module_disabled, and the list still answers', async () => {
  assert.equal(moduleOfRoute('/api/routines/calendar'), 'calendar');
  assert.equal(moduleOfRoute('/api/routines/:id'), 'routines');
  for (const [overrides, module] of [[{ calendar: false }, 'calendar'], [{ routines: false }, 'calendar']] as const) {
    const { dir, cleanup } = await tempDir();
    const c = await open(dir, overrides);
    try {
      const now = Date.now();
      const res = await c.get(`/api/routines/calendar?from=${now}&to=${now + DAY}`);
      assert.equal(res.status, 404, JSON.stringify(overrides));
      assert.deepEqual(await res.json(), { error: 'module_disabled', module });
      assert.equal((await c.get('/api/routines')).status, 200, 'GET /api/routines carries the scheduled messages, which are the chat\'s');
    } finally {
      await c.app.close();
      await cleanup();
    }
  }
});
