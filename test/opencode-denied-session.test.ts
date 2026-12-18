import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { AcpEngine } from '../src/engine/acp/acp-engine.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { fakeAgent } from './fake-acp-agent.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A permission denied in an OpenCode session: its assistant stops the turn, and the
 * session says why, in the person's language, with no start-up notice («No arrancó»), no «Falló»
 * notification, and a summary that says the turn ended on a denial.
 */
test('denied: the reason in the chat, no start-up notice, no failure notification; the next turn clears it', async () => {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const agent = fakeAgent();
  const oc = new AcpEngine({ descriptor: { id: 'opencode', command: 'x', args: [], battutaToolPrefix: null, asksBeforeEdits: true }, connect: async () => agent.link, version: '0' });
  const notified: string[] = [];
  const mgr = new SessionManager({
    engine: new FakeEngine(), engines: { opencode: oc }, home: dir, rules, notify: (n) => notified.push(n.body), env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: (() => { let n = 0; return () => `00000000-0000-4000-8000-0000000003${String(++n).padStart(2, '0')}`; })(), t: makeT('es'),
    assistantLaunch: async () => ({ env: {} }),
  });
  await mgr.load();
  try {
    const id = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'wait', assistant: 'opencode' });
    await until(() => mgr.view(id)!.summary.asks.length === 1, 'the card');
    const ask = mgr.view(id)!.summary.asks[0]!;
    await mgr.answer(id, ask.id, { kind: 'permission', decision: 'deny' });
    await until(() => mgr.view(id)!.summary.lastTurnAt !== null && mgr.view(id)!.summary.state === 'idle', 'the turn ended');
    const v = mgr.view(id)!;
    assert.equal(v.summary.lastTurnDenied, true);
    assert.equal(v.summary.startup ?? null, null, 'no «No arrancó»');
    assert.ok(!v.items.some((i) => i.kind === 'notice' && i.notice === 'startup'));
    assert.ok(v.items.some((i) => i.kind === 'notice' && /opencode paró porque se denegó un permiso/.test(i.text ?? '')), JSON.stringify(v.items.filter((i) => i.kind === 'notice')));
    assert.ok(!notified.includes(makeT('es')('notify.failed')), 'no «Ha fallado»');
    // Written to again: the next turn is its own.
    await mgr.send(id, 'hello', 'now');
    await until(() => mgr.view(id)!.summary.lastTurnOk === true, 'the next turn');
    assert.equal(mgr.view(id)!.summary.lastTurnDenied, undefined);
  } finally { await mgr.shutdown(500).catch(() => {}); await mgr.flush(); await rules.flush(); await cleanup(); }
});
