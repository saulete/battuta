import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';

/** Each launch of a session gets a new connector credential, revoked when its process ends. */
const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test('a launch rotates the session\'s credential; closing revokes it', async () => {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const calls: string[] = [];
  const engine = new FakeEngine();
  const mgr = new SessionManager({
    home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000001', t: makeT('es'),
    engine,
    mcp: () => ({ url: 'http://127.0.0.1:1', keyFor: () => 'minted-later', rotate: (id) => { calls.push(`rotate ${id.slice(-1)}`); return `launch-key-${calls.length}`; }, revoke: (id) => { calls.push(`revoke ${id.slice(-1)}`); } }),
  });
  try {
    await mgr.load();
    const id = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'hola' });
    await settle();
    assert.equal(engine.sessions[0]!.opts.mcp!.keyFor(id), 'launch-key-1', 'the engine gets that launch\'s own credential');
    assert.equal(engine.sessions[0]!.opts.env.MCP_BATTUTA_URL, undefined, 'the bridge is not wired into every session yet');
    assert.equal(engine.sessions[0]!.opts.env.MCP_BATTUTA_KEY, undefined, 'no credential in every assistant environment before an engine needs it');
    await mgr.close(id);
    await settle();
    assert.deepEqual(calls, ['rotate 1', 'revoke 1']);
  } finally { await mgr.flush(); await rules.flush(); await cleanup(); }
});
