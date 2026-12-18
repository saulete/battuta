import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { opencodeLaunch } from '../src/core/opencode-launch.ts';
import { OPENAI_CUSTOM, Providers } from '../src/core/providers/index.ts';
import { agentEnv, spawnAgent } from '../src/system/agent-process.ts';
import { AcpEngine, pipesLink } from '../src/engine/acp/acp-engine.ts';
import { OPENCODE_DESCRIPTOR } from '../src/engine/acp/opencode.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import type { Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * OpenCode 2.3.0 with a service added as «Otro compatible con OpenAI», from Battuta's own provider
 * configuration: a fake OpenAI-compatible service on this computer, no key, no network beyond
 * localhost and no tokens spent. A session starts and answers through that service; after a restart
 * (a new Providers and a new OpenCode process, no list in memory) a new session gets the same model
 * in its configuration and answers too.
 */
const BIN = process.env.BATTUTA_TEST_OPENCODE_BIN;
const skip = !BIN || process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec') ? 'needs BATTUTA_TEST_OPENCODE_BIN on macOS' : false;
const SANDBOX = '(version 1)\n(allow default)\n(deny network-outbound)\n(allow network-outbound (remote ip "localhost:*"))\n(allow network-outbound (remote unix-socket))\n';

function memorySecrets(): Secrets {
  const data = new Map<string, string>();
  return { kind: 'env', get: async (n) => data.get(n) ?? null, set: async (n, v) => { data.set(n, v); }, delete: async (n) => { data.delete(n); }, check: async () => ({ ok: true }) };
}

test('OpenCode with «Otro compatible con OpenAI»: a fake local service answers, and a new session after a restart gets the same model', { skip, timeout: 180_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const seen: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push(body);
      if (req.url?.endsWith('/models')) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ data: [{ id: 'm1' }] }));
        return;
      }
      res.setHeader('content-type', 'text/event-stream');
      const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'm1', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      res.write(chunk({ role: 'assistant', content: 'hola desde el servicio falso' }));
      res.write(chunk({}, 'stop'));
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  const person = join(dir, 'person');
  const work = join(dir, 'work');
  const home = join(dir, 'home');
  const data = join(dir, 'data');
  await mkdir(person, { mode: 0o700 });
  await mkdir(work);
  await mkdir(home);
  await mkdir(data);
  await writeFile(join(dir, 'sandbox.sb'), SANDBOX);

  const secrets = memorySecrets();
  const makeProviders = async () => {
    const p = new Providers({ home: data, secrets, opencode: () => true });
    await p.load();
    return p;
  };
  const start = async (providers: Providers, sessionId: string, v: { id: string }) => {
    const launch = await opencodeLaunch({
      personHome: person,
      providerConfig: (id, model) => providers.opencodeLaunch(id, model),
      freeModels: () => ({ on: false, allowed: true, why: 'allowed' }),
      librarySkills: async () => null,
    }, { id: sessionId, cwd: work, model: `${v.id}/m1` });
    const events: EngineEvent[] = [];
    const engine = new AcpEngine({
      descriptor: OPENCODE_DESCRIPTOR, version: '0',
      connect: async (o) => {
        const p = await spawnAgent({ command: '/usr/bin/sandbox-exec', args: ['-f', join(dir, 'sandbox.sb'), BIN!, 'acp'], cwd: o.cwd, env: agentEnv({ PATH: '/usr/bin:/bin', HOME: home }, o.agentEnv), registry: join(dir, 'agents.json'), label: o.sessionId });
        return pipesLink(p);
      },
    });
    const h = await engine.launch({ sessionId, cwd: work, resume: false, permissionMode: 'default', env: {}, agentEnv: launch.env, ...(launch.model ? { model: launch.model } : {}) }, {
      onEvent: (e) => events.push(e),
      onPermission: async () => ({ behavior: 'deny', message: 'no' }),
      onQuestion: async () => ({ deny: 'no' }),
    });
    return { h, events };
  };

  const first = await makeProviders();
  const added = await first.add({ preset: OPENAI_CUSTOM, name: 'LM Studio', baseUrl: `http://127.0.0.1:${port}/v1` });
  let one: Awaited<ReturnType<typeof start>> | null = null;
  let two: Awaited<ReturnType<typeof start>> | null = null;
  try {
    const session = await start(first, 's1', added);
    one = session;
    // OpenCode knows it by its prefixed name; Battuta's own id is what the page and the session keep.
    const opencodeRefs = (await session.h.catalog!()).models.map((m) => m.value);
    assert.deepEqual(opencodeRefs, ['battuta-lm-studio/m1']);
    assert.deepEqual(opencodeRefs.map((r) => first.idFor('opencode', r.split('/')[0]!)), [`${added.id}`]);
    session.h.send('hola');
    await until(() => session.events.some((e) => e.type === 'result'), 'the turn ends');
    assert.ok(seen.some((b) => b.includes('hola')), 'the fake service received the turn');
    await session.h.close(2000);
    one = null;

    // A restart: another Providers with nothing in memory, and another OpenCode process. A new
    // session gets the same model in its configuration again.
    const second = await makeProviders();
    const reopened = await start(second, 's2', added);
    two = reopened;
    assert.deepEqual((await reopened.h.catalog!()).models.map((m) => m.value), ['battuta-lm-studio/m1']);
    reopened.h.send('otra vez');
    await until(() => reopened.events.some((e) => e.type === 'result'), 'the new session answers');
    assert.ok(seen.some((b) => b.includes('otra vez')), 'the fake service received the second message too');
  } finally {
    await one?.h.close(2000).catch(() => {});
    await two?.h.close(2000).catch(() => {});
    server.close();
    await cleanup();
  }
});
