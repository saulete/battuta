import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AcpEngine } from '../src/engine/acp/acp-engine.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import { fakeAgent } from './fake-acp-agent.ts';
import { until } from './until.ts';

/**
 * A permission denied ends an OpenCode turn: the agent stops with «cancelled». That is not
 * a failed start: the result says `denied`, after a notice that says why and that the session waits
 * for a message. A turn Battuta stopped itself, or one cancelled with nothing denied, stays as before.
 */
const descriptor = { id: 'fake', command: 'fake', args: [], battutaToolPrefix: null, asksBeforeEdits: true };

async function start(answer: 'allow' | 'deny') {
  const agent = fakeAgent();
  const engine = new AcpEngine({ descriptor, connect: async () => agent.link, version: '0.0.0' });
  const events: EngineEvent[] = [];
  const h = await engine.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {}, say: (key, vars) => `${key}:${JSON.stringify(vars ?? {})}` }, {
    onEvent: (e) => events.push(e),
    onPermission: async () => (answer === 'deny' ? { behavior: 'deny', message: 'no' } : { behavior: 'allow' }),
    onQuestion: async () => ({ deny: 'no' }),
  });
  const results = () => events.filter((e): e is Extract<EngineEvent, { type: 'result' }> => e.type === 'result');
  return { agent, events, h, results };
}

test('denied, then the agent stops the turn: «denied», with a notice before it, never a failure to start', async () => {
  const s = await start('deny');
  try {
    s.h.send('wait');
    await until(() => s.results().length === 1);
    const r = s.results()[0]!;
    assert.equal(r.ok, false, 'not a finished piece of work');
    assert.equal(r.subtype, 'denied');
    const i = s.events.indexOf(r);
    const notice = s.events.slice(0, i).reverse().find((e) => e.type === 'notice') as Extract<EngineEvent, { type: 'notice' }> | undefined;
    assert.ok(notice, 'said before the result');
    assert.match(notice!.text, /^engine\.acpDeniedStop:/);
    assert.match(notice!.text, /fake/);
  } finally { await s.h.close(100); }
});

test('allowed, then cancelled: still «cancelled», no notice', async () => {
  const s = await start('allow');
  try {
    s.h.send('wait');
    await until(() => s.results().length === 1);
    assert.equal(s.results()[0]!.subtype, 'cancelled');
    assert.ok(!s.events.some((e) => e.type === 'notice' && /acpDeniedStop/.test(e.text)));
  } finally { await s.h.close(100); }
});

test('a denial in one turn does not make the next turn\'s cancel a denial', async () => {
  const s = await start('deny');
  try {
    s.h.send('wait');
    await until(() => s.results().length === 1);
    s.h.send('slow');
    await until(() => s.events.filter((e) => e.type === 'state' && e.state === 'running').length >= 2);
    await s.h.interrupt();
    await until(() => s.results().length === 2, 'the second result', 5000);
    assert.equal(s.results()[1]!.subtype, 'cancelled', 'stopped by Battuta, with nothing denied in it');
  } finally { await s.h.close(100); }
});
