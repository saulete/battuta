import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Connectors, type ConnectorTiming } from '../src/core/connectors.ts';
import { Access } from '../src/core/access.ts';
import { tempDir } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/mcp-echo.mjs', import.meta.url));

/**
 * The connector's split of a call, as the trace gets it: its own process (the exact MCP `tools/call`)
 * and the person's card, so a trace tells whether the wait was the connector's or Battuta's.
 */
test('a connector call tells its own time and the time it waited for the person', async () => {
  const { dir, cleanup } = await tempDir();
  const access = new Access(join(dir, 'access.json'), 'p1');
  await access.load();
  const c = new Connectors(join(dir, 'connectors-v2.json'), {
    access, startMs: 60_000,
    ask: async () => { await new Promise((r) => setTimeout(r, 60)); return 'allow'; },
  });
  try {
    await c.load();
    await c.add('eco', [process.execPath, fixture]);
    await c.probe('eco');

    // `echo` is read-only: no card, and the call's own time is there.
    let echo: ConnectorTiming | undefined;
    const out = await c.run({ sessionId: 's1', project: dir, name: 'eco', tool: 'echo', input: { text: 'hola' }, timing: (t) => { echo = t; } });
    assert.match(typeof out === 'string' ? out : out.text, /echo: hola/);
    assert.ok(echo, 'the timing came');
    assert.equal(echo!.connector, 'eco', 'the connector file\'s own name');
    assert.equal(echo!.tool, 'echo', 'the tool it listed, not the free name');
    assert.equal(echo!.transport, 'pipe', 'a local connector speaks over its process');
    assert.ok(echo!.callMs !== undefined && echo!.callMs >= 0, `the call took ${echo!.callMs} ms`);
    assert.equal(echo!.permissionMs, undefined, 'no card, no wait for the person');

    // `fail` asks first: the card's wait and the call are told apart.
    let fail: ConnectorTiming | undefined;
    const refused = await c.run({ sessionId: 's1', project: dir, name: 'eco', tool: 'fail', input: {}, timing: (t) => { fail = t; } });
    assert.equal((refused as { isError?: boolean }).isError, true);
    assert.ok(fail, 'the timing came');
    assert.ok(fail!.permissionMs !== undefined && fail!.permissionMs >= 40, `the card waited ${fail!.permissionMs} ms`);
    assert.ok(fail!.callMs !== undefined && fail!.callMs >= 0, `the connector took ${fail!.callMs} ms`);
    assert.equal(fail!.transport, 'pipe');
  } finally {
    await c.close();
    await cleanup();
  }
});

test('a call Battuta refuses tells no connector time: the connector never ran', async () => {
  const { dir, cleanup } = await tempDir();
  const access = new Access(join(dir, 'access.json'), 'p1');
  await access.load();
  const c = new Connectors(join(dir, 'connectors-v2.json'), { access, startMs: 60_000 });
  try {
    await c.load();
    await c.add('eco', [process.execPath, fixture]);
    await c.probe('eco');
    let timing: ConnectorTiming | undefined;
    const out = await c.run({ sessionId: 's1', project: dir, name: 'eco', tool: 'nope', input: {}, timing: (t) => { timing = t; } });
    assert.equal((out as { isError?: boolean }).isError, true);
    assert.deepEqual(timing, {}, 'no card and no call: nothing of the connector');
  } finally {
    await c.close();
    await cleanup();
  }
});
