import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcpEngine, pipesLink } from '../src/engine/acp/acp-engine.ts';
import { agentEnv, spawnAgent } from '../src/system/agent-process.ts';
import { isPidAlive } from '../src/system/process.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import { tempDir } from './helpers.ts';

/**
 * The ACP engine over a real process: spawned without a shell, spoken to one JSON message per
 * line, and a message over the size limit closes the session with an error instead of filling memory.
 */
const agentScript = fileURLToPath(new URL('./fixtures/acp-stdio-agent.ts', import.meta.url));
const until = async (ok: () => boolean, ms = 8000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 20)); return ok(); };

async function start(dir: string) {
  const pids: number[] = [];
  const engine = new AcpEngine({
    descriptor: { id: 'stdio-acp', command: process.execPath, args: [agentScript], battutaToolPrefix: null, asksBeforeEdits: false },
    connect: async (opts) => { const p = await spawnAgent({ command: process.execPath, args: [agentScript], cwd: opts.cwd, env: agentEnv(process.env), registry: join(dir, 'agents.json'), label: opts.sessionId }); pids.push(p.pid); return pipesLink(p); },
    version: '0',
  });
  const events: EngineEvent[] = [];
  const h = await engine.launch({ sessionId: 's1', cwd: dir, resume: false, permissionMode: 'default', env: {} }, {
    onEvent: (e) => events.push(e), onPermission: async () => ({ behavior: 'allow' }), onQuestion: async () => ({ deny: 'x' }),
  });
  return { events, h, pids };
}

test('a turn over a real agent process', async () => {
  const { dir, cleanup } = await tempDir();
  const s = await start(dir);
  try {
    s.h.send('hello');
    assert.ok(await until(() => s.events.some((e) => e.type === 'result')));
    assert.equal((s.events.find((e) => e.type === 'result') as Extract<EngineEvent, { type: 'result' }>).text, 'Hola');
  } finally { await s.h.close(1000); await cleanup(); }
});

test('a message over the size limit closes the session with an error', async () => {
  const { dir, cleanup } = await tempDir();
  const s = await start(dir);
  try {
    s.h.send('huge');
    assert.ok(await until(() => s.events.some((e) => e.type === 'error') || s.events.some((e) => e.type === 'closed')));
    assert.ok(!s.events.some((e) => e.type === 'assistant' && e.blocks.some((b) => b.kind === 'text' && b.text.length > 1000)), 'the huge message never reached the chat');
    assert.ok(await until(() => !isPidAlive(s.pids[0]!)), 'and the agent\'s process is ended, not left running');
  } finally { await s.h.close(1000); await cleanup(); }
});
