import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { SERVER_WIDE_ROUTES } from '../src/server/server-wide.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * What acts on the whole server is whoever administers it (contract 7): the system programs the
 * container installs as root, its restart, the prepared restart, «Actualizar» of either kind and the
 * server-wide settings (theme, clone folder, coordinator's cap, notifications). One person: they
 * administer, as always; several: whom the layer says, and nobody when it says nothing. The
 * language stays the person's own.
 */

/** A layer of several people, for person p1; `admin` is what its `auth.administers` answers, or none. */
const layer = (admin: 'yes' | 'no' | 'none') => `
export function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return {
    contract: 7,
    tenancy: {
      identity: { current: () => me },
      data: { forPrincipal: () => ctx.env.EXT_HOME },
      launcher: { launch: async () => ({ code: 0 }) },
      audit: { record: async () => {} },
    },
    auth: { people: async () => me, onePersonSignIn: true${admin === 'none' ? '' : `, administers: async (p) => p.id === 'p1' && ${admin === 'yes'}`} },
  };
}
`;

async function start(dir: string, admin: 'yes' | 'no' | 'none' | 'one') {
  const home = join(dir, `home-${admin}`);
  const env: Record<string, string | undefined> = { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', BATTUTA_CONTAINER: '1' };
  if (admin !== 'one') {
    const file = join(dir, `ext-${admin}.mjs`);
    await writeFile(file, layer(admin));
    const people = join(dir, 'people', admin);
    await mkdir(people, { recursive: true });
    Object.assign(env, { BATTUTA_EXTENSION: file, EXT_HOME: people });
  }
  let restarted = 0;
  const app = await createApp({ env, port: 0, webRoot: dir, engine: new FakeEngine(), onRestart: () => { restarted++; } });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    home,
    post: (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) }),
    settings: async () => JSON.parse(await readFile(join(home, 'settings.json'), 'utf8').catch(() => '{}')) as { theme?: string; systemPackages?: string[]; coordinatorCap?: number; notifications?: string; defaults?: unknown; modules?: unknown; claudeAuth?: string; historyDays?: number; team?: unknown; cleanupMode?: string },
    restarted: () => restarted,
    close: () => app.close(),
  };
}

/** Every action on the whole server, with a body each route accepts. */
const serverWide: [string, unknown][] = [
  ['/api/settings/general', { theme: 'dark' }],
  ['/api/settings/general', { cloneDir: '/srv/clones' }],
  ['/api/settings/general', { coordinatorCap: 7 }],
  ['/api/settings/notifications', { value: 'on' }],
  ['/api/server/packages', { packages: ['jq', 'ffmpeg'] }],
  ['/api/server/restart', { force: true }],
  ['/api/restart/prepare', { kind: 'server-restart' }],
  ['/api/restart/now', {}],
  ['/api/restart/wait-more', {}],
  ['/api/restart/cancel', {}],
  ['/api/restart/skip', { id: 'x' }],
  ['/api/self-update/apply', { sha: 'a'.repeat(40) }],
  ['/api/self-update/back-to-main', {}],
  ['/api/self-update/relaunch', { force: true }],
  ['/api/self-update/restart-now', {}],
  ['/api/self-update/cancel', {}],
  ['/api/release/apply', { version: '9.9.9' }],
  ['/api/release/setting', { on: false }],
  ['/api/release/cancel', {}],
  // The rest of the shared settings.json, by route (src/server/server-wide.ts).
  ['/api/defaults', { allowBypass: true }],
  ['/api/defaults', { permissionMode: 'acceptEdits' }],
  ['/api/levels', { types: {} }],
  ['/api/modules', { id: 'worktrees', on: false }],
  ['/api/modules/profile', { profile: 'development' }],
  ['/api/claude-auth', { mode: 'key', key: 'sk-x' }],
  ['/api/prepare', { action: 'done' }],
  ['/api/first-time', { action: 'done' }],
  ['/api/cleanup/mode', { mode: 'real' }],
  ['/api/history/settings', { days: 3 }],
  ['/api/settings/team', { defaultOn: true }],
];

test('every route of the shared settings is in the table above, refused for whoever does not administer', () => {
  for (const key of SERVER_WIDE_ROUTES) assert.ok(serverWide.some(([path]) => key === `POST ${path}`), key);
});

test('with several people, whoever does not administer acts on nothing of the whole server: 403 and nothing kept', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    for (const admin of ['none', 'no'] as const) {
      const s = await start(dir, admin);
      try {
        const before = await s.settings();
        for (const [path, body] of serverWide) {
          const r = await s.post(path, body);
          assert.equal(r.status, 403, `${admin} ${path} ${JSON.stringify(body)}`);
          assert.equal(((await r.json()) as { error: string }).error, 'admin-only', path);
        }
        assert.equal(s.restarted(), 0, 'nothing restarted');
        const after = await s.settings();
        const pick = (x: typeof after) => [x.theme, x.systemPackages, x.coordinatorCap, x.notifications, x.defaults, x.modules, x.claudeAuth, x.historyDays, x.team, x.cleanupMode];
        assert.deepEqual(pick(after), pick(before), 'nothing of a refused change is kept');
        // What is the person's own still changes.
        assert.equal((await s.post('/api/settings/general', { language: 'en' })).status, 204);
      } finally { await s.close(); }
    }
  } finally { await cleanup(); }
});

test('whoever administers, and the one person without a layer, still change the server: the list kept, the restart done', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    for (const admin of ['yes', 'one'] as const) {
      const s = await start(dir, admin);
      try {
        assert.equal((await s.post('/api/settings/general', { theme: 'dark', coordinatorCap: 7 })).status, 204, admin);
        assert.equal((await s.post('/api/settings/notifications', { value: 'on' })).status, 204, admin);
        assert.equal((await s.post('/api/server/packages', { packages: ['jq', 'ffmpeg'] })).status, 200, admin);
        const kept = await s.settings();
        assert.deepEqual([kept.theme, kept.coordinatorCap, kept.notifications, kept.systemPackages], ['dark', 7, 'on', ['jq', 'ffmpeg']], admin);
        // Where an update does not exist (a container), it is not found, never refused for who asks.
        for (const path of ['/api/self-update/apply', '/api/release/apply']) {
          const r = await s.post(path, path.includes('self') ? { sha: 'a'.repeat(40) } : { version: '9.9.9' });
          assert.notEqual(r.status, 403, `${admin} ${path}`);
        }
        assert.equal((await s.post('/api/server/restart', { force: true })).status, 202, admin);
        await until(() => s.restarted() === 1, 'the restart runs');
      } finally { await s.close(); }
    }
  } finally { await cleanup(); }
});
